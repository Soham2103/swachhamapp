import { query } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import { ensurePartialDispatchSchema } from './partialDispatch';

/**
 * ===================================================================
 * LINEN PENDING REPORT — one partly-dispatched order, batch by batch
 * ===================================================================
 *
 * READ-ONLY. Nothing here writes to an order, an item or a dispatch.
 *
 * For each item of the order: the ordered quantity, then one line per
 * dispatch that carried that item, in dispatch-date order, with the pending
 * quantity AFTER that dispatch = ordered − everything dispatched so far.
 * 50 ordered, then 40, 3 and 2 dispatched on separate dates, reads 10, 7, 5.
 * An item nothing has been dispatched of yet still gets its line, with all
 * of it pending.
 *
 * WHERE THE DISPATCHES COME FROM. Each Sorter dispatch records what it
 * carried per item (`dispatch_batch_items`). Pieces counted as dispatched on
 * the item (`order_items.dispatched_quantity`) that no recorded batch
 * accounts for — dispatches made before batches were recorded — are shown as
 * one earlier dispatch, dated by the order's first delivery, so the pending
 * figure always matches the order.
 */

export interface LinenPendingDispatch {
  /** "10 Oct 2026", business time. "—" when the date is not known. */
  dispatched_date: string;
  dispatched_quantity: number;
  /** Ordered − cumulative dispatched, after this dispatch. */
  pending_quantity: number;
}

export interface LinenPendingItem {
  order_item_id: string;
  item_name: string;
  order_quantity: number;
  /** Oldest first. Empty when nothing of this item has been dispatched. */
  dispatches: LinenPendingDispatch[];
  /** What is still pending now. */
  pending_quantity: number;
}

export interface LinenPendingReport {
  order_id: string;
  establishment_name: string;
  order_number: string;
  /** "07 Oct 2026", business time. */
  order_date: string;
  status: string;
  items: LinenPendingItem[];
}

const DATE_FMT = `'%d %b %Y'`;

function requireId(value: unknown, what: string): string {
  const id = String(value ?? '').trim();
  if (!/^\d+$/.test(id)) throw new AppError(`Please choose ${what}.`, 400);
  return id;
}

/**
 * The Order Number filter's list: the establishment's orders that ARE
 * partially pending now, or WERE at any earlier point — including ones that
 * have since been fully dispatched. An order that was never partially
 * pending is not listed. Newest first.
 *
 * "Was partially pending" is read from the records the dispatch flow already
 * writes: the order's status history passing through PARTIALLY_COMPLETED, or
 * a later dispatch batch / delivery round (Send Remaining Items). Cancelled
 * orders are left out.
 */
export async function listPartiallyCompletedOrders(
  businessIdInput: unknown
): Promise<Array<{ id: string; order_number: string; order_date: string; pending_now: boolean }>> {
  const businessId = requireId(businessIdInput, 'an establishment');
  const schemaReady = await ensurePartialDispatchSchema();
  const result = await query<any>(
    `SELECT o.id, o.order_number, o.status,
            DATE_FORMAT(CONVERT_TZ(o.created_at, @@session.time_zone, ?), ${DATE_FMT}) AS order_date
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
        AND o.status <> 'CANCELLED'
        AND (
              o.status = 'PARTIALLY_COMPLETED'
              OR EXISTS (SELECT 1 FROM order_status_history h
                          WHERE h.order_id = o.id AND h.status = 'PARTIALLY_COMPLETED')
              ${schemaReady
                ? `OR EXISTS (SELECT 1 FROM rider_jobs j
                               WHERE j.order_id = o.id AND j.job_type = 'DELIVERY'
                                 AND j.dispatch_round > 1)
                   OR EXISTS (SELECT 1 FROM dispatch_batch_items bi
                               WHERE bi.order_id = o.id AND bi.dispatch_round > 1)`
                : ''}
            )
      ORDER BY o.created_at DESC, o.id DESC`,
    [config.BUSINESS_TZ_OFFSET, businessId]
  );
  return result.rows.map((r) => ({
    id: String(r.id),
    order_number: String(r.order_number),
    order_date: r.order_date || '',
    // Still partially pending today, or only in the past.
    pending_now: String(r.status) === 'PARTIALLY_COMPLETED',
  }));
}

