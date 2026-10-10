import { query, getClient } from '../config/database';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import socketService from './socket.service';
import { notifyOrderPartyOnce, NOTIFICATION_TYPES } from './orderNotification.service';
import { pickupAddressOf, OrderPickupAddress } from './manualAddress.service';
import {
  notifyNearbyRidersOfNewOrder,
  createJobForOrder,
  dispatchJob,
  reofferAfterReschedule,
} from './dispatch.service';
import {
  PickupTime,
  pickupWindowFor,
  resolvePickupAssignment,
} from './pickupSlot.service';

/**
 * MANAGER APPROVAL — the gate every booking now passes through.
 *
 * ============================================================
 * WHAT THIS CHANGES, AND WHAT IT DOES NOT
 * ============================================================
 *
 * A Customer or Business booking is created at PENDING_APPROVAL (migration
 * 053) instead of ORDER_PLACED. This is the only thing that moves it on.
 *
 * THERE IS NO SECOND ORDER, AND NO REQUEST TABLE. A "request" here IS the
 * order row, read at one status. Approving it is an UPDATE of that row's
 * status, so the id, the number, the items, the pickup and the delivery are
 * the same records throughout -- Customer, Business, Manager, Sorter, Rider
 * and the tracker are all looking at one `orders` row.
 *
 * ============================================================
 * WHY THE SORTER AND RIDER NEEDED NO CHANGES
 * ============================================================
 *
 * Both were already gated on the order's status:
 *
 *   SORTER  `sorter.service`'s queue is `status IN (ORDER_PLACED, ...)`.
 *           PENDING_APPROVAL is not in that list, so a pending booking is
 *           invisible to it and an accepted one appears -- with the query
 *           untouched.
 *
 *   RIDER   a PICKUP job is created and dispatched here, through the same
 *           `createJobForOrder` + `dispatchJob` pair `sorter.service` already
 *           calls. See "WHY THE RIDER NEEDED MORE THAN AN ADVISORY" below.
 *
 * ============================================================
 * WHY THE RIDER NEEDED MORE THAN AN ADVISORY
 * ============================================================
 *
 * The first cut of this moved `notifyNearbyRidersOfNewOrder` from order
 * creation to here. THAT WAS NOT ENOUGH, and it is why the rider half of the
 * flow did not work: that function only sends nearby riders a NOTIFICATION.
 * It writes no `rider_jobs` row, and its own message says so -- "you will be
 * offered the pickup once it is confirmed". With no job there is no offer, so
 * `GET /api/rider/offers` and `GET /api/rider/jobs` were both empty and the
 * order never reached a rider.
 *
 * The real job was created in one place only: `sorter.service`, when the
 * SORTER moved the order to `accepted`. That was right when the Sorter was
 * the one confirming an order -- but confirmation is the MANAGER's decision
 * now, and the requirement is that the rider sees the order at Order Placed.
 * So the pickup is created at the same moment the Manager accepts.
 *
 * NOTHING IS DUPLICATED BY THIS. `createJobForOrder` looks for an existing
 * (order, job type) row first and returns it rather than inserting a second,
 * so the Sorter's `accepted` step -- which still runs, unchanged -- finds this
 * job instead of making another. The DELIVERY job is still the Sorter's, at
 * `out_for_delivery`, which this does not touch.
 *
 * ============================================================
 * THE TWO TABS ARE ONE COLUMN
 * ============================================================
 *
 * An order carries EITHER `user_id` (a customer placed it) or
 * `business_user_id` (an establishment did). That column is the existing
 * source information, so the split needs nothing recorded for it: the two
 * queues are the same query with opposite predicates, and an order can no
 * more appear in both than it can have both columns set.
 */

/** Which queue a booking belongs to. Derived, never stored. */
export type RequestSource = 'CUSTOMER' | 'BUSINESS';

/** The status a booking waits at. One place, so the two queues agree. */
export const PENDING_STATUS = 'PENDING_APPROVAL';

/** What it becomes when a Manager accepts. The application's own value. */
export const APPROVED_STATUS = 'ORDER_PLACED';

