/**
 * DATE RANGE INVOICES, AND DELETING THEM.
 *
 * A date-range invoice holds its days back from the billing cycle invoice
 * that covers them, so they are not billed twice; deleting it hands those
 * days back. This issues a real range invoice over one day inside a month
 * that has orders, watches the cycle invoice shrink, deletes it, and watches
 * the day return.
 *
 * EVERYTHING IT WRITES, IT REMOVES. The invoice row, the serial claim and the
 * temporary receipt are all deleted in the `finally`, and the shared counter
 * is put back to the value it held on entry, so the next real invoice takes
 * the number it would have taken had this never run.
 */
import { query } from '../src/config/database';
import { buildInvoice } from '../src/services/gstInvoice.service';
import {
  recordInvoice,
  deleteInvoiceForBusiness,
  getInvoiceForBusiness,
} from '../src/services/invoiceHistory.service';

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

async function counter(): Promise<number> {
  const r = await query<{ next_value: number }>(
    `SELECT next_value FROM invoice_number_sequence WHERE id = 1`
  );
  return r.rows.length > 0 ? Number(r.rows[0].next_value) : 1;
}

/** The orders a cycle invoice would bill, as a count and a subtotal. */
async function cycleInvoice(businessId: string, from: string, to: string) {
  const inv = await buildInvoice(businessId, from, to, 'hotel');
  return { orders: inv.orders.length, subtotal: inv.totals.subtotal };
}

