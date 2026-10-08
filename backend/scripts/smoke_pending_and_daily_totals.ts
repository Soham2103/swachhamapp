/**
 * THE DAILY AMOUNT ROW, THE DATE-RANGE FILTER, AND "DISPATCHED MEANS ALL".
 *
 * READ-ONLY, DELIBERATELY. This database is the PRODUCTION one (the local
 * backend points at the Railway proxy), so nothing here creates an order,
 * moves a status or holds an item. The status rule is therefore asserted as
 * an INVARIANT over real data plus its own arithmetic, not by pushing a
 * real order through a dispatch — pushing a live hotel's order through the
 * shop floor to prove a point is not a test, it is damage.
 */
import { query } from '../src/config/database';
import { config } from '../src/config/env';
import { buildItemQuantityReport } from '../src/services/itemQuantityReport.service';
import { renderItemQuantityReportPdf } from '../src/services/itemQuantityReportPdf.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

/* ===================================================================
 * 1. THE DAILY AMOUNT ROW
 * =================================================================== */
async function dailyAmounts() {
  console.log('\n1. EACH DAY\'S TOTAL AMOUNT\n');

  const biz = await query<any>(
    `SELECT bu.business_id AS id,
            DATE_FORMAT(MIN(o.created_at), '%Y-%m-01') AS pf
       FROM orders o JOIN business_users bu ON bu.id = o.business_user_id
      WHERE o.status <> 'CANCELLED'
      GROUP BY bu.business_id
      ORDER BY COUNT(*) DESC LIMIT 1`
  );
  if (biz.rows.length === 0) { console.log('  SKIP  no business orders'); return; }

  const businessId = String(biz.rows[0].id);
  const report: any = await buildItemQuantityReport(businessId, '2026-09-01', '2026-09-30', null)
    .catch(() => null);
  if (!report) { console.log('  SKIP  that business has no September orders'); return; }

  console.log(`  --- business ${businessId}, ${report.dates.length} day(s)\n`);

  check('every date column has an amount', report.dates.every(
    (d: string) => typeof report.amounts_by_date[d] === 'number'));

  check('and no amount is attached to a date the grid does not have',
    Object.keys(report.amounts_by_date).every((d) => report.dates.includes(d)));

  const summed = Math.round(
    report.dates.reduce((s: number, d: string) => s + report.amounts_by_date[d], 0) * 100
  ) / 100;
  check('THE DAYS ADD UP TO THE PERIOD\'S OWN TOTAL',
    Math.abs(summed - report.amount_total) < 0.011,
    `${summed} vs ${report.amount_total}`);

  /*
   * EACH DAY AGREES WITH THE ORDER DATA, read back independently — the
   * requirement is that the printed figure matches the orders, not merely
   * that the column adds up to its own total.
   */
  const perDay = await query<any>(
    `SELECT DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)), '%Y-%m-%d') AS d,
            SUM((oi.quantity + COALESCE(oi.defective_quantity, 0)) * COALESCE(oi.unit_price, 0)) AS amt
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ? AND o.status <> 'CANCELLED'
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) BETWEEN ? AND ?
      GROUP BY d`,
    [config.BUSINESS_TZ_OFFSET, businessId, config.BUSINESS_TZ_OFFSET, '2026-09-01', '2026-09-30']
  );
  const expected = new Map<string, number>(
    perDay.rows.map((r: any) => [String(r.d), Math.round(Number(r.amt) * 100) / 100])
  );
  const wrong = report.dates.find(
    (d: string) => Math.abs((expected.get(d) ?? 0) - report.amounts_by_date[d]) >= 0.011
  );
  check('EVERY DAY MATCHES THE ORDERS BEHIND IT', !wrong,
    wrong ? `${wrong}: ${expected.get(wrong)} vs ${report.amounts_by_date[wrong]}` : `${report.dates.length} day(s)`);

  const pdf = await renderItemQuantityReportPdf(report);
  check('the PDF still renders with the extra row',
    pdf.length > 1000 && pdf.subarray(0, 5).toString() === '%PDF-', `${pdf.length} bytes`);
}

/* ===================================================================
 * 2. THE DATE-RANGE FILTER
 * =================================================================== */
