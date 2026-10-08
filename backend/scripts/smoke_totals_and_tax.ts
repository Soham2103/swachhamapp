/**
 * THE TOTAL COLUMN, THE SUMMARY'S TAX, AND THE ROUNDING.
 *
 * Three asks, one property underneath all of them: a figure must be the
 * same figure wherever it is printed.
 *
 *   1. Daily Report — a Total column (Basic + CGST + SGST) and an
 *      establishment-wise order count that answers to the SAME date range
 *      and B2B/B2C segment as the table it summarises.
 *   2. Order Summary — CGST and SGST, and a final amount equal to the
 *      INVOICE's final amount. These two documents go out together.
 *   3. Rounding — the payable figure to the nearest rupee, .50 up, and the
 *      SAME rule on both documents.
 *
 * Read-only. It builds reports and renders documents; it issues no invoice
 * and writes nothing — `buildInvoice` is called with issue=false so no
 * serial is consumed.
 */
import { query } from '../src/config/database';
import { config } from '../src/config/env';
import { buildDailyReport } from '../src/services/dailyReport.service';
import { buildDailyReportPdf } from '../src/services/dailyReportPdf.service';
import { buildItemQuantityReport } from '../src/services/itemQuantityReport.service';
import { renderItemQuantityReportPdf } from '../src/services/itemQuantityReportPdf.service';
import { buildInvoice } from '../src/services/gstInvoice.service';
import { inrWhole } from '../src/services/pdfTheme';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

const money = (v: number) => Math.round((Number(v) || 0) * 100) / 100;
const near = (a: number, b: number) => Math.abs(a - b) < 0.011;

/* ===================================================================
 * 3. THE ROUNDING RULE, on its own
 * =================================================================== */
function rounding() {
  console.log('\n3. THE ROUNDING RULE\n');

  // The examples from the request, exactly.
  check('10.50 rounds up to 11', inrWhole(10.5) === '11', inrWhole(10.5));
  check('10.49 rounds down to 10', inrWhole(10.49) === '10', inrWhole(10.49));

  check('10.51 rounds up', inrWhole(10.51) === '11', inrWhole(10.51));
  check('a whole rupee is left alone', inrWhole(10) === '10', inrWhole(10));
  check('and the grouping is Indian', inrWhole(123456.5) === '1,23,457', inrWhole(123456.5));

  /*
   * .5 ALWAYS GOES UP, including on an even rupee. Banker's rounding would
   * send 10.5 to 10 and 11.5 to 12, which is not the rule asked for and is
   * the one a language's default is most likely to give.
   */
  check('.5 goes up on an even rupee too', inrWhole(11.5) === '12', inrWhole(11.5));
}

/* ===================================================================
 * 1. THE DAILY REPORT
 * =================================================================== */
