/**
 * THREE CHANGES: round-the-clock pickups, the approval alert, the timer.
 *
 * 1. A Manager may assign a collection at any time of day, in the same
 *    thirty-minute steps, and the window written for a late one does not
 *    run backwards.
 * 2. Placing a business order tells every Manager and Super Admin.
 * 3. A booking nobody accepts within the grace period is accepted
 *    automatically, through the SAME `acceptOrder` a person uses.
 *
 * Parts 2 and 3 write: they place an order and let the sweeper take it.
 * Everything created is deleted again in the `finally`, and the counts are
 * checked back to where they started.
 */
import { query } from '../src/config/database';
import {
  PICKUP_TIMES,
  PICKUP_SLOTS,
  pickupWindowFor,
} from '../src/services/pickupSlot.service';
import { getBusinessNow, addDays } from '../src/utils/istTime';
import {
  sweepUnacceptedOrders,
  AUTO_APPROVE_AFTER_MS,
} from '../src/services/orderAutoApproval.service';
import { listApprovers, alertApproversOfPendingOrder } from '../src/services/approvalAlert.service';
import { confirmChatOrder } from '../src/services/chatOrder.service';
import { searchItems } from '../src/services/businessCatalog.service';
import { getCart, clearCart } from '../src/services/businessCart.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

const created: string[] = [];