export interface PendingOrderRow {
  id: string;
  order_number: string;
  source: RequestSource;
  /** The establishment's name, or the customer's. Existing data, joined. */
  customer_name: string;
  customer_contact: string | null;
  status: string;
  total: number;
  item_count: number;
  /** Σ(item weight × quantity), as the order stored it. Null when unknown. */
  total_weight_kg: number | null;
  laundry_type: string | null;
  /** The booked pickup, when there is one. */
  pickup_date: string | null;
  pickup_slot_start: string | null;
  pickup_slot_end: string | null;
  /**
   * THE PICKUP A MANAGER ASSIGNED, which is a different thing from the three
   * fields above.
   *
   * Those are what the customer or the business asked for when they booked —
   * and on a Business order they are a placeholder the app sent only because
   * the create endpoint still insists on a schedule. These two are NULL until
   * a Manager has actually named a collection, which is what lets every
   * screen show nothing rather than guess.
   */
  assigned_pickup_date: string | null;
  assigned_pickup_time: string | null;
  /**
   * WHERE THIS BOOKING IS TO BE COLLECTED FROM.
   *
   * A Manager assigning a collection time is deciding whether a rider can
   * reach that place by then, and until now this queue did not show them
   * where it was. That mattered least when every order pointed at an address
   * the customer had saved and used before; it matters most for an address
   * TYPED for this one order, which nobody has ever been to and which exists
   * nowhere but on this row.
   *
   * NULL on a business booking, which is collected from the establishment —
   * `customer_name` already names it.
   */
  pickup_address: OrderPickupAddress | null;
  special_notes: string | null;
  created_at: string;
}

/**
 * The pending bookings, for one tab.
 *
 * THE NAME COMES FROM DATA THAT ALREADY EXISTS -- the same joins and the same
 * `COALESCE(NULLIF(TRIM(establishment_name), ''), ...)` the Sorter queue and
 * the dispatch service already resolve a customer through. Nothing is stored
 * for this.
 */
export async function listPendingOrders(source: RequestSource): Promise<PendingOrderRow[]> {
  /*
   * THE SOURCE PREDICATE, and the reason the two tabs can never leak into
   * each other: a customer order has `user_id` and no `business_user_id`, and
   * a business order the reverse. Tested on the column that is SET rather
   * than the one that is null, so a row with neither -- which should not
   * exist -- appears in neither tab instead of both.
   */
  const predicate = source === 'CUSTOMER'
    ? 'o.user_id IS NOT NULL AND o.business_user_id IS NULL'
    : 'o.business_user_id IS NOT NULL';

  const result = await query<any>(
    `SELECT o.id, o.order_number, o.status, o.total, o.laundry_type,
            o.total_weight_kg, o.special_notes, o.created_at,
            COALESCE(
              NULLIF(TRIM(b.establishment_name), ''), b.name,
              NULLIF(TRIM(u.name), ''),
              NULLIF(TRIM(o.placed_by_mobile), ''),
              'Customer'
            ) AS customer_name,
            COALESCE(bu.mobile_number, u.mobile_number, o.placed_by_mobile) AS customer_contact,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
            -- The order's own typed address, and the saved one it may point
            -- at instead. Collapsed into a single field by
            -- pickupAddressOf below, so this queue and every other screen
            -- read one shape.
            o.manual_address_line, o.manual_landmark, o.manual_city,
            o.manual_state, o.manual_pincode, o.manual_contact_name,
            o.manual_contact_mobile, o.manual_latitude, o.manual_longitude,
            ca.address_label, ca.full_address, ca.city, ca.pincode, ca.area,
            ca.latitude, ca.longitude,
            pk.scheduled_date  AS pickup_date,
            pk.time_slot_start AS pickup_slot_start,
            pk.time_slot_end   AS pickup_slot_end,
            -- Formatted here so a DATE column cannot reach the app as a
            -- timestamp the device then shifts into another day.
            DATE_FORMAT(o.assigned_pickup_date, '%Y-%m-%d') AS assigned_pickup_date,
            o.assigned_pickup_time
       FROM orders o
       LEFT JOIN users u           ON u.id = o.user_id
       LEFT JOIN business_users bu ON bu.id = o.business_user_id
       LEFT JOIN businesses b      ON b.id = bu.business_id
       LEFT JOIN pickups pk        ON pk.order_id = o.id
       LEFT JOIN customer_addresses ca ON ca.id = o.address_id
      WHERE o.status = ? AND ${predicate}
      ORDER BY o.created_at ASC, o.id ASC`,
    [PENDING_STATUS]
  );

  return result.rows.map((row) => ({
    id: String(row.id),
    order_number: String(row.order_number ?? ''),
    source,
    customer_name: String(row.customer_name ?? ''),
    customer_contact: row.customer_contact ?? null,
    status: String(row.status),
    total: Number(row.total ?? 0),
    item_count: Number(row.item_count ?? 0),
    /*
     * NULL, not 0, when the order has no weight. A zero would read as "this
     * laundry weighs nothing", which is a claim; null reads as "not
     * recorded", which is the truth for any order whose items carry no
     * weight of their own.
     */
    total_weight_kg: row.total_weight_kg === null || row.total_weight_kg === undefined
      ? null
      : Number(row.total_weight_kg),
    laundry_type: row.laundry_type ?? null,
    pickup_date: row.pickup_date ?? null,
    pickup_slot_start: row.pickup_slot_start ?? null,
    pickup_slot_end: row.pickup_slot_end ?? null,
    assigned_pickup_date: row.assigned_pickup_date ?? null,
    assigned_pickup_time: row.assigned_pickup_time ?? null,
    // The typed address wins where there is one; otherwise the saved row the
    // join brought back. Null for a business booking, which has neither.
    pickup_address: pickupAddressOf(row, row.full_address ? row : null),
    special_notes: row.special_notes ?? null,
    created_at: row.created_at,
  }));
}

