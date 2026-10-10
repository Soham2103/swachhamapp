import { query } from '../config/database';
import { logger } from '../utils/logger';

/**
 * PIECES OF A PARTLY-DISPATCHED ORDER THAT HAVE NOT GONE OUT YET.
 *
 * Non-zero only when the Sorter has sent part of an order and part is still
 * at the facility (pending, or released and waiting for "Send Remaining
 * Items"). Every other order — including one never dispatched at all, and one
 * whose last pieces have now gone — returns 0, so callers behave exactly as
 * they always did.
 *
 * The rider steps of a delivery use this to leave such an order at
 * PARTIALLY_COMPLETED rather than marking it assigned, out for delivery or
 * delivered while some of it is still here.
 *
 * Fails open: if migration 083 is not applied yet (no `dispatched_quantity`
 * column), it returns 0 and the existing behaviour is untouched.
 */
export async function undispatchedPieces(orderId: string, connection?: any): Promise<number> {
  const sql = `SELECT
      COALESCE(SUM(GREATEST(COALESCE(original_quantity, quantity) - COALESCE(dispatched_quantity, 0), 0)), 0) AS remaining,
      COALESCE(SUM(COALESCE(dispatched_quantity, 0)), 0) AS sent
    FROM order_items WHERE order_id = ?`;
  try {
    let row: any;
    if (connection) {
      const [rows]: any = await connection.execute(sql, [orderId]);
      row = rows[0];
    } else {
      const result = await query<any>(sql, [orderId]);
      row = result.rows[0];
    }
    const sent = Number(row?.sent || 0);
    const remaining = Number(row?.remaining || 0);
    return sent > 0 && remaining > 0 ? remaining : 0;
  } catch (error) {
    logger.warn(
      `[PartialDispatch] could not read dispatched quantities for order ${orderId} ` +
        `(is migration 083 applied?): ${error instanceof Error ? error.message : String(error)}`
    );
    return 0;
  }
}

/**
 * Pieces already dispatched, per order line, for one order.
 *
 * Returns null when the column does not exist yet (migration 083 not
 * applied), so callers fall back to treating nothing as dispatched — which
 * is exactly how every order behaved before this feature.
 */
export async function dispatchedByItem(
  orderId: string,
  connection?: any
): Promise<Map<string, number> | null> {
  const sql = `SELECT id, COALESCE(dispatched_quantity, 0) AS dispatched_quantity
                 FROM order_items WHERE order_id = ?`;
  try {
    let rows: any[];
    if (connection) {
      const [r]: any = await connection.execute(sql, [orderId]);
      rows = r;
    } else {
      rows = (await query<any>(sql, [orderId])).rows;
    }
    return new Map(rows.map((r: any) => [String(r.id), Number(r.dispatched_quantity || 0)]));
  } catch (error) {
    logger.warn(
      `[PartialDispatch] dispatched quantities unavailable for order ${orderId} ` +
        `(is migration 083 applied?): ${error instanceof Error ? error.message : String(error)}`
    );
    return null;
  }
}

/* ===================================================================
 * THE SCHEMA, APPLIED BY THE SERVER ITSELF
 * =================================================================== */

let schemaReady: Promise<boolean> | null = null;

/**
 * THE FIRST BATCH OF ORDERS DISPATCHED BEFORE BATCHES WERE RECORDED.
 *
 * Where an order's first delivery (round 1) has no batch record but every
 * LATER round does (or there is none yet), round 1 is exactly what was
 * dispatched minus what the later rounds carried — so it is filled in from
 * `dispatched_quantity`. An order with two or more unrecorded rounds cannot
 * be split exactly and is left alone. Never fails the schema step.
 */
async function backfillFirstBatches(): Promise<void> {
  try {
    const result = await query(
      `INSERT IGNORE INTO dispatch_batch_items
         (order_id, dispatch_round, order_item_id, item_name, quantity)
       SELECT oi.order_id, 1, oi.id, oi.service_name,
              GREATEST(COALESCE(oi.dispatched_quantity, 0) - COALESCE((
                SELECT SUM(b.quantity) FROM dispatch_batch_items b
                 WHERE b.order_id = oi.order_id AND b.order_item_id = oi.id AND b.dispatch_round <> 1
              ), 0), 0)
         FROM order_items oi
        WHERE COALESCE(oi.dispatched_quantity, 0) > 0
          AND EXISTS (SELECT 1 FROM rider_jobs j
                       WHERE j.order_id = oi.order_id AND j.job_type = 'DELIVERY' AND j.dispatch_round = 1)
          AND NOT EXISTS (SELECT 1 FROM dispatch_batch_items b1
                           WHERE b1.order_id = oi.order_id AND b1.dispatch_round = 1)
          AND NOT EXISTS (SELECT 1 FROM rider_jobs j2
                           WHERE j2.order_id = oi.order_id AND j2.job_type = 'DELIVERY'
                             AND j2.dispatch_round > 1
                             AND NOT EXISTS (SELECT 1 FROM dispatch_batch_items b2
                                              WHERE b2.order_id = j2.order_id
                                                AND b2.dispatch_round = j2.dispatch_round))`
    );
    if (result.rowCount) {
      logger.info(`[PartialDispatch] recorded ${result.rowCount} first-batch line(s) for earlier dispatches`);
    }
  } catch (error) {
    logger.warn(
      `[PartialDispatch] first-batch backfill skipped: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const r = await query<any>(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number(r.rows[0]?.n || 0) > 0;
}

async function indexExists(table: string, index: string): Promise<boolean> {
  const r = await query<any>(
    `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, index]
  );
  return Number(r.rows[0]?.n || 0) > 0;
}

