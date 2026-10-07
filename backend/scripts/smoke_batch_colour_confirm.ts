/**
 * THE COLOUR POOL SURVIVES THE ROUND TRIP.
 *
 * The server proposed a COLOURED towel load and then refused its own proposal:
 *
 *   "Every white piece of Face Towel on order SWH#11092026000001 is already
 *    in a batch. Regenerate the distribution."
 *
 * The app sent `clothColour: 'COLOUR'` and `confirmBatches` reads it, but the
 * route's body mapper rebuilt each line from `orderItemId` and `quantity`
 * alone and dropped the third field, so every line arrived with no colour and
 * took the "omitted means WHITE" default. REGENERATE could never help: the
 * proposal was right every time and was discarded on the way back.
 *
 * WHAT THIS HOLDS THE FIX TO:
 *   - a line whose WHITE pieces are all washed is still offered for its
 *     COLOUR pieces, and the optimiser puts them in a COLOUR drum
 *   - confirming that drum through the SAME mapping the route uses creates a
 *     COLOUR batch and claims the COLOUR pieces
 *   - a line sent with no colour at all still means WHITE, so an older client
 *     is unaffected
 *
 * It confirms a REAL batch, because that is the only way to prove the path,
 * and the `finally` cancels it and deletes its rows — cancelling is what
 * releases `active_order_item_id`, so the pieces go back to the pool they
 * came from and the floor is left as it was found.
 */
import { query } from '../src/config/database';
import {
  optimizeBatches,
  confirmBatches,
  getBatchEligibility,
  updateBatchStatus,
  listMachines,
  toClothColour,
  ConfirmBatchInput,
} from '../src/services/sorterBatch.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

/**
 * The user the confirmation is attributed to.
 *
 * A real id, read rather than invented, because `laundry_batches.created_by`
 * is a foreign key — a made-up id would fail the insert for a reason that has
 * nothing to do with what is being tested. Whoever most recently created a
 * batch, falling back to any user at all.
 */
async function someSorterId(): Promise<string> {
  const prior = await query<{ created_by: string }>(
    `SELECT created_by FROM laundry_batches
      WHERE created_by IS NOT NULL ORDER BY id DESC LIMIT 1`
  );
  if (prior.rows[0]) return String(prior.rows[0].created_by);
  const any = await query<{ id: string }>(`SELECT id FROM users ORDER BY id LIMIT 1`);
  return any.rows[0] ? String(any.rows[0].id) : '0';
}

/**
 * THE ROUTE'S OWN MAPPING, applied to the body the app sends.
 *
 * Copied in shape from `POST /api/sorter/batches/confirm` so this exercises
 * the translation that was losing the field, not a hand-built service call
 * that would have passed all along.
 */
function asRouteWouldParse(body: any): ConfirmBatchInput[] {
  return (body.batches as any[]).map((entry: any) => {
    const lines = entry?.lines;
    return {
      machineId: String(entry?.machineId ?? entry?.machine_id ?? ''),
      lines: Array.isArray(lines)
        ? lines.map((line: any) => ({
            orderItemId: String(line?.orderItemId ?? line?.order_item_id ?? ''),
            quantity: Number(line?.quantity),
            clothColour: line?.clothColour ?? line?.cloth_colour,
          }))
        : undefined,
      orderItemIds: [],
    };
  });
}

const createdBatchIds: string[] = [];

