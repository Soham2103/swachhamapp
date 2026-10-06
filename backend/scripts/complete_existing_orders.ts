/**
 * CARRY EVERY OPEN ORDER THROUGH TO COMPLETED, AND FREE THE FLOOR.
 *
 * A one-off operational task, written as a script rather than done by hand
 * in a SQL client so that what was done is readable afterwards and can be
 * re-run safely.
 *
 * ============================================================
 * WHAT IT DOES
 * ============================================================
 *
 *   1. Every order not already COMPLETED or CANCELLED is advanced through
 *      the workflow's own stage sequence, one stage at a time, with a row
 *      written to `order_status_history` for each — so an order that was
 *      sitting at ORDER_PLACED ends up with the same audit trail it would
 *      have had if it had been worked through normally.
 *
 *   2. Its pickup and delivery rows are closed, so a completed order does
 *      not leave a SCHEDULED collection behind it on the Manager's queue.
 *
 *   3. Open rider jobs are CANCELLED and their live offers EXPIRED, which
 *      is what actually frees the riders.
 *
 *   4. Rider profiles and machines are set to free, and the counts are
 *      recomputed from the rows rather than assumed.
 *
 * ============================================================
 * WHAT IT DELIBERATELY DOES NOT DO
 * ============================================================
 *
 * NO NOTIFICATIONS. The live transitions call `notifyOrderStage`, which
 * writes to real hotels' inboxes. Replaying weeks of history through it
 * would deliver 150-200 messages announcing that orders finished long ago
 * are "out for delivery" — and a message cannot be unsent. The stages are
 * written directly here for that reason, which is the one way this differs
 * from the service path.
 *
 * NO DELETIONS, and nothing outside the three things named above. A
 * CANCELLED order stays cancelled: it is not open work and completing it
 * would rewrite a decision somebody made.
 *
 * IT IS IDEMPOTENT. Everything it touches is selected by being in a
 * non-final state, so a second run finds nothing to do.
 *
 * ONE TRANSACTION. Either the whole floor is consistent afterwards or
 * nothing moved; a half-applied sweep would be worse than the state it
 * started from.
 */
import { getClient, query } from '../src/config/database';

/**
 * The stages an order passes through, in order.
 *
 * Taken from what `order_status_history` actually records rather than from
 * the column's full enum, which carries several stages this operation has
 * never written. The two `*_ASSIGNED` stages are deliberately left out:
 * they mean a named rider took the job, and inventing them would put a
 * claim in the audit trail that nobody did.
 */
const SEQUENCE = [
  'PENDING_APPROVAL',
  'ORDER_PLACED',
  'PICKED_UP',
  'RECEIVED_AT_FACILITY',
  'READY_FOR_DELIVERY',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'COMPLETED',
] as const;

/** Stages that are not on the main line but are a valid place to be. */
const OFF_SEQUENCE: Record<string, number> = {
  // Both mean the collection is arranged but not yet made: resume at PICKED_UP.
  PICKUP_SCHEDULED: SEQUENCE.indexOf('ORDER_PLACED'),
  PICKUP_ASSIGNED: SEQUENCE.indexOf('ORDER_PLACED'),
  // The facility stages all sit between arrival and ready.
  SORTING: SEQUENCE.indexOf('RECEIVED_AT_FACILITY'),
  WASHING: SEQUENCE.indexOf('RECEIVED_AT_FACILITY'),
  DRYING: SEQUENCE.indexOf('RECEIVED_AT_FACILITY'),
  IRONING: SEQUENCE.indexOf('RECEIVED_AT_FACILITY'),
  QUALITY_CHECK: SEQUENCE.indexOf('RECEIVED_AT_FACILITY'),
  PARTIALLY_COMPLETED: SEQUENCE.indexOf('READY_FOR_DELIVERY'),
  DELIVERY_ASSIGNED: SEQUENCE.indexOf('READY_FOR_DELIVERY'),
};

