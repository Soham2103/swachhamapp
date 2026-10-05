/**
 * A DELETED CYCLE INVOICE HOLDS ITS NUMBER. A DELETED RANGE INVOICE DOES NOT.
 *
 * Deleting an invoice used to retire its number: the claim went with the
 * document and the next invoice for the same period took a fresh one off the
 * shared sequence. For a Date Range invoice that is right. For a BILLING
 * CYCLE invoice it is not — September's invoice for one hotel is one
 * document, and correcting it should not cost it its number.
 *
 * The three conditions reuse is allowed under, and what each is held to:
 *
 *   the deleted invoice was a Billing Cycle one   a CUSTOM row still retires
 *   the same business user                        another business gets a new number
 *   the same billing cycle                        another period gets a new number
 *
 * HOW IT TESTS WITHOUT TOUCHING A REAL INVOICE. It does not delete anything
 * anybody issued. It writes its own `business_invoices` row for a business
 * that exists, on a period far in the past that no real invoice covers, puts
 * it through the REAL `deleteInvoiceForBusiness`, and then asks the REAL
 * `resolveInvoiceNumber` what the next invoice for that identity would be
 * called. The `finally` removes both the row and the reservation.
 *
 * `allocate: false` throughout, so the shared counter is never advanced: the
 * reservation path is what is under test and it returns before any
 * allocation. The counter is read before and after to prove it.
 */
import { query } from '../src/config/database';
import { deleteInvoiceForBusiness } from '../src/services/invoiceHistory.service';
import { resolveInvoiceNumber } from '../src/services/gstInvoice.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

/* A period nothing real covers, so no live invoice can be adopted or
   disturbed. 2019 predates the system. */
const PERIOD = { from: '2019-03-01', to: '2019-03-31' };
const OTHER_PERIOD = { from: '2019-04-01', to: '2019-04-30' };

const probeInvoiceIds: string[] = [];
const probeClaims: Array<[string, string, string, string]> = [];

/** A probe invoice row, as the real generator would have written one. */
async function makeInvoice(opts: {
  businessId: string;
  number: string;
  cycle: string;
  from: string;
  to: string;
  laundryType: string | null;
  serial: number | null;
}): Promise<string> {
  const ins: any = await query(
    `INSERT INTO business_invoices
       (business_id, invoice_number, laundry_type, billing_cycle,
        period_from, period_to, taxable_amount, tax_amount, total_amount,
        status, serial, generated_at, last_generated_at)
     VALUES (?, ?, ?, ?, ?, ?, 100.00, 18.00, 118.00, 'ISSUED', ?, NOW(), NOW())`,
    [opts.businessId, opts.number, opts.laundryType, opts.cycle,
      opts.from, opts.to, opts.serial]
  );
  const id = String(ins.insertId);
  probeInvoiceIds.push(id);
  probeClaims.push([opts.businessId, opts.from, opts.to, opts.laundryType ?? '']);
  return id;
}

async function counterNow(): Promise<number> {
  const r = await query<{ next_value: number }>(
    `SELECT next_value FROM invoice_number_sequence WHERE id = 1`
  );
  return r.rows.length ? Number(r.rows[0].next_value) : 1;
}