/**
 * MIGRATION 083, APPLIED ON DEMAND — so partial dispatch works whether or not
 * `npm run migrate` was run after deploying.
 *
 * Exactly the steps of `database/migrations/083_partial_dispatch.sql`, each
 * guarded by its own existence check, so running it on a database that
 * already has them changes nothing. The backfill runs only in the pass that
 * adds the column, as in the migration.
 *
 * NEVER CALLED INSIDE A TRANSACTION. A schema change waits for every open
 * transaction on the table, so it is run at server start and before a
 * Sorter transaction begins — never while one holds row locks. Memoised: the
 * checks run once per process; a failure is logged and retried next time.
 */
export function ensurePartialDispatchSchema(): Promise<boolean> {
  if (schemaReady) return schemaReady;
  schemaReady = (async () => {
    try {
      if (!(await columnExists('order_items', 'dispatched_quantity'))) {
        await query(
          `ALTER TABLE order_items
             ADD COLUMN dispatched_quantity INT NOT NULL DEFAULT 0 AFTER pending_quantity`
        );
        // Orders already handed to delivery have sent everything.
        await query(
          `UPDATE order_items oi
             JOIN orders o ON o.id = oi.order_id
              SET oi.dispatched_quantity = COALESCE(oi.original_quantity, oi.quantity)
            WHERE o.status IN ('DELIVERY_ASSIGNED','OUT_FOR_DELIVERY','DELIVERED','COMPLETED')`
        );
        // A part-finished order the Sorter has already sent out once.
        await query(
          `UPDATE order_items oi
             JOIN orders o ON o.id = oi.order_id
              SET oi.dispatched_quantity =
                    GREATEST(COALESCE(oi.original_quantity, oi.quantity) - COALESCE(oi.pending_quantity, 0), 0)
            WHERE o.status = 'PARTIALLY_COMPLETED'
              AND EXISTS (SELECT 1 FROM order_status_history h
                           WHERE h.order_id = o.id
                             AND h.order_item_id IS NULL
                             AND h.notes = 'Marked out_for_delivery by sorter')`
        );
        logger.info('[PartialDispatch] added order_items.dispatched_quantity (migration 083)');
      }
      if (!(await columnExists('rider_jobs', 'dispatch_round'))) {
        await query(
          `ALTER TABLE rider_jobs ADD COLUMN dispatch_round INT NOT NULL DEFAULT 1 AFTER job_type`
        );
        logger.info('[PartialDispatch] added rider_jobs.dispatch_round (migration 083)');
      }
      if (!(await indexExists('rider_jobs', 'uk_rider_job_order_type_round'))) {
        await query(
          `ALTER TABLE rider_jobs
             ADD UNIQUE KEY uk_rider_job_order_type_round (order_id, job_type, dispatch_round)`
        );
      }
      if (await indexExists('rider_jobs', 'uk_rider_job_order_type')) {
        await query(`ALTER TABLE rider_jobs DROP INDEX uk_rider_job_order_type`);
      }
      /*
       * WHAT EACH DISPATCH BATCH CARRIED, per item.
       *
       * `order_items.dispatched_quantity` is a running total, so it cannot
       * say what went in the 2nd or 3rd "Send Remaining Items". One row per
       * (order, dispatch round, item) is written by the Sorter's dispatch, and
       * the rider's card for that round's DELIVERY job shows exactly those
       * quantities. A new table, so nothing existing is altered.
       */
      await query(
        `CREATE TABLE IF NOT EXISTS dispatch_batch_items (
           order_id       BIGINT UNSIGNED NOT NULL,
           dispatch_round INT NOT NULL,
           order_item_id  BIGINT UNSIGNED NOT NULL,
           item_name      VARCHAR(255) NULL,
           quantity       INT NOT NULL DEFAULT 0,
           created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
           PRIMARY KEY (order_id, dispatch_round, order_item_id)
         ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
      );
      await backfillFirstBatches();
      return true;
    } catch (error) {
      logger.error(
        `[PartialDispatch] could not apply the partial-dispatch schema (migration 083): ` +
          `${error instanceof Error ? error.message : String(error)}. Run "npm run migrate".`
      );
      schemaReady = null;
      return false;
    }
  })();
  return schemaReady;
}
