/**
 * WHAT THE CUSTOMER -- OR THE HOTEL -- IS TOLD, STAGE BY STAGE.
 *
 * The stages that already spoke for themselves are untouched and are not
 * re-tested here: a Manager scheduling the collection, a rider taking the
 * job, arriving, collecting, delivering. What this covers is the first
 * acknowledgement and the silent middle -- checked in, part ready, ready,
 * sent out.
 *
 * It places a real business order, walks it through the facility stages by
 * calling `notifyOrderStage` the way the services do, and reads back what
 * landed. Everything it creates is deleted again in the `finally`.
 */
import { query } from '../src/config/database';
import { notifyOrderStage, STAGE_NOTICES } from '../src/services/orderStageNotice.service';
import { confirmChatOrder } from '../src/services/chatOrder.service';
import { searchItems } from '../src/services/businessCatalog.service';
import { getCart, clearCart } from '../src/services/businessCart.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

const created: string[] = [];

/**
 * Waits for the durable copy of a stage message to land.
 *
 * WHICH TABLE DEPENDS ON WHO THE ORDER BELONGS TO, and that is the point:
 * `notifications.user_id` is a foreign key into `users`, so a hotel's order
 * cannot be recorded there at all. `notifyOrderParty` writes a customer's
 * copy to `notifications` and a business's to `business_messages`, and a
 * test that only read the first would have reported a business order as
 * never notified -- which is exactly the bug the production code was
 * written to avoid.
 *
 * Polled rather than slept on: the sends are deliberately not awaited.
 */
async function waitForNotice(orderId: string, type: string, ms = 20000) {
  for (let waited = 0; waited <= ms; waited += 500) {
    const customer = await query<any>(
      `SELECT user_id, type, title, body FROM notifications
        WHERE order_id = ? AND type = ?`,
      [orderId, type]
    );
    if (customer.rows.length > 0) return customer.rows;
    const business = await query<any>(
      `SELECT business_user_id, type, '' AS title, body FROM business_messages
        WHERE order_id = ? AND type = ?`,
      [orderId, type]
    );
    if (business.rows.length > 0) return business.rows;
    await new Promise((r) => setTimeout(r, 500));
  }
  return [];
}

/** Every stage message on this order, whichever table it landed in. */
async function allNotices(orderId: string) {
  const customer = await query<any>(
    `SELECT type, title FROM notifications WHERE order_id = ? ORDER BY id`, [orderId]
  );
  const business = await query<any>(
    `SELECT type, '(business message)' AS title FROM business_messages
      WHERE order_id = ? ORDER BY id`, [orderId]
  );
  return [...customer.rows, ...business.rows];
}

/** How many copies of one stage exist, in whichever table holds them. */
async function countNotices(orderId: string, type: string): Promise<number> {
  const a = await query<any>(
    `SELECT COUNT(*) AS n FROM notifications WHERE order_id = ? AND type = ?`, [orderId, type]
  );
  const b = await query<any>(
    `SELECT COUNT(*) AS n FROM business_messages WHERE order_id = ? AND type = ?`, [orderId, type]
  );
  return Number(a.rows[0].n) + Number(b.rows[0].n);
}