export async function buildLinenPendingReport(
  businessIdInput: unknown,
  orderIdInput: unknown
): Promise<LinenPendingReport> {
  const businessId = requireId(businessIdInput, 'an establishment');
  const orderId = requireId(orderIdInput, 'an order number');
  const schemaReady = await ensurePartialDispatchSchema();

  const orderResult = await query<any>(
    `SELECT o.id, o.order_number, o.status,
            COALESCE(NULLIF(TRIM(b.establishment_name), ''), b.name) AS establishment_name,
            DATE_FORMAT(CONVERT_TZ(o.created_at, @@session.time_zone, ?), ${DATE_FMT}) AS order_date
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
       JOIN businesses b      ON b.id = bu.business_id
      WHERE o.id = ? AND bu.business_id = ?`,
    [config.BUSINESS_TZ_OFFSET, orderId, businessId]
  );
  const order = orderResult.rows[0];
  if (!order) throw new AppError('That order was not found for this establishment.', 404);

  const itemsResult = await query<any>(
    `SELECT id, service_name,
            COALESCE(original_quantity, quantity) AS order_quantity
            ${schemaReady ? ', COALESCE(dispatched_quantity, 0) AS dispatched_quantity' : ', 0 AS dispatched_quantity'}
       FROM order_items WHERE order_id = ? ORDER BY id ASC`,
    [orderId]
  );

  // Every recorded dispatch of this order, per item, oldest first.
  type Batch = { item: string; quantity: number; sortKey: number; label: string };
  let batches: Batch[] = [];
  let firstDeliveryLabel: string | null = null;
  if (schemaReady) {
    try {
      const batchResult = await query<any>(
        `SELECT order_item_id, dispatch_round, quantity,
                UNIX_TIMESTAMP(created_at) AS sort_key,
                DATE_FORMAT(CONVERT_TZ(created_at, @@session.time_zone, ?), ${DATE_FMT}) AS date_label
           FROM dispatch_batch_items
          WHERE order_id = ? AND quantity > 0
          ORDER BY created_at ASC, dispatch_round ASC`,
        [config.BUSINESS_TZ_OFFSET, orderId]
      );
      batches = batchResult.rows.map((r) => ({
        item: String(r.order_item_id),
        quantity: Number(r.quantity || 0),
        // The round breaks a tie between two dispatches in the same second.
        sortKey: Number(r.sort_key || 0) * 1000 + Number(r.dispatch_round || 0),
        label: r.date_label || '—',
      }));
    } catch (error) {
      logger.warn(
        `[LinenPending] dispatch batches unavailable for order ${orderId}: ` +
          `${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  try {
    const firstJob = await query<any>(
      `SELECT DATE_FORMAT(CONVERT_TZ(MIN(created_at), @@session.time_zone, ?), ${DATE_FMT}) AS first_label
         FROM rider_jobs WHERE order_id = ? AND job_type = 'DELIVERY'`,
      [config.BUSINESS_TZ_OFFSET, orderId]
    );
    firstDeliveryLabel = firstJob.rows[0]?.first_label || null;
  } catch {
    firstDeliveryLabel = null;
  }

  const items: LinenPendingItem[] = itemsResult.rows.map((r) => {
    const id = String(r.id);
    const ordered = Math.max(0, Number(r.order_quantity || 0));
    const mine = batches.filter((b) => b.item === id).sort((a, b) => a.sortKey - b.sortKey);
    const recorded = mine.reduce((sum, b) => sum + b.quantity, 0);
    const counted = Math.max(0, Number(r.dispatched_quantity || 0));

    const entries: Array<{ label: string; quantity: number }> = [];
    // Dispatched before batches were recorded: one earlier line, first.
    if (counted > recorded) {
      entries.push({ label: firstDeliveryLabel || '—', quantity: counted - recorded });
    }
    for (const b of mine) entries.push({ label: b.label, quantity: b.quantity });

    let cumulative = 0;
    const dispatches = entries.map((e) => {
      cumulative += e.quantity;
      return {
        dispatched_date: e.label,
        dispatched_quantity: e.quantity,
        pending_quantity: Math.max(0, ordered - cumulative),
      };
    });

    return {
      order_item_id: id,
      item_name: r.service_name,
      order_quantity: ordered,
      dispatches,
      pending_quantity: Math.max(0, ordered - cumulative),
    };
  });

  return {
    order_id: String(order.id),
    establishment_name: order.establishment_name || '',
    order_number: String(order.order_number),
    order_date: order.order_date || '',
    status: String(order.status),
    items,
  };
}