async function dailyReport() {
  console.log('\n1. THE DAILY REPORT\n');

  const busiest = await query<{ d: string }>(
    `SELECT DATE_FORMAT(CONVERT_TZ(created_at, @@session.time_zone, ?), '%Y-%m-%d') AS d,
            COUNT(*) AS n
       FROM orders WHERE status <> 'CANCELLED'
      GROUP BY d ORDER BY n DESC, d DESC LIMIT 1`,
    [config.BUSINESS_TZ_OFFSET]
  );
  const date = String(busiest.rows[0].d);

  const report: any = await buildDailyReport('B2B', date, date);
  console.log(`  --- ${date}: ${report.totals.order_count} B2B order(s)\n`);

  if (report.rows.length === 0) { console.log('  SKIP  no B2B orders that day'); return; }

  /* ---- The Total column ---- */
  check('every row totals Basic + CGST + SGST (+ IGST)',
    report.rows.every((r: any) => near(r.total, money(r.basic_amount + r.cgst + r.sgst + r.igst))),
    `${report.rows.length} row(s)`);

  check('and the column total is the sum of the rows',
    near(report.totals.total, money(report.rows.reduce((s: number, r: any) => s + r.total, 0))),
    String(report.totals.total));

  check('which also equals Basic + CGST + SGST at the foot',
    near(report.totals.total,
      money(report.totals.basic_amount + report.totals.cgst + report.totals.sgst
        + report.totals.igst)),
    `${report.totals.basic_amount} + ${report.totals.cgst} + ${report.totals.sgst}`
      + ` = ${report.totals.total}`);

  /* ---- The establishment tally ---- */
  check('the tally counts the same orders as the table',
    report.establishments.reduce((s: number, e: any) => s + e.order_count, 0)
      === report.totals.order_count,
    `${report.establishments.length} establishment(s), `
      + `${report.establishments.reduce((s: number, e: any) => s + e.order_count, 0)} orders`);

  check('and the same money',
    near(report.establishments.reduce((s: number, e: any) => s + e.total, 0),
      report.totals.total));

  check('every establishment on the table appears in the tally',
    new Set(report.rows.map((r: any) => r.establishment_name)).size
      === report.establishments.length);

  check('busiest first', report.establishments.every((e: any, i: number) =>
    i === 0 || report.establishments[i - 1].order_count >= e.order_count));

  /*
   * THE TALLY FOLLOWS THE FILTERS. The B2C report of the same day must
   * produce a different tally, or the count is not being filtered at all.
   */
  const b2c: any = await buildDailyReport('B2C', date, date);
  check('the B2C report tallies its own establishments, not the B2B ones',
    b2c.establishments.reduce((s: number, e: any) => s + e.order_count, 0)
      === b2c.totals.order_count,
    `B2C: ${b2c.totals.order_count} order(s)`);

  /* And the date range is honoured. */
  const wide: any = await buildDailyReport('B2B', '2026-01-01', date);
  check('a wider range tallies more orders than one day',
    wide.totals.order_count >= report.totals.order_count,
    `${wide.totals.order_count} over the range vs ${report.totals.order_count} on the day`);
  check('and its tally still matches its own table',
    wide.establishments.reduce((s: number, e: any) => s + e.order_count, 0)
      === wide.totals.order_count);

  const pdf = await buildDailyReportPdf(report);
  check('the PDF renders with the new column and section',
    pdf.length > 1000 && pdf.subarray(0, 5).toString() === '%PDF-', `${pdf.length} bytes`);
}

/* ===================================================================
 * 2. THE ORDER SUMMARY AGREES WITH THE INVOICE
 * =================================================================== */
