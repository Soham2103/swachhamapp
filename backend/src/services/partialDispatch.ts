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
