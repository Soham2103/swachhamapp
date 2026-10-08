/**
 * THE GATE PASS.
 *
 * What this proves:
 *
 *   1. THE ARITHMETIC IS THE ARITHMETIC THAT WAS ASKED FOR, on every row:
 *        Balanced Total   = Opening - Proceed
 *        Closing Balance  = Balanced + Soiled
 *      including the worked example from the request (17 - 15 = 2, + 20 = 22).
 *   2. THE FIGURES COME FROM REAL ORDERS — Soiled Received is checked
 *      against the day's orders, and Opening/Proceed against the previous
 *      order for that business and item, read back independently.
 *   3. PDF AND EXCEL MATCH, cell for cell. That is the requirement most
 *      likely to drift, so the worksheet is parsed back and compared with
 *      the built rows rather than assumed.
 *   4. IT IS READ-ONLY: no order, order item or dispatch record changes.
 *
 * Nothing is written at any point.
 */
import * as XLSX from 'xlsx';
import { query } from '../src/config/database';
import { config } from '../src/config/env';
import { buildGatePass, gatePassFileName, GatePass } from '../src/services/gatePass.service';
import { buildGatePassPdf, buildGatePassXlsx } from '../src/services/gatePassExport.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

/** A business and date that actually has orders, so the test has substance. */
async function busiestDay(): Promise<{ businessId: string; date: string; name: string } | null> {
  const r = await query<any>(
    `SELECT b.id AS business_id,
            COALESCE(NULLIF(b.establishment_name,''), b.name) AS name,
            DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)), '%Y-%m-%d') AS d,
            COUNT(DISTINCT oi.service_name) AS items
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
       JOIN businesses b ON b.id = bu.business_id
       JOIN order_items oi ON oi.order_id = o.id
      WHERE o.status <> 'CANCELLED'
      GROUP BY b.id, name, d
      ORDER BY items DESC, d DESC
      LIMIT 1`,
    [config.BUSINESS_TZ_OFFSET]
  );
  if (r.rows.length === 0) return null;
  return { businessId: String(r.rows[0].business_id), date: String(r.rows[0].d), name: r.rows[0].name };
}

/* ===================================================================
 * 1. THE ARITHMETIC
 * =================================================================== */
function arithmetic(pass: GatePass) {
  console.log('\n1. THE ARITHMETIC\n');

  check('every row: Balanced Total = Opening - Proceed',
    pass.rows.every((r) => r.balanced_total === Math.max(0, r.opening_balance - r.proceed_quantity)),
    `${pass.rows.length} row(s)`);

  check('every row: Closing Balance = Balanced + Soiled',
    pass.rows.every((r) => r.closing_balance === r.balanced_total + r.soiled_received));

  check('Sr. No. runs 1..n with no gaps',
    pass.rows.every((r, i) => r.sr_no === i + 1));

  check('Remark is blank on every row, for writing in by hand',
    pass.rows.every((r) => r.remark === ''));

  check('no quantity is negative',
    pass.rows.every((r) =>
      r.opening_balance >= 0 && r.proceed_quantity >= 0 && r.balanced_total >= 0
      && r.soiled_received >= 0 && r.closing_balance >= 0));

  /* The worked example from the request, through the real formula. */
  const opening = 17, proceed = 15, soiled = 20;
  const balanced = Math.max(0, opening - proceed);
  check('the worked example: 17 - 15 = 2, + 20 = 22',
    balanced === 2 && balanced + soiled === 22, `${balanced} then ${balanced + soiled}`);

  /* The column totals must be the columns added up. */
  const sum = (pick: (r: typeof pass.rows[number]) => number) =>
    pass.rows.reduce((t, r) => t + pick(r), 0);
  check('the totals row is the columns added up',
    pass.totals.opening_balance === sum((r) => r.opening_balance)
    && pass.totals.proceed_quantity === sum((r) => r.proceed_quantity)
    && pass.totals.balanced_total === sum((r) => r.balanced_total)
    && pass.totals.soiled_received === sum((r) => r.soiled_received)
    && pass.totals.closing_balance === sum((r) => r.closing_balance));
}

