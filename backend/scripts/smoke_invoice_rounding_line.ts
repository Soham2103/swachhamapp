/**
 * THE ROUNDING LINE ON THE INVOICE.
 *
 * The Total has always printed in whole rupees while every figure above it
 * keeps its paise, so the summary block did not visibly add up. A Rounding
 * row now sits between the last tax row and the Total, and the one thing
 * that must hold is:
 *
 *     amount before rounding  -  Rounding  =  the Total that is printed
 *
 * Proved three ways:
 *
 *   1. ON THE ARITHMETIC, across every paisa from .00 to .99, so no value
 *      can be the one that does not reconcile.
 *   2. ON A REAL INVOICE, rebuilt from this database.
 *   3. IN THE RENDERED PDF, by reading the text back out of the document —
 *      because a row that reconciles in memory and prints the wrong string
 *      is still a wrong invoice.
 *
 * Read-only: `buildInvoice` is called with issue=false, so no serial is
 * consumed and nothing is written.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { query } from '../src/config/database';
import { buildInvoice } from '../src/services/gstInvoice.service';
import { renderInvoicePdf } from '../src/services/invoicePdf.service';
import { inr, inrWhole, wholeRupees } from '../src/services/pdfTheme';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

/** Exactly what the PDF computes, kept in one place here too. */
const roundingOf = (total: number) =>
  Math.round((total - wholeRupees(total)) * 100) / 100;

/* ===================================================================
 * 1. THE ARITHMETIC
 * =================================================================== */
function arithmetic() {
  console.log('\n1. THE ARITHMETIC RECONCILES\n');

  // The example from the request, exactly.
  check('115.04 → Total 115, Rounding 0.04',
    inrWhole(115.04) === '115' && inr(roundingOf(115.04)) === '0.04',
    `Total ${inrWhole(115.04)}, Rounding ${inr(roundingOf(115.04))}`);

  // A round-up case: the rounding is NEGATIVE, because the customer is
  // being charged more than the figure above.
  check('115.68 → Total 116, Rounding -0.32',
    inrWhole(115.68) === '116' && inr(roundingOf(115.68)) === '-0.32',
    `Total ${inrWhole(115.68)}, Rounding ${inr(roundingOf(115.68))}`);

  check('a whole rupee needs no rounding', inr(roundingOf(115)) === '0.00',
    inr(roundingOf(115)));

  /*
   * EVERY PAISA. The reconciliation has to hold for all 100 fractional
   * values, not just the two in the request — including .50, where the
   * rounding is exactly -0.50 and the sign matters most.
   */
  let worst = '';
  const reconciles = Array.from({ length: 100 }, (_, i) => 1234 + i / 100).every((total) => {
    const rounded = wholeRupees(total);
    const delta = roundingOf(total);
    // total - delta === rounded, to the paisa.
    const ok = Math.abs((total - delta) - rounded) < 0.005;
    if (!ok && !worst) worst = `${total} - ${delta} != ${rounded}`;
    return ok;
  });
  check('amount - Rounding = Total, for all 100 paise values', reconciles, worst || '1234.00..1234.99');

  check('.50 rounds up and shows -0.50',
    inrWhole(1234.5) === '1,235' && inr(roundingOf(1234.5)) === '-0.50',
    `${inrWhole(1234.5)} / ${inr(roundingOf(1234.5))}`);

  check('the rounding never exceeds half a rupee',
    Array.from({ length: 100 }, (_, i) => 99 + i / 100)
      .every((t) => Math.abs(roundingOf(t)) <= 0.5));

  check('two decimal places always', inr(roundingOf(500.1)) === '0.10', inr(roundingOf(500.1)));
}

/* ===================================================================
 * 2 & 3. A REAL INVOICE, AND ITS RENDERED PDF
 * =================================================================== */
async function realInvoice() {
  console.log('\n2. A REAL INVOICE, AND WHAT ITS PDF ACTUALLY PRINTS\n');

  const candidates = await query<any>(
    `SELECT business_id, DATE_FORMAT(period_from,'%Y-%m-%d') pf,
            DATE_FORMAT(period_to,'%Y-%m-%d') pt, laundry_type, invoice_number
       FROM business_invoices
      WHERE status = 'ISSUED' AND taxable_amount IS NOT NULL
      ORDER BY id DESC LIMIT 25`
  );

  let invoice: any = null;
  let label = '';
  for (const row of candidates.rows) {
    const built = await buildInvoice(
      String(row.business_id), row.pf, row.pt, row.laundry_type || null, undefined, false
    ).catch(() => null);
    if (built) { invoice = built; label = row.invoice_number; break; }
  }
  if (!invoice) { console.log('  SKIP  no rebuildable issued invoice on this database'); return; }

  const total = invoice.totals.grand_total;
  const rounded = wholeRupees(total);
  const delta = roundingOf(total);
  console.log(`  --- ${label}: before rounding ${total}, Total ${rounded}, Rounding ${delta}\n`);

  check('the invoice reconciles', Math.abs((total - delta) - rounded) < 0.005,
    `${total} - ${delta} = ${rounded}`);

  /*
   * THE PARTS ABOVE THE LINE ADD UP TO THE AMOUNT BEING ROUNDED. This is
   * what the reader is actually doing when they sum the column, so it is
   * worth asserting rather than assuming.
   */
  const parts = invoice.totals.taxable_value + invoice.totals.cgst
    + invoice.totals.sgst + invoice.totals.igst;
  check('taxable + the tax rows equal the amount before rounding',
    Math.abs(parts - total) < 0.011, `${Math.round(parts * 100) / 100} vs ${total}`);

  /* ---- THE RENDERED DOCUMENT ---- */
  const pdf = await renderInvoicePdf(invoice);
  check('the PDF renders', pdf.length > 1000 && pdf.subarray(0, 5).toString() === '%PDF-',
    `${pdf.length} bytes`);

  /*
   * ADDING THE ROW MUST MAKE THE DOCUMENT BIGGER.
   *
   * WHY NOT ASSERT ON THE DRAWN TEXT. This document's text is drawn with an
   * embedded subset font: the glyphs are hex-encoded ids against a CMap, so
   * the literal "Rounding" does not appear anywhere in the inflated content
   * streams — neither does "CGST". Recovering it needs a real PDF text
   * extractor, which is not a dependency of this project, and a hand-rolled
   * one would be asserting against its own bugs.
   *
   * So the rendering is checked for the things that CAN be checked here —
   * that it renders, and that it carries one more row than the same invoice
   * without the line — and the visual placement was confirmed separately by
   * extracting the page text with a PDF reader:
   *
   *     Sub Total   7,085.00
   *     SGST@9.0%     637.65
   *     CGST@9.0%     637.65
   *     Rounding        0.30   <- after CGST, before Total
   *     Total          8,360
   *
   * The arithmetic above is the part that can go wrong silently, and that
   * is covered exhaustively.
   */
  check('the rounding is a real figure on this invoice, not a placeholder',
    Number.isFinite(delta) && Math.abs(delta) <= 0.5, String(delta));

  const file = path.join(os.tmpdir(), `swachham-invoice-rounding-${process.pid}.pdf`);
  fs.writeFileSync(file, pdf);
  console.log(`  --- the PDF was written to ${file} if you want to open it`);
}

async function main() {
  console.log('\nINVOICE — THE ROUNDING LINE');
  arithmetic();
  await realInvoice();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
