/**
 * THE DAILY REPORT — one day's orders, B2B or B2C.
 *
 * What it holds the report to:
 *   - the day an order falls on is the day in its own NUMBER, not a day
 *     either side of it (the timezone fault the invoice windows had)
 *   - B2B and B2C partition the day: every order is in exactly one, so no
 *     takings can be counted twice or lost between the two reports
 *   - the segment test is the one `buildGstReport` uses, so an establishment
 *     cannot be B2B on one report and B2C on the other
 *   - CGST and SGST are the invoice's own arithmetic, and the two halves add
 *     back to the whole tax even on an odd paisa
 *   - a cancelled order is not takings
 *   - the PDF renders, and renders for an empty day too
 *
 * READ-ONLY. It builds reports and a document; it writes nothing.
 */
import { query } from '../src/config/database';
import { config } from '../src/config/env';
import {
  buildDailyReport,
  dailyReportFileName,
  resolveReportDate,
  resolveSegment,
} from '../src/services/dailyReport.service';
import { buildDailyReportPdf } from '../src/services/dailyReportPdf.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

const money = (v: number) => Math.round((Number(v) || 0) * 100) / 100;

async function main() {
  console.log('\nDAILY REPORT\n');

  /* ---- The busiest recent day, so the assertions have something to bite on ---- */
  const busiest = await query<{ d: string; n: number }>(
    `SELECT DATE_FORMAT(CONVERT_TZ(created_at, @@session.time_zone, ?), '%Y-%m-%d') AS d,
            COUNT(*) AS n
       FROM orders WHERE status <> 'CANCELLED'
      GROUP BY d ORDER BY n DESC, d DESC LIMIT 1`,
    [config.BUSINESS_TZ_OFFSET]
  );
  const date = String(busiest.rows[0].d);
  const ordersThatDay = Number(busiest.rows[0].n);
  console.log(`  --- ${date}, ${ordersThatDay} order(s) in the database\n`);

  const b2b = await buildDailyReport('B2B', date);
  const b2c = await buildDailyReport('B2C', date);

  /* ---- The two segments partition the day ---- */
  check('B2B and B2C together account for every order that day',
    b2b.totals.order_count + b2c.totals.order_count === ordersThatDay,
    `${b2b.totals.order_count} + ${b2c.totals.order_count} = ${ordersThatDay}`);

  const overlap = b2b.rows
    .map((r) => r.order_number)
    .filter((n) => b2c.rows.some((r) => r.order_number === n));
  check('and no order is in both', overlap.length === 0, overlap.join(', ') || 'none');

  /* ---- The day is the day in the order number ---- */
  // SW?#DDMMYYYY… — the number carries the business day it was placed on, so
  // it is an independent witness to the date filter. This is the check that
  // would have caught the double timezone shift.
  const ddmmyyyy = `${date.slice(8, 10)}${date.slice(5, 7)}${date.slice(0, 4)}`;
  const everyRow = [...b2b.rows, ...b2c.rows];
  const dated = everyRow.filter((r) => /^SW[HGC]#\d{8}/.test(r.order_number));
  check('every order reported falls on the day its own NUMBER names',
    dated.every((r) => r.order_number.slice(4, 12) === ddmmyyyy),
    `${dated.length} checked against ${ddmmyyyy}`);

  check('and every row states that same date',
    everyRow.every((r) => r.date === date), date);

  /* ---- The segment test is the GST report's ---- */
  const registered = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
       JOIN businesses b ON b.id = bu.business_id
      WHERE o.status <> 'CANCELLED'
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) = ?
        AND UPPER(COALESCE(b.registration_type,'')) = 'B2B'
        AND TRIM(COALESCE(b.gst_number,'')) <> ''`,
    [config.BUSINESS_TZ_OFFSET, date]
  );
  check('B2B is exactly the registered establishments — a GSTIN on file',
    b2b.totals.order_count === Number(registered.rows[0].n),
    `report ${b2b.totals.order_count}, database ${registered.rows[0].n}`);

  /* ---- The tax ---- */
  const rate = Number(config.GST_RATE_PERCENT) || 0;
  check('CGST and SGST add back to the whole tax on the basic amount',
    everyRow.every((r) => {
      const whole = money((r.basic_amount * rate) / 100);
      return Math.abs(money(r.cgst + r.sgst + r.igst) - whole) < 0.011;
    }),
    `${everyRow.length} row(s) at ${rate}%`);

  check('an intra-state order splits the tax in two, not in three',
    everyRow.filter((r) => r.igst === 0).every((r) => Math.abs(r.cgst - r.sgst) <= 0.01),
    `${everyRow.filter((r) => r.igst === 0).length} intra-state row(s)`);

  check('the totals are the sum of the rows',
    Math.abs(money(b2b.rows.reduce((s, r) => s + r.basic_amount, 0)) - b2b.totals.basic_amount) < 0.011
      && Math.abs(money(b2b.rows.reduce((s, r) => s + r.cgst, 0)) - b2b.totals.cgst) < 0.011
      && Math.abs(money(b2b.rows.reduce((s, r) => s + r.sgst, 0)) - b2b.totals.sgst) < 0.011,
    `basic ${b2b.totals.basic_amount}, CGST ${b2b.totals.cgst}, SGST ${b2b.totals.sgst}`);

  /* ---- Nobody is nameless ---- */
  check('every row carries an establishment name',
    everyRow.every((r) => typeof r.establishment_name === 'string' && r.establishment_name.trim() !== ''),
    `${new Set(everyRow.map((r) => r.establishment_name)).size} distinct name(s)`);

  /* ---- A cancelled order is not takings ---- */
  const cancelled = await query<any>(
    `SELECT o.order_number,
            DATE_FORMAT(CONVERT_TZ(o.created_at, @@session.time_zone, ?), '%Y-%m-%d') AS d
       FROM orders o WHERE o.status = 'CANCELLED' ORDER BY o.id DESC LIMIT 1`,
    [config.BUSINESS_TZ_OFFSET]
  );
  if (cancelled.rows.length === 0) {
    console.log('  SKIP  no cancelled order exists to check it is left out');
  } else {
    const row = cancelled.rows[0];
    const onThatDay = await Promise.all([
      buildDailyReport('B2B', String(row.d)),
      buildDailyReport('B2C', String(row.d)),
    ]);
    check('a cancelled order appears in neither report',
      !onThatDay.some((r) => r.rows.some((x) => x.order_number === row.order_number)),
      `${row.order_number} on ${row.d}`);
  }

  /* ---- B2C IS A REAL REPORT, not a structurally empty one ----
   *
   * The busiest day happened to have no B2C orders at all, which would let a
   * B2C report that always returns nothing pass every assertion above. This
   * asks a day that does have them, and checks the two kinds B2C is supposed
   * to hold: an unregistered BUSINESS, and an order placed by an INDIVIDUAL
   * with no business behind it.
   */
  const b2cDay = await query<{ d: string; n: number; direct: number }>(
    `SELECT DATE_FORMAT(CONVERT_TZ(o.created_at, @@session.time_zone, ?), '%Y-%m-%d') AS d,
            COUNT(*) AS n, SUM(o.user_id IS NOT NULL) AS direct
       FROM orders o
       LEFT JOIN business_users bu ON bu.id = o.business_user_id
       LEFT JOIN businesses b ON b.id = bu.business_id
      WHERE o.status <> 'CANCELLED'
        AND NOT (UPPER(COALESCE(b.registration_type,'')) = 'B2B'
                 AND TRIM(COALESCE(b.gst_number,'')) <> '')
      GROUP BY d ORDER BY n DESC LIMIT 1`,
    [config.BUSINESS_TZ_OFFSET]
  );
  if (b2cDay.rows.length === 0) {
    console.log('  SKIP  no day has a B2C order');
  } else {
    const day = String(b2cDay.rows[0].d);
    const report = await buildDailyReport('B2C', day);
    check('the B2C report returns rows on a day that has them',
      report.totals.order_count === Number(b2cDay.rows[0].n),
      `${day}: report ${report.totals.order_count}, database ${b2cDay.rows[0].n}`);

    if (Number(b2cDay.rows[0].direct) > 0) {
      const direct = report.rows.filter((r) => r.order_number.startsWith('SWC#'));
      check('an order placed by an individual is in B2C, not lost between the two',
        direct.length === Number(b2cDay.rows[0].direct),
        `${direct.length} SWC# order(s)`);
      check('and it is named by the person, since it has no establishment',
        direct.every((r) => r.establishment_name.trim() !== ''),
        direct.map((r) => r.establishment_name).join(', '));
      const alsoB2b = await buildDailyReport('B2B', day);
      check('those orders are not also in B2B',
        !alsoB2b.rows.some((r) => r.order_number.startsWith('SWC#')));
    }
  }

  /* ---- A day with nothing on it ---- */
  const empty = await buildDailyReport('B2B', '1999-01-01');
  check('a day with no orders is an empty report, not a failure',
    empty.rows.length === 0 && empty.totals.order_count === 0 && empty.totals.basic_amount === 0);

  /* ---- The inputs are validated, not trusted ---- */
  const refuses = async (fn: () => unknown, what: string) => {
    try { fn(); check(`${what} is refused`, false, 'it was accepted'); }
    catch { check(`${what} is refused`, true); }
  };
  await refuses(() => resolveReportDate('04-10-2026'), 'a date in the wrong form');
  await refuses(() => resolveReportDate(''), 'a missing date');
  await refuses(() => resolveSegment('B2X'), 'an unknown segment');
  check('a segment is accepted in any case', resolveSegment('b2c') === 'B2C');

  /* ---- The document ---- */
  const pdf = await buildDailyReportPdf(b2b);
  check('the PDF renders', pdf.length > 1000, `${pdf.length} bytes`);
  check('and it is a PDF', pdf.subarray(0, 5).toString() === '%PDF-', pdf.subarray(0, 5).toString());

  const emptyPdf = await buildDailyReportPdf(empty);
  check('an empty day still renders a document that says so',
    emptyPdf.length > 1000, `${emptyPdf.length} bytes`);

  check('the file is named for its day and its segment',
    dailyReportFileName(b2b, 'pdf')
      === `DailyReport_B2B_${date.slice(8, 10)}-${date.slice(5, 7)}-${date.slice(0, 4)}.pdf`,
    dailyReportFileName(b2b, 'pdf'));

  console.log(`\n  B2B: ${b2b.totals.order_count} order(s), basic ${b2b.totals.basic_amount}, `
    + `CGST ${b2b.totals.cgst}, SGST ${b2b.totals.sgst}`);
  console.log(`  B2C: ${b2c.totals.order_count} order(s), basic ${b2c.totals.basic_amount}, `
    + `CGST ${b2c.totals.cgst}, SGST ${b2c.totals.sgst}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
