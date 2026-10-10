import { getClient, query } from '../config/database';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import socketService from './socket.service';
import { notifyOrderStage } from './orderStageNotice.service';
import {
  notifyOrderParty,
  notifyOrderPartyOnce,
  NOTIFICATION_TYPES,
} from './orderNotification.service';
import {
  dispatchJob,
  expireStaleOffers,
  reclaimStaleHolds,
  redispatchStaleJobs,
  formatDistance,
  getJobById,
  HOLD_MAX_MINUTES,
  OPEN_JOB_SQL,
  SLOT_JOINS_SQL,
  SLOT_END_SQL,
  SLOT_CURRENT_SQL,
  BUSINESS_NOW_SQL,
  slotParams,
} from './dispatch.service';
import { doorStateForJob, doorHandoverBlockReason } from './riderDoorAcceptance.service';
import { undispatchedPieces, ensurePartialDispatchSchema } from './partialDispatch';
import { config } from '../config/env';

/*
 * ===================================================================
 * PENDING-ITEM BATCHES — what THIS delivery carries
 * ===================================================================
 *
 * When the Sorter sends an order in batches (Send Ready Items, then Send
 * Remaining Items one or more times), each batch is its own DELIVERY job
 * (`dispatch_round`) under the same order number, and the Sorter records the
 * quantities each batch carried (`dispatch_batch_items`). A rider's card for
 * that job shows those quantities — never the whole order's — and the order
 * number and the order's own total are kept beside them.
 *
 * Only selected once the partial-dispatch schema exists, so an older
 * database simply shows every job as it always did.
 */
function batchColumnsSql(ready: boolean): string {
  if (!ready) {
    return `1 AS dispatch_round, 0 AS batch_quantity, 0 AS batch_item_count, 0 AS ordered_quantity`;
  }
  return `rj.dispatch_round AS dispatch_round,
            (SELECT COALESCE(SUM(bi.quantity), 0) FROM dispatch_batch_items bi
              WHERE bi.order_id = rj.order_id AND bi.dispatch_round = rj.dispatch_round) AS batch_quantity,
            (SELECT COUNT(*) FROM dispatch_batch_items bi
              WHERE bi.order_id = rj.order_id AND bi.dispatch_round = rj.dispatch_round
                AND bi.quantity > 0) AS batch_item_count,
            (SELECT COALESCE(SUM(COALESCE(oi.original_quantity, oi.quantity)), 0) FROM order_items oi
              WHERE oi.order_id = rj.order_id) AS ordered_quantity`;
}

/**
 * The batch fields of a job payload.
 *
 * A DELIVERY is a batch when it is a later round, or when its first round
 * carried less than the whole order. A delivery of the whole order at once —
 * and every pickup — is not, and reads exactly as before.
 */
function batchPayload(r: any) {
  const round = Number(r.dispatch_round || 1);
  const quantity = Number(r.batch_quantity || 0);
  const lines = Number(r.batch_item_count || 0);
  const isBatch =
    r.job_type === 'DELIVERY' && lines > 0 && (round > 1 || quantity < Number(r.ordered_quantity || 0));
  return {
    dispatch_round: round,
    is_batch: isBatch,
    /** Pieces in THIS batch only. Null when the job is not a batch. */
    batch_quantity: isBatch ? quantity : null,
    /** Item lines in THIS batch only. Null when the job is not a batch. */
    batch_item_count: isBatch ? lines : null,
  };
}

type BatchItem = { order_item_id: string; item_name: string; quantity: number };

/**
 * THE ITEMS EACH BATCH DISPATCHED, attached to every batch job in a list, so
 * a rider's card can show what THIS batch carries line by line. One query for
 * the whole list. A job that is not a batch gets an empty list, and a read
 * failure leaves the cards as they were rather than failing the list.
 */