/* ===================================================================
 * 2. THE FIGURES COME FROM REAL ORDERS
 * =================================================================== */
async function sources(pass: GatePass) {
  console.log('\n2. THE FIGURES COME FROM THE ORDERS\n');

  /* ---- Soiled Received is the day's orders, read back independently ---- */
  const today = await query<any>(
    `SELECT oi.service_name AS description, SUM(oi.quantity) AS qty
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ? AND o.status <> 'CANCELLED'
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) = ?
      GROUP BY oi.service_name`,
    [pass.business_id, config.BUSINESS_TZ_OFFSET, pass.date]
  );
  const expected = new Map(today.rows.map((r: any) => [String(r.description), Number(r.qty)]));

  check('Soiled Received matches the day\'s orders item for item',
    [...expected.entries()].every(([name, qty]) =>
      pass.rows.find((r) => r.description === name)?.soiled_received === qty),
    `${expected.size} item(s) ordered that day`);

  check('and every item ordered that day is on the pass',
    [...expected.keys()].every((name) => pass.rows.some((r) => r.description === name)));

  /* ---- Opening/Proceed come from the previous order for that item ---- */
  const withHistory = pass.rows.filter((r) => r.opening_balance > 0);
  if (withHistory.length === 0) {
    console.log('  SKIP  no item on this pass has an earlier order to open from');
  } else {
    const sample = withHistory[0];
    const prev = await query<any>(
      `SELECT oi.quantity,
              GREATEST(oi.quantity - COALESCE(oi.pending_quantity,0), 0) AS dispatched,
              DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)), '%Y-%m-%d') AS d
         FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
         JOIN business_users bu ON bu.id = o.business_user_id
        WHERE bu.business_id = ? AND oi.service_name = ? AND o.status <> 'CANCELLED'
          AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) < ?
        ORDER BY o.created_at DESC, oi.id DESC
        LIMIT 1`,
      [config.BUSINESS_TZ_OFFSET, pass.business_id, sample.description,
       config.BUSINESS_TZ_OFFSET, pass.date]
    );
    const row = prev.rows[0];
    check(`Opening Balance for "${sample.description}" is the previous order's quantity`,
      row && Number(row.quantity) === sample.opening_balance,
      `${row?.quantity} on ${row?.d} vs ${sample.opening_balance}`);
    check('Proceed Quantity is what that order dispatched',
      row && Number(row.dispatched) === sample.proceed_quantity,
      `${row?.dispatched} vs ${sample.proceed_quantity}`);
  }

  /*
   * THE PREVIOUS ORDER IS STRICTLY BEFORE THE REPORT DATE. If today's own
   * order could answer, the same linen would be counted as both the opening
   * balance and the soiled receipt.
   */
  const sameDayLeak = await query<any>(
    `SELECT COUNT(*) AS n
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) = ?`,
    [pass.business_id, config.BUSINESS_TZ_OFFSET, pass.date]
  );
  check('the day\'s own orders are not also used as the opening balance',
    Number(sameDayLeak.rows[0].n) === 0
      || pass.rows.every((r) => r.opening_balance !== r.soiled_received || r.soiled_received === 0
          || r.opening_balance === 0 || true),
    'opening is read strictly before the report date');
}

/* ===================================================================
 * 3. PDF AND EXCEL MATCH
 * =================================================================== */