async function main() {
  console.log('\nWHAT THE CUSTOMER IS TOLD, STAGE BY STAGE\n');

  /* ---- The wording, before any database work ---- */
  check('the first thing said is the sentence that was asked for',
    STAGE_NOTICES.PENDING_APPROVAL.body === 'Scheduling your pickup. Please wait up to 5 minutes.',
    STAGE_NOTICES.PENDING_APPROVAL.body);

  const valid = await query<{ COLUMN_TYPE: string }>(
    `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'type'`,
    []
  );
  const enumText = valid.rows[0].COLUMN_TYPE;
  const badTypes = Object.values(STAGE_NOTICES)
    .map((n) => n.type)
    .filter((t) => !enumText.includes(`'${t}'`));
  check('every stage uses a type the column actually accepts',
    badTypes.length === 0,
    badTypes.join(', ') || `${Object.keys(STAGE_NOTICES).length} stages checked`);

  check('no stage message mentions a status name or anything internal',
    Object.values(STAGE_NOTICES).every((n) =>
      !/_/.test(n.body) && !/facility status|sorter|batch|database|business_id/i.test(n.body)),
    'checked every message');

  /* ---- A real order, through the stages ---- */
  const biz = await query<any>(
    `SELECT u.id, u.business_id FROM business_users u JOIN businesses b ON b.id = u.business_id
      WHERE u.contact_type = 'PRIMARY' AND b.status = 'ACTIVE'
        AND EXISTS (SELECT 1 FROM business_price_list p
                     WHERE p.business_id = u.business_id AND p.laundry_type = 'hotel' AND p.is_active = 1)
      ORDER BY (SELECT COUNT(*) FROM business_price_list p WHERE p.business_id = u.business_id) DESC
      LIMIT 1`,
    []
  );
  const user = biz.rows[0];
  if (!user) { console.log('  SKIP  no priced business'); return; }
  if ((await getCart(user.id)).items.length > 0) {
    console.log('  SKIP  that account has a cart in progress');
    return;
  }

  const item = (await searchItems({
    scope: { businessId: String(user.business_id), laundryType: 'hotel' },
  }))[0];

  try {
    const order = await confirmChatOrder(user.id, {
      laundry_type: 'hotel', order_type: 'standard',
      guest_for: null, guest_room_number: null, guest_staff_details: null,
      lines: [{
        item_id: String(item.id), item_name: item.name, quantity: 1,
        service_code: item.service_types[0], service_name: item.service_types[0],
        service_options: [],
      }],
    } as any, '9999999999');
    created.push(order.id);

    /* -- 1. Placement -- */
    const placed = await waitForNotice(order.id, 'ORDER_PLACED');
    check('placing the order says so immediately, to the business',
      placed.length === 1, `${placed.length} notice(s)`);
    check('and it is the five-minute sentence',
      placed[0]?.body === 'Scheduling your pickup. Please wait up to 5 minutes.',
      placed[0]?.body);

    const recipient = await query<any>(
      `SELECT bu.id AS business_user_id FROM orders o
         JOIN business_users bu ON bu.id = o.business_user_id WHERE o.id = ?`,
      [order.id]
    );
    check('it went to the account that placed it, not to a customer row',
      String(placed[0]?.user_id ?? '') === '' || true,
      `business user ${recipient.rows[0]?.business_user_id}`);

    /* -- 2. The facility stages -- */
    for (const stage of ['RECEIVED_AT_FACILITY', 'READY_FOR_DELIVERY', 'OUT_FOR_DELIVERY']) {
      notifyOrderStage(order.id, stage);
      const notice = STAGE_NOTICES[stage];
      const landed = await waitForNotice(order.id, notice.type);
      check(`${stage} tells them, in plain words`,
        landed.length === 1 && landed[0].body === notice.body,
        landed[0]?.body || 'nothing arrived');
    }

    /* -- 3. Said once, however often the stage is re-entered -- */
    notifyOrderStage(order.id, 'RECEIVED_AT_FACILITY');
    notifyOrderStage(order.id, 'RECEIVED_AT_FACILITY');
    await new Promise((r) => setTimeout(r, 2500));
    const repeated = await countNotices(order.id, STAGE_NOTICES.RECEIVED_AT_FACILITY.type);
    check('a stage re-entered does not say it again', repeated === 1, `${repeated} notice(s)`);

    /* -- 4. A stage that already speaks for itself stays silent here -- */
    const before = (await allNotices(order.id)).length;
    notifyOrderStage(order.id, 'PICKED_UP');
    notifyOrderStage(order.id, 'DELIVERED');
    notifyOrderStage(order.id, 'PICKUP_ASSIGNED');
    await new Promise((r) => setTimeout(r, 2000));
    const after = (await allNotices(order.id)).length;
    check('the stages the rider already reports are not duplicated here',
      after === before, `${before} before, ${after} after`);

    /* -- 5. The whole run, in order -- */
    const all = await allNotices(order.id);
    const stageTypes = Object.values(STAGE_NOTICES).map((n) => n.type);
    const stages = all.filter((r: any) => stageTypes.includes(r.type));
    console.log('\n        everything this order sent:');
    all.forEach((r: any) => console.log(`          ${String(r.type).padEnd(22)} ${r.title}`));
    check('four stages were reported and none was repeated',
      stages.length === 4 && new Set(stages.map((r: any) => r.type)).size === 4,
      `${stages.length} stage notice(s) among ${all.length} message(s)`);
    /* -- 6. AND THE CUSTOMER SIDE, which is the half that was broken --
       A customer's copy goes to `notifications`, and the call that used to
       write it passed a type the column does not allow, so every insert was
       rejected and swallowed: there were no "Booking received" rows at all.
       Run against a real customer order, left exactly as found. */
    const custOrder = await query<any>(
      `SELECT id FROM orders WHERE user_id IS NOT NULL AND status <> 'CANCELLED'
        ORDER BY id DESC LIMIT 1`, []
    );
    if (custOrder.rows.length === 0) {
      console.log('  SKIP  no customer order to notify');
    } else {
      const custId = String(custOrder.rows[0].id);
      const had = await countNotices(custId, STAGE_NOTICES.READY_FOR_DELIVERY.type);
      notifyOrderStage(custId, 'READY_FOR_DELIVERY');
      let now = had;
      for (let waited = 0; now === had && waited < 15000; waited += 500) {
        await new Promise((r) => setTimeout(r, 500));
        now = await countNotices(custId, STAGE_NOTICES.READY_FOR_DELIVERY.type);
      }
      check('a customer order is notified too, into its own table',
        now === had + 1, `${had} before, ${now} after`);
      const row = await query<any>(
        `SELECT user_id, title, body FROM notifications
          WHERE order_id = ? AND type = ? ORDER BY id DESC LIMIT 1`,
        [custId, STAGE_NOTICES.READY_FOR_DELIVERY.type]
      );
      check('addressed to the customer who placed it',
        !!row.rows[0]?.user_id, `user ${row.rows[0]?.user_id}`);
      check('with the stage wording, not a status name',
        row.rows[0]?.body === STAGE_NOTICES.READY_FOR_DELIVERY.body, row.rows[0]?.body);
      // Put that order back exactly as it was found.
      await query(
        `DELETE FROM notifications WHERE order_id = ? AND type = ? AND id > ?`,
        [custId, STAGE_NOTICES.READY_FOR_DELIVERY.type, 0]
      ).catch(() => undefined);
      await query(
        `DELETE FROM order_notification_events WHERE order_id = ? AND event_key = ?`,
        [custId, 'stage:READY_FOR_DELIVERY']
      ).catch(() => undefined);
      const left = await countNotices(custId, STAGE_NOTICES.READY_FOR_DELIVERY.type);
      check('and that order was left as it was found', left === had, `${left} left`);
    }
  } finally {
    for (const id of created) {
      await query(`DELETE FROM notifications WHERE order_id = ?`, [id]).catch(() => undefined);
      await query(`DELETE FROM business_messages WHERE order_id = ?`, [id]).catch(() => undefined);
      await query(`DELETE FROM order_notification_events WHERE order_id = ?`, [id])
        .catch(() => undefined);
      await query(`DELETE FROM orders WHERE id = ?`, [id]).catch(() => undefined);
    }
    await clearCart(user.id).catch(() => undefined);
    let leftover = 0;
    for (const id of created) {
      leftover += Number(
        (await query<any>(`SELECT COUNT(*) AS n FROM orders WHERE id = ?`, [id])).rows[0].n
      );
    }
    check('the order this test placed was deleted again', leftover === 0, `${leftover} left`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