async function main() {
  console.log('\nDATE RANGE INVOICE AND DELETE\n');

  /*
   * The busiest month of the busiest business, and the day inside it that
   * has the fewest orders, so the day taken out is unambiguous.
   */
  const pick = await query<{ business_id: string; day: string; month_from: string; month_to: string }>(
    `SELECT bu.business_id,
            DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, '+00:00', '+05:30')), '%Y-%m-%d') AS day,
            DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, '+00:00', '+05:30')), '%Y-%m-01') AS month_from,
            DATE_FORMAT(LAST_DAY(DATE(CONVERT_TZ(o.created_at, '+00:00', '+05:30'))), '%Y-%m-%d') AS month_to
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE o.status <> 'CANCELLED' AND o.laundry_type = 'hotel'
      GROUP BY bu.business_id, day, month_from, month_to
      ORDER BY COUNT(*) ASC, day DESC
      LIMIT 1`,
    []
  );
  const target = pick.rows[0];
  if (!target) {
    console.log('  SKIP  no hotel orders to bill');
    return;
  }
  const businessId = String(target.business_id);
  console.log(
    `  business #${businessId}, billing ${target.day} out of ` +
      `${target.month_from}..${target.month_to}\n`
  );

  const beforeCounter = await counter();
  const beforeCycle = await cycleInvoice(businessId, target.month_from, target.month_to);
  check('the month bills the day to begin with', beforeCycle.orders > 0,
    `${beforeCycle.orders} order(s), subtotal ${beforeCycle.subtotal}`);

  let invoiceId: string | null = null;
  try {
    /* -- ISSUE THE RANGE INVOICE -- */
    const range = await buildInvoice(
      businessId, target.day, target.day, 'hotel', undefined, true, false, true
    );
    await recordInvoice(range, { generatedBy: null });

    check('the range invoice takes the next shared number',
      range.invoice_number === `SWCH/INV/${beforeCounter}`, range.invoice_number);
    check('and it is recorded as a shared serial, not a per-business one',
      range.invoice_serial_scope === 'shared' && range.invoice_serial === beforeCounter,
      `${range.invoice_serial_scope} ${range.invoice_serial}`);

    const stored = await query<{ id: number; serial: number | null; business_serial: number | null; billing_cycle: string }>(
      `SELECT id, serial, business_serial, billing_cycle FROM business_invoices
        WHERE business_id = ? AND invoice_number = ?`,
      [businessId, range.invoice_number]
    );
    const row = stored.rows[0];
    check('the row exists', !!row, row ? `id ${row.id}` : 'missing');
    if (!row) return;
    invoiceId = String(row.id);
    check('its number is in the shared column, under the unique key',
      Number(row.serial) === beforeCounter && row.business_serial === null,
      `serial ${row.serial}, business_serial ${row.business_serial}`);
    check('and it is recorded as a CUSTOM period, so no cycle invoice can adopt it',
      row.billing_cycle === 'CUSTOM', row.billing_cycle);

    /* -- THE MONTH NO LONGER BILLS THAT DAY -- */
    const during = await cycleInvoice(businessId, target.month_from, target.month_to);
    check('the cycle invoice drops the billed day',
      during.orders === beforeCycle.orders - range.orders.length,
      `${beforeCycle.orders} -> ${during.orders} (the range invoice has ${range.orders.length})`);
    check('and its subtotal drops by exactly that day',
      Math.abs((beforeCycle.subtotal - during.subtotal) - range.totals.subtotal) < 0.01,
      `${beforeCycle.subtotal} - ${during.subtotal} = ${(beforeCycle.subtotal - during.subtotal).toFixed(2)}, ` +
        `day is ${range.totals.subtotal}`);

    /* -- A PAID INVOICE IS NOT DELETABLE -- */
    await query(
      `INSERT INTO business_payment_receipts
         (receipt_number, business_id, invoice_number, invoice_period_from,
          invoice_period_to, payment_date, payment_type)
       VALUES (?, ?, ?, ?, ?, ?, 'CASH')`,
      [`SMOKE/${Date.now()}`, businessId, range.invoice_number, target.day, target.day, target.day]
    );
    let refused = '';
    try {
      await deleteInvoiceForBusiness(businessId, invoiceId);
    } catch (e: any) {
      refused = e.message;
    }
    check('an invoice with a payment against it is refused',
      refused.includes('payment recorded'), refused || 'it was deleted');
    await query(`DELETE FROM business_payment_receipts WHERE receipt_number LIKE 'SMOKE/%'`);

    /* -- DELETE IT, AND THE DAY COMES BACK -- */
    await deleteInvoiceForBusiness(businessId, invoiceId);
    const gone = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM business_invoices WHERE id = ?`, [invoiceId]
    );
    check('the invoice is gone', Number(gone.rows[0].n) === 0);
    invoiceId = null;

    const claim = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM invoice_serial_claims
        WHERE business_id = ? AND period_from = ? AND period_to = ?`,
      [businessId, target.day, target.day]
    );
    check('and so is the number it had reserved', Number(claim.rows[0].n) === 0);

    let reopened = '';
    try {
      await getInvoiceForBusiness(businessId, String(row.id));
    } catch (e: any) {
      reopened = e.message;
    }
    check('it cannot be reopened', reopened === 'Invoice not found', reopened);

    const after = await cycleInvoice(businessId, target.month_from, target.month_to);
    check('the cycle invoice bills that day again',
      after.orders === beforeCycle.orders && Math.abs(after.subtotal - beforeCycle.subtotal) < 0.01,
      `${after.orders} order(s), subtotal ${after.subtotal}`);
  } finally {
    if (invoiceId) {
      await query(`DELETE FROM business_invoices WHERE id = ?`, [invoiceId]);
    }
    await query(`DELETE FROM business_payment_receipts WHERE receipt_number LIKE 'SMOKE/%'`);
    await query(
      `DELETE FROM invoice_serial_claims WHERE business_id = ? AND period_from = ? AND period_to = ?`,
      [businessId, target.day, target.day]
    );
    await query(`UPDATE invoice_number_sequence SET next_value = ? WHERE id = 1`, [beforeCounter]);
    check('the shared counter was restored', (await counter()) === beforeCounter,
      `at ${await counter()}`);
    const left = await cycleInvoice(businessId, target.month_from, target.month_to);
    check('and the month is exactly as it was found',
      left.orders === beforeCycle.orders && Math.abs(left.subtotal - beforeCycle.subtotal) < 0.01,
      `${left.orders} order(s), subtotal ${left.subtotal}`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
