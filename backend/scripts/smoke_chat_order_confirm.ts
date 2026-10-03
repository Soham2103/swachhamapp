/**
 * CONFIRM ORDER — that it really is the existing order, not a new one.
 *
 * This one WRITES: it places an order through the assistant and then checks
 * the row against an order placed by hand through the cart. Everything it
 * creates is deleted again in the `finally` -- the order by its own id, and
 * the cart it staged -- and the check at the end proves the counts are back
 * where they started.
 *
 * What it holds the flow to:
 *   - the order lands in `orders` with the SAME status manual orders get
 *   - its lines are the drafted items, quantities and services
 *   - the amount is the business's own price x quantity, resolved server
 *     side, and doubled for a Quick order
 *   - the draft's prices are never read: the row is priced from the price
 *     list even when the draft is tampered with
 *   - a second confirm does not place a second order
 */
import { query, getClient } from '../src/config/database';
import { confirmChatOrder, advanceChatOrder, EMPTY_DRAFT } from '../src/services/chatOrder.service';
import { searchItems } from '../src/services/businessCatalog.service';
import { getCart, clearCart } from '../src/services/businessCart.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

const created: string[] = [];

async function main() {
  console.log('\nASSISTANT ORDER: CONFIRM\n');

  const biz = await query<{ id: string; business_id: string; name: string }>(
    `SELECT u.id, u.business_id, b.name
       FROM business_users u JOIN businesses b ON b.id = u.business_id
      WHERE u.contact_type = 'PRIMARY' AND b.status = 'ACTIVE'
        AND EXISTS (SELECT 1 FROM business_price_list p
                     WHERE p.business_id = u.business_id AND p.laundry_type = 'hotel' AND p.is_active = 1)
      ORDER BY (SELECT COUNT(*) FROM business_price_list p WHERE p.business_id = u.business_id) DESC
      LIMIT 1`,
    []
  );
  const user = biz.rows[0];
  if (!user) { console.log('  SKIP  no priced business to order for'); return; }
  console.log(`  --- ${user.name} (business user ${user.id})\n`);

  const before = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM orders WHERE business_user_id = ?`, [user.id]
  );
  const ordersBefore = Number(before.rows[0].n);

  const startingCart = await getCart(user.id);
  if (startingCart.items.length > 0) {
    console.log('  SKIP  this account has a cart in progress; not touching it');
    return;
  }

  const catalogue = await searchItems({
    scope: { businessId: String(user.business_id), laundryType: 'hotel' },
  });
  const item = catalogue[0];
  if (!item) { console.log('  SKIP  no priced item'); return; }

  /* ---- The price the order SHOULD carry, read the way the order reads it ---- */
  const priced = await query<{ price: string }>(
    `SELECT price FROM business_price_list
      WHERE business_id = ? AND item_id = ? AND laundry_type = 'hotel' AND is_active = 1
      ORDER BY (service_id IS NULL), id LIMIT 1`,
    [user.business_id, item.id]
  );
  const unitPrice = Number(priced.rows[0]?.price ?? 0);

  const draft: any = {
    ...EMPTY_DRAFT,
    laundry_type: 'hotel',
    order_type: 'standard',
    lines: [{
      item_id: String(item.id),
      item_name: item.name,
      quantity: 3,
      service_code: item.service_types[0],
      service_name: item.service_types[0],
      service_options: item.service_types.map((c) => ({ code: c, name: c })),
    }],
  };

  try {
    /* ================= REGULAR ORDER ================= */
    const order = await confirmChatOrder(user.id, draft, '9999999999');
    created.push(order.id);
    check('an order is returned with a number', !!order.order_number, order.order_number);

    const row = await query<any>(
      `SELECT id, order_number, status, laundry_type, order_type, subtotal, total,
              business_user_id, entry_source, is_backdated
         FROM orders WHERE id = ?`, [order.id]
    );
    const o = row.rows[0];
    check('it is a row in the ORDERS table, like any other order', !!o);
    check('with the status a manual order gets', o.status === 'PENDING_APPROVAL', o.status);
    check('placed for the signed-in business user',
      String(o.business_user_id) === String(user.id));
    check('the laundry type and order type are the drafted ones',
      o.laundry_type === 'hotel' && o.order_type === 'standard',
      `${o.laundry_type} / ${o.order_type}`);
    check('it is NOT marked as a direct entry or a backdated import',
      !o.entry_source && Number(o.is_backdated) === 0,
      `entry_source ${o.entry_source ?? 'null'}`);

    const lines = await query<any>(
      `SELECT service_id, service_name, quantity, unit_price, total_price, laundry_type
         FROM order_items WHERE order_id = ?`, [order.id]
    );
    check('one order line per drafted item', lines.rows.length === 1, `${lines.rows.length}`);
    const line = lines.rows[0];
    check('the line is the drafted item and quantity',
      String(line.service_id) === String(item.id) && Number(line.quantity) === 3,
      `${line.service_name} x${line.quantity}`);
    check('priced from the business price list, not from anything the app sent',
      Math.abs(Number(line.unit_price) - unitPrice) < 0.011,
      `line ${line.unit_price} vs price list ${unitPrice}`);
    check('the order total is quantity x that price',
      Math.abs(Number(o.subtotal) - unitPrice * 3) < 0.011,
      `subtotal ${o.subtotal}`);

    const cartAfter = await getCart(user.id);
    check('the cart it staged through was consumed, as a manual checkout does',
      cartAfter.items.length === 0, `${cartAfter.items.length} line(s)`);

    /* ================= QUICK ORDER IS DOUBLE ================= */
    const quick = await confirmChatOrder(user.id, { ...draft, order_type: 'quick' }, '9999999999');
    created.push(quick.id);
    const quickLine = await query<any>(
      `SELECT unit_price FROM order_items WHERE order_id = ?`, [quick.id]
    );
    check('a Quick order is charged at double the rate, applied by the order service',
      Math.abs(Number(quickLine.rows[0].unit_price) - unitPrice * 2) < 0.011,
      `${quickLine.rows[0].unit_price} vs ${unitPrice} x 2`);

    /* ================= THE DRAFT CANNOT SET A PRICE ================= */
    const tampered: any = {
      ...draft,
      lines: [{ ...draft.lines[0], unit_price: 0.01, price: 0.01, total_price: 0.03 }],
    };
    const third = await confirmChatOrder(user.id, tampered, '9999999999');
    created.push(third.id);
    const thirdLine = await query<any>(
      `SELECT unit_price FROM order_items WHERE order_id = ?`, [third.id]
    );
    check('a price sent by the app is ignored entirely',
      Math.abs(Number(thirdLine.rows[0].unit_price) - unitPrice) < 0.011,
      `${thirdLine.rows[0].unit_price}, not 0.01`);

    /* ================= ANOTHER BUSINESS'S ITEM ================= */
    const foreign = await query<{ item_id: string; name: string }>(
      `SELECT p.item_id, s.name FROM business_price_list p
         JOIN services s ON s.id = p.item_id
        WHERE p.business_id <> ? AND p.is_active = 1
          AND p.item_id NOT IN (SELECT item_id FROM business_price_list
                                 WHERE business_id = ? AND is_active = 1)
        LIMIT 1`,
      [user.business_id, user.business_id]
    );
    if (foreign.rows[0]) {
      let refused = '';
      try {
        await confirmChatOrder(user.id, {
          ...draft,
          lines: [{ ...draft.lines[0], item_id: String(foreign.rows[0].item_id), item_name: foreign.rows[0].name }],
        } as any);
      } catch (e: any) { refused = e.message; }
      check('an item only another business is priced for is refused',
        /not available/i.test(refused), refused || 'it was accepted');
      check('and the refusal gives nothing away about that business',
        !/business|price list|database/i.test(refused), refused);
    } else {
      console.log('  SKIP  every priced item is shared, no foreign item to try');
    }

    /* ================= TWO CLICKS, ONE ORDER ================= */
    const countBefore = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM orders WHERE business_user_id = ?`, [user.id]
    );
    const results = await Promise.allSettled([
      confirmChatOrder(user.id, draft, '9999999999'),
      confirmChatOrder(user.id, draft, '9999999999'),
    ]);
    for (const r of results) {
      if (r.status === 'fulfilled') created.push((r.value as any).id);
    }
    const countAfter = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM orders WHERE business_user_id = ?`, [user.id]
    );
    const made = Number(countAfter.rows[0].n) - Number(countBefore.rows[0].n);
    check('two confirms at once do not place two orders through one cart',
      made === 1,
      `${made} order(s) created; ${results.filter((r) => r.status === 'rejected').length} refused`);
  } finally {
    /* ---- Everything this test made, removed ---- */
    for (const id of created) {
      await query(`DELETE FROM orders WHERE id = ?`, [id]).catch(() => undefined);
    }
    await clearCart(user.id).catch(() => undefined);
    const after = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM orders WHERE business_user_id = ?`, [user.id]
    );
    check('every order this test placed was deleted again',
      Number(after.rows[0].n) === ordersBefore,
      `${ordersBefore} before, ${after.rows[0].n} after`);
    const cart = await getCart(user.id);
    check('and the cart was left empty', cart.items.length === 0);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