async function main() {
  console.log('\nTHE COLOUR POOL, THROUGH THE ROUTE\n');

  const sorterId = await someSorterId();

  /* ---- A line can be live in one pool while exhausted in the other ---- */
  const eligibility = await getBatchEligibility();

  /*
   * NOTHING WAITING IS NOT A FAILURE.
   *
   * This file tests how COLOUR lines are handled, and it needs laundry at
   * the facility to do it. An empty floor -- every order delivered, or the
   * orders swept to COMPLETED as they were in October -- leaves it with no
   * subject, and reporting that as a broken colour pool would be a false
   * alarm that outlives the condition causing it.
   */
  if (eligibility.lines.length === 0) {
    console.log('  SKIP  nothing is waiting to be batched, so there is no pool to test');
    console.log('        (every order is COMPLETED; this needs laundry at the facility)');
    console.log(`
${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  }

  const colourLines = eligibility.lines.filter((l: any) => l.cloth_colour === 'COLOUR');
  check('the eligible list carries COLOUR lines, not only white ones',
    colourLines.length > 0,
    `${colourLines.length} of ${eligibility.lines.length} line(s) are coloured`);

  const splitPool = await query<any>(
    `SELECT oi.id, o.order_number, oi.service_name,
            pi.white_cloth_count AS wc, pi.color_cloth_count AS cc,
            COALESCE((SELECT SUM(boi.quantity) FROM batch_order_items boi
                       WHERE boi.active_order_item_id = oi.id
                         AND boi.cloth_colour = 'WHITE'), 0) AS white_batched
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN pending_item pi ON pi.order_item_id = oi.id
      WHERE pi.color_cloth_count > 0
        AND pi.white_cloth_count > 0
      ORDER BY oi.id DESC LIMIT 5`
  );
  const exhaustedWhite = splitPool.rows.find(
    (r: any) => Number(r.white_batched) >= Number(r.wc)
  );
  if (exhaustedWhite) {
    const stillOffered = eligibility.lines.some(
      (l: any) => String(l.order_item_id) === String(exhaustedWhite.id) && l.cloth_colour === 'COLOUR'
    );
    const notOfferedWhite = !eligibility.lines.some(
      (l: any) => String(l.order_item_id) === String(exhaustedWhite.id) && l.cloth_colour === 'WHITE'
    );
    check('a line with its white pieces all washed is still offered for its coloured ones',
      stillOffered && notOfferedWhite,
      `${exhaustedWhite.order_number} ${exhaustedWhite.service_name}: `
        + `${exhaustedWhite.white_batched}/${exhaustedWhite.wc} white batched, ${exhaustedWhite.cc} coloured`);
  } else {
    console.log('  SKIP  no line currently has one pool exhausted and the other free');
  }

  /* ---- The proposal, and the body the app would send back ---- */
  const proposal = await optimizeBatches();
  const colourBatch = proposal.batches.find((b: any) => b.cloth_colour === 'COLOUR');
  if (!colourBatch) {
    console.log('  SKIP  the optimiser proposed no coloured load right now');
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  }

  check('the proposed coloured drum holds only coloured lines',
    colourBatch.items.every((i: any) => i.cloth_colour === 'COLOUR'),
    `${colourBatch.machine_name}: ${colourBatch.items.length} line(s)`);

  // Exactly what SorterBatchDistributionScreen puts on the wire.
  const body = {
    batches: [{
      machineId: colourBatch.machine_id,
      lines: colourBatch.items.map((i: any) => ({
        orderItemId: i.order_item_id,
        quantity: i.quantity,
        clothColour: i.cloth_colour,
      })),
    }],
  };

  const parsed = asRouteWouldParse(body);
  check('the route keeps the colour on every line it parses',
    parsed[0].lines!.every((l) => toClothColour(l.clothColour) === 'COLOUR'),
    parsed[0].lines!.map((l) => String(l.clothColour)).join(', '));

  /* ---- Confirm it for real ---- */
  const result = await confirmBatches(parsed, sorterId);
  result.batches.forEach((b) => createdBatchIds.push(b.id));

  check('the batch is created rather than refused',
    result.batches.length === 1, `${result.batches.length} batch(es)`);
  check('and it is a COLOUR batch, which is what the proposal said',
    result.batches[0]?.cloth_colour === 'COLOUR',
    String(result.batches[0]?.cloth_colour));

  const claimed = await query<any>(
    `SELECT cloth_colour, SUM(quantity) AS pieces FROM batch_order_items
      WHERE batch_id = ? GROUP BY cloth_colour`,
    [result.batches[0].id]
  );
  check('the pieces it claimed came from the COLOUR pool',
    claimed.rows.length === 1 && claimed.rows[0].cloth_colour === 'COLOUR',
    claimed.rows.map((r: any) => `${r.cloth_colour}:${r.pieces}`).join(' '));

  /* ---- An old client, sending no colour, still means white ---- */
  const noColour = asRouteWouldParse({
    batches: [{ machineId: 'x', lines: [{ orderItemId: '1', quantity: 1 }] }],
  });
  check('a line sent with no colour still reads as WHITE',
    toClothColour(noColour[0].lines![0].clothColour) === 'WHITE',
    `clothColour was ${String(noColour[0].lines![0].clothColour)}`);
}

async function cleanup() {
  for (const id of createdBatchIds) {
    try {
      // CANCELLED is what releases active_order_item_id back to NULL, so the
      // pieces return to the pool. Deleting the row without this would strand
      // them, claimed by a batch that no longer exists.
      await updateBatchStatus(id, 'CANCELLED', '0');
      await query(`DELETE FROM batch_order_items WHERE batch_id = ?`, [id]);
      await query(`DELETE FROM batch_garments WHERE batch_id = ?`, [id]).catch(() => undefined);
      await query(`DELETE FROM laundry_batches WHERE id = ?`, [id]);
    } catch (e: any) {
      console.log(`  WARN  could not clean up batch ${id}: ${e?.message}`);
    }
  }
  if (createdBatchIds.length > 0) {
    const left = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM laundry_batches WHERE id IN (${createdBatchIds.map(() => '?').join(',')})`,
      createdBatchIds
    );
    check('the batch this smoke created was removed again',
      Number(left.rows[0].n) === 0, `${left.rows[0].n} left`);

    const machines = await listMachines();
    check('and every machine is available again',
      machines.every((m) => m.status !== 'IN_USE'),
      machines.map((m) => `${m.code}:${m.status}`).join(' '));
  }
}

main()
  .then(cleanup, async (e) => { console.error(e); await cleanup(); failed++; })
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