/**
 * The statuses at which an assigned collection can still be moved.
 *
 * An order past these has been collected — the van has been — so there is
 * nothing left to reschedule. Kept beside the list that shows them and the
 * guard in `reschedulePickup`, so what is offered and what is allowed are
 * one rule rather than two that can drift.
 */
const RESCHEDULABLE_STATUSES = ['ORDER_PLACED', 'PICKUP_SCHEDULED', 'PICKUP_ASSIGNED'];

/**
 * THE TWO FURTHER CONDITIONS A SCHEDULED PICKUP MUST STILL MEET TO BE MOVED.
 *
 *   1. NOT PICKED UP. The rider's collection writes three things in one
 *      transaction: the pickup job to COLLECTED, the order to PICKED_UP and
 *      the `pickups` row to COMPLETED with `picked_up_at`. The status list
 *      above already excludes PICKED_UP; the `pickups` row is read as well,
 *      so an order whose collection is recorded there can never be offered
 *      even if its status were moved by something else.
 *
 *   2. NOT PAST ITS TIME. The scheduled moment is `assigned_pickup_date` +
 *      `assigned_pickup_time`, both in BUSINESS time (IST), so "now" is taken
 *      in the same timezone rather than comparing an IST wall clock against
 *      the database's UTC. Equal still counts: the order stays until the
 *      pickup minute has fully passed. "Now" is truncated to the minute so
 *      this and the screen, which works in minutes, drop an order together.
 *
 * A pickup with no time recorded is treated as the end of its day rather than
 * dropped on the spot — it has a date, and nothing says it is late yet.
 *
 * One SQL fragment, used by the list AND by the reschedule guard, so what is
 * offered and what is allowed cannot drift apart. Expects `orders o` and
 * `pickups pk` in scope, and ONE bound value: the business timezone offset.
 */
/*
 * RESCHEDULABLE AT ANY TIME UNTIL COLLECTED. The time condition (2) above
 * was removed at the business's request: a Manager or Super Admin can move
 * a pickup whose scheduled time has passed — the rider did not come, the
 * hotel asked for later — for as long as it has not been picked up. Only
 * condition (1) remains, and the fragment no longer takes a bound value.
 */
const STILL_RESCHEDULABLE_SQL = `
  (pk.order_id IS NULL OR (COALESCE(pk.status, '') <> 'COMPLETED' AND pk.picked_up_at IS NULL))`;

/**
 * Accepted orders whose collection has not happened yet, soonest first.
 *
 * THE THIRD TAB, and the answer to "a Manager changes the pickup later".
 * Approving takes an order out of the pending queue, so without this there
 * would be an endpoint for rescheduling and nowhere to reach it from.
 *
 * Deliberately NOT split by source. The pending queues are split because a
 * Manager works through customer bookings and business bookings as separate
 * jobs; this list answers a different question — "what are we collecting, and
 * is any of it wrong?" — which is asked across both at once. The source is
 * still returned per row, so the tab can label each one.
 */
