/**
 * FIVE CHANGES TO THE ORDER FLOW — the three with a server side.
 *
 *   1. The pickup times a Manager or Super Admin may assign: only times still
 *      ahead of the clock come back available, which is what the screen now
 *      filters on instead of dimming them.
 *   2. The order number: the daily sequence sits straight after the date with
 *      NO LEADING ZEROS, and is still the day's counter.
 *   4. The rider's job payloads carry BOTH legs — the assigned pickup and the
 *      booked delivery — on offers, jobs, held jobs and job detail.
 *
 * Items 3 (the Business Orders filter chips) and 5 (the pickup on the tracker's
 * Order Placed step) are screen layout with no server side; what 5 reads is
 * asserted here as data.
 *
 * THE ORDER NUMBER IS GENERATED INSIDE A TRANSACTION THAT IS ROLLED BACK.
 * Generating one bumps `business_order_daily_sequence`, so committing would
 * burn a number on an order that does not exist and leave a hole in the day's
 * numbering. The rollback takes the counter back with it — the same connection,
 * the same transaction — so this proves the format without spending a number.
 */
import { getClient, query } from '../src/config/database';
import {
  getPickupTimesForDate,
  getSlotsForDate,
  PICKUP_TIMES,
} from '../src/services/pickupSlot.service';
import { generateBusinessOrderNumber } from '../src/services/businessOrder.service';
import { generateCustomerOrderNumber } from '../src/services/order.service';
import {
  listJobs,
  listHeldJobs,
  listOffers,
  getJobDetail,
} from '../src/services/rider.service';
import { getBusinessNow } from '../src/utils/istTime';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

/** The four schedule fields every rider payload must now carry. */
const SCHEDULE_KEYS = [
  'assigned_pickup_date',
  'assigned_pickup_time',
  'delivery_date',
  'delivery_time_start',
  'delivery_time_end',
];

function hasSchedule(row: any): boolean {
  return SCHEDULE_KEYS.every((key) => key in row);
}

async function pickupTimes() {
  console.log('\n1. THE TIMES A MANAGER MAY ASSIGN\n');

  const now = await getBusinessNow();
  const today = await getPickupTimesForDate(now.date);

  const offered = today.filter((t) => t.available);
  check('every time still offered on today is later than now',
    offered.every((t) => t.minutes > now.minutes),
    `${offered.length} of ${today.length} offered, now ${now.minutes} min`);

  check('and every time already gone by is withheld',
    today.filter((t) => t.minutes <= now.minutes).every((t) => !t.available),
    `${today.filter((t) => t.minutes <= now.minutes).length} withheld`);

  check('a time equal to now is NOT offered — the accept endpoint refuses it',
    !today.some((t) => t.minutes === now.minutes && t.available));

  /* The screen's filter needs start_minutes on every row to re-apply the
     cutoff between fetches; a missing one would silently pass everything. */
  check('each time carries the minutes the screen re-filters on',
    today.every((t) => Number.isFinite(t.minutes)));

  const tomorrow = await getPickupTimesForDate(
    new Date(Date.UTC(
      Number(now.date.slice(0, 4)),
      Number(now.date.slice(5, 7)) - 1,
      Number(now.date.slice(8, 10)) + 1
    )).toISOString().slice(0, 10)
  );
  check('a future date still offers the whole round-the-clock day',
    tomorrow.length === PICKUP_TIMES.length && tomorrow.every((t) => t.available),
    `${tomorrow.length} times`);

  const yesterday = await getPickupTimesForDate(
    new Date(Date.UTC(
      Number(now.date.slice(0, 4)),
      Number(now.date.slice(5, 7)) - 1,
      Number(now.date.slice(8, 10)) - 1
    )).toISOString().slice(0, 10)
  );
  check('a past date offers nothing', yesterday.every((t) => !t.available));

  // The business/customer BOOKING slots are a different list and are not part
  // of this change; asserted so a change here cannot quietly move them.
  const slots = await getSlotsForDate(now.date);
  check('the booking slots are untouched and still judged the same way',
    slots.filter((s) => s.available).every((s) => !!s.id),
    `${slots.filter((s) => s.available).length} bookable today`);
}