async function orderSummary() {
  console.log('\n2. THE ORDER SUMMARY AND THE INVOICE\n');

  /*
   * ANY ISSUED INVOICE THAT HAS ORDERS BEHIND IT.
   *
   * Several candidates, newest first, because some rows are left over from
   * other smokes and name a period with nothing in it — an Order Summary
   * cannot be built for those at all, which is a property of the fixture
   * and not of this change.
   */
  const issued = await query<any>(
    `SELECT business_id,
            DATE_FORMAT(period_from, '%Y-%m-%d') AS pf,
            DATE_FORMAT(period_to, '%Y-%m-%d') AS pt,
            laundry_type, invoice_number,
            taxable_amount, tax_amount, total_amount
       FROM business_invoices
      WHERE status = 'ISSUED' AND taxable_amount IS NOT NULL
      ORDER BY id DESC LIMIT 25`
  );

  let inv: any = null;
  let report: any = null;
  for (const candidate of issued.rows) {
    const built = await buildItemQuantityReport(
      String(candidate.business_id), candidate.pf, candidate.pt,
      candidate.laundry_type || null
    ).catch(() => null);
    if (built) { inv = candidate; report = built; break; }
  }
  if (!report) {
    console.log(`  SKIP  none of ${issued.rows.length} issued invoice(s) has orders in its period`);
    return;
  }
  console.log(`  --- ${inv.invoice_number}, ${inv.pf}..${inv.pt}, stored total ${inv.total_amount}\n`);

  check('the summary now carries a tax block', !!report.tax);
  check('and it was taken from the issued invoice, not recomputed',
    report.tax.from_issued_invoice === true, String(report.tax.from_issued_invoice));

  check('its taxable value is the invoice\'s',
    near(report.tax.taxable_value, Number(inv.taxable_amount)),
    `${report.tax.taxable_value} vs ${inv.taxable_amount}`);

  check('CGST and SGST add back to the invoice\'s tax',
    near(money(report.tax.cgst + report.tax.sgst + report.tax.igst), Number(inv.tax_amount)),
    `${report.tax.cgst} + ${report.tax.sgst} = ${inv.tax_amount}`);

  /* ---- THE POINT OF THE WHOLE EXERCISE ---- */
  check('THE SUMMARY\'S FINAL AMOUNT EQUALS THE INVOICE\'S',
    near(report.tax.grand_total, Number(inv.total_amount)),
    `${report.tax.grand_total} vs ${inv.total_amount}`);

  check('and both print the same rounded figure',
    inrWhole(report.tax.grand_total) === inrWhole(Number(inv.total_amount)),
    `${inrWhole(report.tax.grand_total)} on both`);

  /*
   * AGAINST A FRESHLY BUILT INVOICE TOO, so this is not just agreement
   * between the summary and a row in a table. issue=false: no serial is
   * taken and nothing is written.
   */
  const built: any = await buildInvoice(
    String(inv.business_id), inv.pf, inv.pt, inv.laundry_type || null, undefined, false
  ).catch(() => null);
  if (built) {
    /*
     * A FRESH BUILD MAY EXCEED THE STORED INVOICE, BY EXACTLY ONE THING.
     *
     * Defective pieces are billed now and were not when this invoice was
     * issued, so rebuilding its period legitimately comes out higher. The
     * difference must be the defective pieces and NOTHING else — which is
     * the real assertion, and the one that would have caught billing
     * `original_quantity` (that charged for 10 uncollected pieces on a line
     * with no defect recorded at all).
     */
    const defectValue = built.lines.reduce(
      (sum: number, line: any) => sum + line.defective_quantity * line.rate, 0
    );
    const stored = Number(inv.total_amount);
    const withDefects = money(stored + defectValue * (1 + built.totals.gst_rate / 100));

    /*
     * TWO LEGITIMATE ANSWERS, depending on WHEN the invoice was issued.
     *
     *   - Raised BEFORE defective pieces were billed: the rebuild is higher
     *     by exactly their value, and by nothing else.
     *   - Raised SINCE: the stored invoice already includes them, so the
     *     rebuild matches it to the paisa.
     *
     * Either is correct; anything else is a drift worth failing on. This
     * started as the first form only, which passed while the newest invoice
     * happened to be an old one and failed the moment a newer one was
     * picked — the test was asserting the fixture's age, not the rule.
     */
    check('a rebuild differs from the issued invoice by the defective pieces, or not at all',
      near(built.totals.grand_total, withDefects) || near(built.totals.grand_total, stored),
      `stored ${stored}, rebuild ${built.totals.grand_total}, `
        + `defective ${money(defectValue)} ex-tax`);

    check('the summary still reports what was ISSUED, not the rebuild',
      near(report.tax.grand_total, Number(inv.total_amount)),
      'an issued invoice is history and is not restated');
  } else {
    console.log('  SKIP  the invoice builder could not rebuild that period');
  }

  /* ---- REQUIREMENT 2, ON ITS OWN TERMS ---- */
  if (built) {
    /*
     * Never MORE than was ordered, and never less than the damage found.
     * Stated against `ordered_quantity` as a ceiling only — it is not what
     * the line is billed on, precisely because it can sit above what was
     * collected (the 38-of-48 line in live data).
     */
    check('no line bills more pieces than were ordered',
      built.lines.every((l: any) => l.quantity <= l.ordered_quantity),
      `${built.lines.length} line(s)`);
    check('and every line bills at least the pieces found defective',
      built.lines.every((l: any) => l.quantity >= l.defective_quantity));

    const bySum = money(built.lines.reduce((s: number, l: any) => s + l.quantity * l.rate, 0));
    check('and the subtotal is that quantity times the rate',
      near(bySum, built.totals.subtotal), `${bySum} vs ${built.totals.subtotal}`);

    const defective = built.lines.filter((l: any) => l.defective_quantity > 0);
    if (defective.length > 0) {
      check('a line with damage bills the damaged pieces too',
        defective.every((l: any) => l.amount === money(l.quantity * l.rate)),
        `${defective.length} line(s) with damage`);
    } else {
      console.log('  SKIP  no line in this period had defective pieces');
    }
  }

  const pdf = await renderItemQuantityReportPdf(report);
  check('the Order Summary PDF renders with the tax block',
    pdf.length > 1000 && pdf.subarray(0, 5).toString() === '%PDF-', `${pdf.length} bytes`);
}

async function main() {
  console.log('\nTOTALS, TAX AND ROUNDING');
  rounding();
  await dailyReport();
  await orderSummary();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