export async function listScheduledOrders(): Promise<PendingOrderRow[]> {
  const result = await query<any>(
    `SELECT o.id, o.order_number, o.status, o.total, o.laundry_type,
            o.total_weight_kg, o.special_notes, o.created_at,
            o.business_user_id,
            COALESCE(
              NULLIF(TRIM(b.establishment_name), ''), b.name,
              NULLIF(TRIM(u.name), ''),
              NULLIF(TRIM(o.placed_by_mobile), ''),
              'Customer'
            ) AS customer_name,
            COALESCE(bu.mobile_number, u.mobile_number, o.placed_by_mobile) AS customer_contact,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
            -- The order's own typed address, and the saved one it may point
            -- at instead. Collapsed into a single field by
            -- pickupAddressOf below, so this queue and every other screen
            -- read one shape.
            o.manual_address_line, o.manual_landmark, o.manual_city,
            o.manual_state, o.manual_pincode, o.manual_contact_name,
            o.manual_contact_mobile, o.manual_latitude, o.manual_longitude,
            ca.address_label, ca.full_address, ca.city, ca.pincode, ca.area,
            ca.latitude, ca.longitude,
            pk.scheduled_date  AS pickup_date,
            pk.time_slot_start AS pickup_slot_start,
            pk.time_slot_end   AS pickup_slot_end,
            DATE_FORMAT(o.assigned_pickup_date, '%Y-%m-%d') AS assigned_pickup_date,
            o.assigned_pickup_time
       FROM orders o
       LEFT JOIN users u           ON u.id = o.user_id
       LEFT JOIN business_users bu ON bu.id = o.business_user_id
       LEFT JOIN businesses b      ON b.id = bu.business_id
       LEFT JOIN pickups pk        ON pk.order_id = o.id
       LEFT JOIN customer_addresses ca ON ca.id = o.address_id
      WHERE o.assigned_pickup_date IS NOT NULL
        AND o.status IN (${RESCHEDULABLE_STATUSES.map(() => '?').join(',')})
        -- Not picked up yet. See STILL_RESCHEDULABLE_SQL.
        AND ${STILL_RESCHEDULABLE_SQL}
      ORDER BY o.assigned_pickup_date ASC, o.assigned_pickup_time ASC, o.id ASC
      LIMIT 100`,
    [...RESCHEDULABLE_STATUSES]
  );

  return result.rows.map((row) => ({
    id: String(row.id),
    order_number: String(row.order_number ?? ''),
    source: row.business_user_id ? 'BUSINESS' : 'CUSTOMER',
    customer_name: String(row.customer_name ?? ''),
    customer_contact: row.customer_contact ?? null,
    status: String(row.status),
    total: Number(row.total ?? 0),
    item_count: Number(row.item_count ?? 0),
    total_weight_kg: row.total_weight_kg === null || row.total_weight_kg === undefined
      ? null
      : Number(row.total_weight_kg),
    laundry_type: row.laundry_type ?? null,
    pickup_date: row.pickup_date ?? null,
    pickup_slot_start: row.pickup_slot_start ?? null,
    pickup_slot_end: row.pickup_slot_end ?? null,
    assigned_pickup_date: row.assigned_pickup_date ?? null,
    assigned_pickup_time: row.assigned_pickup_time ?? null,
    // The typed address wins where there is one; otherwise the saved row the
    // join brought back. Null for a business booking, which has neither.
    pickup_address: pickupAddressOf(row, row.full_address ? row : null),
    special_notes: row.special_notes ?? null,
    created_at: row.created_at,
  }));
}

/** How many are waiting in each tab, for the badges. */
export async function pendingOrderCounts(): Promise<{ CUSTOMER: number; BUSINESS: number }> {
  const result = await query<{ source: string; n: number }>(
    `SELECT CASE WHEN o.business_user_id IS NOT NULL THEN 'BUSINESS' ELSE 'CUSTOMER' END AS source,
            COUNT(*) AS n
       FROM orders o
      WHERE o.status = ?
      GROUP BY source`,
    [PENDING_STATUS]
  );
  const counts = { CUSTOMER: 0, BUSINESS: 0 };
  for (const row of result.rows) {
    if (row.source === 'BUSINESS') counts.BUSINESS = Number(row.n);
    else counts.CUSTOMER = Number(row.n);
  }
  return counts;
}

