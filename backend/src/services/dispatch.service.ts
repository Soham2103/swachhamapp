import { getClient, query } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import socketService from './socket.service';
import { createNotification } from './notification.service';
import { notifyOrderPartyOnce, NOTIFICATION_TYPES } from './orderNotification.service';
import { undispatchedPieces } from './partialDispatch';

/**
 * ===================================================================
 * DISPATCH — matching physical work to the rider nearest it
 * ===================================================================
 *
 * The rule the business asked for, in order:
 *
 *   1. An order is placed. Riders near the pickup point get an ADVISORY
 *      — "work is coming your way" — and nothing more. No job exists yet
 *      and none can be accepted, because the order has not been
 *      confirmed by anyone.
 *
 *   2. The SORTER accepts the order. That is the confirmation, and only
 *      then is a real pickup job created.
 *
 *   3. The job is OFFERED to the nearest online riders at once. The
 *      first to accept takes it; every other offer is superseded and
 *      the card clears from their phones.
 *
 * Offering to several riders rather than assigning to the single
 * closest one is deliberate. The closest rider may be looking at their
 * handlebars, and an order that waits for one person to notice is an
 * order that waits. Fan-out with first-accept-wins is what keeps the
 * pickup moving without a human dispatcher.
 */

/**
 * How far from the pickup point a rider can be and still be offered it.
 *
 * Configurable because the right answer is not a constant: a dense town and a
 * district where the next rider is two villages away want very different
 * numbers, and testing from a different city wants a bigger one still.
 */
const OFFER_RADIUS_M = Number(process.env.RIDER_OFFER_RADIUS_M || 7000);

/**
 * How many riders one job is offered to at a time.
 *
 * Small on purpose. Offering to everyone would turn every order into a
 * race that most riders lose, which trains them to stop looking.
 */
const MAX_CANDIDATES = 5;

/**
 * How long a rider has to answer before the offer lapses.
 *
 * Configurable for the same reason the radius is. Ninety seconds is right for
 * a rider watching the app, and far too short for a person testing the flow
 * who has to sign out of one account and into another in between.
 */
const OFFER_TTL_SECONDS = Number(process.env.RIDER_OFFER_TTL_SECONDS || 90);

/**
 * A fix older than this does not count as a position.
 *
 * A rider who closed the app three hours ago may still read as ONLINE if
 * their phone never delivered the offline call. Dispatching to their last
 * known street corner would send the order somewhere nobody is.
 *
 * Configurable because a tester signed in as somebody else is not pinging:
 * their rider position ages while they work through another role, and a
 * fifteen-minute window makes them vanish mid-scenario.
 */
const STALE_FIX_MINUTES = Number(process.env.RIDER_STALE_FIX_MINUTES || 15);

/** Give up fanning out after this many rounds and ask for a human. */
const MAX_DISPATCH_ATTEMPTS = 3;

/**
 * How long a rider may sit on a HELD job before it is taken back.
 *
 * Holding is for "I am full, I will take it once I have unloaded" — a round
 * trip to the facility, not a shift. Without a ceiling a full rider could
 * park an order indefinitely and nobody else would ever be offered it, which
 * is the one way this feature could make service worse instead of better.
 */
const HOLD_MAX_MINUTES = 45;

export type JobType = 'PICKUP' | 'DELIVERY';

/*
 * ===================================================================
 * OPEN REQUESTS AND THEIR TIME SLOT
 * ===================================================================
 *
 * A pickup or dispatch nobody has accepted yet is an OPEN REQUEST, and every
 * eligible (online) rider sees it — not only the few nearest who were sent a
 * 90-second offer. It stays visible while its time slot is current, and
 * disappears once the slot has passed. The first rider to accept takes it.
 *
 * THE SLOT is the one the request is due in, in business time:
 *   PICKUP   — the `pickups` row the Manager's assigned time writes (the
 *              assigned time plus the slot length). A Manager rescheduling
 *              to a later time moves it, so the request shows again.
 *   DELIVERY — the booked delivery slot (`deliveries`). A dispatch the
 *              Sorter sends after that slot had already ended (a late
 *              dispatch, or a later batch of pending items) was never due
 *              in it, so the old slot does not hide it — otherwise those
 *              items could never be taken, as nothing reschedules a delivery.
 * A request with no slot recorded has nothing to pass, and stays visible.
 *
 * The fragments expect `rj` (rider_jobs), `o` (orders), `pk` (LEFT JOIN
 * pickups) and `dl` (LEFT JOIN deliveries) in scope — see SLOT_JOINS_SQL.
 */
const OPEN_JOB_SQL = `rj.rider_id IS NULL AND rj.status IN ('PENDING','OFFERED','UNASSIGNED')`;

const SLOT_JOINS_SQL = `
       LEFT JOIN pickups pk    ON pk.order_id = rj.order_id
       LEFT JOIN deliveries dl ON dl.order_id = rj.order_id`;

/** The end of the request's slot as a business-time DATETIME, or NULL. */
const SLOT_END_SQL = `(CASE
    WHEN rj.job_type = 'PICKUP' THEN (CASE
      WHEN pk.scheduled_date IS NOT NULL THEN TIMESTAMP(pk.scheduled_date,
        IF(pk.time_slot_end IS NULL OR pk.time_slot_end < pk.time_slot_start, '23:59:59', pk.time_slot_end))
      WHEN o.assigned_pickup_date IS NOT NULL THEN TIMESTAMP(o.assigned_pickup_date, '23:59:59')
      ELSE NULL END)
    ELSE (CASE
      WHEN dl.scheduled_date IS NOT NULL THEN TIMESTAMP(dl.scheduled_date,
        IF(dl.time_slot_end IS NULL OR dl.time_slot_end < dl.time_slot_start, '23:59:59', dl.time_slot_end))
      ELSE NULL END)
  END)`;

/** Business "now". One bound value: the business timezone offset. */
const BUSINESS_NOW_SQL = `CONVERT_TZ(NOW(), @@session.time_zone, ?)`;

/**
 * True while the request may be shown and accepted. TWO bound values, both
 * the business timezone offset: use `slotParams()`.
 */
const SLOT_CURRENT_SQL = `(
    ${SLOT_END_SQL} IS NULL
    OR ${SLOT_END_SQL} >= ${BUSINESS_NOW_SQL}
    OR (rj.job_type = 'DELIVERY'
        AND CONVERT_TZ(rj.created_at, @@session.time_zone, ?) > ${SLOT_END_SQL})
  )`;

const slotParams = (): string[] => [config.BUSINESS_TZ_OFFSET, config.BUSINESS_TZ_OFFSET];

/** Whether a job's time slot is still current (see above). */
async function slotStillCurrent(jobId: string, connection?: any): Promise<boolean> {
  const sql = `SELECT ${SLOT_CURRENT_SQL} AS current_slot
                 FROM rider_jobs rj
                 JOIN orders o ON o.id = rj.order_id
                 ${SLOT_JOINS_SQL}
                WHERE rj.id = ?`;
  const params = [...slotParams(), jobId];
  let row: any;
  if (connection) {
    const [rows]: any = await connection.execute(sql, params);
    row = rows[0];
  } else {
    row = (await query<any>(sql, params)).rows[0];
  }
  // A number compare, for the same string-'0' reason as `has_expired`.
  return Boolean(row) && Number(row.current_slot) === 1;
}