async function main() {
  console.log('\nINVOICE NUMBER REUSE AFTER DELETION\n');

  const businesses = await query<{ id: string; name: string }>(
    `SELECT id, name FROM businesses ORDER BY id LIMIT 2`
  );
  if (businesses.rows.length < 2) {
    console.log('  SKIP  need two businesses to test the same-user condition');
    return;
  }
  const [one, two] = businesses.rows.map((b) => String(b.id));
  console.log(`  --- businesses ${one} and ${two}\n`);

  const before = await counterNow();

  /* ============ 1. A CYCLE INVOICE KEEPS ITS NUMBER ============ */
  const cycleId = await makeInvoice({
    businessId: one, number: 'SMOKE/CYCLE/1', cycle: 'MONTHLY',
    from: PERIOD.from, to: PERIOD.to, laundryType: 'hotel', serial: 999001,
  });
  const deleted = await deleteInvoiceForBusiness(one, cycleId);
  check('the cycle invoice is deleted', deleted.invoice_number === 'SMOKE/CYCLE/1');

  const reserved = await query<{ reserved_number: string | null }>(
    `SELECT reserved_number FROM invoice_serial_claims
      WHERE business_id = ? AND period_from = ? AND period_to = ? AND laundry_type = 'hotel'`,
    [one, PERIOD.from, PERIOD.to]
  );
  check('and its number is held against that business, period and type',
    reserved.rows[0]?.reserved_number === 'SMOKE/CYCLE/1',
    String(reserved.rows[0]?.reserved_number));

  const again = await resolveInvoiceNumber(one, PERIOD.from, PERIOD.to, 'hotel', {
    allocate: false,
  });
  check('THE SAME BILLING CYCLE IS HANDED THE SAME NUMBER BACK',
    again.invoiceNumber === 'SMOKE/CYCLE/1', again.invoiceNumber);
  check('and the serial goes back with it, into the column it came from',
    again.serial === 999001 && again.scope === 'shared',
    `serial ${again.serial}, scope ${again.scope}`);

  /*
   * THE PATH GENERATION ACTUALLY TAKES, not only the preview's.
   *
   * `generateGstInvoice` resolves with `allocate: true`. The reservation is
   * read before that flag is consulted, so the two must agree — and if they
   * ever stopped agreeing, the preview would promise one number and the
   * issued document would carry another.
   */
  const issuing = await resolveInvoiceNumber(one, PERIOD.from, PERIOD.to, 'hotel', {
    allocate: true,
  });
  check('issuing for real returns the held number too, not just the preview',
    issuing.invoiceNumber === 'SMOKE/CYCLE/1' && issuing.serial === 999001,
    `${issuing.invoiceNumber}, serial ${issuing.serial}`);
  check('and it takes nothing from the sequence to do it',
    (await counterNow()) === before, `counter ${await counterNow()}`);

  /* ---- but only for that business, period and type ---- */
  const otherBusiness = await resolveInvoiceNumber(two, PERIOD.from, PERIOD.to, 'hotel', {
    allocate: false,
  });
  check('ANOTHER BUSINESS does not get it',
    otherBusiness.invoiceNumber !== 'SMOKE/CYCLE/1', otherBusiness.invoiceNumber);

  const otherPeriod = await resolveInvoiceNumber(one, OTHER_PERIOD.from, OTHER_PERIOD.to, 'hotel', {
    allocate: false,
  });
  check('ANOTHER BILLING CYCLE does not get it',
    otherPeriod.invoiceNumber !== 'SMOKE/CYCLE/1', otherPeriod.invoiceNumber);

  const otherType = await resolveInvoiceNumber(one, PERIOD.from, PERIOD.to, 'guest', {
    allocate: false,
  });
  check('and the GUEST invoice for the same cycle does not get the HOTEL one\'s number',
    otherType.invoiceNumber !== 'SMOKE/CYCLE/1', otherType.invoiceNumber);

  /* ============ 2. A DATE RANGE INVOICE RETIRES ITS NUMBER ============ */
  const rangeId = await makeInvoice({
    businessId: one, number: 'SMOKE/RANGE/1', cycle: 'CUSTOM',
    from: '2019-05-02', to: '2019-05-09', laundryType: 'hotel', serial: 999002,
  });
  await query(
    `INSERT INTO invoice_serial_claims
       (business_id, period_from, period_to, laundry_type, shared_serial)
     VALUES (?, '2019-05-02', '2019-05-09', 'hotel', 999002)
     ON DUPLICATE KEY UPDATE shared_serial = VALUES(shared_serial)`,
    [one]
  );
  await deleteInvoiceForBusiness(one, rangeId);

  const rangeClaim = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM invoice_serial_claims
      WHERE business_id = ? AND period_from = '2019-05-02' AND period_to = '2019-05-09'`,
    [one]
  );
  check('a deleted DATE RANGE invoice takes its claim with it',
    Number(rangeClaim.rows[0].n) === 0, `${rangeClaim.rows[0].n} claim(s) left`);

  const rangeAgain = await resolveInvoiceNumber(one, '2019-05-02', '2019-05-09', 'hotel', {
    allocate: false,
    custom: true,
  });
  check('so the same date range does NOT get the deleted number back',
    rangeAgain.invoiceNumber !== 'SMOKE/RANGE/1', rangeAgain.invoiceNumber);

  /* ============ 3. AN INVOICE WITH NO SERIAL — the eight legacy rows ============ */
  const legacyId = await makeInvoice({
    businessId: one, number: 'SWC/INV/0047/20190601-20190630/HOTEL', cycle: 'MONTHLY',
    from: '2019-06-01', to: '2019-06-30', laundryType: 'hotel', serial: null,
  });
  await deleteInvoiceForBusiness(one, legacyId);
  const legacyAgain = await resolveInvoiceNumber(one, '2019-06-01', '2019-06-30', 'hotel', {
    allocate: false,
  });
  check('a pre-counter number, which no serial can rebuild, still comes back whole',
    legacyAgain.invoiceNumber === 'SWC/INV/0047/20190601-20190630/HOTEL',
    legacyAgain.invoiceNumber);
  check('and it claims no serial, because it never had one',
    legacyAgain.serial === null && legacyAgain.scope === 'none',
    `serial ${legacyAgain.serial}, scope ${legacyAgain.scope}`);

  /* ============ 4. A LIVE INVOICE STILL ANSWERS FIRST ============ */
  const liveId = await makeInvoice({
    businessId: one, number: 'SMOKE/LIVE/1', cycle: 'MONTHLY',
    from: '2019-07-01', to: '2019-07-31', laundryType: 'hotel', serial: 999003,
  });
  await query(
    `INSERT INTO invoice_serial_claims
       (business_id, period_from, period_to, laundry_type, shared_serial, reserved_number)
     VALUES (?, '2019-07-01', '2019-07-31', 'hotel', 999004, 'SMOKE/STALE/1')
     ON DUPLICATE KEY UPDATE reserved_number = VALUES(reserved_number)`,
    [one]
  );
  const live = await resolveInvoiceNumber(one, '2019-07-01', '2019-07-31', 'hotel', {
    allocate: false,
  });
  check('a reservation can never override an invoice that still exists',
    live.invoiceNumber === 'SMOKE/LIVE/1', live.invoiceNumber);
  await query(`DELETE FROM business_invoices WHERE id = ?`, [liveId]);

  /* ============ 5. NOTHING WAS SPENT ============ */
  const after = await counterNow();
  check('the shared counter did not move',
    after === before, `${before} before, ${after} after`);
}

async function cleanup() {
  for (const id of probeInvoiceIds) {
    await query(`DELETE FROM business_invoices WHERE id = ?`, [id]).catch(() => undefined);
  }
  for (const [businessId, from, to, type] of probeClaims) {
    await query(
      `DELETE FROM invoice_serial_claims
        WHERE business_id = ? AND period_from = ? AND period_to = ? AND laundry_type = ?`,
      [businessId, from, to, type]
    ).catch(() => undefined);
  }
  const leftRows = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM business_invoices WHERE invoice_number LIKE 'SMOKE/%'`
  );
  const leftClaims = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM invoice_serial_claims
      WHERE reserved_number LIKE 'SMOKE/%' OR period_from BETWEEN '2019-01-01' AND '2019-12-31'`
  );
  check('every probe invoice was removed', Number(leftRows.rows[0].n) === 0,
    `${leftRows.rows[0].n} left`);
  check('and every probe reservation', Number(leftClaims.rows[0].n) === 0,
    `${leftClaims.rows[0].n} left`);
}

main()
  .then(cleanup, async (e) => { console.error(e); await cleanup(); failed++; })
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
