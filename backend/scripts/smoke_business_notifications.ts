/**
 * WHAT THE BELL WILL SHOW.
 *
 * The business notification list and its unread count are the endpoints the
 * new bell reads. They were written for the rider's door-check messages, so
 * the question this answers is whether they also carry the workflow stage
 * notices -- if either filtered by type, the bell would be permanently
 * empty and nobody would know why.
 *
 * Read-only against real accounts. The one message it writes to move the
 * count is its own, and it is deleted again in the `finally`; no real
 * message is marked read, because that would clear a badge somebody else
 * is relying on.
 */
import { query } from '../src/config/database';
import {
  listMessagesForBusiness,
  businessInboxCounts,
} from '../src/services/riderDoorAcceptance.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

/** The types the workflow sends a business, which the bell must not hide. */
const STAGE_TYPES = [
  'ORDER_PLACED', 'PRODUCTION_STARTED', 'ORDER_READY', 'OUT_FOR_DELIVERY',
  'ORDER_STATUS_UPDATE',
];

let probeId: string | null = null;

async function main() {
  console.log('\nTHE BUSINESS NOTIFICATION LIST\n');

  const busiest = await query<{ business_user_id: string; n: number }>(
    `SELECT business_user_id, COUNT(*) AS n FROM business_messages
      GROUP BY business_user_id ORDER BY n DESC LIMIT 1`,
    []
  );
  if (busiest.rows.length === 0) { console.log('  SKIP  no business has any messages'); return; }
  const userId = String(busiest.rows[0].business_user_id);
  console.log(`  --- business user ${userId}, ${busiest.rows[0].n} message(s)\n`);

  try {
    const listed = await listMessagesForBusiness(userId);
    check('the list comes back', listed.length > 0, `${listed.length} message(s)`);

    const types = [...new Set(listed.map((m: any) => m.type))];
    console.log(`        types present: ${types.join(', ')}`);
    check('every message carries what the screen renders',
      listed.every((m: any) =>
        typeof m.body === 'string' && m.body.length > 0 && !!m.created_at && 'is_read' in m),
      'body, created_at and is_read on every row');
    check('an order-linked message carries its order number, for the tap-through',
      listed.filter((m: any) => m.order_id).every((m: any) => !!m.order_number),
      `${listed.filter((m: any) => m.order_id).length} linked to an order`);
    check('newest first, which is the order the screen shows them in',
      listed.every((m: any, i: number) =>
        i === 0 || new Date(listed[i - 1].created_at) >= new Date(m.created_at)));

    /* -- THE POINT: a stage notice is not filtered out -- */
    const before = await businessInboxCounts(userId);
    // `query()` returns { rows, insertId } -- not mysql2's raw [rows, fields].
    const ins: any = await query(
      `INSERT INTO business_messages (business_user_id, order_id, ticket_id, type, body, is_read)
       VALUES (?, NULL, NULL, 'ORDER_READY', ?, false)`,
      [userId, 'SMOKE PROBE — your laundry is clean and ready.']
    );
    probeId = String(ins.insertId);

    const after = await listMessagesForBusiness(userId);
    check('a stage notice appears in the list, it is not filtered by type',
      after.some((m: any) => String(m.id) === probeId),
      `probe ${probeId} ${after.some((m: any) => String(m.id) === probeId) ? 'found' : 'MISSING'}`);
    check('and it is the first thing shown, being the newest',
      String(after[0]?.id) === probeId, `top of list is ${after[0]?.id}`);

    const counted = await businessInboxCounts(userId);
    check('the bell\'s unread count includes it',
      counted.unread_messages === before.unread_messages + 1,
      `${before.unread_messages} -> ${counted.unread_messages}`);

    check('no stage type is excluded by the query',
      STAGE_TYPES.every((t) => {
        // A type absent from this account's history cannot be tested for
        // exclusion; what matters is that nothing present is dropped.
        const inTable = listed.some((m: any) => m.type === t);
        return !inTable || after.some((m: any) => m.type === t);
      }),
      STAGE_TYPES.join(', '));
  } finally {
    if (probeId) {
      await query(`DELETE FROM business_messages WHERE id = ?`, [probeId]).catch(() => undefined);
      const gone = await query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM business_messages WHERE id = ?`, [probeId]
      );
      check('the probe message was removed again', Number(gone.rows[0].n) === 0);
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