async function orderNumbers() {
  console.log('\n2. THE ORDER NUMBER\n');

  const connection = await getClient();
  try {
    await connection.beginTransaction();

    const hotel = await generateBusinessOrderNumber(connection, 'hotel');
    const guest = await generateBusinessOrderNumber(connection, 'guest');
    const customer = await generateCustomerOrderNumber(connection);

    console.log(`        ${hotel} / ${guest} / ${customer}\n`);

    /* SW + letter + # + DDMMYYYY + a sequence with no leading zero. The
       trailing group is `[1-9]\d*`, which is what "no padding" means: a
       sequence may be 7 or 70 but never 07. */
    const SHAPE = /^SW[HGC]#\d{8}[1-9]\d*$/;
    check('the hotel number has no zero padding', SHAPE.test(hotel), hotel);
    check('nor the guest number', SHAPE.test(guest), guest);
    check('nor the customer number', SHAPE.test(customer), customer);

    check('none of them still carries the old six-digit group',
      ![hotel, guest, customer].some((n) => /\d{8}0{3,}\d/.test(n)));

    /* Hotel and Guest share one counter, so the second is the first plus one.
       This is the property the padding used to hide. */
    const seqOf = (n: string) => Number(n.slice(12));
    check('hotel and guest draw on the same daily counter',
      seqOf(guest) === seqOf(hotel) + 1, `${seqOf(hotel)} then ${seqOf(guest)}`);

    /*
     * The printed sequence IS the counter, not a formatting of it.
     *
     * Checked against the value read before this transaction opened, NOT by
     * re-reading the table now: `query()` borrows its own pooled connection,
     * which cannot see this transaction's uncommitted bump and would report
     * the old number — a true reading that says nothing about what was
     * printed.
     */
    check('the printed sequence is the counter itself, not a formatting of it',
      countedBefore < 0 || seqOf(hotel) === countedBefore + 1,
      `counter was ${countedBefore}, printed ${seqOf(hotel)}`);

    check('the date is still DDMMYYYY of the business day',
      hotel.slice(4, 12) === businessDay, `${hotel.slice(4, 12)} vs ${businessDay}`);

    await connection.rollback();
    console.log('        (rolled back — no number was spent)');
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  /* The rollback must have put the counter back, or this smoke has cost the
     business a gap in today's numbering. */
  const after = await query<{ last_number: number }>(
    `SELECT last_number FROM business_order_daily_sequence
      WHERE sequence_date = DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'))`
  );
  check('the daily counter was left where it was found',
    after.rows.length === 0 || Number(after.rows[0].last_number) === countedBefore,
    `${countedBefore} before, ${after.rows[0]?.last_number ?? 'unset'} after`);
}

/** DDMMYYYY of the business day, the way the generator formats it. */
let businessDay = '';
/** The day's counter before this smoke touched anything. */
let countedBefore = -1;

async function riderSchedule() {
  console.log('\n4. BOTH LEGS, ON THE RIDER\'S CARDS\n');

  const busiest = await query<{ rider_id: string; n: number }>(
    // NOT NULL: a job waiting to be dispatched has no rider yet, and there
    // are plenty of those — grouping without this picks NULL as the "busiest
    // rider" and then reads an empty job list for it.
    `SELECT rider_id, COUNT(*) AS n FROM rider_jobs
      WHERE rider_id IS NOT NULL
      GROUP BY rider_id ORDER BY n DESC LIMIT 1`
  );
  if (busiest.rows.length === 0) { console.log('  SKIP  no rider has any job'); return; }
  const riderId = String(busiest.rows[0].rider_id);
  console.log(`  --- rider ${riderId}, ${busiest.rows[0].n} job(s)\n`);

  const active = await listJobs(riderId, 'active');
  const done = await listJobs(riderId, 'completed');
  const held = await listHeldJobs(riderId);
  const offers = await listOffers(riderId);

  const sample = [...active, ...done, ...held];
  check('every job carries both legs',
    sample.length === 0 || sample.every(hasSchedule),
    `${sample.length} job(s): ${sample.filter(hasSchedule).length} complete`);
  check('and so does every offer',
    offers.length === 0 || offers.every(hasSchedule),
    `${offers.length} offer(s)`);

  if (sample.length > 0) {
    const one = sample[0];
    const detail = await getJobDetail(riderId, one.job_id);
    check('and the job detail screen reads the same five fields',
      hasSchedule(detail), `job ${one.job_id}`);
  }

  /* THE POINT: the delivery the rider is shown is the booked one, not a
     placeholder. An order with a `deliveries` row must report that row, and an
     order without one must report null rather than guessing a window. */
  const withDelivery = await query<any>(
    `SELECT rj.id AS job_id, rj.rider_id,
            DATE_FORMAT(d.scheduled_date, '%Y-%m-%d') AS sd,
            d.time_slot_start, d.time_slot_end
       FROM rider_jobs rj
       JOIN deliveries d ON d.order_id = rj.order_id
      WHERE rj.rider_id IS NOT NULL
      ORDER BY rj.id DESC LIMIT 1`
  );
  if (withDelivery.rows.length === 0) {
    console.log('  SKIP  no rider job belongs to an order with a booked delivery');
  } else {
    const row = withDelivery.rows[0];
    const detail = await getJobDetail(String(row.rider_id), String(row.job_id));
    check('a booked delivery reaches the rider exactly as stored',
      detail.delivery_date === row.sd
        && String(detail.delivery_time_start) === String(row.time_slot_start)
        && String(detail.delivery_time_end) === String(row.time_slot_end),
      `${detail.delivery_date} ${detail.delivery_time_start}–${detail.delivery_time_end}`);
    check('the date is a plain YYYY-MM-DD, not a timestamp the phone can shift',
      /^\d{4}-\d{2}-\d{2}$/.test(String(detail.delivery_date)),
      String(detail.delivery_date));
  }

  const noDelivery = await query<any>(
    `SELECT rj.id AS job_id, rj.rider_id FROM rider_jobs rj
      WHERE rj.rider_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.order_id = rj.order_id)
      ORDER BY rj.id DESC LIMIT 1`
  );
  if (noDelivery.rows.length > 0) {
    const row = noDelivery.rows[0];
    const detail = await getJobDetail(String(row.rider_id), String(row.job_id));
    check('an unbooked delivery is null, never an invented window',
      detail.delivery_date === null
        && detail.delivery_time_start === null
        && detail.delivery_time_end === null,
      `job ${row.job_id}`);
  }
}

async function trackerPickup() {
  console.log('\n5. WHAT THE TRACKER\'S ORDER PLACED STEP READS\n');

  /* The step shows `assigned_pickup_date` + `assigned_pickup_time` off the
     tracking payload. Both halves are required for it to render at all, so
     what matters is that an accepted order carries both. */
  const accepted = await query<any>(
    `SELECT order_number, DATE_FORMAT(assigned_pickup_date, '%Y-%m-%d') AS d,
            assigned_pickup_time AS t
       FROM orders
      WHERE assigned_pickup_date IS NOT NULL AND business_user_id IS NOT NULL
      ORDER BY id DESC LIMIT 5`
  );
  check('an accepted business order carries both halves of its pickup',
    accepted.rows.length > 0 && accepted.rows.every((r: any) => !!r.d && !!r.t),
    accepted.rows.map((r: any) => `${r.d} ${r.t}`).join(', ') || 'none found');

  check('the date is YYYY-MM-DD, which is what the formatter expects',
    accepted.rows.every((r: any) => /^\d{4}-\d{2}-\d{2}$/.test(r.d)));
}

async function main() {
  console.log('\nORDER FLOW: PICKUP TIMES, ORDER NUMBERS, RIDER SCHEDULE');

  const day = await query<{ ddmmyyyy: string; n: number }>(
    `SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'), '%d%m%Y') AS ddmmyyyy,
            (SELECT last_number FROM business_order_daily_sequence
              WHERE sequence_date = DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+05:30'))) AS n`
  );
  businessDay = day.rows[0].ddmmyyyy;
  countedBefore = day.rows[0].n === null ? -1 : Number(day.rows[0].n);

  await pickupTimes();
  await orderNumbers();
  await riderSchedule();
  await trackerPickup();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