async function main() {
  console.log('\nPICKUP TIMES, APPROVAL ALERT, AUTO-ACCEPT\n');

  /* ================= 1. ROUND THE CLOCK ================= */
  console.log('  --- the times a Manager may assign');

  check('the day starts at midnight', PICKUP_TIMES[0].id === '00:00', PICKUP_TIMES[0].label);
  check('and the last offer is 11:30 PM',
    PICKUP_TIMES[PICKUP_TIMES.length - 1].id === '23:30',
    PICKUP_TIMES[PICKUP_TIMES.length - 1].label);
  check('which is 48 offers, the whole day in half hours',
    PICKUP_TIMES.length === 48, `${PICKUP_TIMES.length}`);
  check('the step is still thirty minutes, every time',
    PICKUP_TIMES.every((t, i) => i === 0 || t.minutes - PICKUP_TIMES[i - 1].minutes === 30));
  check('the times that were already offered are all still there',
    ['09:00', '12:30', '17:00', '18:30'].every((id) => PICKUP_TIMES.some((t) => t.id === id)));
  check('and the ones that were not are now',
    ['00:00', '06:30', '21:00', '23:30'].every((id) => PICKUP_TIMES.some((t) => t.id === id)));
  check('labels read as clock times, morning and night',
    PICKUP_TIMES[0].label === '12:00 AM' && PICKUP_TIMES[26].label === '1:00 PM',
    `${PICKUP_TIMES[0].label} / ${PICKUP_TIMES[26].label}`);

  /* -- What a business may BOOK is untouched -- */
  check('the booking slots a business sees are unchanged',
    PICKUP_SLOTS.length === 5
      && PICKUP_SLOTS[0].start === '09:00:00'
      && PICKUP_SLOTS[PICKUP_SLOTS.length - 1].end === '19:00:00',
    PICKUP_SLOTS.map((s) => s.id).join(', '));

  /* -- The window written for a late collection -- */
  const noon = PICKUP_TIMES.find((t) => t.id === '12:00')!;
  const lateEvening = PICKUP_TIMES.find((t) => t.id === '23:00')!;
  const nearMidnight = PICKUP_TIMES.find((t) => t.id === '23:30')!;
  check('a midday collection still gets its two-hour window',
    pickupWindowFor(noon).end === '14:00:00', pickupWindowFor(noon).end);
  check('an 11 PM collection ends with the day, not before it began',
    pickupWindowFor(lateEvening).end === '23:59:59', pickupWindowFor(lateEvening).end);
  check('and so does the last offer of the day',
    pickupWindowFor(nearMidnight).end === '23:59:59', pickupWindowFor(nearMidnight).end);
  check('no window ever ends before it starts',
    PICKUP_TIMES.every((t) => pickupWindowFor(t).end > t.value));

  /* ================= 2. WHO IS TOLD ================= */
  console.log('\n  --- the approval alert');

  const approvers = await listApprovers();
  check('both roles are on the list, not just one',
    approvers.some((a) => a.role === 'MANAGER') && approvers.some((a) => a.role === 'SUPER_ADMIN'),
    approvers.map((a) => `${a.role} ${a.id}`).join(', '));

  /* ================= 3. PLACE ONE AND LET IT RIPEN ================= */
  console.log('\n  --- a booking nobody accepts');

  const biz = await query<any>(
    `SELECT u.id, u.business_id, b.name
       FROM business_users u JOIN businesses b ON b.id = u.business_id
      WHERE u.contact_type = 'PRIMARY' AND b.status = 'ACTIVE'
        AND EXISTS (SELECT 1 FROM business_price_list p
                     WHERE p.business_id = u.business_id AND p.laundry_type = 'hotel' AND p.is_active = 1)
      ORDER BY (SELECT COUNT(*) FROM business_price_list p WHERE p.business_id = u.business_id) DESC
      LIMIT 1`,
    []
  );
  const user = biz.rows[0];
  if (!user) { console.log('  SKIP  no priced business'); return; }
  if ((await getCart(user.id)).items.length > 0) {
    console.log('  SKIP  that account has a cart in progress; not touching it');
    return;
  }

  const item = (await searchItems({
    scope: { businessId: String(user.business_id), laundryType: 'hotel' },
  }))[0];

  const notesBefore = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM notifications WHERE type = 'ORDER_NEEDS_APPROVAL'`
  );

  try {
    const order = await confirmChatOrder(user.id, {
      laundry_type: 'hotel',
      order_type: 'standard',
      guest_for: null,
      guest_room_number: null,
      guest_staff_details: null,
      lines: [{
        item_id: String(item.id),
        item_name: item.name,
        quantity: 1,
        service_code: item.service_types[0],
        service_name: item.service_types[0],
        service_options: [],
      }],
    } as any, '9999999999');
    created.push(order.id);

    check('the order starts where it always did, waiting for approval',
      order.status === 'PENDING_APPROVAL', order.status);

    /* -- Every approver was told --
       The alert is deliberately fire-and-forget and each push is awaited
       inside it, so a device that is slow to answer delays the rows behind
       it. Polled rather than slept on: waiting a fixed moment either flakes
       or wastes time, and this does neither. */
    const readAlerts = async () => (await query<any>(
      `SELECT user_id, title, body FROM notifications
        WHERE type = 'ORDER_NEEDS_APPROVAL' AND order_id = ?`,
      [order.id]
    )).rows;
    let alertRows = await readAlerts();
    for (let waited = 0; alertRows.length < approvers.length && waited < 30000; waited += 1000) {
      await new Promise((r) => setTimeout(r, 1000));
      alertRows = await readAlerts();
    }
    const alerts = { rows: alertRows };
    check('one alert per approver, Manager and Super Admin alike',
      alerts.rows.length === approvers.length,
      `${alerts.rows.length} alert(s) for ${approvers.length} approver(s)`);
    check('it names the order and says what is wanted',
      alerts.rows.every((r: any) =>
        String(r.body).includes(order.order_number) && /accept/i.test(String(r.body))),
      alerts.rows[0]?.body);
    check('and it reached every approver, none missed',
      approvers.every((a) => alerts.rows.some((r: any) => String(r.user_id) === a.id)));

    /* -- Too soon to take it -- */
    const early = await sweepUnacceptedOrders();
    const stillPending = await query<any>(
      `SELECT status FROM orders WHERE id = ?`, [order.id]
    );
    check('a fresh booking is left alone, the grace period is real',
      stillPending.rows[0].status === 'PENDING_APPROVAL',
      `${early} accepted on the early sweep`);

    /* -- Wait it out -- */
    console.log(
      `        (the grace period is ${Math.round(AUTO_APPROVE_AFTER_MS / 60000)} minute(s); `
        + 'the booking is aged past it rather than waited out)'
    );
    await query(
      `UPDATE orders SET created_at = DATE_SUB(NOW(), INTERVAL ? SECOND) WHERE id = ?`,
      [Math.round(AUTO_APPROVE_AFTER_MS / 1000) + 5, order.id]
    );

    /*
     * THE ORDER'S STATE IS THE TEST, NOT THIS SWEEP'S RETURN VALUE.
     *
     * A server running against the same database sweeps on its own timer,
     * so it may take the order a moment before this call does. That is the
     * feature working, not failing -- `acceptOrder` locks the row and the
     * loser gets a 409, so exactly one acceptance happens either way. An
     * assertion on "how many did I accept" turns a correct race into a
     * failure, which is what it did.
     */
    const took = await sweepUnacceptedOrders();
    const settled = await query<any>(`SELECT status FROM orders WHERE id = ?`, [order.id]);
    check('once the minute is up it is accepted',
      settled.rows[0].status !== 'PENDING_APPROVAL',
      `${settled.rows[0].status}, ${took} accepted by this sweep`);

    const after = await query<any>(
      `SELECT status, manager_approved_by, manager_approved_at,
              DATE_FORMAT(assigned_pickup_date, '%Y-%m-%d') AS assigned_pickup_date,
              TIME_FORMAT(assigned_pickup_time, '%H:%i') AS assigned_pickup_time
         FROM orders WHERE id = ?`,
      [order.id]
    );
    const row = after.rows[0];
    check('it moved out of PENDING_APPROVAL', row.status !== 'PENDING_APPROVAL', row.status);
    check('nobody is recorded as having approved it, because nobody did',
      row.manager_approved_by === null, String(row.manager_approved_by));
    check('but the time of acceptance IS recorded', !!row.manager_approved_at);
    check('and it carries the collection it was promised',
      !!row.assigned_pickup_date && !!row.assigned_pickup_time,
      `${row.assigned_pickup_date} ${row.assigned_pickup_time}`);

    /*
     * THE SOONEST COLLECTION THAT CAN STILL BE MADE, not the placeholder the
     * booking was created with. It used to take the provisional pickup --
     * tomorrow at nine -- which meant an order placed mid-morning waited a
     * day because nobody watched the queue for five minutes.
     */
    const now = await getBusinessNow();
    const soonest = PICKUP_TIMES.find((t) => t.minutes > now.minutes + 1) ?? PICKUP_TIMES[0];
    const rolled = soonest.minutes <= now.minutes;
    check('the collection is the very next assignable time, not tomorrow',
      row.assigned_pickup_time === soonest.id
        && row.assigned_pickup_date === (rolled ? addDays(now.date, 1) : now.date),
      `${row.assigned_pickup_date} ${row.assigned_pickup_time}, now ${now.date} ${now.minutes}m`);
    check('and it is still ahead of the clock, never a time already gone',
      rolled || soonest.minutes > now.minutes,
      `${soonest.label} against ${Math.floor(now.minutes / 60)}:${String(now.minutes % 60).padStart(2, '0')}`);

    const history = await query<any>(
      `SELECT status, changed_by, notes FROM order_status_history
        WHERE order_id = ? ORDER BY id DESC LIMIT 1`, [order.id]
    );
    check('the trail says plainly that nobody took it in time',
      /automatically/i.test(String(history.rows[0].notes)), history.rows[0].notes);

    const pickupRow = await query<any>(
      `SELECT TIME_FORMAT(time_slot_start, '%H:%i:%s') AS s,
              TIME_FORMAT(time_slot_end, '%H:%i:%s') AS e
         FROM pickups WHERE order_id = ? ORDER BY id DESC LIMIT 1`, [order.id]
    );
    check('the pickup row has a window that runs forwards',
      pickupRow.rows[0].e > pickupRow.rows[0].s,
      `${pickupRow.rows[0].s} to ${pickupRow.rows[0].e}`);

    /* -- And a second sweep does nothing to it -- */
    const again = await sweepUnacceptedOrders();
    const twice = await query<any>(`SELECT status FROM orders WHERE id = ?`, [order.id]);
    check('a later sweep does not touch an order already accepted',
      twice.rows[0].status === row.status, `${again} accepted on the second sweep`);
  } finally {
    /* The alerts go first: `notifications.order_id` is ON DELETE SET NULL,
       not CASCADE, so deleting the order would leave them behind pointing
       at nothing. */
    for (const id of created) {
      await query(
        `DELETE FROM notifications WHERE order_id = ? AND type = 'ORDER_NEEDS_APPROVAL'`,
        [id]
      ).catch(() => undefined);
      await query(`DELETE FROM orders WHERE id = ?`, [id]).catch(() => undefined);
    }
    await clearCart(user.id).catch(() => undefined);
    const notesAfter = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM notifications WHERE type = 'ORDER_NEEDS_APPROVAL'`
    );
    let leftover = 0;
    for (const id of created) {
      const row = await query<any>(`SELECT COUNT(*) AS n FROM orders WHERE id = ?`, [id]);
      leftover += Number(row.rows[0].n);
    }
    check('the orders this test placed were deleted again',
      leftover === 0, `${created.length} placed, ${leftover} left`);
    check('and its alerts were cleared too, leaving nothing behind',
      Number(notesAfter.rows[0].n) === Number(notesBefore.rows[0].n),
      `${notesBefore.rows[0].n} before, ${notesAfter.rows[0].n} after`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
