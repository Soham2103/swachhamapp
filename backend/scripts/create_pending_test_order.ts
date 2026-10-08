/**
 * TEST ORDER FOR THE SORTER'S PENDING-ITEMS FLOW.
 *
 *   npx ts-node --transpile-only scripts/create_pending_test_order.ts
 *   npx ts-node --transpile-only scripts/create_pending_test_order.ts --cleanup SWH#08102026000012
 *
 * Creates ONE order for Chira Meadows and puts it straight into the state the
 * Sorter leaves an order in after "Mark as Ready" with some items pending:
 *
 *   status PARTIALLY_COMPLETED, accepted and marked ready,
 *   line 1: some pieces pending, the rest ready
 *   line 2: all pieces pending
 *   line 3: all pieces ready
 *
 * The items, prices and laundry type are copied from Chira Meadows' most
 * recent real order, so the test order looks like any other.
 *
 * NOTHING IS SENT. The rows are written directly, so no push, WhatsApp or
 * business message goes out and no rider job is created. (The Sorter
 * pressing SEND READY ITEMS / SEND REMAINING ITEMS afterwards is the real
 * workflow and DOES create a delivery job and notify, as normal.)
 *
 * --cleanup cancels the order (status CANCELLED) and cancels any rider jobs
 * on it, which keeps it out of invoices, the Order Summary and every report.
 */

import { getClient, pool, query } from '../src/config/database';
import { generateBusinessOrderNumber } from '../src/services/businessOrder.service';
import { generateGarmentsForOrder } from '../src/services/garment.service';

const TEST_NOTE = 'TEST ORDER - pending items check (safe to cancel)';

async function cleanup(orderNumber: string) {
  const found = await query<any>(`SELECT id, status FROM orders WHERE order_number = ?`, [orderNumber]);
  const order = found.rows[0];
  if (!order) {
    console.log(`No order ${orderNumber}.`);
    return;
  }
  await query(
    `UPDATE rider_job_offers SET status = 'SUPERSEDED'
      WHERE status = 'OFFERED' AND job_id IN (SELECT id FROM rider_jobs WHERE order_id = ?)`,
    [order.id]
  );
  await query(
    `UPDATE rider_jobs SET status = 'CANCELLED'
      WHERE order_id = ? AND status NOT IN ('COMPLETED', 'CANCELLED')`,
    [order.id]
  );
  await query(`UPDATE orders SET status = 'CANCELLED', updated_at = NOW() WHERE id = ?`, [order.id]);
  await query(
    `INSERT INTO order_status_history (order_id, status, notes) VALUES (?, 'CANCELLED', ?)`,
    [order.id, 'Test order cancelled by cleanup script']
  );
  console.log(`Cancelled test order ${orderNumber} (was ${order.status}).`);
}