export interface RiderJob {
  id: string;
  order_id: string;
  order_number: string;
  job_type: JobType;
  status: string;
  rider_id: string | null;
  latitude: number | null;
  longitude: number | null;
  address_text: string | null;
  contact_name: string | null;
  contact_mobile: string | null;
  handover_code: string | null;
  /**
   * Where the rider COLLECTS from, when that is not simply "wherever they
   * are". Set for a DELIVERY (the facility) and null for a PICKUP.
   */
  origin_latitude: number | null;
  origin_longitude: number | null;
  origin_address: string | null;
  /**
   * The order's weight, read from `orders.total_weight_kg`.
   *
   * Shown to the rider as INFORMATION — it is how a person decides whether
   * they can take another pickup right now. Nothing computes with it and no
   * rule is enforced on it; there is no capacity field anywhere.
   */
  weight_kg: number;
  created_at: Date;
}

/**
 * Where an order is to be collected from, and who to ask for.
 *
 * An order is either a customer's (address_id -> customer_addresses) or an
 * establishment's (business_user_id -> businesses). Both carry their own
 * latitude and longitude, so the two cases resolve to the same shape and
 * everything downstream stops caring which kind of order it is.
 */
async function resolvePickupPoint(orderId: string): Promise<{
  latitude: number | null;
  longitude: number | null;
  address_text: string | null;
  contact_name: string | null;
  contact_mobile: string | null;
  order_number: string;
  /** Which kind of address this is, so a missing-point message can name it. */
  is_business: boolean;
  /** The establishment or address this point belongs to, for that message. */
  location_label: string;
}> {
  const result = await query<any>(
    `SELECT o.order_number,
            o.placed_by_mobile,
            ca.latitude        AS cust_lat,
            ca.longitude       AS cust_lng,
            /*
             * THE ADDRESS THE ORDER WAS PLACED TO, typed or saved.
             *
             * A customer who used Enter Address Manually has no
             * customer_addresses row at all, so reading ca.full_address
             * alone sent the rider to an empty string -- for precisely the
             * orders whose address is a one-off nobody can guess. The typed
             * address wins where there is one; the two are never both set.
             */
            COALESCE(
              NULLIF(CONCAT_WS(', ',
                NULLIF(TRIM(o.manual_address_line), ''),
                NULLIF(TRIM(o.manual_landmark), ''),
                NULLIF(TRIM(o.manual_city), ''),
                NULLIF(TRIM(o.manual_pincode), '')
              ), ''),
              ca.full_address
            )                  AS cust_address,
            o.manual_latitude  AS manual_lat,
            o.manual_longitude AS manual_lng,
            NULLIF(TRIM(o.manual_contact_name), '')   AS manual_contact_name,
            NULLIF(TRIM(o.manual_contact_mobile), '') AS manual_contact_mobile,
            /*
             * WHO THE RIDER ASKS FOR, when the order names somebody other
             * than the account holder -- which a manual address often does,
             * being a relative's flat or an office. Falls back to the
             * account exactly as it always has.
             */
            COALESCE(NULLIF(TRIM(o.manual_contact_name), ''), u.name) AS cust_name,
            COALESCE(NULLIF(TRIM(o.manual_contact_mobile), ''), u.mobile_number) AS cust_mobile,
            b.latitude         AS biz_lat,
            b.longitude        AS biz_lng,
            COALESCE(b.establishment_address, b.address) AS biz_address,
            COALESCE(NULLIF(TRIM(b.establishment_name), ''), b.name) AS biz_name,
            bu.mobile_number   AS biz_mobile
       FROM orders o
       LEFT JOIN customer_addresses ca ON ca.id = o.address_id
       LEFT JOIN users u              ON u.id = o.user_id
       LEFT JOIN business_users bu    ON bu.id = o.business_user_id
       LEFT JOIN businesses b         ON b.id = bu.business_id
      WHERE o.id = ?`,
    [orderId]
  );

  const row = result.rows[0];
  if (!row) throw new AppError('Order not found', 404);

  const isBusiness = row.biz_lat !== null || row.biz_name !== null;

  /*
   * A COORDINATE PAIR IS TAKEN WHOLE OR NOT AT ALL.
   *
   * Reading latitude and longitude independently can combine one row's
   * latitude with another's longitude and produce a point in neither place.
   * `pair` returns both or nothing, so every fallback below is a complete
   * location.
   */
  const pair = (lat: unknown, lng: unknown): { lat: number; lng: number } | null => {
    const a = toNum(lat);
    const b = toNum(lng);
    return a !== null && b !== null ? { lat: a, lng: b } : null;
  };

  /*
   * THE ESTABLISHMENT FIRST, THE ORDER'S OWN ADDRESS SECOND.
   *
   * A business order is collected from the establishment, so its point wins.
   * But `businesses.latitude` is optional and frequently unset, and an order
   * placed against a saved address still carries one through `address_id` —
   * so that is used rather than giving up and stranding the job. A customer
   * order has only ever had the one source and is unaffected.
   */
  const point =
    (isBusiness ? pair(row.biz_lat, row.biz_lng) : null) ??
    /*
     * A TYPED ADDRESS'S OWN FIX FIRST. When the customer filled the form
     * with "Use my current location" the point came from where they were
     * standing, and no saved address describes that place at all. Falls
     * through to the saved address's coordinates for every other order.
     */
    pair(row.manual_lat, row.manual_lng) ??
    pair(row.cust_lat, row.cust_lng);

  return {
    order_number: row.order_number,
    latitude: point ? point.lat : null,
    longitude: point ? point.lng : null,
    is_business: isBusiness,
    location_label:
      (isBusiness ? row.biz_name || row.biz_address : row.cust_address) || 'this address',
    address_text: (isBusiness ? row.biz_address : row.cust_address) || null,
    /*
     * WHOEVER THE ORDER NAMES AT THE DOOR COMES FIRST.
     *
     * An address typed at checkout may carry its own contact, and it is
     * there precisely because the person meeting the rider is NOT the
     * account holder — a relative's flat, an office, a parent's house. A
     * fallback that preferred the account would ring the one person who is
     * not there.
     *
     * Nothing else changes. With no typed contact this is exactly the
     * expression it has always been: `placed_by_mobile` still wins for a
     * business order (whichever contact signed in is who the rider should
     * call), and a customer order still falls through to the account.
     */
    contact_name: row.manual_contact_name || (isBusiness ? row.biz_name : row.cust_name) || null,
    contact_mobile:
      row.manual_contact_mobile ||
      row.placed_by_mobile ||
      (isBusiness ? row.biz_mobile : row.cust_mobile) ||
      null,
  };
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * The processing facility, from configuration.
 *
 * Snapshotted onto every delivery job at creation, like the customer address
 * is, so moving the facility does not rewrite journeys already made.
 */
function facilityPoint() {
  return {
    latitude: Number.isFinite(config.FACILITY_LATITUDE) ? config.FACILITY_LATITUDE : null,
    longitude: Number.isFinite(config.FACILITY_LONGITUDE) ? config.FACILITY_LONGITUDE : null,
    address: config.FACILITY_ADDRESS || config.FACILITY_NAME,
  };
}

/**
 * THE POINT A JOB IS MATCHED ON — which is not always its destination.
 *
 * A PICKUP is matched on the customer's door: the rider starts from wherever
 * they are and that door is the only place involved.
 *
 * A DELIVERY is matched on the FACILITY. The rider has to load the finished
 * laundry before they can deliver it, so the facility is their first stop.
 * Matching on the customer instead would offer the job to whoever happens to
 * live near a door they cannot usefully visit until they have driven across
 * the district to collect — which is how an order ends up with the rider
 * furthest from the work.
 */
function matchPointFor(job: {
  job_type: JobType;
  latitude: number | null;
  longitude: number | null;
  origin_latitude: number | null;
  origin_longitude: number | null;
}): { latitude: number | null; longitude: number | null } {
  if (job.job_type === 'DELIVERY' && job.origin_latitude !== null) {
    return { latitude: job.origin_latitude, longitude: job.origin_longitude };
  }
  return { latitude: job.latitude, longitude: job.longitude };
}

/**
 * WHY A JOB CANNOT BE MATCHED, in words the person who can fix it can act on.
 *
 * "has no coordinates" says what the code found; it does not say whose
 * address, or where to go and put that right. Dispatch failures are resolved
 * by a human opening a record and setting a pickup point, so the message
 * names the establishment or address and the screen that edits it.
 */
function missingCoordinatesMessage(point: {
  is_business: boolean;
  location_label: string;
}): string {
  return point.is_business
    ? `The pickup address for "${point.location_label}" has no map coordinates. ` +
        'Set the pickup location on that business profile before a rider can be matched.'
    : `The address "${point.location_label}" has no map coordinates. ` +
        'Ask the customer to re-select it on the map, or set the coordinates on the saved address.';
}

/** Four digits the other party reads out to close the handover. */
function generateHandoverCode(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

/**
 * The SQL distance expression, in metres.
 *
 * The equirectangular approximation, not the full haversine: over the few
 * kilometres a rider could plausibly cover it agrees with haversine to well
 * under a metre, and it is a good deal cheaper to evaluate per row. 111320 is
 * metres per degree of latitude; longitude degrees are shortened by the
 * cosine of the latitude.
 */
const DISTANCE_SQL = `
  ROUND(
    SQRT(
      POW((rp.last_latitude - ?) * 111320, 2) +
      POW((rp.last_longitude - ?) * 111320 * COS(RADIANS(?)), 2)
    )
  )`;

/**
 * Online riders near a point, nearest first.
 *
 * The bounding-box predicate is not decoration: it lets MySQL use the
 * location index to discard most riders before any arithmetic runs, which is
 * the difference between an index range scan and computing a distance for
 * every rider on the books.
 */
async function findNearbyRiders(
  latitude: number,
  longitude: number,
  radiusM: number,
  limit: number,
  excludeRiderIds: string[] = []
): Promise<Array<{ user_id: string; name: string | null; distance_m: number }>> {
  const latPad = radiusM / 111320;
  const lngPad = radiusM / (111320 * Math.max(Math.cos((latitude * Math.PI) / 180), 0.01));

  const exclusion = excludeRiderIds.length
    ? ` AND rp.user_id NOT IN (${excludeRiderIds.map(() => '?').join(',')})`
    : '';

  /*
   * Bound in statement order, which is what mysql2 expects:
   *   3  the distance expression (lat, lng, lat)
   *   4  the bounding box
   *   1  the stale-fix cutoff
   *   n  the excluded rider ids
   *   1  the radius, compared against the distance ALIAS in HAVING
   *
   * HAVING re-uses the alias rather than repeating the expression, so the
   * three distance parameters appear exactly once.
   */
  const params: any[] = [
    latitude,
    longitude,
    latitude,
    latitude - latPad,
    latitude + latPad,
    longitude - lngPad,
    longitude + lngPad,
    STALE_FIX_MINUTES,
    ...excludeRiderIds,
    radiusM,
  ];

  /*
   * CAPACITY IS COUNTED FROM THE JOBS THEMSELVES, not from the stored
   * `rider_profiles.active_job_count`.
   *
   * That counter is incremented on accept and decremented on drop-off or
   * release, so any path that finishes a job another way leaks one — and a
   * leak is permanent. It is not hypothetical: a rider on this deployment
   * carried a count of 2 with ZERO jobs actually active, which had quietly
   * cut them from three concurrent jobs to one and would eventually have cut
   * them to none.
   *
   * Counting the live rows cannot drift, is self-correcting for every rider
   * already affected, and is what lets a rider hold several jobs at once up
   * to `max_active_jobs`. The counter itself is left alone — profile screens
   * still read it — it simply no longer decides who is offered work.
   */
  const result = await query<any>(
    `SELECT rp.user_id, u.name, ${DISTANCE_SQL} AS distance_m
       FROM rider_profiles rp
       JOIN users u ON u.id = rp.user_id
      WHERE rp.is_online = TRUE
        AND u.is_active = TRUE
        AND (SELECT COUNT(*) FROM rider_jobs busy
              WHERE busy.rider_id = rp.user_id
                AND busy.status IN ('ASSIGNED','EN_ROUTE','ARRIVED','COLLECTED')
            ) < rp.max_active_jobs
        AND rp.last_latitude IS NOT NULL
        AND rp.last_longitude IS NOT NULL
        AND rp.last_latitude BETWEEN ? AND ?
        AND rp.last_longitude BETWEEN ? AND ?
        AND rp.last_location_at >= DATE_SUB(NOW(), INTERVAL ? MINUTE)
        ${exclusion}
     HAVING distance_m <= ?
      ORDER BY distance_m ASC
      LIMIT ${Math.max(1, Math.min(Number(limit) || MAX_CANDIDATES, 20))}`,
    params
  );

  return result.rows.map((r) => ({
    user_id: String(r.user_id),
    name: r.name || null,
    distance_m: Number(r.distance_m || 0),
  }));
}

/**
 * STEP 1 — the advisory, fired when an order is placed.
 *
 * Tells nearby riders that work is coming without creating anything they can
 * act on. Nothing here can fail the order: it is called after the order's own
 * transaction has committed, and every error is swallowed.
 */
async function notifyNearbyRidersOfNewOrder(orderId: string): Promise<number> {
  try {
    const point = await resolvePickupPoint(orderId);
    if (point.latitude === null || point.longitude === null) {
      logger.info(
        `[Dispatch] Order ${point.order_number} has no coordinates; skipping rider advisory`
      );
      return 0;
    }

    const riders = await findNearbyRiders(
      point.latitude,
      point.longitude,
      OFFER_RADIUS_M,
      MAX_CANDIDATES
    );

    for (const rider of riders) {
      await createNotification(
        rider.user_id,
        orderId,
        'RIDER_NEARBY_ORDER',
        'New order nearby',
        `An order was just placed about ${formatDistance(rider.distance_m)} away. ` +
          `You will be offered the pickup once it is confirmed.`,
        { orderId, distanceM: rider.distance_m, advisory: true }
      );
      socketService.emitRiderAdvisory(rider.user_id, {
        orderId,
        orderNumber: point.order_number,
        distanceM: rider.distance_m,
      });
    }

    logger.info(
      `[Dispatch] Advisory for order ${point.order_number} sent to ${riders.length} rider(s)`
    );
    return riders.length;
  } catch (error) {
    logger.error(
      `[Dispatch] Advisory failed for order ${orderId}: ` +
        `${error instanceof Error ? error.message : String(error)}`
    );
    return 0;
  }
}

/**
 * STEP 2 — the sorter confirmed the order, so the pickup becomes real.
 *
 * Creating the job and dispatching it are separate calls so a job can exist
 * unassigned (nobody online) and be fanned out again later without being
 * created twice. The UNIQUE(order_id, job_type) key means a repeated
 * acceptance cannot produce a second pickup.
 */
async function createJobForOrder(
  orderId: string,
  jobType: JobType,
  /*
   * Which delivery of this order the job is for. 1 is the order's normal
   * (first) job and is what every existing caller gets. A higher round is the
   * Sorter's "send remaining items" after a partial dispatch: a separate
   * DELIVERY job for the pieces that were held back (migration 083). The
   * same round asked twice still returns the existing job.
   */
  dispatchRound = 1
): Promise<RiderJob | null> {
  const point = await resolvePickupPoint(orderId);

  const existing = await query<any>(
    dispatchRound > 1
      ? `SELECT id FROM rider_jobs WHERE order_id = ? AND job_type = ? AND dispatch_round = ?`
      : `SELECT id FROM rider_jobs WHERE order_id = ? AND job_type = ? ORDER BY id ASC LIMIT 1`,
    dispatchRound > 1 ? [orderId, jobType, dispatchRound] : [orderId, jobType]
  );
  if (existing.rows.length > 0) {
    logger.info(`[Dispatch] ${jobType} job already exists for order ${point.order_number}`);
    return getJobById(String(existing.rows[0].id));
  }

  // A delivery starts at the facility; a pickup starts wherever the rider is.
  const origin = jobType === 'DELIVERY' ? facilityPoint() : null;

  /*
   * CHECKED BEFORE THE JOB IS WRITTEN, and the job is still written.
   *
   * The work is real — the order was accepted and somebody has to collect it
   * — so refusing to create the row would lose it. What a missing point costs
   * is the automatic MATCH, and that is what is reported here, once, at the
   * moment it becomes true. `dispatchJob` re-reads the address later, so the
   * job starts working the moment the coordinates are filled in.
   */
  if (point.latitude === null || point.longitude === null) {
    const detail = missingCoordinatesMessage(point);
    if (jobType === 'DELIVERY' && origin?.latitude !== null) {
      // A delivery is matched on the facility, so it can still be offered —
      // but the rider is being sent to an address with no point on the map.
      logger.warn(
        `[Dispatch] ${jobType} for order ${point.order_number}: destination has no coordinates. ${detail}`
      );
    } else {
      logger.warn(
        `[Dispatch] ${jobType} for order ${point.order_number} cannot be matched to a rider. ${detail}`
      );
    }
  }

  // Held in a variable rather than generated inline, so it can be logged
  // below without reading the row back.
  const handoverCode = generateHandoverCode();

  // The round column is only named for a later round, so the first job of
  // every order is written exactly as before.
  const inserted = await query(
    `INSERT INTO rider_jobs
       (order_id, job_type, ${dispatchRound > 1 ? 'dispatch_round, ' : ''}status, latitude, longitude,
        origin_latitude, origin_longitude, origin_address,
        address_text, contact_name, contact_mobile, handover_code)
     VALUES (?, ?, ${dispatchRound > 1 ? '?, ' : ''}'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      orderId,
      jobType,
      ...(dispatchRound > 1 ? [dispatchRound] : []),
      point.latitude,
      point.longitude,
      origin ? origin.latitude : null,
      origin ? origin.longitude : null,
      origin ? origin.address : null,
      point.address_text,
      point.contact_name,
      point.contact_mobile,
      handoverCode,
    ]
  );

  if (!inserted.insertId) return null;

  // Point the customer's schedule row at the job that will fulfil it.
  const scheduleTable = jobType === 'PICKUP' ? 'pickups' : 'deliveries';
  await query(`UPDATE ${scheduleTable} SET rider_job_id = ? WHERE order_id = ?`, [
    inserted.insertId,
    orderId,
  ]);

  logger.info(
    `[Dispatch] ${jobType} job ${inserted.insertId} created for order ${point.order_number}`
  );

  /*
   * THE HANDOVER CODE, AS SOON AS IT EXISTS — development only.
   *
   * The same bargain `sms.service` strikes for the login OTP: outside
   * production the code is written to the console so it can be read while
   * testing, because the channels that carry it to a real recipient (the
   * customer's notification, the hotel's Pickup Approvals message, push) are
   * not all wired up on a developer's machine.
   *
   * GATED ON NODE_ENV, and deliberately unlike the ARRIVED log further down.
   * That one fires at the moment of handover, when the rider is at the door
   * and the code is about to be spoken aloud anyway. THIS one fires at
   * creation, hours earlier, when the code is still the only thing standing
   * between a job and someone closing it without turning up — so it must
   * never reach a production log.
   */
  if (config.NODE_ENV !== 'production') {
    logger.info(
      `[Dispatch DEV] Handover code for ${jobType} job ${inserted.insertId} ` +
        `(order ${point.order_number}): ${handoverCode}`
    );
  }
  return getJobById(String(inserted.insertId));
}

/**
 * STEP 3 — offer the job to the nearest riders.
 *
 * Returns how many riders were reached. Zero means nobody was in range and
 * the job is left UNASSIGNED for a human to place.
 */
async function dispatchJob(
  jobId: string
): Promise<{ offered: number; job: RiderJob | null; reason?: string }> {
  let job = await getJobById(jobId);
  if (!job) throw new AppError('Job not found', 404);

  if (job.status !== 'PENDING' && job.status !== 'OFFERED' && job.status !== 'UNASSIGNED') {
    logger.info(`[Dispatch] Job ${jobId} is ${job.status}; not dispatching`);
    return { offered: 0, job };
  }

  /*
   * A REQUEST WHOSE TIME SLOT HAS PASSED IS NOT OFFERED. Riders no longer see
   * it, so nobody is alerted to it either. It is left UNASSIGNED; a Manager
   * rescheduling the pickup re-offers it (see `reofferAfterReschedule`).
   */
  if (!(await slotStillCurrent(jobId))) {
    if (job.status !== 'UNASSIGNED') {
      await query(`UPDATE rider_jobs SET status = 'UNASSIGNED' WHERE id = ?`, [jobId]);
      logger.info(`[Dispatch] Job ${jobId} (order ${job.order_number}): time slot has passed; not offered`);
    }
    return { offered: 0, job: await getJobById(jobId), reason: 'The time slot has passed.' };
  }

  // A delivery is matched on the facility, a pickup on the customer's door.
  let match = matchPointFor(job);

  /*
   * THE POINT IS RE-READ WHEN THE JOB HASN'T GOT ONE.
   *
   * A job snapshots its coordinates at creation, which is right — a business
   * that moves later must not silently rewrite journeys already made. But a
   * job created BEFORE anyone set the pickup point snapshotted nothing, and
   * without this it would stay unmatched forever even after the coordinates
   * were filled in: the row would keep saying NULL and no amount of retrying
   * would change that.
   *
   * So a job with no point — and only such a job — re-reads its order and
   * backfills. This is what makes "add the coordinates and it starts working"
   * true, and it cannot overwrite a point that already exists.
   */
  if (match.latitude === null || match.longitude === null) {
    const fresh = await resolvePickupPoint(job.order_id);
    if (fresh.latitude !== null && fresh.longitude !== null) {
      await query(`UPDATE rider_jobs SET latitude = ?, longitude = ? WHERE id = ?`, [
        fresh.latitude,
        fresh.longitude,
        jobId,
      ]);
      logger.info(
        `[Dispatch] Job ${jobId} (order ${job.order_number}): coordinates now available; ` +
          'backfilled from the order address and continuing'
      );
      job = (await getJobById(jobId)) as RiderJob;
      match = matchPointFor(job);
    }
  }

  if (match.latitude === null || match.longitude === null) {
    /*
     * NOT A RETRYABLE FAILURE. Nobody is offered the job, `dispatch_attempts`
     * is deliberately NOT spent — the attempts exist for "no rider was in
     * range", and burning them here would exhaust the budget before the
     * address is ever fixed. `redispatchStaleJobs` skips this job until its
     * address has a point, so this message is logged once per real change
     * rather than on every sweep.
     */
    const point = await resolvePickupPoint(job.order_id);
    const reason = missingCoordinatesMessage(point);
    logger.warn(
      `[Dispatch] Job ${jobId} (order ${job.order_number}) left unassigned: ${reason}`
    );
    await query(`UPDATE rider_jobs SET status = 'UNASSIGNED' WHERE id = ?`, [jobId]);
    return { offered: 0, job, reason };
  }

  /*
   * ONLY A REFUSAL BARS A RIDER, not a missed notification.
   *
   * DECLINED is a decision: the rider looked at the job and said no, and
   * asking again would be pestering them with work they have rejected.
   *
   * EXPIRED is not a decision. The offer lapsed after
   * RIDER_OFFER_TTL_SECONDS because nobody answered in time — the phone was
   * in a pocket, the app was closed, the rider was mid-handover. Treating
   * that as a permanent refusal is what left every unplaced job on this
   * deployment with "No rider available": the only eligible rider had an
   * expired offer on each of them and could never be asked again.
   *
   * The insert below already re-arms an existing row with
   * ON DUPLICATE KEY UPDATE, and its comment says a rider whose offer
   * expired can be asked again on a later round. This is the line that
   * stopped that from ever happening.
   */
  const declined = await query<any>(
    `SELECT rider_id FROM rider_job_offers
      WHERE job_id = ? AND status = 'DECLINED'`,
    [jobId]
  );
  const skip = declined.rows.map((r) => String(r.rider_id));

  const riders = await findNearbyRiders(
    match.latitude,
    match.longitude,
    OFFER_RADIUS_M,
    MAX_CANDIDATES,
    skip
  );

  if (riders.length === 0) {
    /*
     * NO ROUND WAS SPENT, SO NO ATTEMPT IS COUNTED.
     *
     * `MAX_DISPATCH_ATTEMPTS` limits how many times a job is FANNED OUT to
     * riders — so riders who keep letting it lapse are not pestered forever.
     * A pass that found nobody offered it to anyone.
     *
     * Counting these was fatal: `redispatchStaleJobs` runs on every rider's
     * offer poll (every ~10 s), so a job placed while every rider was busy or
     * offline burned all three attempts in under a minute, dropped out of the
     * sweep for good, and was never offered again — even to a rider who came
     * free moments later. Left uncounted, the sweep keeps looking until
     * someone is in range, and the ceiling still applies to real offer rounds.
     */
    await query(`UPDATE rider_jobs SET status = 'UNASSIGNED' WHERE id = ?`, [jobId]);

    // Once per job becoming unassigned, not on every sweep that re-checks it.
    if (job.status !== 'UNASSIGNED') {
      logger.warn(`[Dispatch] No rider available for job ${jobId} (order ${job.order_number})`);
    }
    return { offered: 0, job: await getJobById(jobId) };
  }

  /*
   * THE EXPIRY IS COMPUTED BY THE DATABASE, not by this process.
   *
   * It used to be `new Date(Date.now() + TTL)` handed to mysql2, which
   * serialises a JS Date using the NODE PROCESS's timezone. The database
   * runs in UTC and this machine in IST, so a 90-second offer was stored
   * with an expiry 5.5 hours out (90 + 19800 seconds, measured) and no
   * offer ever lapsed: stale cards sat on riders' phones for hours and
   * `expireStaleOffers` had nothing to sweep.
   *
   * DATE_ADD(NOW(), ...) keeps both timestamps on the same clock, so the
   * TTL is correct whatever timezone the server happens to run in.
   */
  for (const rider of riders) {
    /*
     * ON DUPLICATE KEY re-arms an existing row rather than inserting a
     * second. A rider whose earlier offer expired can be asked again on a
     * later round, and the unique key keeps that to one row per rider per job.
     */
    await query(
      `INSERT INTO rider_job_offers (job_id, rider_id, status, distance_m, offered_at, expires_at)
       VALUES (?, ?, 'OFFERED', ?, NOW(), DATE_ADD(NOW(), INTERVAL ? SECOND))
       ON DUPLICATE KEY UPDATE
         status = 'OFFERED', distance_m = VALUES(distance_m),
         offered_at = NOW(), expires_at = VALUES(expires_at), responded_at = NULL`,
      [jobId, rider.user_id, rider.distance_m, OFFER_TTL_SECONDS]
    );

    await createNotification(
      rider.user_id,
      job.order_id,
      'RIDER_JOB_OFFER',
      job.job_type === 'PICKUP' ? 'New pickup nearby' : 'New delivery nearby',
      `${
        job.job_type === 'DELIVERY'
          ? `Collect from ${job.origin_address || 'the facility'}`
          : job.address_text || 'Address on the job'
      } — ${formatDistance(rider.distance_m)} away.`,
      {
        jobId,
        orderId: job.order_id,
        distanceM: rider.distance_m,
        jobType: job.job_type,
      }
    );

    socketService.emitJobOffer(rider.user_id, {
      jobId,
      orderId: job.order_id,
      orderNumber: job.order_number,
      jobType: job.job_type,
      addressText: job.address_text,
      originAddress: job.origin_address,
      weightKg: job.weight_kg,
      distanceM: rider.distance_m,
      // A real instant for the client's countdown. Unlike the stored column
      // this never round-trips through MySQL, so no timezone is involved.
      expiresInSeconds: OFFER_TTL_SECONDS,
    });
  }

  await query(
    `UPDATE rider_jobs
        SET status = 'OFFERED', dispatched_at = NOW(), dispatch_attempts = dispatch_attempts + 1
      WHERE id = ?`,
    [jobId]
  );

  logger.info(
    `[Dispatch] Job ${jobId} (order ${job.order_number}) offered to ${riders.length} rider(s)`
  );
  return { offered: riders.length, job: await getJobById(jobId) };
}

/**
 * A rider takes the job. FIRST ONE WINS.
 *
 * The claim is a single conditional UPDATE inside a transaction: the row is
 * locked, and `status = 'OFFERED' AND rider_id IS NULL` is what makes it
 * atomic. Two riders tapping Accept in the same instant both run this; one
 * update matches a row and one matches nothing, and the one that matched
 * nothing is told the job is gone. Checking first and then writing would let
 * both pass the check.
 */
async function acceptJob(jobId: string, riderId: string): Promise<RiderJob> {
  const connection = await getClient();
  try {
    await connection.beginTransaction();

    /*
     * OPEN TO EVERY ELIGIBLE RIDER. A personal offer row is no longer needed
     * to accept: any rider who can see the request (it is unaccepted and its
     * time slot is current) may take it. The 90-second offer timer only
     * paces the alerts now; it no longer takes the request away.
     */

    /*
     * ALREADY YOURS: a repeated tap, or a second accept fired while the first
     * was in flight, returns the job instead of reporting that "another
     * rider" took it. Nothing is written a second time, so the job is never
     * assigned twice. A rider holding several jobs at once keeps each one as
     * its own row, order and status.
     */
    const [ownRows]: any = await connection.execute(
      `SELECT rider_id, status FROM rider_jobs WHERE id = ? FOR UPDATE`,
      [jobId]
    );
    const own = ownRows[0];
    if (!own) throw new AppError('This request no longer exists.', 404);
    if (
      own &&
      own.rider_id !== null &&
      String(own.rider_id) === String(riderId) &&
      ['ASSIGNED', 'EN_ROUTE', 'ARRIVED', 'COLLECTED'].includes(String(own.status))
    ) {
      await connection.rollback();
      return (await getJobById(jobId)) as RiderJob;
    }

    if (own.rider_id !== null || !['PENDING', 'OFFERED', 'UNASSIGNED'].includes(String(own.status))) {
      throw new AppError(
        String(own.status) === 'CANCELLED'
          ? 'This request was cancelled.'
          : 'Another rider has already taken this job.',
        409
      );
    }
    if (!(await slotStillCurrent(jobId, connection))) {
      throw new AppError('The time slot for this request has passed.', 410);
    }

    /*
     * FIRST ONE WINS: the conditional UPDATE matches only while nobody holds
     * the job, so two riders accepting together cannot both get it.
     */
    const [claimed]: any = await connection.execute(
      `UPDATE rider_jobs
          SET status = 'ASSIGNED', rider_id = ?, assigned_at = NOW()
        WHERE id = ? AND status IN ('PENDING','OFFERED','UNASSIGNED') AND rider_id IS NULL`,
      [riderId, jobId]
    );

    if (claimed.affectedRows === 0) {
      throw new AppError('Another rider has already taken this job.', 409);
    }

    // The accepting rider's row, written whether or not they had an offer.
    await connection.execute(
      `INSERT INTO rider_job_offers (job_id, rider_id, status, offered_at, expires_at, responded_at)
       VALUES (?, ?, 'ACCEPTED', NOW(), NOW(), NOW())
       ON DUPLICATE KEY UPDATE status = 'ACCEPTED', responded_at = NOW()`,
      [jobId, riderId]
    );

    // Everyone else's card is now stale.
    await connection.execute(
      `UPDATE rider_job_offers SET status = 'SUPERSEDED', responded_at = NOW()
        WHERE job_id = ? AND rider_id <> ? AND status = 'OFFERED'`,
      [jobId, riderId]
    );

    await connection.execute(
      `UPDATE rider_profiles SET active_job_count = active_job_count + 1 WHERE user_id = ?`,
      [riderId]
    );

    // The order moves to the matching assigned status.
    const [jobRows]: any = await connection.execute(
      `SELECT order_id, job_type FROM rider_jobs WHERE id = ?`,
      [jobId]
    );
    const orderId = String(jobRows[0].order_id);
    /*
     * A PART DELIVERY LEAVES THE ORDER PARTIALLY COMPLETED. While some of a
     * partly-dispatched order is still at the facility, the rider taking the
     * delivery of the part that went must not mark the whole order assigned
     * (which would also take it off the Sorter's list before the remaining
     * items can be sent).
     */
    const stillHere =
      jobRows[0].job_type === 'DELIVERY' ? await undispatchedPieces(orderId, connection) : 0;
    const orderStatus =
      jobRows[0].job_type === 'PICKUP'
        ? 'PICKUP_ASSIGNED'
        : stillHere > 0
          ? 'PARTIALLY_COMPLETED'
          : 'DELIVERY_ASSIGNED';

    await connection.execute(`UPDATE orders SET status = ? WHERE id = ?`, [orderStatus, orderId]);
    await connection.execute(
      `INSERT INTO order_status_history (order_id, status, changed_by, notes)
       VALUES (?, ?, ?, ?)`,
      [
        orderId,
        orderStatus,
        riderId,
        stillHere > 0
          ? `Rider accepted the job (part delivery; ${stillHere} piece(s) not yet dispatched)`
          : 'Rider accepted the job',
      ]
    );

    await connection.commit();

    socketService.emitJobTaken(jobId, { takenBy: riderId });
    socketService.emitOrderStatusUpdate(orderId, { orderId, status: orderStatus });
    socketService.emitJobUpdate(orderId, { jobId, status: 'ASSIGNED' });

    logger.info(`[Dispatch] Job ${jobId} accepted by rider ${riderId}`);

    /*
     * ============================================================
     * THE CUSTOMER OR HOTEL IS TOLD A RIDER IS COMING
     * ============================================================
     *
     * HERE, AND NOT WHERE THE OFFER IS SENT. `dispatchJob` fans the job out
     * to every nearby rider; none of them has agreed to anything at that
     * point, and telling a hotel "a rider has accepted" because five phones
     * lit up would be a claim about something that has not happened. This
     * runs after the conditional claim above has actually matched a row,
     * which is the moment one specific rider took it.
     *
     * AFTER THE COMMIT, AND UNABLE TO FAIL IT. The rider has the job; a
     * notification problem must not be reported to them as a failed accept,
     * and `notifyOrderPartyOnce` never throws.
     *
     * PICKUP AND DISPATCH STAY SEPARATE, down to the notification type and
     * the wording. A pickup is someone coming to collect from you; a
     * dispatch is someone bringing your laundry back. They are two
     * workflows, and an app deciding what to show must not have to unpick
     * which from a shared type.
     *
     * DEDUPLICATED BY JOB. The claim above can only succeed once per job —
     * every later attempt throws "Another rider has already taken this job"
     * before reaching here — so the key is a second line of defence against
     * a retry or a second process, not the primary guard.
     */
    const isPickupJob = jobRows[0].job_type === 'PICKUP';
    const acceptType = isPickupJob
      ? NOTIFICATION_TYPES.RIDER_ACCEPTED_PICKUP
      : NOTIFICATION_TYPES.RIDER_ACCEPTED_DELIVERY;

    await notifyOrderPartyOnce(orderId, `${acceptType}:job=${jobId}`, {
      type: acceptType,
      title: 'Rider Assigned',
      body: isPickupJob
        ? 'Your pickup request has been accepted by a rider.'
        : 'Your delivery has been accepted by a rider and is on its way.',
      data: {
        jobId: String(jobId),
        jobType: isPickupJob ? 'PICKUP' : 'DELIVERY',
        riderStatus: 'ASSIGNED',
        orderStatus,
      },
    });

    const job = await getJobById(jobId);
    if (!job) throw new AppError('Job not found after accept', 500);
    return job;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/** The rider passes. The job is re-offered to whoever is next nearest. */
async function declineJob(jobId: string, riderId: string): Promise<void> {
  /*
   * A rider can pass on any open request they can see, offer row or not;
   * passing hides it from that rider only.
   */
  const open = await query<any>(
    `SELECT rj.id FROM rider_jobs rj WHERE rj.id = ? AND ${OPEN_JOB_SQL}`,
    [jobId]
  );
  if (open.rows.length === 0) {
    throw new AppError('No open offer for this job.', 404);
  }
  await query(
    `INSERT INTO rider_job_offers (job_id, rider_id, status, offered_at, expires_at, responded_at)
     VALUES (?, ?, 'DECLINED', NOW(), NOW(), NOW())
     ON DUPLICATE KEY UPDATE status = 'DECLINED', responded_at = NOW()`,
    [jobId, riderId]
  );

  logger.info(`[Dispatch] Rider ${riderId} declined job ${jobId}`);

  // Nobody left holding it? Widen the net, up to the retry ceiling.
  const remaining = await query<any>(
    `SELECT COUNT(*) AS n FROM rider_job_offers WHERE job_id = ? AND status = 'OFFERED'`,
    [jobId]
  );
  if (Number(remaining.rows[0]?.n || 0) === 0) {
    const job = await getJobById(jobId);
    const attempts = await query<any>(
      `SELECT dispatch_attempts FROM rider_jobs WHERE id = ?`,
      [jobId]
    );
    if (job && Number(attempts.rows[0]?.dispatch_attempts || 0) < MAX_DISPATCH_ATTEMPTS) {
      await dispatchJob(jobId);
    } else {
      await query(`UPDATE rider_jobs SET status = 'UNASSIGNED' WHERE id = ?`, [jobId]);
    }
  }
}

/**
 * The rider claims the job but defers it: "I am full right now."
 *
 * This is the third answer to an offer, and it exists because the second one
 * was wrong for a loaded rider. Accept and Decline force a choice between
 * taking work you cannot physically carry and giving up work you want — so a
 * rider with a full bike had to decline, and the order went to someone
 * further away while the nearest rider was ten minutes from unloading.
 *
 * A held job is RESERVED: it is not offered to anyone else, so the rider can
 * finish their current run and come back to it. It is reclaimed automatically
 * after HOLD_MAX_MINUTES so the order cannot be lost behind a bike that never
 * empties.
 */
async function holdJob(jobId: string, riderId: string): Promise<RiderJob> {
  const connection = await getClient();
  try {
    await connection.beginTransaction();

    // Open to any rider who can see the request, as in `acceptJob`.
    if (!(await slotStillCurrent(jobId, connection))) {
      throw new AppError('The time slot for this request has passed.', 410);
    }

    /*
     * The same conditional UPDATE the accept path uses, for the same reason:
     * holding also takes the job out of the pool, so it has to be atomic
     * against another rider accepting it in the same instant.
     */
    const [claimed]: any = await connection.execute(
      `UPDATE rider_jobs
          SET status = 'HELD', held_at = NOW(), held_by = ?, rider_id = ?
        WHERE id = ? AND status IN ('PENDING','OFFERED','UNASSIGNED') AND rider_id IS NULL`,
      [riderId, riderId, jobId]
    );
    if (claimed.affectedRows === 0) {
      throw new AppError('Another rider has already taken this job.', 409);
    }

    await connection.execute(
      `INSERT INTO rider_job_offers (job_id, rider_id, status, offered_at, expires_at, responded_at)
       VALUES (?, ?, 'HELD', NOW(), NOW(), NOW())
       ON DUPLICATE KEY UPDATE status = 'HELD', responded_at = NOW()`,
      [jobId, riderId]
    );
    await connection.execute(
      `UPDATE rider_job_offers SET status = 'SUPERSEDED', responded_at = NOW()
        WHERE job_id = ? AND rider_id <> ? AND status = 'OFFERED'`,
      [jobId, riderId]
    );

    await connection.commit();
    socketService.emitJobTaken(jobId, { heldBy: riderId });
    logger.info(`[Dispatch] Job ${jobId} put on hold by rider ${riderId}`);

    const job = await getJobById(jobId);
    if (!job) throw new AppError('Job not found after hold', 500);
    return job;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Takes back jobs that have been held too long and re-offers them.
 *
 * `held_by` is deliberately kept when `rider_id` is cleared: the reclaimed
 * job is dispatched again, and the rider who could not carry it should not be
 * first in the queue to be asked a second time.
 */
async function reclaimStaleHolds(): Promise<number> {
  const stale = await query<any>(
    `SELECT id FROM rider_jobs
      WHERE status = 'HELD'
        AND held_at < DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
    [HOLD_MAX_MINUTES]
  );

  for (const row of stale.rows) {
    await query(
      `UPDATE rider_jobs
          SET status = 'PENDING', rider_id = NULL, held_at = NULL
        WHERE id = ? AND status = 'HELD'`,
      [String(row.id)]
    );
    // The holder declines by default, so the next round looks elsewhere first.
    await query(
      `UPDATE rider_job_offers SET status = 'DECLINED'
        WHERE job_id = ? AND status = 'HELD'`,
      [String(row.id)]
    );
    logger.warn(`[Dispatch] Job ${row.id} held too long; reclaimed and re-offered`);
    await dispatchJob(String(row.id));
  }

  return stale.rows.length;
}

/**
 * Re-offers jobs whose offers have ALL lapsed.
 *
 * A real gap, not a testing convenience. `dispatchJob` leaves a job at
 * OFFERED, and `expireStaleOffers` marks the individual offers EXPIRED when
 * nobody answers — but nothing then put the job back in front of anyone. It
 * sat at OFFERED with no live offer against it: invisible to every rider's
 * list, and untouched by the decline path that normally triggers a re-offer.
 * An order whose riders simply did not look at their phones was silently
 * stranded.
 *
 * Bounded by MAX_DISPATCH_ATTEMPTS, so a job nobody ever takes ends up
 * UNASSIGNED for a human rather than cycling for ever.
 *
 * ============================================================
 * WHY `UNASSIGNED` IS IN THE STATUS LIST
 * ============================================================
 *
 * This swept only OFFERED jobs, and that left a DEAD END wide enough to
 * strand every order placed while no rider happened to be pinging.
 *
 * `dispatchJob` sets a job to UNASSIGNED the moment `findNearbyRiders`
 * returns nobody — which is the ordinary case, because a rider only counts as
 * available if their last position fix is under STALE_FIX_MINUTES (15) old.
 * An order placed while the rider app is closed therefore goes straight to
 * UNASSIGNED on its first and only dispatch.
 *
 * Nothing then looked at it again. `dispatchJob` itself accepts an UNASSIGNED
 * job perfectly well (see its status guard), so the job was always
 * re-dispatchable — but this sweep, the only thing that retries automatically,
 * could not see it. A rider coming on duty five minutes later never learned
 * the order existed, and no amount of refreshing helped.
 *
 * Including UNASSIGNED closes that. The attempts bound is unchanged, so a job
 * that has genuinely exhausted its retries still stops and waits for a human;
 * what changes is only that missing the one dispatch window is no longer
 * permanent.
 */
async function redispatchStaleJobs(): Promise<number> {
  /*
   * A JOB WITH NOWHERE TO MATCH ON IS NOT STRANDED, IT IS BLOCKED.
   *
   * Re-offering it achieves nothing: `dispatchJob` would find the same NULL
   * coordinates, log the same warning and set the same status, on every
   * sweep, forever — which is exactly what filled the log with
   * "has no coordinates; cannot match a rider". It never spends
   * `dispatch_attempts` either, so the usual ceiling never stops it.
   *
   * The last two clauses are what let such a job come BACK on its own: the
   * job's own snapshot is null, but if the establishment or the order's
   * address has since been given a point, it is picked up again here and
   * `dispatchJob` backfills it. Fix the address, and the job dispatches on
   * the next sweep with nothing else to do.
   */
  const stranded = await query<any>(
    `SELECT rj.id
       FROM rider_jobs rj
       JOIN orders o                  ON o.id = rj.order_id
       LEFT JOIN customer_addresses ca ON ca.id = o.address_id
       LEFT JOIN business_users bu     ON bu.id = o.business_user_id
       LEFT JOIN businesses b          ON b.id = bu.business_id
       ${SLOT_JOINS_SQL}
      WHERE rj.status IN ('OFFERED','UNASSIGNED')
        AND rj.dispatch_attempts < ?
        AND NOT EXISTS (
              SELECT 1 FROM rider_job_offers o2
               WHERE o2.job_id = rj.id AND o2.status = 'OFFERED' AND o2.expires_at > NOW()
            )
        AND (
              -- A delivery is matched on the facility it loads from.
              (rj.job_type = 'DELIVERY'
                 AND rj.origin_latitude IS NOT NULL AND rj.origin_longitude IS NOT NULL)
              -- Or the job already carries its own point.
              OR (rj.latitude IS NOT NULL AND rj.longitude IS NOT NULL)
              -- Or the address behind it has one now, so a backfill will work.
              OR (b.latitude IS NOT NULL AND b.longitude IS NOT NULL)
              OR (ca.latitude IS NOT NULL AND ca.longitude IS NOT NULL)
              -- Or the order carries a typed address with its own fix, which
              -- is the only point an Enter Address Manually order ever has.
              OR (o.manual_latitude IS NOT NULL AND o.manual_longitude IS NOT NULL)
            )
        -- Not for a request whose time slot has passed: riders no longer see it.
        AND ${SLOT_CURRENT_SQL}`,
    [MAX_DISPATCH_ATTEMPTS, ...slotParams()]
  );

  for (const row of stranded.rows) {
    logger.info(`[Dispatch] Job ${row.id} had no live offers left; re-offering`);
    await dispatchJob(String(row.id));
  }

  return stranded.rows.length;
}

/**
 * Lapse offers nobody answered.
 *
 * Called opportunistically when a rider reads their offer list, rather than
 * on a timer. A background job would be tidier, but the project runs a single
 * process with no scheduler, and an offer only matters when someone looks.
 */
async function expireStaleOffers(): Promise<number> {
  const result = await query(
    `UPDATE rider_job_offers SET status = 'EXPIRED'
      WHERE status = 'OFFERED' AND expires_at < NOW()`
  );
  return result.rowCount || 0;
}

async function getJobById(jobId: string): Promise<RiderJob | null> {
  const result = await query<any>(
    `SELECT rj.*, o.order_number, COALESCE(o.total_weight_kg, 0) AS total_weight_kg
       FROM rider_jobs rj
       JOIN orders o ON o.id = rj.order_id
      WHERE rj.id = ?`,
    [jobId]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    id: String(row.id),
    order_id: String(row.order_id),
    order_number: row.order_number,
    job_type: row.job_type,
    status: row.status,
    rider_id: row.rider_id ? String(row.rider_id) : null,
    latitude: toNum(row.latitude),
    longitude: toNum(row.longitude),
    address_text: row.address_text,
    contact_name: row.contact_name,
    contact_mobile: row.contact_mobile,
    handover_code: row.handover_code,
    origin_latitude: toNum(row.origin_latitude),
    origin_longitude: toNum(row.origin_longitude),
    origin_address: row.origin_address,
    weight_kg: Number(row.total_weight_kg || 0),
    created_at: row.created_at,
  };
}

/**
 * A Manager moved an unaccepted pickup to a new time: alert the riders again.
 *
 * Riders already SEE it again on their next refresh — the list reads the slot
 * live — this only re-sends the alert, with a fresh attempt budget. Never
 * throws; a failure here must not undo the reschedule.
 */
async function reofferAfterReschedule(orderId: string): Promise<void> {
  try {
    const open = await query<any>(
      `SELECT rj.id FROM rider_jobs rj
        WHERE rj.order_id = ? AND rj.job_type = 'PICKUP' AND ${OPEN_JOB_SQL}`,
      [orderId]
    );
    for (const row of open.rows) {
      const jobId = String(row.id);
      await query(`UPDATE rider_jobs SET dispatch_attempts = 0 WHERE id = ?`, [jobId]);
      await dispatchJob(jobId);
    }
  } catch (error) {
    logger.error(
      `[Dispatch] re-offer after reschedule failed for order ${orderId}: ` +
        `${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function formatDistance(metres: number): string {
  if (metres < 1000) return `${metres} m`;
  return `${(metres / 1000).toFixed(1)} km`;
}

export {
  notifyNearbyRidersOfNewOrder,
  createJobForOrder,
  dispatchJob,
  acceptJob,
  declineJob,
  holdJob,
  reclaimStaleHolds,
  redispatchStaleJobs,
  expireStaleOffers,
  findNearbyRiders,
  getJobById,
  formatDistance,
  reofferAfterReschedule,
  slotStillCurrent,
  OPEN_JOB_SQL,
  SLOT_JOINS_SQL,
  SLOT_END_SQL,
  SLOT_CURRENT_SQL,
  BUSINESS_NOW_SQL,
  slotParams,
  OFFER_RADIUS_M,
  OFFER_TTL_SECONDS,
  HOLD_MAX_MINUTES,
};
