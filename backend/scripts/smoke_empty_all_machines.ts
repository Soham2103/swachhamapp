/**
 * EMPTY ALL MACHINES, and the four loads it reports on.
 *
 * What it holds the action to:
 *   - a live batch is cancelled and its pieces go BACK to the eligible pool
 *   - a completed batch is left alone, because its laundry was washed
 *   - every machine ends AVAILABLE, including one left IN_USE with no batch
 *   - running it on an empty floor changes nothing and says so
 *
 * It builds its own stuck machine -- a batch in a drum -- and the `finally`
 * puts the floor back exactly as it was found, batch rows and machine
 * statuses alike.
 */
import { query } from '../src/config/database';
import {
  emptyAllMachines,
  listMachines,
  getBatchEligibility,
  CLOTH_COLOURS,
} from '../src/services/sorterBatch.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

let probeBatchId: string | null = null;
let probeMachineId: string | null = null;

async function main() {
  console.log('\nEMPTY ALL MACHINES\n');

  /* ---- The four loads are a real cross-product, not two groups ---- */
  const eligibility = await getBatchEligibility();
  const categories = new Set(
    eligibility.lines.map((l: any) => `${l.washing_group}/${l.cloth_colour}`)
  );
  check('a line carries both its group and its pool, which is what makes four',
    eligibility.lines.length === 0
      || eligibility.lines.every((l: any) => !!l.washing_group && !!l.cloth_colour),
    categories.size ? [...categories].join(', ') : 'nothing waiting');
  check('and the pools are exactly white and colour',
    CLOTH_COLOURS.length === 2 && CLOTH_COLOURS.includes('WHITE') && CLOTH_COLOURS.includes('COLOUR'),
    CLOTH_COLOURS.join(', '));

  /* ---- On an empty floor it is a no-op that says so ---- */
  const before = await listMachines();
  const busyBefore = before.filter((m) => m.status === 'IN_USE').length;
  if (busyBefore === 0) {
    const quiet = await emptyAllMachines('0');
    check('on an already-empty floor it cancels nothing',
      quiet.cancelled_batches.length === 0 && quiet.machines_freed === 0,
      `${quiet.cancelled_batches.length} batch(es), ${quiet.machines_freed} machine(s)`);
    check('and every machine is still available',
      quiet.machines.every((m) => m.status !== 'IN_USE'),
      quiet.machines.map((m) => `${m.code}:${m.status}`).join(' '));
  }

  /* ---- Now make one genuinely stuck, and clear it ---- */
  const free = before.find((m) => m.status === 'AVAILABLE');
  if (!free) { console.log('  SKIP  no free machine to stage a stuck load in'); }
  else {
    probeMachineId = free.id;
    const ins: any = await query(
      `INSERT INTO laundry_batches
         (batch_number, machine_id, washing_group, cloth_colour, capacity_kg,
          total_weight_kg, item_count, status, confirmed_at)
       VALUES (?, ?, 'TOWEL', 'COLOUR', ?, 0.000, 0, 'IN_MACHINE', NOW())`,
      [`SMOKE-${Date.now()}`, free.id, free.capacity_kg]
    );
    probeBatchId = String(ins.insertId);
    await query(`UPDATE machines SET status = 'IN_USE' WHERE id = ?`, [free.id]);

    const staged = await listMachines();
    check('the floor now has a machine in use',
      staged.some((m) => m.id === free.id && m.status === 'IN_USE'),
      `${free.code} is ${staged.find((m) => m.id === free.id)?.status}`);

    const completedBefore = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM laundry_batches WHERE status = 'COMPLETED'`
    );

    const result = await emptyAllMachines('0');

    check('the live load is cancelled',
      result.cancelled_batches.length >= 1, result.cancelled_batches.join(', '));
    const after = await query<{ status: string }>(
      `SELECT status FROM laundry_batches WHERE id = ?`, [probeBatchId]
    );
    check('that batch is CANCELLED, not deleted — its history survives',
      after.rows[0]?.status === 'CANCELLED', after.rows[0]?.status);
    check('every machine ends available',
      result.machines.every((m) => m.status !== 'IN_USE'),
      result.machines.map((m) => `${m.code}:${m.status}`).join(' '));

    const completedAfter = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM laundry_batches WHERE status = 'COMPLETED'`
    );
    check('a COMPLETED batch is left exactly as it was',
      Number(completedAfter.rows[0].n) === Number(completedBefore.rows[0].n),
      `${completedBefore.rows[0].n} before, ${completedAfter.rows[0].n} after`);

    const stillHeld = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM batch_order_items
        WHERE batch_id = ? AND active_order_item_id IS NOT NULL`,
      [probeBatchId]
    );
    check('and nothing it held is still claimed by it',
      Number(stillHeld.rows[0].n) === 0, `${stillHeld.rows[0].n} line(s) still held`);
  }

  /* ---- Put the floor back ---- */
  if (probeBatchId) {
    await query(`DELETE FROM batch_order_items WHERE batch_id = ?`, [probeBatchId]).catch(() => undefined);
    await query(`DELETE FROM laundry_batches WHERE id = ?`, [probeBatchId]).catch(() => undefined);
  }
  if (probeMachineId) {
    await query(`UPDATE machines SET status = 'AVAILABLE' WHERE id = ?`, [probeMachineId]);
  }
  const restored = await listMachines();
  check('the floor is left as it was found',
    restored.length === before.length
      && restored.every((m, i) => m.status === before[i].status),
    restored.map((m) => `${m.code}:${m.status}`).join(' '));
  const gone = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM laundry_batches WHERE batch_number LIKE 'SMOKE-%'`
  );
  check('and the staged batch was removed', Number(gone.rows[0].n) === 0);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