async function create() {
  // ---- The business ----
  const biz = await query<any>(
    `SELECT id, COALESCE(NULLIF(TRIM(establishment_name), ''), name) AS name
       FROM businesses
      WHERE LOWER(COALESCE(establishment_name, '')) LIKE '%chira%'
         OR LOWER(COALESCE(name, '')) LIKE '%chira%'
      ORDER BY id ASC`
  );
  if (biz.rows.length === 0) throw new Error('No business matching "Chira" was found.');
  if (biz.rows.length > 1) {
    console.log('More than one business matches "Chira"; using the first:');
    biz.rows.forEach((b: any) => console.log(`  ${b.id}  ${b.name}`));
  }
  const business = biz.rows[0];

  // ---- A template: its most recent real order that has items ----
  const tpl = await query<any>(
    `SELECT o.id, o.business_user_id, o.placed_by_mobile, o.laundry_type, o.order_type,
            o.service_type, o.service_id
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
        AND o.status <> 'CANCELLED'
        AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id)
      ORDER BY o.created_at DESC
      LIMIT 1`,
    [business.id]
  );
  const template = tpl.rows[0];
  if (!template) throw new Error(`${business.name} has no earlier order to copy items from.`);

  const lines = await query<any>(
    `SELECT service_id, category_id, service_name, laundry_service_id, laundry_type,
            unit, weight_kg, unit_price
       FROM order_items
      WHERE order_id = ?
      ORDER BY id ASC
      LIMIT 3`,
    [template.id]
  );
  if (lines.rows.length < 2) {
    throw new Error('The template order has fewer than 2 items; need at least 2 for a useful test.');
  }

  // Quantities and how many pieces of each are held pending.
  //   line 1: 5 pieces, 2 pending  (partly pending)
  //   line 2: 4 pieces, 4 pending  (fully pending)
  //   line 3: 3 pieces, 0 pending  (ready)
  const plan = [
    { qty: 5, pending: 2 },
    { qty: 4, pending: 4 },
    { qty: 3, pending: 0 },
  ].slice(0, lines.rows.length);

  const itemStatus = (qty: number, pending: number) =>
    pending <= 0 ? 'READY' : pending >= qty ? 'PENDING' : 'PARTIALLY_PENDING';

  const connection = await getClient();
  try {
    await connection.beginTransaction();

    const orderNumber = await generateBusinessOrderNumber(connection, template.laundry_type);

    const priced = lines.rows.map((line: any, i: number) => {
      const qty = plan[i].qty;
      const unitPrice = Number(line.unit_price || 0);
      const weight = line.weight_kg === null ? null : Number(line.weight_kg);
      return {
        line,
        qty,
        pending: plan[i].pending,
        unitPrice,
        weight,
        lineWeight: Number(((weight ?? 0) * qty).toFixed(3)),
      };
    });
    const subtotal = priced.reduce((s: number, p: any) => s + p.unitPrice * p.qty, 0);
    const totalWeight = Number(priced.reduce((s: number, p: any) => s + p.lineWeight, 0).toFixed(3));

    const [orderInsert]: any = await connection.execute(
      `INSERT INTO orders (order_number, business_user_id, placed_by_mobile, laundry_type, order_type,
                           service_type, service_id, status, subtotal, total_weight_kg, total,
                           special_notes, accepted_at, ready_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PARTIALLY_COMPLETED', ?, ?, ?, ?, NOW(), NOW())`,
      [
        orderNumber, template.business_user_id, template.placed_by_mobile, template.laundry_type,
        template.order_type, template.service_type, template.service_id,
        subtotal, totalWeight, subtotal, TEST_NOTE,
      ]
    );
    const orderId = orderInsert.insertId;

    for (const p of priced) {
      await connection.execute(
        `INSERT INTO order_items (order_id, service_id, category_id, service_name, laundry_service_id,
                                  laundry_type, unit, weight_kg, total_weight_kg, quantity,
                                  original_quantity, defective_quantity, unit_price, total_price,
                                  item_status, pending_quantity, pending_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        [
          orderId, p.line.service_id, p.line.category_id, p.line.service_name,
          p.line.laundry_service_id, p.line.laundry_type || template.laundry_type, p.line.unit,
          p.weight, p.lineWeight, p.qty, p.qty, p.unitPrice, p.unitPrice * p.qty,
          itemStatus(p.qty, p.pending), p.pending, p.pending > 0 ? 'Test: needs more time' : null,
        ]
      );
    }

    await generateGarmentsForOrder(String(orderId), connection);

    for (const [status, note] of [
      ['ORDER_PLACED', 'Test order created by script'],
      ['RECEIVED_AT_FACILITY', 'Test order: accepted'],
      ['PARTIALLY_COMPLETED', 'Test order: marked ready with pending items'],
    ]) {
      await connection.execute(
        `INSERT INTO order_status_history (order_id, status, notes) VALUES (?, ?, ?)`,
        [orderId, status, note]
      );
    }

    await connection.commit();

    console.log('');
    console.log('----------------------------------------------------');
    console.log(`TEST ORDER CREATED for ${business.name}`);
    console.log(`  ${orderNumber}   status PARTIALLY_COMPLETED`);
    priced.forEach((p: any) =>
      console.log(
        `  - ${p.line.service_name}: ${p.qty} pcs, ${p.pending} pending, ` +
          `${p.qty - p.pending} ready`
      )
    );
    console.log('----------------------------------------------------');
    console.log('In the Sorter app: Today\'s Requests -> open this order.');
    console.log('  1. SEND READY ITEMS sends only the ready pieces (a real');
    console.log('     delivery job is offered to riders, and the hotel is told');
    console.log('     which items are still pending).');
    console.log('  2. Then open it again: Pending Items card ->');
    console.log('     SEND REMAINING ITEMS, tick the pending lines, SEND.');
    console.log('');
    console.log('When finished, cancel it so it is never invoiced:');
    console.log(`  npx ts-node --transpile-only scripts/create_pending_test_order.ts --cleanup "${orderNumber}"`);
    console.log('');
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function main() {
  const i = process.argv.indexOf('--cleanup');
  if (i >= 0) {
    const orderNumber = process.argv[i + 1];
    if (!orderNumber) throw new Error('Usage: --cleanup <order number>');
    await cleanup(orderNumber);
  } else {
    await create();
  }
  await pool.end();
}

main().catch(async (error) => {
  console.error('FAILED:', error instanceof Error ? error.message : error);
  await pool.end();
  process.exit(1);
});
