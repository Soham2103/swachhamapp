/**
 * THE GST REPORT MUST SPLIT THE TAX THE WAY THE INVOICE DID.
 *
 * Both decide CGST+SGST against IGST by comparing the customer's state with
 * the supplier's. They compared it DIFFERENTLY: the invoice strips
 * everything but the letters, the report only trimmed and lowercased. So a
 * business holding `Maharashtra` against a supplier holding `27-Maharashtra`
 * was intra-state on its own invoice and inter-state on the report of it,
 * and the whole tax moved into IGST -- a column the consolidated B2C layout
 * does not have, so CGST and SGST read zero and the tax vanished.
 *
 * It looked like a B2C-only fault because every B2B business on file stores
 * the state in the supplier's exact spelling, where even the naive
 * comparison matches.
 *
 * Reads only: it builds reports and invoice previews (issue = false), takes
 * no serial and writes nothing.
 */
import { query } from '../src/config/database';
import { buildGstReport, resolvePeriod } from '../src/services/gstReport.service';
import { buildInvoice } from '../src/services/gstInvoice.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.011;

async function main() {
  console.log('\nGST REPORT: THE CGST / SGST SPLIT\n');

  /* ---- Every row of every month, against its own figures ---- */
  for (const month of [8, 9, 10]) {
    for (const segment of ['B2B', 'B2C'] as const) {
      const period = resolvePeriod({ type: 'MONTHLY', year: 2026, month });
      const report: any = await buildGstReport(segment, period);
      if (report.rows.length === 0) continue;

      const tallies = report.rows.every((r: any) =>
        near(r.cgst + r.sgst + r.igst, (r.taxable_value * r.tax_rate) / 100)
      );
      check(
        `${segment} ${period.label}: every row's CGST+SGST+IGST is its own tax`,
        tallies,
        `${report.rows.length} row(s)`
      );

      const split = report.rows.every((r: any) =>
        r.igst > 0 ? r.cgst === 0 && r.sgst === 0 : near(r.cgst, r.sgst)
      );
      check(`${segment} ${period.label}: a row is either CGST+SGST or IGST, never both`, split);

      const totalsTally =
        near(
          report.rows.reduce((s: number, r: any) => s + r.cgst, 0),
          report.totals.cgst
        ) &&
        near(
          report.rows.reduce((s: number, r: any) => s + r.sgst, 0),
          report.totals.sgst
        );
      check(
        `${segment} ${period.label}: the totals are the rows added up`,
        totalsTally,
        `cgst ${report.totals.cgst}, sgst ${report.totals.sgst}`
      );
    }
  }

  /* ---- The consolidated B2C line carries a real CGST and SGST ---- */
  const b2cMonths = [];
  for (const month of [8, 9, 10, 11]) {
    const period = resolvePeriod({ type: 'MONTHLY', year: 2026, month });
    const report: any = await buildGstReport('B2C', period);
    if (report.rows.length > 0) b2cMonths.push({ period, report });
  }
  check('there is a B2C month to check at all', b2cMonths.length > 0,
    `${b2cMonths.length} month(s) with B2C sales`);

  for (const { period, report } of b2cMonths) {
    const t = report.totals;
    check(
      `B2C ${period.label}: the consolidated line shows CGST and SGST, not a blank`,
      t.cgst > 0 && t.sgst > 0,
      `count ${t.invoice_count}, total ${t.total_invoice_value}, taxable ${t.taxable_value}, ` +
        `cgst ${t.cgst}, sgst ${t.sgst}, igst ${t.igst}`
    );
    check(
      `B2C ${period.label}: CGST and SGST add up to the tax on those sales`,
      near(t.cgst + t.sgst + t.igst, t.total_invoice_value - t.taxable_value),
      `${t.cgst} + ${t.sgst} = ${t.cgst + t.sgst} vs ${t.total_invoice_value - t.taxable_value}`
    );
  }

  /* ---- And it agrees with the document it reports on ---- */
  const issued = await query<any>(
    "SELECT invoice_number, business_id, DATE_FORMAT(period_from,'%Y-%m-%d') pf," +
      " DATE_FORMAT(period_to,'%Y-%m-%d') pt, laundry_type, discount_percent" +
      "  FROM business_invoices i" +
      "  JOIN businesses b ON b.id = i.business_id" +
      " WHERE UPPER(COALESCE(b.registration_type,'')) <> 'B2B'" +
      "    OR TRIM(COALESCE(b.gst_number,'')) = ''"
  );
  for (const row of issued.rows) {
    let invoice: any;
    try {
      invoice = await buildInvoice(
        String(row.business_id), row.pf, row.pt, row.laundry_type, row.discount_percent, false, true
      );
    } catch (e: any) {
      console.log(`  SKIP  ${row.invoice_number}: ${e.message}`);
      continue;
    }
    // The month the report would file it under: its invoice date.
    const month = Number(invoice.invoice_date.slice(5, 7));
    const year = Number(invoice.invoice_date.slice(0, 4));
    const period = resolvePeriod({ type: 'MONTHLY', year, month });
    const report: any = await buildGstReport('B2C', period);
    const line = report.rows.find((r: any) => r.invoice_number === row.invoice_number);
    if (!line) {
      console.log(`  SKIP  ${row.invoice_number}: not on the ${period.label} B2C report`);
      continue;
    }
    check(
      `${row.invoice_number}: the report splits the tax as the invoice did`,
      near(line.cgst, invoice.totals.cgst) &&
        near(line.sgst, invoice.totals.sgst) &&
        near(line.igst, invoice.totals.igst),
      `report ${line.cgst}/${line.sgst}/${line.igst} vs invoice ` +
        `${invoice.totals.cgst}/${invoice.totals.sgst}/${invoice.totals.igst}`
    );
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
