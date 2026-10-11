import { query } from '../config/database';
import { config } from '../config/env';
import { resolveGatePassDate } from './gatePass.service';

/**
 * THE SORTER'S GATE PASS BY DATE — every business order placed on one day,
 * one line per order item.
 *
 * READ-ONLY. Built from the existing order and processing records; nothing
 * is written or changed, and the per-business Gate Pass (`gatePass.service`)
 * is untouched.
 *
 * PER ORDER ITEM:
 *
 *   Opening Quantity    what the business user ordered on that line —
 *                       `order_items.original_quantity` (the line as it was
 *                       placed), falling back to `quantity` for older rows.
 *   Processed Quantity  how much of that same line (same order number, same
 *                       item) has been processed and sent out so far —
 *                       `order_items.dispatched_quantity`, every Send Ready /
 *                       Send Pending batch added up. Never more than the
 *                       Opening Quantity.
 *   Balanced Quantity   Opening − Processed.
 *
 * THE DATE is the day the order was placed, in business time — the same
 * reckoning the Sorter's request lists use. Cancelled orders are left out,
 * as in every other report.
 */

export interface GatePassOrderRow {
  /** 1-based, as shown in the Sr. No. column. */
  sr_no: number;
  establishment_name: string;
  order_id: string;
  order_number: string;
  order_item_id: string;
  item_name: string;
  opening_quantity: number;
  processed_quantity: number;
  /** Opening − Processed. */
  balanced_quantity: number;
}

export interface GatePassOrders {
  /** YYYY-MM-DD. */
  date: string;
  /** 08-10-2026, as the documents print a date. */
  date_label: string;
  /** How many distinct orders the rows cover. */
  order_count: number;
  rows: GatePassOrderRow[];
  totals: {
    opening_quantity: number;
    processed_quantity: number;
    balanced_quantity: number;
  };
}

export async function buildGatePassOrders(dateInput: unknown): Promise<GatePassOrders> {
  const date = await resolveGatePassDate(dateInput);

  const sql = (processedExpr: string) =>
    `SELECT o.id AS order_id, o.order_number,
            COALESCE(NULLIF(TRIM(b.establishment_name), ''), b.name, 'Customer') AS establishment_name,
            oi.id AS order_item_id,
            oi.service_name AS item_name,
            COALESCE(oi.original_quantity, oi.quantity, 0) AS opening_quantity,
            ${processedExpr} AS processed_quantity
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
       JOIN businesses b ON b.id = bu.business_id
       JOIN order_items oi ON oi.order_id = o.id
      WHERE o.status <> 'CANCELLED'
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) = ?
      ORDER BY establishment_name ASC, o.created_at ASC, o.order_number ASC,
               oi.service_name ASC, oi.id ASC`;
  const params = [config.BUSINESS_TZ_OFFSET, date];

  let result: any;
  try {
    result = await query<any>(sql(`COALESCE(oi.dispatched_quantity, 0)`), params);
  } catch (error: any) {
    // No per-line dispatch record yet (migration 083 not applied): the same
    // fallback the per-business Gate Pass uses — the line less what is held.
    if (error?.code !== 'ER_BAD_FIELD_ERROR' && error?.errno !== 1054) throw error;
    result = await query<any>(
      sql(`GREATEST(oi.quantity - COALESCE(oi.pending_quantity, 0), 0)`),
      params
    );
  }

  const rows: GatePassOrderRow[] = result.rows.map((r: any, index: number) => {
    const opening = Math.max(0, Number(r.opening_quantity || 0));
    // Capped at what was ordered, so the balance never goes below zero.
    const processed = Math.min(opening, Math.max(0, Number(r.processed_quantity || 0)));
    return {
      sr_no: index + 1,
      establishment_name: String(r.establishment_name),
      order_id: String(r.order_id),
      order_number: String(r.order_number),
      order_item_id: String(r.order_item_id),
      item_name: String(r.item_name ?? ''),
      opening_quantity: opening,
      processed_quantity: processed,
      balanced_quantity: opening - processed,
    };
  });

  const totals = rows.reduce(
    (sum, r) => ({
      opening_quantity: sum.opening_quantity + r.opening_quantity,
      processed_quantity: sum.processed_quantity + r.processed_quantity,
      balanced_quantity: sum.balanced_quantity + r.balanced_quantity,
    }),
    { opening_quantity: 0, processed_quantity: 0, balanced_quantity: 0 }
  );

  const [y, m, d] = date.split('-');
  return {
    date,
    date_label: `${d}-${m}-${y}`,
    order_count: new Set(rows.map((r) => r.order_id)).size,
    rows,
    totals,
  };
}