/**
 * THE PICKUP, WRITTEN IN TWO PLACES BECAUSE THEY ANSWER TWO QUESTIONS.
 *
 *   `orders.assigned_pickup_*`  the Manager's DECISION. NULL until one is
 *                               made, which is what every screen tests to
 *                               decide whether to show a collection at all.
 *
 *   `pickups`                   the OPERATIONAL schedule, which already
 *                               existed and which the rider and the
 *                               delivery-turnaround rule read. Every order
 *                               has a row from creation -- on the Business
 *                               side a deliberate placeholder -- so it can
 *                               never mean "not assigned yet", but it must
 *                               still agree with the decision.
 *
 * Both in the CALLER'S TRANSACTION, so the two can never disagree: an order
 * cannot come out of this with a decision recorded and the shop floor still
 * working to the placeholder, or the reverse.
 *
 * `status` is deliberately left alone on the existing `pickups` row. A
 * collection already marked COMPLETED must not be dragged back to SCHEDULED
 * by a Manager editing the time afterwards.
 */
async function writePickupAssignment(
  connection: any,
  orderId: string,
  /** Null when the acceptance was automatic; see `acceptOrder`. */
  managerId: string | null,
  date: string,
  time: PickupTime
): Promise<void> {
  await connection.execute(
    `UPDATE orders
        SET assigned_pickup_date = ?, assigned_pickup_time = ?,
            pickup_assigned_by = ?, pickup_assigned_at = NOW(),
            updated_at = NOW()
      WHERE id = ?`,
    [date, time.value, managerId, orderId]
  );

  const window = pickupWindowFor(time);
  await connection.execute(
    `INSERT INTO pickups (order_id, scheduled_date, time_slot_start, time_slot_end, status)
     VALUES (?, ?, ?, ?, 'SCHEDULED')
     ON DUPLICATE KEY UPDATE
       scheduled_date  = VALUES(scheduled_date),
       time_slot_start = VALUES(time_slot_start),
       time_slot_end   = VALUES(time_slot_end)`,
    [orderId, date, window.start, window.end]
  );
}

/** The order id as it must be, or the error the Manager should see. */
function requireOrderId(orderId: unknown): string {
  const id = String(orderId ?? '').trim();
  if (!/^\d+$/.test(id)) {
    throw new AppError('A valid order is required.', 400);
  }
  return id;
}

/**
 * A Manager accepts one booking. The order becomes ORDER_PLACED.
 *
 * THE COLLECTION IS NAMED AT THE SAME MOMENT. A Manager cannot accept without
 * choosing a pickup date and time: the two are one decision -- "yes, and we
 * will collect it then" -- and an order that is placed with nobody having
 * said when it will be collected is exactly what this step exists to prevent.
 * `resolvePickupAssignment` runs BEFORE the transaction opens, so a bad or
 * past time is refused without ever locking the row.
 *
 * ONE TRANSACTION for the status, the audit columns, the pickup and the
 * history row, so an order can never be half-accepted -- placed without a
 * record of who placed it, recorded as accepted while still pending, or
 * accepted with no collection against it.
 *
 * THE STATUS IS CHANGED WHERE IT IS STORED, so every reader picks it up with
 * no further work: the Sorter queue, the customer tracker, the Orders list,
 * the business stage list and Track My Order all read `orders.status`.
 *
 * IDEMPOTENT BY THE `WHERE` CLAUSE. The UPDATE names the pending status, so
 * two managers pressing Accept at the same moment produce one transition:
 * the second finds no row to move and is told the order is no longer pending
 * rather than writing a second history entry and a second rider advisory.
 */