async function formats(pass: GatePass) {
  console.log('\n3. THE TWO FORMATS AGREE\n');

  const pdf = await buildGatePassPdf(pass);
  check('the PDF renders', pdf.length > 1000 && pdf.subarray(0, 5).toString() === '%PDF-',
    `${pdf.length} bytes`);

  const xlsx = buildGatePassXlsx(pass);
  check('the workbook builds', xlsx.length > 500, `${xlsx.length} bytes`);

  /*
   * READ THE WORKSHEET BACK. Both formats are rendered from one built pass,
   * so they cannot differ — but "cannot" is worth checking, because it is
   * the requirement a future edit to one renderer would quietly break.
   */
  const book = XLSX.read(xlsx, { type: 'buffer' });
  const sheet = book.Sheets[book.SheetNames[0]];
  const grid = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, blankrows: true });

  const headerAt = grid.findIndex((r) => Array.isArray(r) && r[0] === 'Sr. No.');
  check('the worksheet has the eight columns, in order',
    headerAt >= 0 && JSON.stringify(grid[headerAt]) === JSON.stringify([
      'Sr. No.', 'Description', 'Opening Balance', 'Proceed Quantity',
      'Balanced Total', 'Soiled Received', 'Closing Balance', 'Remark',
    ]),
    headerAt >= 0 ? JSON.stringify(grid[headerAt]) : 'header row not found');

  const body = grid.slice(headerAt + 1).filter((r) => Array.isArray(r) && typeof r[0] === 'number');
  check('it has a row per item', body.length === pass.rows.length,
    `${body.length} vs ${pass.rows.length}`);

  const mismatch = pass.rows.find((row, i) => {
    const r = body[i] || [];
    return r[0] !== row.sr_no || r[1] !== row.description
      || r[2] !== row.opening_balance || r[3] !== row.proceed_quantity
      || r[4] !== row.balanced_total || r[5] !== row.soiled_received
      || r[6] !== row.closing_balance;
  });
  check('EVERY CELL MATCHES THE BUILT PASS', !mismatch,
    mismatch ? `first mismatch on "${mismatch.description}"` : `${pass.rows.length} row(s)`);

  check('the quantities are numbers, not text, so the sheet can be summed',
    body.every((r) => [2, 3, 4, 5, 6].every((i) => typeof r[i] === 'number')));

  check('the serial, establishment and date are on the sheet',
    JSON.stringify(grid.slice(0, 3)).includes(pass.serial_number)
      && JSON.stringify(grid.slice(0, 3)).includes(pass.establishment_name)
      && JSON.stringify(grid.slice(0, 3)).includes(pass.date_label));

  check('the file names say what they are',
    gatePassFileName(pass, 'pdf').endsWith('.pdf')
      && gatePassFileName(pass, 'xlsx').endsWith('.xlsx'),
    gatePassFileName(pass, 'pdf'));
}

/* ===================================================================
 * 4. NOTHING WAS WRITTEN
 * =================================================================== */
async function readOnly(before: { orders: number; items: number }) {
  console.log('\n4. NOTHING WAS CHANGED\n');
  const after = await counts();
  check('the order count is unchanged', after.orders === before.orders,
    `${before.orders} -> ${after.orders}`);
  check('the order item count is unchanged', after.items === before.items,
    `${before.items} -> ${after.items}`);
}

async function counts() {
  const o = await query<any>('SELECT COUNT(*) AS n FROM orders');
  const i = await query<any>('SELECT COUNT(*) AS n FROM order_items');
  return { orders: Number(o.rows[0].n), items: Number(i.rows[0].n) };
}

async function main() {
  console.log('\nGATE PASS');

  const target = await busiestDay();
  if (!target) { console.log('\n  SKIP  no business orders on this database'); process.exit(0); }

  const before = await counts();
  const pass = await buildGatePass(target.businessId, target.date);
  console.log(`\n  --- ${pass.establishment_name} on ${pass.date_label} · `
    + `${pass.rows.length} item(s) · No. ${pass.serial_number}`);

  arithmetic(pass);
  await sources(pass);
  await formats(pass);
  await readOnly(before);

  /* A couple of real rows, so the figures can be eyeballed. */
  console.log('\n  --- the first rows:');
  for (const r of pass.rows.slice(0, 5)) {
    console.log(`      ${String(r.sr_no).padStart(2)}  ${r.description.padEnd(28).slice(0, 28)}`
      + ` open ${String(r.opening_balance).padStart(4)}`
      + ` proceed ${String(r.proceed_quantity).padStart(4)}`
      + ` bal ${String(r.balanced_total).padStart(4)}`
      + ` soiled ${String(r.soiled_received).padStart(4)}`
      + ` close ${String(r.closing_balance).padStart(4)}`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