/** Where in the sequence an order currently stands. */
function positionOf(status: string): number {
  const onLine = SEQUENCE.indexOf(status as typeof SEQUENCE[number]);
  if (onLine >= 0) return onLine;
  const off = OFF_SEQUENCE[status];
  return off === undefined ? -1 : off;
}

const NOTE = 'Bulk completion of existing orders';

async function main() {
  const commit = process.argv.includes('--commit');
  console.log(`\nCOMPLETE EXISTING ORDERS  ${commit ? '(COMMITTING)' : '(DRY RUN — pass --commit to apply)'}\n`);

  /* ---- What we are about to touch ---- */
  const before = await query<any>(
    `SELECT status, COUNT(*) AS n FROM orders
      WHERE status NOT IN ('COMPLETED','CANCELLED')
      GROUP BY status ORDER BY n DESC`
  );
  const open = await query<any>(
    `SELECT id, order_number, status FROM orders
      WHERE status NOT IN ('COMPLETED','CANCELLED') ORDER BY id`
  );

  console.log('  ORDERS TO CARRY FORWARD');
  before.rows.forEach((r: any) => console.log(`    ${String(r.status).padEnd(24)} ${r.n}`));
  console.log(`    ${'TOTAL'.padEnd(24)} ${open.rows.length}\n`);

  const unknown = open.rows.filter((o: any) => positionOf(o.status) < 0);
  if (unknown.length > 0) {
    console.log('  REFUSING: these orders are at a status this script does not know how');
    console.log('  to advance, and guessing would write a false audit trail:');
    unknown.forEach((o: any) => console.log(`    ${o.order_number}  ${o.status}`));
    process.exit(1);
  }

  const jobs = await query<any>(
    `SELECT COUNT(*) AS n FROM rider_jobs WHERE status NOT IN ('COMPLETED','CANCELLED')`
  );
  const offers = await query<any>(
    `SELECT COUNT(*) AS n FROM rider_job_offers WHERE status IN ('OFFERED','HELD')`
  );
  const pickups = await query<any>(
    `SELECT COUNT(*) AS n FROM pickups WHERE status NOT IN ('COMPLETED','CANCELLED')`
  );
  const deliveries = await query<any>(
    `SELECT COUNT(*) AS n FROM deliveries WHERE status NOT IN ('COMPLETED','CANCELLED')`
  );
  const busyMachines = await query<any>(
    `SELECT COUNT(*) AS n FROM machines WHERE status = 'IN_USE'`
  );

  console.log('  ALSO TO BE CLOSED');
  console.log(`    open rider jobs        ${jobs.rows[0].n}  -> CANCELLED`);
  console.log(`    live job offers        ${offers.rows[0].n}  -> EXPIRED`);
  console.log(`    open pickups           ${pickups.rows[0].n}  -> COMPLETED`);
  console.log(`    open deliveries        ${deliveries.rows[0].n}  -> COMPLETED`);
  console.log(`    machines in use        ${busyMachines.rows[0].n}  -> AVAILABLE`);

  // How many history rows this will write, so the scale is visible first.
  const steps = open.rows.reduce(
    (sum: number, o: any) => sum + (SEQUENCE.length - 1 - positionOf(o.status)),
    0
  );
  console.log(`\n    stage transitions to record  ${steps}`);
  console.log('    notifications to be sent     0   (suppressed deliberately)\n');

  if (!commit) {
    console.log('  Nothing was written. Re-run with --commit to apply.\n');
    process.exit(0);
  }

  /* ---- Apply, all or nothing ---- */
  const connection = await getClient();
  let moved = 0;
  let written = 0;
  try {
    await connection.beginTransaction();

    for (const order of open.rows) {
      const from = positionOf(order.status);
      for (let i = from + 1; i < SEQUENCE.length; i += 1) {
        const stage = SEQUENCE[i];
        await connection.execute(
          `UPDATE orders SET status = ?, updated_at = NOW() WHERE id = ?`,
          [stage, order.id]
        );
        /*
         * `changed_by` is left NULL rather than attributed to a person: no
         * operator did this, and naming one in the audit trail would be a
         * small lie in the one table whose job is to say who did what.
         */
        await connection.execute(
          `INSERT INTO order_status_history (order_id, status, changed_by, notes)
           VALUES (?, ?, NULL, ?)`,
          [order.id, stage, NOTE]
        );
        written += 1;
      }
      moved += 1;
    }

    // The collection and the return, closed with their orders.
    await connection.execute(
      `UPDATE pickups SET status = 'COMPLETED',
              picked_up_at = COALESCE(picked_up_at, NOW()), updated_at = NOW()
        WHERE status NOT IN ('COMPLETED','CANCELLED')`
    );
    await connection.execute(
      `UPDATE deliveries SET status = 'COMPLETED',
              delivered_at = COALESCE(delivered_at, NOW()), updated_at = NOW()
        WHERE status NOT IN ('COMPLETED','CANCELLED')`
    );

    /*
     * RIDER WORK IS CANCELLED, NOT COMPLETED.
     *
     * These jobs were offered and never taken, or never assigned at all.
     * Marking them COMPLETED would record that a rider made a collection
     * they never made, and those rows feed the riders' own completed-job
     * counts. Cancelling frees the rider and tells the truth.
     */
    await connection.execute(
      `UPDATE rider_jobs SET status = 'CANCELLED', updated_at = NOW()
        WHERE status NOT IN ('COMPLETED','CANCELLED')`
    );
    await connection.execute(
      `UPDATE rider_job_offers SET status = 'EXPIRED'
        WHERE status IN ('OFFERED','HELD')`
    );

    /*
     * The rider's own counter, RECOMPUTED from the jobs rather than set to
     * zero: if anything is still live it should still be counted, and a
     * hardcoded zero would hide it.
     */
    await connection.execute(
      `UPDATE rider_profiles rp
          SET rp.active_job_count = (
                SELECT COUNT(*) FROM rider_jobs rj
                 WHERE rj.rider_id = rp.user_id
                   AND rj.status IN ('ASSIGNED','EN_ROUTE','ARRIVED','COLLECTED','HELD')
              ),
              rp.updated_at = NOW()`
    );

    await connection.execute(
      `UPDATE machines SET status = 'AVAILABLE', updated_at = NOW()
        WHERE status = 'IN_USE'`
    );

    await connection.commit();
    console.log(`  Committed: ${moved} order(s) carried forward, ${written} stage(s) recorded.\n`);
  } catch (error) {
    await connection.rollback();
    console.error('  ROLLED BACK — nothing was changed.');
    throw error;
  } finally {
    connection.release();
  }

  /* ---- What it looks like now ---- */
  const after = await query<any>(
    `SELECT status, COUNT(*) AS n FROM orders GROUP BY status ORDER BY n DESC`
  );
  console.log('  ORDERS NOW');
  after.rows.forEach((r: any) => console.log(`    ${String(r.status).padEnd(24)} ${r.n}`));

  const jobsAfter = await query<any>(
    `SELECT status, COUNT(*) AS n FROM rider_jobs GROUP BY status ORDER BY n DESC`
  );
  console.log('\n  RIDER JOBS NOW');
  jobsAfter.rows.forEach((r: any) => console.log(`    ${String(r.status).padEnd(14)} ${r.n}`));

  const profiles = await query<any>(
    `SELECT user_id, is_online, active_job_count FROM rider_profiles ORDER BY user_id`
  );
  console.log('\n  RIDERS NOW');
  profiles.rows.forEach((r: any) =>
    console.log(`    rider ${r.user_id}: online=${!!r.is_online} active jobs=${r.active_job_count}`)
  );

  const machinesAfter = await query<any>(`SELECT code, status FROM machines ORDER BY id`);
  console.log('\n  MACHINES NOW');
  machinesAfter.rows.forEach((r: any) => console.log(`    ${r.code}  ${r.status}`));

  console.log('');
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