export async function acceptOrder(
  orderId: string,
  /**
   * Who accepted it, or NULL when nobody did.
   *
   * Null is the automatic acceptance: a booking that waited out its grace
   * period and was taken by the sweeper rather than by a person. The column
   * has no foreign key and is nullable precisely so the record can say "no
   * manager" instead of naming one who was not involved -- and the status
   * history line below says it in words.
   */
  managerId: string | null,
  pickupInput: { pickupDate?: unknown; pickupTime?: unknown }
): Promise<{
  id: string;
  order_number: string;
  status: string;
  source: RequestSource;
  assigned_pickup_date: string;
  assigned_pickup_time: string;
  pickup_label: string;
}> {
  const id = requireOrderId(orderId);

  // Before the transaction: nothing is locked while the clock is consulted,
  // and a rejected time costs the queue nothing.
  const { date, time } = await resolvePickupAssignment(pickupInput);

  const connection = await getClient();
  let order: any;
  try {
    await connection.beginTransaction();

    // Locked for the duration, so the check and the update cannot straddle
    // another manager's acceptance.
    const [rows]: any = await connection.execute(
      `SELECT id, order_number, status, user_id, business_user_id
         FROM orders WHERE id = ? FOR UPDATE`,
      [id]
    );
    order = rows[0];
    if (!order) {
      throw new AppError('Order not found.', 404);
    }
    if (order.status !== PENDING_STATUS) {
      throw new AppError(
        order.status === APPROVED_STATUS
          ? 'This booking has already been accepted.'
          : `This booking is no longer waiting for approval — it is ${String(order.status)
              .replace(/_/g, ' ')
              .toLowerCase()}.`,
        409
      );
    }

    await connection.execute(
      `UPDATE orders
          SET status = ?, manager_approved_at = NOW(), manager_approved_by = ?,
              updated_at = NOW()
        WHERE id = ? AND status = ?`,
      [APPROVED_STATUS, managerId, id, PENDING_STATUS]
    );

    // The collection, in the same transaction as the acceptance it is part of.
    await writePickupAssignment(connection, id, managerId, date, time);

    await connection.execute(
      `INSERT INTO order_status_history (order_id, status, changed_by, notes)
       VALUES (?, ?, ?, ?)`,
      [
        id,
        APPROVED_STATUS,
        managerId,
        // The trail says WHAT was decided, not merely that a decision
        // happened — the pickup is the substance of this one. An automatic
        // acceptance says so plainly rather than reading as a manager's.
        managerId
          ? `Accepted by manager · pickup ${date} ${time.label}`
          : `Accepted automatically, not taken in time · pickup ${date} ${time.label}`,
      ]
    );

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const source: RequestSource = order.business_user_id ? 'BUSINESS' : 'CUSTOMER';

  /*
   * EVERYTHING BELOW IS AFTER THE COMMIT, and none of it can fail the
   * acceptance. The order is placed; a notification or a dispatch problem
   * must not turn that into an error the manager sees as a failure.
   */

  /*
   * ============================================================
   * THE CUSTOMER OR THE HOTEL IS TOLD WHEN WE ARE COMING
   * ============================================================
   *
   * NOW, BECAUSE NOW IT IS TRUE. `createOrder` only acknowledged the
   * booking; this is the moment it became an appointment.
   *
   * IT REACHES A HOTEL AS WELL AS A CUSTOMER, which the call it replaces did
   * not. That call wrote a `notifications` row, whose foreign key points at
   * `users` — so a business order, which has `business_user_id` and no
   * `user_id`, silently notified nobody about the one thing it most needed
   * to know. `notifyOrderPartyOnce` resolves the party first and writes the
   * table that party can actually read.
   *
   * ONE NOTIFICATION, NOT TWO. Approving and scheduling are one decision
   * here — `acceptOrder` does both in a single transaction — so they are one
   * message. Sending "Order Placed" and "Pickup Scheduled" a millisecond
   * apart would buzz a phone twice for one event.
   *
   * THE KEY CARRIES THE ASSIGNED TIME. A Manager who opens this order and
   * saves the SAME collection again produces the same key and sends nothing;
   * one who moves it to a different time produces a different key and the
   * customer hears about it. See `reschedulePickup`, which shares the key
   * shape for exactly that reason, and migration 072.
   */
  void notifyOrderPartyOnce(
    id,
    `${NOTIFICATION_TYPES.PICKUP_SCHEDULED}:${date} ${time.value}`,
    {
      type: NOTIFICATION_TYPES.PICKUP_SCHEDULED,
      title: 'Pickup Scheduled',
      body:
        `Order ${order.order_number} is confirmed. `
        + `Your pickup has been scheduled for ${formatPickupSentence(date, time.label)}.`,
      data: {
        orderStatus: APPROVED_STATUS,
        assignedPickupDate: date,
        assignedPickupTime: time.value,
        pickupLabel: formatPickupSentence(date, time.label),
      },
    }
  ).catch((error) => logger.error('[ManagerApproval] pickup notification failed:', error));

  // The same socket event every other status change emits, so any listener
  // already watching this order sees the move without knowing about managers.
  socketService.emitOrderStatusUpdate(id, {
    orderId: id,
    orderNumber: order.order_number,
    status: APPROVED_STATUS,
  });

  /*
   * AND THE OTHER APPROVER'S CARD GOES.
   *
   * A Manager and a Super Admin watch the same queue and either may accept.
   * The database already decides the race -- the row is locked and the
   * status checked inside the transaction above, so a second acceptance
   * gets a 409 -- but the loser would otherwise keep a live Accept button
   * until they happened to refresh, and pressing it would fail rather than
   * simply not being offered.
   *
   * Emitted AFTER the commit, so nothing is withdrawn from a screen until
   * the acceptance is actually a fact.
   */
  socketService.emitOrderRequestTaken(id, {
    orderNumber: order.order_number,
    acceptedBy: managerId,
    status: APPROVED_STATUS,
  });

  /*
   * THE RIDER'S PICKUP JOB.
   *
   * This is what actually puts the order in front of a rider: the advisory
   * below is only a notification, and without a `rider_jobs` row there is
   * nothing for `GET /api/rider/offers` to return.
   *
   * Not awaited into the caller's path, and its failure is logged rather than
   * thrown: the order IS accepted at this point -- the transaction committed
   * above -- and a dispatch problem must not report that as a failure. The
   * Sorter's `accepted` step still creates the job if this never ran, so a
   * failure here degrades to the old behaviour rather than losing the order.
   */
  void (async () => {
    try {
      const job = await createJobForOrder(id, 'PICKUP');
      if (job) await dispatchJob(job.id);
    } catch (error) {
      logger.error(
        `[ManagerApproval] pickup dispatch failed for order ${order.order_number}:`,
        error
      );
    }
  })();

  /*
   * And the advisory to riders nearby, which is a notification only. Kept
   * beside the dispatch because they answer different questions: the job is
   * the work, this is the heads-up to riders who are not offered it.
   */
  void notifyNearbyRidersOfNewOrder(id);

  logger.info(
    `[ManagerApproval] order ${order.order_number} (${source}) accepted by manager ${managerId}`
      + ` · pickup ${date} ${time.label}`
  );

  return {
    id,
    order_number: String(order.order_number),
    status: APPROVED_STATUS,
    source,
    assigned_pickup_date: date,
    assigned_pickup_time: time.value,
    pickup_label: `${formatPickupSentence(date, time.label)}`,
  };
}

/** "10 September 2026 at 4:00 PM" — for notifications and log lines. */
function formatPickupSentence(date: string, timeLabel: string): string {
  const MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const [year, month, day] = date.split('-').map(Number);
  const readable = MONTHS[month - 1] ? `${day} ${MONTHS[month - 1]} ${year}` : date;
  return `${readable} at ${timeLabel}`;
}

/**
 * A Manager changes the collection on an order that is already accepted.
 *
 * THE SAME WRITE AS ACCEPTANCE, deliberately: one function puts a pickup on
 * an order, so a rescheduled collection cannot end up recorded differently
 * from an originally assigned one, and `pickups` is kept in step either way.
 *
 * IT DOES NOT TOUCH THE STATUS. Rescheduling is not a step in the order's
 * life; the order stays exactly where it is on the ladder, and the customer
 * and the business simply see a new time.
 *
 * ONLY ONE ORDER. The id is the whole predicate — every write here names it —
 * so a change to one booking cannot reach another.
 *
 * REFUSED ONCE THE ORDER IS PAST COLLECTING. A cancelled order has no
 * collection to arrange, and one already picked up has been collected: moving
 * either would be recording something that did not happen.
 */
export async function reschedulePickup(
  orderId: string,
  managerId: string,
  pickupInput: { pickupDate?: unknown; pickupTime?: unknown }
): Promise<{
  id: string;
  order_number: string;
  status: string;
  assigned_pickup_date: string;
  assigned_pickup_time: string;
  pickup_label: string;
}> {
  const id = requireOrderId(orderId);
  const { date, time } = await resolvePickupAssignment(pickupInput);

  const connection = await getClient();
  let order: any;
  try {
    await connection.beginTransaction();

    const [rows]: any = await connection.execute(
      `SELECT id, order_number, status, user_id, business_user_id
         FROM orders WHERE id = ? FOR UPDATE`,
      [id]
    );
    order = rows[0];
    if (!order) throw new AppError('Order not found.', 404);

    /*
     * THE SAME RULE THE THIRD TAB LISTS BY, so a Manager is never shown an
     * order they cannot actually reschedule, and a stale screen is refused
     * rather than allowed to record a collection that already happened.
     */
    if (!RESCHEDULABLE_STATUSES.includes(String(order.status))) {
      throw new AppError(
        order.status === 'CANCELLED'
          ? 'This order was cancelled, so its pickup cannot be changed.'
          : order.status === PENDING_STATUS
            ? 'This booking has not been accepted yet. Accept it to set its pickup.'
            : 'This order has already been collected, so its pickup can no longer be changed.',
        409
      );
    }

    /*
     * THE TIME AND PICKUP CONDITIONS, checked against the pickup as it stands
     * BEFORE this change -- the same rule the Scheduled tab lists by. A screen
     * left open past the pickup time, or after the rider collected, is
     * refused here rather than allowed to move a collection that is no longer
     * the Manager's to move.
     *
     * Only applied when a pickup is actually scheduled: an order with no
     * assigned date has no time that could have passed.
     */
    const [eligibility]: any = await connection.execute(
      `SELECT o.assigned_pickup_date IS NOT NULL AS has_schedule,
              (${STILL_RESCHEDULABLE_SQL}) AS still_reschedulable,
              (pk.order_id IS NOT NULL
                 AND (COALESCE(pk.status, '') = 'COMPLETED' OR pk.picked_up_at IS NOT NULL)) AS picked_up
         FROM orders o
         LEFT JOIN pickups pk ON pk.order_id = o.id
        WHERE o.id = ?`,
      [id]
    );
    const check = eligibility[0];
    if (check && Number(check.has_schedule) === 1 && Number(check.still_reschedulable) !== 1) {
      throw new AppError(
        Number(check.picked_up) === 1
          ? 'This order has already been picked up by a rider, so its pickup can no longer be changed.'
          : 'This order can no longer be rescheduled.',
        409
      );
    }

    await writePickupAssignment(connection, id, managerId, date, time);

    await connection.execute(
      `INSERT INTO order_status_history (order_id, status, changed_by, notes)
       VALUES (?, ?, ?, ?)`,
      [
        id,
        // The order's CURRENT status, not a new one: this row records a
        // change of plan at the point the order already stands.
        order.status,
        managerId,
        `Pickup rescheduled by manager · ${date} ${time.label}`,
      ]
    );

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  /*
   * After the commit, and unable to fail it — as in `acceptOrder`.
   *
   * THE SAME EVENT KEY SHAPE AS THE ACCEPTANCE, and that is the whole of the
   * duplicate suppression for this screen. A Manager who re-opens an order
   * and saves the collection it already has writes the same key and sends
   * nothing; one who genuinely moves it writes a different key and the
   * customer or hotel is told. There is no separate "did anything change?"
   * comparison to drift out of step with the message.
   *
   * THE WORDING SAYS IT MOVED, because for a reschedule it did — but the
   * TYPE is still `PICKUP_SCHEDULED`: the app's job on tapping it is to open
   * this order and show the new time, which is the same job either way.
   */
  void notifyOrderPartyOnce(
    id,
    `${NOTIFICATION_TYPES.PICKUP_SCHEDULED}:${date} ${time.value}`,
    {
      type: NOTIFICATION_TYPES.PICKUP_SCHEDULED,
      title: 'Pickup Scheduled',
      body:
        `The pickup for order ${order.order_number} has been scheduled for `
        + `${formatPickupSentence(date, time.label)}.`,
      data: {
        orderStatus: String(order.status),
        assignedPickupDate: date,
        assignedPickupTime: time.value,
        pickupLabel: formatPickupSentence(date, time.label),
        rescheduled: 'true',
      },
    }
  ).catch((error) => logger.error('[ManagerApproval] reschedule notification failed:', error));

  // The event every screen watching this order already listens for, so the
  // new time arrives without either app knowing a Manager was involved.
  socketService.emitOrderStatusUpdate(id, {
    orderId: id,
    orderNumber: order.order_number,
    status: String(order.status),
  });

  /*
   * AN UNACCEPTED PICKUP IS SHOWN TO RIDERS AGAIN for its new time slot (the
   * rider list reads the slot live), and riders are alerted to it afresh.
   * A pickup a rider has already accepted stays with that rider.
   */
  void reofferAfterReschedule(id);

  logger.info(
    `[ManagerApproval] order ${order.order_number} pickup rescheduled by manager ${managerId}`
      + ` · ${date} ${time.label}`
  );

  return {
    id,
    order_number: String(order.order_number),
    status: String(order.status),
    assigned_pickup_date: date,
    assigned_pickup_time: time.value,
    pickup_label: formatPickupSentence(date, time.label),
  };
}