async function attachBatchItems<T extends { order_id: string; dispatch_round: number; is_batch: boolean }>(
  jobs: T[]
): Promise<Array<T & { batch_items: BatchItem[] }>> {
  const batches = jobs.filter((j) => j.is_batch);
  const byKey = new Map<string, BatchItem[]>();
  if (batches.length > 0) {
    try {
      const pairs = batches.map(() => '(?, ?)').join(', ');
      const params = batches.flatMap((j) => [j.order_id, j.dispatch_round]);
      const rows = await query<any>(
        `SELECT order_id, dispatch_round, order_item_id, item_name, quantity
           FROM dispatch_batch_items
          WHERE quantity > 0 AND (order_id, dispatch_round) IN (${pairs})
          ORDER BY order_item_id ASC`,
        params
      );
      for (const b of rows.rows) {
        const key = `${b.order_id}:${Number(b.dispatch_round)}`;
        const list = byKey.get(key) || [];
        list.push({
          order_item_id: String(b.order_item_id),
          item_name: b.item_name,
          quantity: Number(b.quantity || 0),
        });
        byKey.set(key, list);
      }
    } catch (error) {
      logger.warn(
        `[Rider] batch items unavailable: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  return jobs.map((j) => ({
    ...j,
    batch_items: j.is_batch ? byKey.get(`${j.order_id}:${j.dispatch_round}`) || [] : [],
  }));
}

/** Straight-line metres, the same flat-earth sum dispatch ranks riders by. */
function metresBetween(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const y = (bLat - aLat) * 111320;
  const x = (bLng - aLng) * 111320 * Math.cos((aLat * Math.PI) / 180);
  return Math.round(Math.sqrt(x * x + y * y));
}

/**
 * THE ORDER'S SCHEDULE, BOTH LEGS, as the rider is shown it.
 *
 * Selected the same way by every query that builds a job payload. The pickup
 * was already repeated in three of them, and adding the delivery to three
 * places by hand is precisely how two of them would come to disagree.
 *
 * THE PICKUP IS `orders.assigned_pickup_*`, the Manager's decision — NOT the
 * `pickups` row. On a business order that row starts life as a placeholder
 * (see `pickupSlot.service`), so showing it would hand the rider a collection
 * time nobody chose.
 *
 * THE DELIVERY IS THE `deliveries` ROW, which has no placeholder: it carries a
 * date only once a delivery has actually been booked, so it is simply absent
 * until then and the app says so rather than inventing a window.
 *
 * Subqueries rather than a join, matching the counts below, and safe from
 * multiplying a job into several rows regardless — `uk_delivery_order` makes
 * `order_id` unique in `deliveries`.
 *
 * DATE_FORMAT on both dates, so neither reaches the app as a timestamp the
 * phone can shift back into the previous day.
 */
const ORDER_SCHEDULE_SQL = `
            DATE_FORMAT(o.assigned_pickup_date, '%Y-%m-%d') AS assigned_pickup_date,
            o.assigned_pickup_time,
            (SELECT DATE_FORMAT(d.scheduled_date, '%Y-%m-%d') FROM deliveries d
              WHERE d.order_id = o.id) AS delivery_date,
            (SELECT d.time_slot_start FROM deliveries d
              WHERE d.order_id = o.id) AS delivery_time_start,
            (SELECT d.time_slot_end FROM deliveries d
              WHERE d.order_id = o.id) AS delivery_time_end`;

/**
 * ===================================================================
 * RIDER — the rider's own side of the pickup and delivery leg
 * ===================================================================
 *
 * Dispatch decides WHO gets offered what. This file is everything the
 * rider does with what they were given: going on duty, sending a
 * position, working a job from accepted to handed over, and reading
 * their own day back.
 *
 * WHAT A RIDER IS NEVER SHOWN
 *
 * No prices, no totals, no invoice or payment position — the same rule
 * the Sorter module states and for the same reason. A rider carries
 * bags; what the bags are worth changes nothing they do, and a field
 * that is never selected cannot leak from a network tab. The one money
 * question a rider CAN have — cash to collect on delivery — is answered
 * with a single amount on the job, not with the order's billing.
 */

/** A rider stops being dispatched to after this long without a position. */
const STALE_FIX_MINUTES = 15;

/** Jobs that still count as "on the rider's plate". */
const ACTIVE_STATUSES = ['ASSIGNED', 'EN_ROUTE', 'ARRIVED', 'COLLECTED'];

export interface RiderProfile {
  user_id: string;
  name: string | null;
  mobile_number: string | null;
  vehicle_type: string;
  vehicle_number: string | null;
  license_number: string | null;
  is_online: boolean;
  last_latitude: number | null;
  last_longitude: number | null;
  last_location_at: Date | null;
  active_job_count: number;
  max_active_jobs: number;
  completed_jobs: number;
  cancelled_jobs: number;
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Reads the rider's profile, creating it on first sight.
 *
 * A RIDER account is made by a Manager or Super Admin through the creation
 * request flow, which writes a `users` row and nothing else — it has no idea
 * this module exists. Rather than have every caller cope with a missing
 * profile, the first read makes one with sane defaults.
 */
async function getOrCreateProfile(riderId: string): Promise<RiderProfile> {
  const existing = await query<any>(
    `SELECT rp.*, u.name, u.mobile_number, u.role
       FROM rider_profiles rp
       JOIN users u ON u.id = rp.user_id
      WHERE rp.user_id = ?`,
    [riderId]
  );

  if (existing.rows.length > 0) return mapProfile(existing.rows[0]);

  const user = await query<any>(`SELECT id, name, mobile_number, role FROM users WHERE id = ?`, [
    riderId,
  ]);
  if (user.rows.length === 0) throw new AppError('Rider account not found', 404);
  if (user.rows[0].role !== 'RIDER') {
    throw new AppError('This account is not a rider account', 403);
  }

  await query(`INSERT IGNORE INTO rider_profiles (user_id) VALUES (?)`, [riderId]);
  logger.info(`[Rider] Created profile for rider ${riderId} on first sign-in`);

  const created = await query<any>(
    `SELECT rp.*, u.name, u.mobile_number
       FROM rider_profiles rp JOIN users u ON u.id = rp.user_id
      WHERE rp.user_id = ?`,
    [riderId]
  );
  return mapProfile(created.rows[0]);
}

function mapProfile(row: any): RiderProfile {
  return {
    user_id: String(row.user_id),
    name: row.name || null,
    mobile_number: row.mobile_number || null,
    vehicle_type: row.vehicle_type,
    vehicle_number: row.vehicle_number || null,
    license_number: row.license_number || null,
    is_online: Boolean(row.is_online),
    last_latitude: toNum(row.last_latitude),
    last_longitude: toNum(row.last_longitude),
    last_location_at: row.last_location_at || null,
    active_job_count: Number(row.active_job_count || 0),
    max_active_jobs: Number(row.max_active_jobs || 3),
    completed_jobs: Number(row.completed_jobs || 0),
    cancelled_jobs: Number(row.cancelled_jobs || 0),
  };
}

async function updateProfile(
  riderId: string,
  input: { vehicle_type?: string; vehicle_number?: string; license_number?: string }
): Promise<RiderProfile> {
  await getOrCreateProfile(riderId);

  const allowedVehicles = ['BIKE', 'SCOOTER', 'CYCLE', 'VAN', 'OTHER'];
  if (input.vehicle_type && !allowedVehicles.includes(input.vehicle_type)) {
    throw new AppError(`vehicle_type must be one of ${allowedVehicles.join(', ')}`, 400);
  }

  await query(
    `UPDATE rider_profiles
        SET vehicle_type   = COALESCE(?, vehicle_type),
            vehicle_number = COALESCE(?, vehicle_number),
            license_number = COALESCE(?, license_number)
      WHERE user_id = ?`,
    [
      input.vehicle_type || null,
      input.vehicle_number || null,
      input.license_number || null,
      riderId,
    ]
  );

  return getOrCreateProfile(riderId);
}

/**
 * On or off duty.
 *
 * Going ONLINE requires a position in the same call. A rider who is online
 * with no coordinates is invisible to dispatch anyway — they pass the duty
 * filter and then fail the distance one — so accepting the switch without a
 * fix would only produce a rider who believes they are working and never
 * hears from anyone.
 */
async function setOnlineStatus(
  riderId: string,
  online: boolean,
  location?: { latitude: number; longitude: number; accuracy?: number }
): Promise<RiderProfile> {
  await getOrCreateProfile(riderId);

  if (online) {
    if (
      !location ||
      !Number.isFinite(Number(location.latitude)) ||
      !Number.isFinite(Number(location.longitude))
    ) {
      throw new AppError(
        'Your location is required to go online, so pickups near you can be offered.',
        428
      );
    }
    await query(
      `UPDATE rider_profiles
          SET is_online = TRUE, went_online_at = NOW(),
              last_latitude = ?, last_longitude = ?, last_accuracy_m = ?, last_location_at = NOW()
        WHERE user_id = ?`,
      [
        location.latitude,
        location.longitude,
        Number.isFinite(Number(location.accuracy)) ? Math.round(Number(location.accuracy)) : null,
        riderId,
      ]
    );
    logger.info(`[Rider] Rider ${riderId} went online`);
  } else {
    await query(
      `UPDATE rider_profiles SET is_online = FALSE, went_online_at = NULL WHERE user_id = ?`,
      [riderId]
    );
    logger.info(`[Rider] Rider ${riderId} went offline`);
  }

  return getOrCreateProfile(riderId);
}

/**
 * A position ping while on duty.
 *
 * Also pushes the position into the order room of every job the rider is
 * carrying, which is what makes the customer's tracking screen move. Only
 * jobs in flight are broadcast — a completed order stops being interesting
 * and should not keep receiving a rider's whereabouts.
 */
async function updateLocation(
  riderId: string,
  latitude: number,
  longitude: number,
  accuracy?: number
): Promise<{ updated: boolean; broadcastTo: number }> {
  if (!Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude))) {
    throw new AppError('latitude and longitude are required numbers', 400);
  }

  await getOrCreateProfile(riderId);

  await query(
    `UPDATE rider_profiles
        SET last_latitude = ?, last_longitude = ?, last_accuracy_m = ?, last_location_at = NOW()
      WHERE user_id = ?`,
    [
      latitude,
      longitude,
      Number.isFinite(Number(accuracy)) ? Math.round(Number(accuracy)) : null,
      riderId,
    ]
  );

  const active = await query<any>(
    `SELECT order_id FROM rider_jobs
      WHERE rider_id = ? AND status IN ('ASSIGNED','EN_ROUTE','ARRIVED')`,
    [riderId]
  );

  for (const row of active.rows) {
    socketService.emitRiderLocation(String(row.order_id), {
      orderId: String(row.order_id),
      riderId,
      latitude,
      longitude,
      at: new Date().toISOString(),
    });
  }

  return { updated: true, broadcastTo: active.rows.length };
}

/**
 * The offers currently sitting with this rider.
 *
 * Lapsed offers are swept first, so a rider who opens the app after a break
 * does not see a countdown that ran out twenty minutes ago.
 */
async function listOffers(riderId: string): Promise<any[]> {
  /*
   * Three sweeps, run here because this is the call that happens often and
   * the project has no scheduler: lapse offers nobody answered, take back
   * holds that were sat on, and put jobs whose offers all expired back in
   * front of somebody.
   */
  await expireStaleOffers();
  await reclaimStaleHolds();
  await redispatchStaleJobs();

  /*
   * EVERY OPEN REQUEST, TO EVERY ELIGIBLE RIDER.
   *
   * An eligible rider is one on duty (online): the app only asks while the
   * rider is online, and an offline rider is shown "Go online". Each pickup
   * or dispatch nobody has accepted yet is listed while its time slot is
   * current (see SLOT_CURRENT_SQL in dispatch.service) and drops off once the
   * slot has passed; a Manager rescheduling it to a later slot brings it
   * back. A request this rider passed on stays hidden from them only.
   *
   * The first rider to accept takes it (`acceptJob`); it then leaves every
   * other rider's list on their next refresh.
   */
  const me = await query<any>(
    `SELECT is_online, last_latitude, last_longitude FROM rider_profiles WHERE user_id = ?`,
    [riderId]
  );
  const profile = me.rows[0];
  if (!profile || !(profile.is_online === true || Number(profile.is_online) === 1)) return [];
  const myLat = toNum(profile.last_latitude);
  const myLng = toNum(profile.last_longitude);

  const batchReady = await ensurePartialDispatchSchema();

  /*
   * THE TIME LEFT IS COMPUTED BY THE DATABASE, as a number of seconds until
   * the slot ends, in business time — never a timestamp the phone would have
   * to read against its own clock.
   */
  const result = await query<any>(
    `SELECT rjo.id AS offer_id, rjo.offered_at,
            rj.id AS job_id, rj.job_type, rj.status AS job_status, rj.created_at AS job_created_at,
            COALESCE(o.total_weight_kg, 0) AS total_weight_kg,
            rj.address_text, rj.contact_name, rj.latitude, rj.longitude,
            rj.origin_address, rj.origin_latitude, rj.origin_longitude,
            o.id AS order_id, o.order_number,
            -- Whether a business account stands behind this order. The door
            -- acceptance card is only offered when there is one, because the
            -- uncounted path raises a ticket for that account and a plain
            -- customer pickup has nobody to raise it with.
            (o.business_user_id IS NOT NULL) AS has_business,
            -- The pickup AND the delivery; see ORDER_SCHEDULE_SQL. On an OFFER
            -- these are what the decision turns on: a rider weighing whether
            -- to take a job needs to know when it is due, not only how far
            -- away it is.
            ${ORDER_SCHEDULE_SQL},
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
            (SELECT COALESCE(SUM(oi.quantity),0) FROM order_items oi WHERE oi.order_id = o.id) AS total_quantity,
            ${batchColumnsSql(batchReady)},
            CASE WHEN ${SLOT_END_SQL} IS NULL OR ${SLOT_END_SQL} < ${BUSINESS_NOW_SQL} THEN NULL
                 ELSE TIMESTAMPDIFF(SECOND, ${BUSINESS_NOW_SQL}, ${SLOT_END_SQL}) END AS slot_ends_in_seconds
       FROM rider_jobs rj
       JOIN orders o ON o.id = rj.order_id
       ${SLOT_JOINS_SQL}
       LEFT JOIN rider_job_offers rjo ON rjo.job_id = rj.id AND rjo.rider_id = ?
      WHERE ${OPEN_JOB_SQL}
        AND (rjo.id IS NULL OR rjo.status <> 'DECLINED')
        AND ${SLOT_CURRENT_SQL}
      ORDER BY (${SLOT_END_SQL} IS NULL) ASC, ${SLOT_END_SQL} ASC, rj.created_at ASC`,
    [
      // slot_ends_in_seconds: business "now", twice
      config.BUSINESS_TZ_OFFSET,
      config.BUSINESS_TZ_OFFSET,
      // this rider's own offer row
      riderId,
      // SLOT_CURRENT_SQL
      ...slotParams(),
    ]
  );

  const offers = result.rows.map((r) => {
    // Distance from the rider to where the job starts: the facility for a
    // dispatch, the door for a pickup. Unknown when either point is missing.
    const fromLat = r.job_type === 'DELIVERY' && r.origin_latitude !== null ? toNum(r.origin_latitude) : toNum(r.latitude);
    const fromLng = r.job_type === 'DELIVERY' && r.origin_longitude !== null ? toNum(r.origin_longitude) : toNum(r.longitude);
    const distance =
      myLat !== null && myLng !== null && fromLat !== null && fromLng !== null
        ? metresBetween(myLat, myLng, fromLat, fromLng)
        : null;
    const slotSeconds =
      r.slot_ends_in_seconds === null || r.slot_ends_in_seconds === undefined
        ? null
        : Math.max(0, Number(r.slot_ends_in_seconds));
    return {
    // One stable id per request, whether or not this rider had an offer row,
    // so the phone announces a request once and keys its card steadily.
    offer_id: `job-${r.job_id}`,
    job_id: String(r.job_id),
    order_id: String(r.order_id),
    order_number: r.order_number,
    job_type: r.job_type,
    address_text: r.address_text,
    contact_name: r.contact_name,
    latitude: toNum(r.latitude),
    longitude: toNum(r.longitude),
    origin_address: r.origin_address || null,
    origin_latitude: toNum(r.origin_latitude),
    origin_longitude: toNum(r.origin_longitude),
    distance_m: distance ?? 0,
    distance_label: distance === null ? 'Distance not known' : formatDistance(distance),
    /*
     * Compared as a NUMBER, not tested for truthiness. MySQL returns a
     * boolean expression as 1/0, and mysql2 hands those over as numbers —
     * `Boolean(0)` is false, but a string '0' would be true. The same trap
     * `dispatch.service` documents on `has_expired`.
     */
    has_business: Number(r.has_business) === 1,
    item_count: Number(r.item_count || 0),
    /** The whole order's pieces — kept beside a batch's own quantity. */
    total_quantity: Number(r.total_quantity || 0),
    ...batchPayload(r),
    /*
     * The order's weight, shown as INFORMATION.
     *
     * Nothing compares it to anything. It is on the card because it is how a
     * person decides whether to take a second pickup now or hold it — the
     * judgement stays with the rider, who is the one looking at the vehicle.
     */
    weight_kg: Number(r.total_weight_kg || 0),
    /*
     * WHEN IT IS DUE, both legs. The same four fields a job carries, named the
     * same, so the offer card and the job card can render them with one
     * component instead of two readings of the same schedule.
     */
    assigned_pickup_date: r.assigned_pickup_date || null,
    assigned_pickup_time: r.assigned_pickup_time || null,
    delivery_date: r.delivery_date || null,
    delivery_time_start: r.delivery_time_start || null,
    delivery_time_end: r.delivery_time_end || null,
    offered_at: r.offered_at || r.job_created_at,
    /**
     * Seconds until the request's time slot ends, or null when it has no
     * slot. The request is open to accept for that long.
     */
    slot_ends_in_seconds: slotSeconds,
    /*
     * For app versions that still count this down: the same time left, or a
     * day when there is no slot, so their Accept button is never greyed out
     * while the request is still open.
     */
    expires_in_seconds: slotSeconds ?? 86400,
  };
  });
  // Each batch dispatch carries its own items and quantities.
  return attachBatchItems(offers);
}

/**
 * The rider's jobs.
 *
 * `scope` is 'active' (still to do) or 'completed' (today's finished work).
 * The contact number and handover code only travel for jobs the rider is
 * actually carrying — there is no reason a finished job should keep handing
 * out a customer's phone number.
 */
async function listJobs(riderId: string, scope: 'active' | 'completed' = 'active'): Promise<any[]> {
  const batchReady = await ensurePartialDispatchSchema();
  const statusFilter =
    scope === 'active'
      ? `rj.status IN ('ASSIGNED','EN_ROUTE','ARRIVED')`
      : `rj.status = 'COMPLETED' AND DATE(rj.completed_at) = CURDATE()`;

  const result = await query<any>(
    // `business_user_id` is what decides whether the acceptance section is
    // shown; it lives on the order, so `rj.*` alone does not carry it.
    `SELECT rj.*, o.order_number, o.business_user_id,
            -- The pickup AND the delivery; see ORDER_SCHEDULE_SQL.
            ${ORDER_SCHEDULE_SQL},
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
            (SELECT COALESCE(SUM(oi.quantity),0) FROM order_items oi WHERE oi.order_id = o.id) AS total_quantity,
            ${batchColumnsSql(batchReady)}
       FROM rider_jobs rj
       JOIN orders o ON o.id = rj.order_id
      WHERE rj.rider_id = ? AND ${statusFilter}
      ORDER BY rj.assigned_at DESC`,
    [riderId]
  );

  return attachBatchItems(result.rows.map((r) => toJobPayload(r, scope === 'active')));
}

function toJobPayload(r: any, includeContact: boolean) {
  return {
    job_id: String(r.id),
    order_id: String(r.order_id),
    order_number: r.order_number,
    job_type: r.job_type,
    status: r.status,
    address_text: r.address_text,
    latitude: toNum(r.latitude),
    longitude: toNum(r.longitude),
    /*
     * Where the rider COLLECTS from, for a delivery: the facility. Null on a
     * pickup, which starts wherever the rider already is.
     */
    origin_address: r.origin_address || null,
    origin_latitude: toNum(r.origin_latitude),
    origin_longitude: toNum(r.origin_longitude),
    contact_name: r.contact_name,
    contact_mobile: includeContact ? r.contact_mobile : null,
    handover_code_required: Boolean(r.handover_code),
    /*
     * THE ACCEPTANCE STEP, for the section inside the order.
     *
     * `acceptance_required` is the app's whole decision: show the section and
     * block the next action, or do not. It is true only for a business order
     * that has not been accepted yet — a customer pickup has no counting step
     * and nobody to raise a ticket with, so it never sees one.
     *
     * The server enforces the same rule in `updateJobStatus`; this field
     * exists so the rider is told before they tap, not after.
     */
    has_business: Boolean(r.business_user_id),
    /*
     * PICKUPS ONLY. A dispatch (DELIVERY) carries finished laundry the
     * facility has already counted and processed, so there is no With /
     * Without Counting question to answer at its door.
     */
    acceptance_required:
      r.job_type === 'PICKUP' && Boolean(r.business_user_id) && !r.door_acceptance_mode,
    door_acceptance_mode: r.door_acceptance_mode || null,
    accepted_piece_count:
      r.accepted_piece_count === null || r.accepted_piece_count === undefined
        ? null
        : Number(r.accepted_piece_count),
    door_accepted_at: r.door_accepted_at || null,
    /*
     * THE SCHEDULE, BOTH LEGS, DISPLAY ONLY.
     *
     * A rider carries one leg but is told both, because the two together are
     * what the round is: knowing a collection is due back out tomorrow morning
     * changes how a late pickup is handled, and a delivery run is planned
     * against the window the customer was promised rather than against
     * whenever the van is loaded.
     *
     * Where each comes from, and why, is in ORDER_SCHEDULE_SQL. Either is null
     * when it has not been arranged — most orders have no delivery booked yet,
     * and the app shows that as "not scheduled" rather than guessing one.
     *
     * No rider endpoint writes any of these four; this only reads them.
     */
    assigned_pickup_date: r.assigned_pickup_date || null,
    assigned_pickup_time: r.assigned_pickup_time || null,
    delivery_date: r.delivery_date || null,
    delivery_time_start: r.delivery_time_start || null,
    delivery_time_end: r.delivery_time_end || null,
    weight_kg: Number(r.total_weight_kg || 0),
    item_count: Number(r.item_count || 0),
    total_quantity: Number(r.total_quantity || 0),
    // This delivery's own batch, when the order was sent in batches.
    ...batchPayload(r),
    assigned_at: r.assigned_at,
    en_route_at: r.en_route_at,
    arrived_at: r.arrived_at,
    collected_at: r.collected_at,
    completed_at: r.completed_at,
    rider_notes: r.rider_notes,
  };
}

/** One job in full, for the rider working it. */
async function getJobDetail(riderId: string, jobId: string): Promise<any> {
  const batchReady = await ensurePartialDispatchSchema();
  const result = await query<any>(
    `SELECT rj.*, o.order_number, o.business_user_id,
            -- The pickup AND the delivery; see ORDER_SCHEDULE_SQL.
            ${ORDER_SCHEDULE_SQL},
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
            (SELECT COALESCE(SUM(oi.quantity),0) FROM order_items oi WHERE oi.order_id = o.id) AS total_quantity,
            ${batchColumnsSql(batchReady)}
       FROM rider_jobs rj
       JOIN orders o ON o.id = rj.order_id
      WHERE rj.id = ? AND rj.rider_id = ?`,
    [jobId, riderId]
  );

  const row = result.rows[0];
  if (!row) throw new AppError('Job not found or not assigned to you', 404);

  const items = await query<any>(
    `SELECT id, service_name, quantity FROM order_items WHERE order_id = ? ORDER BY id ASC`,
    [row.order_id]
  );

  /*
   * THE DOOR, as it stands: the uncounted ticket, the item-by-item checking
   * sheet, and why the handover must wait (or null). Quantities and statuses
   * only — no amounts, the same rule as the item list.
   */
  const door = await doorStateForJob(String(row.id));

  // The lines THIS batch dispatched, with this batch's quantities only.
  const [withBatch] = await attachBatchItems([toJobPayload(row, true)]);

  return {
    ...withBatch,
    // Pieces only. No unit price, no line amount, no order total.
    items: items.rows.map((i) => ({
      // The line's id, so the checking sheet can name which line it counted.
      order_item_id: String(i.id),
      item_name: i.service_name,
      quantity: Number(i.quantity || 0),
    })),
    door_ticket: door.door_ticket,
    item_checks: door.item_checks,
    handover_block_reason: door.handover_block_reason,
  };
}

/**
 * Move a job along its own short pipeline.
 *
 *   ASSIGNED -> EN_ROUTE -> ARRIVED -> (completed via the handover code)
 *
 * Skipping a step is refused rather than tolerated: the timeline is what a
 * dispute is settled with, and one that can be written out of order settles
 * nothing.
 */
const JOB_TRANSITIONS: Record<string, string[]> = {
  HELD: ['ASSIGNED'],
  ASSIGNED: ['EN_ROUTE'],
  EN_ROUTE: ['ARRIVED'],
  // ARRIVED leaves only via the handover code, which is not a plain status
  // change -- see completeJob.
  ARRIVED: [],
  // A collected PICKUP is on the bike. It leaves via the facility drop.
  COLLECTED: [],
  COMPLETED: [],
  CANCELLED: [],
};

async function updateJobStatus(riderId: string, jobId: string, target: string): Promise<any> {
  const allowed = ['EN_ROUTE', 'ARRIVED'];
  if (!allowed.includes(target)) {
    throw new AppError(`A rider can set: ${allowed.join(', ')}. Completing needs the code.`, 400);
  }

  const current = await query<any>(
    `SELECT j.id, j.status, j.order_id, j.job_type, j.handover_code,
            j.door_acceptance_mode,
            o.business_user_id
       FROM rider_jobs j
       JOIN orders o ON o.id = j.order_id
      WHERE j.id = ? AND j.rider_id = ?`,
    [jobId, riderId]
  );
  const job = current.rows[0];
  if (!job) throw new AppError('Job not found or not assigned to you', 404);

  /*
   * NO ACCEPTANCE CHECK HERE, DELIBERATELY.
   *
   * Setting off and arriving are movements; neither says anything about how
   * the load was taken. The counting question is asked at the door, with the
   * other party present, so it is enforced in `completeJob` — the handover
   * itself — and not on the way there.
   */

  const next = JOB_TRANSITIONS[job.status] || [];
  if (!next.includes(target)) {
    throw new AppError(
      `Cannot move a job from ${job.status} to ${target}.` +
        (next.length ? ` Next step: ${next.join(', ')}.` : ''),
      409
    );
  }

  const stamp = target === 'EN_ROUTE' ? 'en_route_at' : 'arrived_at';
  await query(`UPDATE rider_jobs SET status = ?, ${stamp} = NOW() WHERE id = ?`, [target, jobId]);

  const orderId = String(job.order_id);

  /*
   * PICKED_UP is NOT set here. Leaving for a door is not collecting from it,
   * and the order's own status must not claim otherwise until the handover
   * is confirmed below.
   */
  /*
   * A PART DELIVERY (some of the order is still at the facility) keeps the
   * order PARTIALLY_COMPLETED: the movement is recorded in its history, but
   * the order is not Out for Delivery until the last of it has been sent.
   */
  const partStillHere =
    target === 'EN_ROUTE' && job.job_type === 'DELIVERY' ? await undispatchedPieces(orderId) : 0;
  if (partStillHere > 0) {
    await query(
      `INSERT INTO order_status_history (order_id, status, changed_by, notes)
       VALUES (?, 'PARTIALLY_COMPLETED', ?, ?)`,
      [
        orderId,
        riderId,
        `Rider is on the way with part of the order (${partStillHere} piece(s) not yet dispatched)`,
      ]
    );
  } else if (target === 'EN_ROUTE' && job.job_type === 'DELIVERY') {
    await query(`UPDATE orders SET status = 'OUT_FOR_DELIVERY' WHERE id = ?`, [orderId]);
    await query(
      `INSERT INTO order_status_history (order_id, status, changed_by, notes)
       VALUES (?, 'OUT_FOR_DELIVERY', ?, 'Rider is on the way')`,
      [orderId, riderId]
    );
    socketService.emitOrderStatusUpdate(orderId, { orderId, status: 'OUT_FOR_DELIVERY' });
    /*
     * "On its way back to you", the moment the rider actually sets off.
     *
     * Keyed on the stage, so if the Sorter already announced the dispatch
     * when it sent the order out, this says nothing rather than repeating
     * it -- whichever of the two happens first is the one the customer
     * hears.
     */
    notifyOrderStage(orderId, 'OUT_FOR_DELIVERY');
  }

  if (target === 'ARRIVED') {
    /*
     * THE CODE TRAVELS WITH THE MESSAGE.
     *
     * It used to say "Please share your handover code" and stop there —
     * asking for a number that had never been sent. The code is generated in
     * `dispatch.service.generateHandoverCode` at job creation and stored on
     * `rider_jobs.handover_code`, and NOTHING read it back out except the
     * rider's own `completeJob` validation. There is no SMS for it
     * (`sms.service` only sends login OTPs, and its production provider is an
     * unimplemented stub), no API field exposing it, and for a business order
     * no notification row is even possible. So the other party was asked to
     * read out a number they had no way of knowing, and every handover
     * stalled at ARRIVED.
     *
     * Sending the digits is the whole point of the message. The code still
     * proves presence: it reaches the party's own account, and the rider
     * cannot see it — `getJobDetail` exposes only `handover_code_required`,
     * never the code itself.
     */
    const code = job.handover_code ? String(job.handover_code) : null;

    const ask = job.job_type === 'PICKUP'
      ? 'Your rider is at the pickup point.'
      : 'Your rider is at your door with your order.';

    /*
     * ONCE PER JOB, not once per call.
     *
     * The transition table above already refuses a second ARRIVED — the
     * status is ARRIVED by the time a repeat arrives, and `ARRIVED: []`
     * allows nothing out of it — so this is the belt to that braces. It
     * matters because the failure it prevents is a hotel's phone buzzing
     * twice for one rider standing at one door, which is the thing people
     * actually complain about.
     *
     * KEYED BY THE JOB, NOT THE ORDER. A pickup and a dispatch are separate
     * jobs against the same order and BOTH have a rider arriving at a door;
     * keying on the order would silence the delivery because the pickup had
     * already rung. See migration 072.
     */
    await notifyOrderPartyOnce(
      orderId,
      `${NOTIFICATION_TYPES.RIDER_ARRIVED}:job=${jobId}`,
      {
        type: NOTIFICATION_TYPES.RIDER_ARRIVED,
        title: 'Rider Arrived',
        body: code
          ? `${ask} Share this handover code with them to confirm: ${code}`
          : `${ask} Please share your handover code.`,
        data: {
          jobId: String(jobId),
          jobType: String(job.job_type),
          riderStatus: 'ARRIVED',
          /*
           * The code is NOT in the data payload. It is in the body, which is
           * what the recipient reads; putting it in a machine-readable field
           * as well would spread the one secret in this flow across two
           * places for no gain.
           */
        },
      }
    );

    /*
     * And to the log, matching what `sms.service` already does for login
     * OTPs in development.
     */
    if (code) {
      logger.info(
        `[Rider] Handover code for job ${jobId} (order ${orderId}): ${code} — ` +
          `rider ${riderId} has ARRIVED`
      );
    }
  }

  socketService.emitJobUpdate(orderId, { jobId, status: target });
  logger.info(`[Rider] Job ${jobId} -> ${target} by rider ${riderId}`);

  return getJobDetail(riderId, jobId);
}

/**
 * Close the job with the code the other party reads out.
 *
 * This is the only way a job completes. A rider cannot mark work done on
 * their own say-so, which is what makes the record worth something when a
 * customer says a bag was never collected.
 *
 * The whole thing runs in one transaction: the job, the order's status, the
 * schedule row and the rider's counters all move together or not at all.
 */
async function completeJob(
  riderId: string,
  jobId: string,
  handoverCode: string,
  notes?: string
): Promise<any> {
  const connection = await getClient();
  try {
    await connection.beginTransaction();

    const [rows]: any = await connection.execute(
      `SELECT j.id, j.status, j.order_id, j.job_type, j.handover_code,
              j.door_acceptance_mode, o.business_user_id
         FROM rider_jobs j
         JOIN orders o ON o.id = j.order_id
        WHERE j.id = ? AND j.rider_id = ? FOR UPDATE`,
      [jobId, riderId]
    );
    const job = rows[0];
    if (!job) throw new AppError('Job not found or not assigned to you', 404);
    if (job.status === 'COMPLETED') throw new AppError('This job is already completed.', 409);
    if (job.status !== 'ARRIVED') {
      throw new AppError('Mark yourself as arrived before completing the handover.', 409);
    }

    /*
     * ACCEPTANCE IS CHECKED HERE, AT THE HANDOVER.
     *
     * It used to gate the first move out of ASSIGNED, which asked the rider
     * how they had taken a load they had not yet reached. Counting happens at
     * the door, with the other party standing there — so the question belongs
     * at the moment the handover is confirmed, beside the code, and that is
     * where it is now enforced.
     *
     * BUSINESS ORDERS ONLY: a customer pickup has no counting step and nobody
     * to raise a ticket with, so requiring a mode there would block a flow
     * that cannot satisfy it.
     */
    // PICKUPS ONLY: a dispatch has no counting step (see `toJobPayload`).
    if (job.job_type === 'PICKUP' && job.business_user_id && !job.door_acceptance_mode) {
      throw new AppError(
        'Choose With Counting or Without Counting before confirming this handover.',
        409
      );
    }

    /*
     * AND THE HOTEL MUST HAVE ANSWERED. An uncounted ticket still pending, a
     * quantity mismatch not yet decided, or one the hotel rejected and the
     * rider has not rechecked — each holds the order at the door. Read on
     * this transaction's connection, beside the lock taken above.
     */
    if (job.job_type === 'PICKUP' && job.business_user_id) {
      const blocked = await doorHandoverBlockReason(String(job.id), connection);
      if (blocked) throw new AppError(blocked, 409);
    }

    const given = String(handoverCode || '').trim();
    if (!given) throw new AppError('The handover code is required.', 400);
    if (job.handover_code && given !== String(job.handover_code)) {
      throw new AppError('That code does not match. Please ask for it again.', 400);
    }

    const isPickup = job.job_type === 'PICKUP';

    /*
     * A COLLECTED PICKUP IS NOT A FINISHED PICKUP.
     *
     * The handover only means the bags are on the bike; the job is done when
     * they reach the facility. Marking it COMPLETED here — which is what this
     * did before — made the rider's load invisible the instant they picked it
     * up, so a rider carrying 105 kg looked empty to dispatch and was offered
     * the next pickup immediately. `dropAtFacility` closes it.
     *
     * A DELIVERY genuinely is finished at the handover: the goods are with
     * the customer and there is nothing left on the bike.
     */
    await connection.execute(
      isPickup
        ? `UPDATE rider_jobs SET status = 'COLLECTED', collected_at = NOW(), rider_notes = ?
            WHERE id = ?`
        : `UPDATE rider_jobs
              SET status = 'COMPLETED', collected_at = NOW(), completed_at = NOW(), rider_notes = ?
            WHERE id = ?`,
      [notes || null, jobId]
    );

    const orderId = String(job.order_id);
    /*
     * A PART DELIVERY: the pieces that went are delivered, but the order is
     * not — it stays PARTIALLY_COMPLETED until the remaining items follow.
     */
    const partStillHere = isPickup ? 0 : await undispatchedPieces(orderId, connection);
    /*
     * And when everything HAS been dispatched but in two deliveries, the
     * first rider finishing does not deliver the order: another delivery job
     * for it is still on the road, so the order stays out for delivery.
     */
    let otherDeliveryOpen = false;
    if (!isPickup && partStillHere === 0) {
      const [open]: any = await connection.execute(
        `SELECT COUNT(*) AS n FROM rider_jobs
          WHERE order_id = ? AND job_type = 'DELIVERY' AND id <> ?
            AND status NOT IN ('COMPLETED', 'CANCELLED')`,
        [orderId, jobId]
      );
      otherDeliveryOpen = Number(open[0]?.n || 0) > 0;
    }
    const orderStatus = isPickup
      ? 'PICKED_UP'
      : partStillHere > 0
        ? 'PARTIALLY_COMPLETED'
        : otherDeliveryOpen
          ? 'OUT_FOR_DELIVERY'
          : 'DELIVERED';

    await connection.execute(`UPDATE orders SET status = ? WHERE id = ?`, [orderStatus, orderId]);
    await connection.execute(
      `INSERT INTO order_status_history (order_id, status, changed_by, notes)
       VALUES (?, ?, ?, ?)`,
      [
        orderId,
        orderStatus,
        riderId,
        isPickup
          ? 'Collected by rider'
          : partStillHere > 0
            ? `Part of the order delivered by rider (${partStillHere} piece(s) not yet dispatched)`
            : otherDeliveryOpen
              ? 'Part of the order delivered by rider; the rest is on its way'
              : 'Delivered by rider',
      ]
    );

    // The customer's own schedule row records the same moment. A part
    // delivery leaves it open until the rest of the order is delivered.
    if (isPickup) {
      await connection.execute(
        `UPDATE pickups SET status = 'COMPLETED', picked_up_at = NOW(), assigned_to = ?
          WHERE order_id = ?`,
        [riderId, orderId]
      );
    } else if (partStillHere === 0 && !otherDeliveryOpen) {
      await connection.execute(
        `UPDATE deliveries SET status = 'COMPLETED', delivered_at = NOW(), assigned_to = ?
          WHERE order_id = ?`,
        [riderId, orderId]
      );
    }

    /*
     * The counters move when the job ENDS. A collected pickup is still on the
     * rider's plate — it is carried, not finished — so only a delivery closes
     * out here; the pickup's counters move in `dropAtFacility`.
     */
    if (!isPickup) {
      await connection.execute(
        `UPDATE rider_profiles
            SET completed_jobs = completed_jobs + 1,
                active_job_count = GREATEST(active_job_count - 1, 0)
          WHERE user_id = ?`,
        [riderId]
      );
    }

    await connection.commit();

    socketService.emitOrderStatusUpdate(orderId, { orderId, status: orderStatus });
    socketService.emitJobUpdate(orderId, { jobId, status: 'COMPLETED' });

    /*
     * The existing completion message, unchanged in wording and in type —
     * only the call shape moved. It gains the data payload every
     * notification now carries, so the app can open this order from it like
     * any other.
     */
    await notifyOrderParty(orderId, {
      type: isPickup ? 'PICKUP_COMPLETED' : 'DELIVERED',
      title: isPickup
        ? 'Order collected'
        : partStillHere > 0 || otherDeliveryOpen
          ? 'Part of your order delivered'
          : 'Order delivered',
      body: isPickup
        ? 'Your laundry has been collected and is on its way to us.'
        : partStillHere > 0
          ? `Part of your order has been delivered. The remaining ${partStillHere} piece(s) will follow under the same order number.`
          : otherDeliveryOpen
            ? 'Part of your order has been delivered. The rest is on its way to you.'
          : 'Your order has been delivered. Thank you for using Swachham.',
      data: {
        jobId: String(jobId),
        jobType: isPickup ? 'PICKUP' : 'DELIVERY',
        riderStatus: isPickup ? 'COLLECTED' : 'COMPLETED',
        orderStatus,
      },
    });

    logger.info(
      `[Rider] Job ${jobId} ${isPickup ? 'collected' : 'delivered'} by rider ${riderId} ` +
        `(${orderStatus})`
    );
    return getJobDetail(riderId, jobId);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * The load reaches the facility. This is what ends a pickup.
 *
 * Separate from the handover on purpose: between the two the rider is
 * carrying the bags, and that window is exactly when capacity decides whether
 * they can take another job. Closing the job at the doorstep would erase the
 * load the moment it was acquired.
 *
 * Several collected pickups can be dropped in one go, which is what actually
 * happens — a rider does a round and empties the bike once.
 */
async function dropAtFacility(
  riderId: string,
  jobIds?: string[]
): Promise<{ dropped: number; still_carrying: number }> {
  const connection = await getClient();
  try {
    await connection.beginTransaction();

    const filter = jobIds && jobIds.length
      ? ` AND id IN (${jobIds.map(() => '?').join(',')})`
      : '';

    const [rows]: any = await connection.execute(
      `SELECT id, order_id FROM rider_jobs
        WHERE rider_id = ? AND job_type = 'PICKUP' AND status = 'COLLECTED'${filter}
        FOR UPDATE`,
      [riderId, ...(jobIds || [])]
    );

    if (rows.length === 0) {
      throw new AppError('You have nothing collected to drop off.', 409);
    }

    for (const row of rows) {
      await connection.execute(
        `UPDATE rider_jobs SET status = 'COMPLETED', completed_at = NOW() WHERE id = ?`,
        [row.id]
      );
      await connection.execute(
        `INSERT INTO order_status_history (order_id, status, changed_by, notes)
         VALUES (?, 'PICKED_UP', ?, 'Delivered to facility by rider')`,
        [row.order_id, riderId]
      );
    }

    await connection.execute(
      `UPDATE rider_profiles
          SET completed_jobs = completed_jobs + ?,
              active_job_count = GREATEST(active_job_count - ?, 0)
        WHERE user_id = ?`,
      [rows.length, rows.length, riderId]
    );

    await connection.commit();

    for (const row of rows) {
      socketService.emitJobUpdate(String(row.order_id), {
        jobId: String(row.id),
        status: 'COMPLETED',
      });
    }

    logger.info(`[Rider] Rider ${riderId} dropped ${rows.length} pickup(s) at the facility`);

    const left = await query<any>(
      `SELECT COUNT(*) AS n FROM rider_jobs
        WHERE rider_id = ? AND job_type = 'PICKUP' AND status = 'COLLECTED'`,
      [riderId]
    );
    return { dropped: rows.length, still_carrying: Number(left.rows[0]?.n || 0) };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/** Jobs this rider has parked until they have room. */
async function listHeldJobs(riderId: string): Promise<any[]> {
  const batchReady = await ensurePartialDispatchSchema();
  const result = await query<any>(
    `SELECT rj.*, o.order_number, o.business_user_id,
            -- The pickup AND the delivery; see ORDER_SCHEDULE_SQL.
            ${ORDER_SCHEDULE_SQL},
            TIMESTAMPDIFF(MINUTE, rj.held_at, NOW()) AS held_minutes,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
            (SELECT COALESCE(SUM(oi.quantity),0) FROM order_items oi WHERE oi.order_id = o.id) AS total_quantity,
            ${batchColumnsSql(batchReady)}
       FROM rider_jobs rj
       JOIN orders o ON o.id = rj.order_id
      WHERE rj.rider_id = ? AND rj.status = 'HELD'
      ORDER BY rj.held_at ASC`,
    [riderId]
  );

  return attachBatchItems(
    result.rows.map((r) => ({
      ...toJobPayload(r, true),
      held_minutes: Number(r.held_minutes || 0),
      /*
       * How long before the system takes it back. Shown so a rider knows the
       * hold is not indefinite, rather than finding out when the card vanishes.
       */
      reclaim_in_minutes: Math.max(0, HOLD_MAX_MINUTES - Number(r.held_minutes || 0)),
    }))
  );
}

/**
 * Take a held job on now.
 *
 * The rider has unloaded and come back for it. It becomes an ordinary
 * assigned job from here, so nothing downstream needs to know it was held.
 */
async function startHeldJob(riderId: string, jobId: string): Promise<any> {
  const updated = await query(
    `UPDATE rider_jobs
        SET status = 'ASSIGNED', assigned_at = NOW(), held_at = NULL
      WHERE id = ? AND rider_id = ? AND status = 'HELD'`,
    [jobId, riderId]
  );

  if (!updated.rowCount) {
    throw new AppError('That job is not on hold for you any more.', 409);
  }

  await query(
    `UPDATE rider_profiles SET active_job_count = active_job_count + 1 WHERE user_id = ?`,
    [riderId]
  );

  const job = await query<any>(`SELECT order_id, job_type FROM rider_jobs WHERE id = ?`, [jobId]);
  const orderId = String(job.rows[0].order_id);
  /*
   * A held DELIVERY becomes Delivery Assigned, not Pickup Assigned — the same
   * status `acceptJob` gives a delivery taken straight from the offer, so a
   * rider taking several deliveries (some held first) leaves every order in
   * the right state. A part delivery stays Partially Completed. Pickups are
   * unchanged.
   */
  const isDelivery = String(job.rows[0].job_type) === 'DELIVERY';
  const orderStatus = !isDelivery
    ? 'PICKUP_ASSIGNED'
    : (await undispatchedPieces(orderId)) > 0
      ? 'PARTIALLY_COMPLETED'
      : 'DELIVERY_ASSIGNED';
  await query(`UPDATE orders SET status = ? WHERE id = ?`, [orderStatus, orderId]);
  await query(
    `INSERT INTO order_status_history (order_id, status, changed_by, notes)
     VALUES (?, ?, ?, 'Rider started a held job')`,
    [orderId, orderStatus, riderId]
  );

  socketService.emitOrderStatusUpdate(orderId, { orderId, status: orderStatus });
  logger.info(`[Rider] Rider ${riderId} started held job ${jobId}`);
  return getJobDetail(riderId, jobId);
}

/** Give a held job back to the pool before the reclaim timer does it. */
async function releaseHeldJob(riderId: string, jobId: string): Promise<void> {
  const updated = await query(
    `UPDATE rider_jobs
        SET status = 'PENDING', rider_id = NULL, held_at = NULL
      WHERE id = ? AND rider_id = ? AND status = 'HELD'`,
    [jobId, riderId]
  );

  if (!updated.rowCount) {
    throw new AppError('That job is not on hold for you.', 404);
  }

  // The holder steps out of the running so the next round looks elsewhere.
  await query(
    `UPDATE rider_job_offers SET status = 'DECLINED' WHERE job_id = ? AND rider_id = ?`,
    [jobId, riderId]
  );

  logger.info(`[Rider] Rider ${riderId} released held job ${jobId}`);
  await dispatchJob(jobId);
}

/**
 * The rider gives a job back.
 *
 * The job returns to the pool and is fanned out again rather than being
 * quietly dropped — a bike with a puncture must not strand an order.
 */
async function releaseJob(riderId: string, jobId: string, reason?: string): Promise<void> {
  const connection = await getClient();
  try {
    await connection.beginTransaction();

    const [rows]: any = await connection.execute(
      `SELECT id, status, order_id FROM rider_jobs WHERE id = ? AND rider_id = ? FOR UPDATE`,
      [jobId, riderId]
    );
    const job = rows[0];
    if (!job) throw new AppError('Job not found or not assigned to you', 404);
    if (!ACTIVE_STATUSES.includes(job.status)) {
      throw new AppError(`A ${job.status} job cannot be given back.`, 409);
    }

    await connection.execute(
      `UPDATE rider_jobs
          SET status = 'PENDING', rider_id = NULL, assigned_at = NULL,
              en_route_at = NULL, arrived_at = NULL, rider_notes = ?
        WHERE id = ?`,
      [reason || null, jobId]
    );

    // The rider who gave it back is not offered it again on the next round.
    await connection.execute(
      `UPDATE rider_job_offers SET status = 'DECLINED', responded_at = NOW()
        WHERE job_id = ? AND rider_id = ?`,
      [jobId, riderId]
    );

    await connection.execute(
      `UPDATE rider_profiles SET active_job_count = GREATEST(active_job_count - 1, 0)
        WHERE user_id = ?`,
      [riderId]
    );

    await connection.commit();
    logger.info(`[Rider] Rider ${riderId} released job ${jobId}: ${reason || 'no reason given'}`);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  // Re-offer outside the transaction: dispatch writes its own rows.
  await dispatchJob(jobId);
}

/**
 * The rider's own day, and their running totals.
 *
 * Counts and distance only. What the orders were worth is not a rider
 * question, so no amount appears here.
 */
async function getSummary(riderId: string): Promise<any> {
  const profile = await getOrCreateProfile(riderId);

  const today = await query<any>(
    `SELECT
       SUM(job_type = 'PICKUP')   AS pickups,
       SUM(job_type = 'DELIVERY') AS deliveries,
       COUNT(*)                   AS total
     FROM rider_jobs
     WHERE rider_id = ? AND status = 'COMPLETED' AND DATE(completed_at) = CURDATE()`,
    [riderId]
  );

  const pending = await query<any>(
    `SELECT COUNT(*) AS n FROM rider_jobs
      WHERE rider_id = ? AND status IN ('ASSIGNED','EN_ROUTE','ARRIVED')`,
    [riderId]
  );

  const openOffers = await query<any>(
    `SELECT COUNT(*) AS n FROM rider_job_offers rjo
       JOIN rider_jobs rj ON rj.id = rjo.job_id
      WHERE rjo.rider_id = ? AND rjo.status = 'OFFERED' AND rj.status = 'OFFERED'`,
    [riderId]
  );

  const held = await query<any>(
    `SELECT COUNT(*) AS n FROM rider_jobs WHERE rider_id = ? AND status = 'HELD'`,
    [riderId]
  );

  // Pickups collected and not yet dropped at the facility.
  const carrying = await query<any>(
    `SELECT COUNT(*) AS n FROM rider_jobs
      WHERE rider_id = ? AND job_type = 'PICKUP' AND status = 'COLLECTED'`,
    [riderId]
  );

  const row = today.rows[0] || {};
  return {
    profile,
    today: {
      pickups: Number(row.pickups || 0),
      deliveries: Number(row.deliveries || 0),
      completed: Number(row.total || 0),
    },
    active_jobs: Number(pending.rows[0]?.n || 0),
    open_offers: Number(openOffers.rows[0]?.n || 0),
    held_jobs: Number(held.rows[0]?.n || 0),
    /** Collected pickups still to be dropped at the facility. */
    carrying_jobs: Number(carrying.rows[0]?.n || 0),
    lifetime: {
      completed: profile.completed_jobs,
      cancelled: profile.cancelled_jobs,
    },
  };
}

/*
 * NOTIFYING THE ORDER'S PARTY NOW LIVES IN `orderNotification.service`.
 *
 * The function that used to sit here — resolve the order's customer or
 * establishment, write the durable row that account can actually read, push
 * to their handsets — was correct and was reachable only from this file.
 * Three more moments need exactly the same thing (a Manager assigning a
 * collection, a rider accepting a pickup, a rider arriving), so it moved to
 * a service all four can call rather than being copied into each.
 *
 * The behaviour is unchanged for the two calls in this file: the same
 * `notifications` row for a customer, the same `business_messages` row for a
 * hotel, the same best-effort push, the same swallowed failures.
 */

export {
  getOrCreateProfile,
  updateProfile,
  setOnlineStatus,
  updateLocation,
  listOffers,
  listJobs,
  getJobDetail,
  updateJobStatus,
  completeJob,
  dropAtFacility,
  listHeldJobs,
  startHeldJob,
  releaseHeldJob,
  releaseJob,
  getSummary,
  STALE_FIX_MINUTES,
};