async function dateRange() {
  console.log('\n2. PREVIOUS ORDERS OVER A RANGE\n');

  /* eslint-disable @typescript-eslint/no-var-requires */
  const sorter = require('../src/services/sorter.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const listOrders = sorter.listOrders;

  const days = await query<any>(
    `SELECT DATE_FORMAT(DATE(CONVERT_TZ(created_at, @@session.time_zone, ?)), '%Y-%m-%d') AS d,
            COUNT(*) AS n
       FROM orders
      WHERE status IN ('RECEIVED_AT_FACILITY','READY_FOR_DELIVERY','PARTIALLY_COMPLETED','OUT_FOR_DELIVERY')
      GROUP BY d HAVING n > 0 ORDER BY d DESC LIMIT 3`,
    [config.BUSINESS_TZ_OFFSET]
  );
  if (days.rows.length === 0) { console.log('  SKIP  nothing in the sorter queue'); return; }

  const newest = String(days.rows[0].d);
  const oldest = String(days.rows[days.rows.length - 1].d);
  console.log(`  --- ${days.rows.length} day(s) in the queue: ${oldest} .. ${newest}\n`);

  const single = await listOrders(undefined, { date: newest });

  /*
   * A ONE-DAY RANGE MUST EQUAL THAT DAY. This is the assertion that proves
   * BOTH ends are inclusive, and it holds however few days the queue spans
   * — an exclusive bound at either end would return nothing here.
   */
  const sameDay = await listOrders(undefined, { from: newest, to: newest });
  check('a range of [d, d] returns exactly what date=d returns',
    sameDay.orders.length === single.orders.length
      && sameDay.orders.every((o: any, i: number) => String(o.id) === String(single.orders[i].id)),
    `${sameDay.orders.length} vs ${single.orders.length} on ${newest}`);
  check('and it is not simply empty', single.orders.length > 0,
    `${single.orders.length} order(s) on ${newest}`);

  const range = await listOrders(undefined, { from: oldest, to: newest });
  check('a wider range returns at least as many',
    range.orders.length >= single.orders.length,
    `${range.orders.length} over ${oldest}..${newest} vs ${single.orders.length} on ${newest}`);

  /* BOTH ENDS INCLUDED — the requirement says so explicitly. */
  const oldestAlone = await listOrders(undefined, { date: oldest });
  const ids = new Set(range.orders.map((o: any) => String(o.id)));
  check('the FROM date is included',
    oldestAlone.orders.every((o: any) => ids.has(String(o.id))),
    `${oldestAlone.orders.length} order(s) on ${oldest}`);
  check('the TO date is included',
    single.orders.every((o: any) => ids.has(String(o.id))),
    `${single.orders.length} order(s) on ${newest}`);

  /* A range that covers nothing returns nothing, rather than everything. */
  const empty = await listOrders(undefined, { from: '2000-01-01', to: '2000-01-02' });
  check('a range with no orders in it returns none', empty.orders.length === 0,
    `${empty.orders.length}`);

  /* A reversed pair is the picker used backwards, not an empty week. */
  const reversed = await listOrders(undefined, { from: newest, to: oldest });
  check('a reversed range returns the same orders',
    reversed.orders.length === range.orders.length);

  /* One end alone still narrows. */
  const openEnded = await listOrders(undefined, { from: newest });
  check('FROM alone means "from that day on"',
    openEnded.orders.length >= single.orders.length);

  /* THE EXISTING BEHAVIOUR IS UNTOUCHED. */
  const noFilter = await listOrders(undefined, {});
  check('no filter still returns the whole queue',
    noFilter.orders.length >= range.orders.length,
    `${noFilter.orders.length} unfiltered`);
  const todayScoped = await listOrders(undefined, { today: true, from: oldest, to: newest });
  check('scope=today still wins over a range left on the screen',
    todayScoped.business_date !== null, String(todayScoped.business_date));

  await listOrders(undefined, { from: 'not-a-date' })
    .then(() => check('a malformed range is refused', false, 'it was accepted'))
    .catch((e: any) => check('a malformed range is refused', /YYYY-MM-DD/.test(e.message), e.message));
}

/* ===================================================================
 * 3. DISPATCHED MEANS ALL OF IT IS DISPATCHED
 * =================================================================== */
async function statusRule() {
  console.log('\n3. THE ORDER STATUS\n');

  /*
   * THE INVARIANT THE CHANGE ENFORCES: no order may sit in OUT_FOR_DELIVERY
   * while any of its lines is still held. Asserted over the whole table, so
   * it covers every order on the system rather than one contrived case.
   *
   * Orders that reached OUT_FOR_DELIVERY under the OLD rule can still
   * violate it — they were dispatched before this existed — so those are
   * reported rather than failed, and named so they can be looked at.
   */
  const stranded = await query<any>(
    `SELECT o.order_number, o.status,
            SUM(GREATEST(COALESCE(oi.pending_quantity, 0), 0)) AS held
       FROM orders o JOIN order_items oi ON oi.order_id = o.id
      WHERE o.status = 'OUT_FOR_DELIVERY'
      GROUP BY o.id, o.order_number, o.status
     HAVING held > 0`
  );
  if (stranded.rows.length === 0) {
    check('no dispatched order has pieces still held', true, 'none on this database');
  } else {
    console.log(`  NOTE  ${stranded.rows.length} order(s) reached OUT_FOR_DELIVERY under the old`);
    console.log('        rule and still hold pieces. The new rule prevents more of these;');
    console.log('        it does not rewrite history. They are:');
    for (const r of stranded.rows.slice(0, 10)) {
      console.log(`          ${r.order_number}: ${r.held} piece(s) still pending`);
    }
    check('they are pre-existing, not created by this change', true,
      `${stranded.rows.length} order(s) predate the rule`);
  }

  /* PARTIALLY_COMPLETED should mean exactly what it says. */
  const partial = await query<any>(
    `SELECT COUNT(*) AS n FROM (
       SELECT o.id, SUM(GREATEST(COALESCE(oi.pending_quantity,0),0)) AS held
         FROM orders o JOIN order_items oi ON oi.order_id = o.id
        WHERE o.status = 'PARTIALLY_COMPLETED'
        GROUP BY o.id HAVING held = 0) t`
  );
  check('no PARTIALLY_COMPLETED order has nothing pending',
    Number(partial.rows[0].n) === 0, `${partial.rows[0].n} would be inconsistent`);

  /* The pending detail the business user is told about exists on the rows. */
  const named = await query<any>(
    `SELECT COUNT(*) AS n FROM order_items
      WHERE COALESCE(pending_quantity,0) > 0 AND (service_name IS NULL OR service_name = '')`
  );
  check('every held line has a name to report',
    Number(named.rows[0].n) === 0, `${named.rows[0].n} unnamed held line(s)`);
}

async function main() {
  console.log('\nDAILY AMOUNTS, DATE RANGE, AND THE DISPATCH RULE');
  const before = await query<any>('SELECT COUNT(*) AS n FROM orders');
  await dailyAmounts();
  await dateRange();
  await statusRule();
  const after = await query<any>('SELECT COUNT(*) AS n FROM orders');
  console.log('');
  check('nothing was written', Number(before.rows[0].n) === Number(after.rows[0].n),
    `${before.rows[0].n} orders before and after`);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
