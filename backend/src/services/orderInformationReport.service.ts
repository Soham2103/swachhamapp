import { query } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';

/**
 * ORDER INFORMATION REPORT — one establishment, a date range, one row per
 * order and one column per item.
 *
 * READ-ONLY. Built from the existing order records; nothing is written.
 *
 *   Ordered Date   the day the order was placed, in business time
 *   Order Number   as everywhere else
 *   <item> ...     one column for every item name found in the selected
 *                  orders, holding that order's ORDERED quantity of it
 *                  (`order_items.original_quantity`, the line as placed,
 *                  falling back to `quantity` on older rows). An order
 *                  without the item shows 0.
 *
 * BOTH DATES ARE INCLUDED. Cancelled orders are left out, as in every other
 * report: nothing was ordered on an order that never happened.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export interface OrderInformationReport {
  business: { id: string; name: string };
  from: string;
  to: string;
  /** Every item name in the selected orders, alphabetical: the columns. */
  items: string[];
  rows: Array<{
    order_id: string;
    order_number: string;
    /** YYYY-MM-DD, business time. */
    ordered_date: string;
    /** 07-10-2026, ready to print. */
    ordered_date_label: string;
    /** Keyed by item name; every column is present, 0 when not ordered. */
    quantities: Record<string, number>;
    /** The row's sum: every item quantity on this order added up. */
    total: number;
  }>;
  /** Each item's quantity across all the rows. */
  item_totals: Record<string, number>;
  /** Every quantity in the report added up. */
  grand_total: number;
}

const label = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
};

export async function buildOrderInformationReport(
  businessIdInput: unknown,
  fromInput: unknown,
  toInput: unknown
): Promise<OrderInformationReport> {
  const businessId = String(businessIdInput ?? '').trim();
  if (!/^\d+$/.test(businessId)) {
    throw new AppError('Please choose an establishment.', 400);
  }
  const from = String(fromInput ?? '').trim();
  const to = String(toInput ?? '').trim();
  if (!DATE_ONLY.test(from) || !DATE_ONLY.test(to)) {
    throw new AppError('Please choose a From date and a To date.', 400);
  }
  if (from > to) {
    throw new AppError('From date cannot be later than To date.', 400);
  }

  const business = await query<any>(
    `SELECT id, COALESCE(NULLIF(TRIM(establishment_name), ''), name) AS name
       FROM businesses WHERE id = ?`,
    [businessId]
  );
  if (business.rows.length === 0) throw new AppError('That establishment was not found.', 404);

  const dayExpr = `DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?))`;
  const result = await query<any>(
    `SELECT o.id AS order_id, o.order_number,
            DATE_FORMAT(${dayExpr}, '%Y-%m-%d') AS ordered_date,
            oi.service_name AS item_name,
            SUM(COALESCE(oi.original_quantity, oi.quantity, 0)) AS quantity
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
       JOIN order_items oi ON oi.order_id = o.id
      WHERE bu.business_id = ?
        AND o.status <> 'CANCELLED'
        AND ${dayExpr} BETWEEN ? AND ?
      GROUP BY o.id, o.order_number, ordered_date, oi.service_name
      ORDER BY ordered_date ASC, o.created_at ASC, o.id ASC`,
    [config.BUSINESS_TZ_OFFSET, businessId, config.BUSINESS_TZ_OFFSET, from, to]
  );

  const itemSet = new Set<string>();
  const byOrder = new Map<string, OrderInformationReport['rows'][number]>();
  for (const r of result.rows) {
    const item = String(r.item_name ?? '').trim() || 'Item';
    itemSet.add(item);
    const id = String(r.order_id);
    let row = byOrder.get(id);
    if (!row) {
      row = {
        order_id: id,
        order_number: String(r.order_number),
        ordered_date: String(r.ordered_date),
        ordered_date_label: label(String(r.ordered_date)),
        quantities: {},
        total: 0,
      };
      byOrder.set(id, row);
    }
    row.quantities[item] = (row.quantities[item] || 0) + Number(r.quantity || 0);
  }

  const items = [...itemSet].sort((a, b) => a.localeCompare(b));
  const item_totals: Record<string, number> = {};
  for (const item of items) item_totals[item] = 0;

  const rows = [...byOrder.values()];
  let grand_total = 0;
  for (const row of rows) {
    let total = 0;
    for (const item of items) {
      const q = row.quantities[item] || 0;
      row.quantities[item] = q;
      item_totals[item] += q;
      total += q;
    }
    row.total = total;
    grand_total += total;
  }

  return {
    business: { id: businessId, name: String(business.rows[0].name) },
    from,
    to,
    items,
    rows,
    item_totals,
    grand_total,
  };
}
