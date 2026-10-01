import { query, getClient } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import { resolveBusinessPrices, priceKey } from './priceList.service';
import { generateBusinessOrderNumber } from './businessOrder.service';
import { InvoiceLaundryType, LAUNDRY_TYPE_LABELS } from './gstInvoice.service';

/**
 * DIRECT ENTRY BY ADMIN — a backdated order typed in, rather than imported.
 *
 * WHAT IT IS FOR, AND HOW IT DIFFERS FROM THE WALKING-ORDER IMPORT.
 *
 * `walkingOrderImport.service` already creates backdated orders, but it takes
 * a spreadsheet: the Super Admin downloads a template, fills it, uploads it.
 * That is the right shape for twenty lines typed at a desk and the wrong
 * shape for three lines taken over the counter. This is the same outcome
 * reached by picking items on screen.
 *
 * IT CREATES A NORMAL ORDER, for the same reasons that file gives at length:
 * it writes `orders` and `order_items` with the columns `createOrder` writes,
 * prices through the same `resolveBusinessPrices`, and numbers itself with
 * the same `generateBusinessOrderNumber`. Every reader downstream -- invoice,
 * Order Summary, item reports, the Business Account list -- already reads
 * those tables, so none of them needed a change.
 *
 * WHAT MAKES IT BACKDATED is `created_at`, written to the chosen date at
 * midday in the business timezone. Midday rather than midnight because every
 * report converts that instant back to a local date, and a value on the
 * boundary is the one an hour's offset error moves into the wrong day. When
 * it was actually typed is preserved separately in `entered_at`.
 *
 * `entry_source` is `'direct_entry_admin'` rather than the import's
 * `'walking_order_excel'`, so the two are told apart in any audit without
 * either needing to know about the other.
 */

/** One line as the admin picked it on screen. */
/**
 * The unit a direct-entry line is counted in.
 *
 * Falls back to the item's own unit rather than refusing: an entry made
 * before the control existed, or one for an item on a legacy unit such as
 * Piece, must still save. Only the two the setting offers are accepted
 * from the client, so the control cannot widen what the column holds.
 */
function parseLineUnit(chosen: unknown, itemUnit: string): string {
  const raw = String(chosen ?? '').trim().toLowerCase();
  if (raw === 'nos') return 'Nos';
  if (raw === 'kg') return 'Kg';
  return itemUnit;
}

export interface DirectEntryLine {
  item_id: string;
  /**
   * The service this line was done under.
   *
   * REQUIRED, INCLUDING FOR SINGLE-SERVICE ITEMS. Most items in the
   * catalogue carry more than one service and are priced per service, so a
   * line that does not name one cannot be priced. The client resolves it --
   * silently when the item has exactly one service, by asking when it has
   * several -- and sends the answer either way, so this never has to guess.
   */
  service_id: string;
  quantity: number;
  /**
   * How this line is counted: Nos or Kg.
   *
   * OPTIONAL, AND THE ITEM'S OWN UNIT WHEN ABSENT. A counter entry is
   * sometimes taken by weight for an item normally counted in pieces, so
   * the operator can say which this line was -- but every caller that
   * predates the control sends nothing and gets exactly what it always
   * got. The value is stored on the order line, which is a snapshot, so a
   * later change to the catalogue never restates it.
   */
  unit?: string;
}

export interface DirectEntryResult {
  order_id: string;
  order_number: string;
  business_name: string;
  order_date: string;
  /** `HH:MM:SS` in the business timezone, as `created_at` was written. */
  order_time: string;
  laundry_type_label: string;
  order_type: 'standard' | 'quick';
  items_entered: number;
  total_quantity: number;
  total_amount: number;
}

/** A line after the catalogue and the price list have been consulted. */
interface ResolvedLine {
  item_id: string;
  category_id: string | null;
  item_name: string;
  service_id: string;
  unit: string;
  weight_kg: number;
  quantity: number;
  rate: number;
  amount: number;
}

/**
 * `HH:MM`, 24-hour, or midday.
 *
 * MIDDAY IS THE DEFAULT AND THE REASON IS NOT COSMETIC. `created_at` is
 * written in UTC and every report converts it back to a local date; a value
 * sitting on midnight is the one that an hour's error in an offset moves into
 * the previous or next day, filing an order into the wrong invoice period.
 * Midday is twelve hours from either edge. When the admin states a real time
 * that is used instead -- they know when it happened -- but an entry that
 * says nothing gets the safe hour rather than 00:00.
 */
function normaliseOrderTime(input: unknown): string {
  const text = String(input ?? '').trim();
  if (text === '') return '12:00:00';

  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match) {
    throw new AppError('order_time must be a time in HH:MM form.', 400);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    throw new AppError(`${text} is not a real time.`, 400);
  }
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00`;
}

/**
 * The absolute instant a business-local date and time refer to, in seconds.
 *
 * `BUSINESS_TZ_OFFSET` is a fixed `+HH:MM`, so the arithmetic is exact and
 * needs no timezone database: the wall-clock reading minus the offset is the
 * UTC instant. India has no daylight saving, which is why a fixed offset is
 * the right model here and a named zone would be over-engineering.
 */
function epochFor(dateKey: string, time: string): number {
  const offsetMatch = /^([+-])(\d{2}):(\d{2})$/.exec(config.BUSINESS_TZ_OFFSET.trim());
  if (!offsetMatch) {
    throw new AppError(
      `BUSINESS_TZ_OFFSET is "${config.BUSINESS_TZ_OFFSET}", which is not a +HH:MM offset.`,
      500
    );
  }
  const sign = offsetMatch[1] === '-' ? -1 : 1;
  const offsetMinutes = sign * (Number(offsetMatch[2]) * 60 + Number(offsetMatch[3]));

  const [year, month, day] = dateKey.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);

  // Built in UTC, then the offset removed, so no machine-local zone is ever
  // consulted -- the server's own timezone is irrelevant to the result.
  const asIfUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  return Math.floor((asIfUtc - offsetMinutes * 60_000) / 1000);
}

/** `YYYY-MM-DD`, and a real date, or nothing. */
function normaliseOrderDate(input: unknown): string {
  const text = String(input ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new AppError('order_date must be a date in YYYY-MM-DD form.', 400);
  }
  const parsed = new Date(`${text}T12:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(`${text} is not a real date.`, 400);
  }
  /*
   * A FUTURE DATE IS REFUSED. This feature exists to record something that
   * already happened; an order dated next week would sit in a period no
   * invoice has reached and would read as a booking rather than a record.
   */
  const today = new Date();
  const todayText = new Date(today.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  if (text > todayText) {
    throw new AppError('The order date cannot be in the future.', 400);
  }
  return text;
}

/**
 * Checks every line against the catalogue and the business's price list.
 *
 * Validated here rather than trusted from the client for the ordinary
 * reason: the screen was built from a catalogue read minutes ago, and the
 * item, its services or its price may have changed since. Nothing is written
 * unless all of it resolves.
 */
async function resolveLines(
  businessId: string,
  laundryType: InvoiceLaundryType,
  lines: DirectEntryLine[]
): Promise<ResolvedLine[]> {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new AppError('Add at least one item to the entry.', 400);
  }

  const cleaned = lines.map((line, index) => {
    const position = `Item ${index + 1}`;
    const itemId = String(line?.item_id ?? '').trim();
    const serviceId = String(line?.service_id ?? '').trim();
    const quantity = Number(line?.quantity);

    if (!/^\d+$/.test(itemId)) throw new AppError(`${position}: no item was chosen.`, 400);
    if (!/^\d+$/.test(serviceId)) throw new AppError(`${position}: no service type was chosen.`, 400);
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new AppError(`${position}: quantity must be a whole number of at least 1.`, 400);
    }
    // Carried as given; resolved against the item's own unit below, once
    // the catalogue row is in hand.
    return { itemId, serviceId, quantity, unit: line?.unit };
  });

  /*
   * THE SAME ITEM AND SERVICE TWICE IS MERGED, NOT REFUSED. Picking Shirt /
   * Wash & Iron on two cards is a way of saying eight of them, not an error
   * worth stopping a counter entry for. The same item under two DIFFERENT
   * services stays two lines, because it is two different things.
   */
  /*
   * THE UNIT IS PART OF WHAT MAKES A LINE, so it joins the merge key. Four
   * shirts by count and two by weight are two different lines and must not
   * be added into one -- the quantities are not in the same unit, and a
   * merged "6" would mean nothing.
   */
  const merged = new Map<
    string,
    { itemId: string; serviceId: string; quantity: number; unit?: unknown }
  >();
  for (const line of cleaned) {
    const key = `${line.itemId}:${line.serviceId}:${String(line.unit ?? '').toLowerCase()}`;
    const found = merged.get(key);
    if (found) found.quantity += line.quantity;
    else merged.set(key, { ...line });
  }
  const unique = Array.from(merged.values());

  // The catalogue rows, in one read.
  const placeholders = unique.map(() => '?').join(', ');
  const items = await query<{
    id: string; name: string; category_id: string | null; unit: string; weight_kg: string | null;
  }>(
    `SELECT id, name, category_id, unit, weight_kg
       FROM services
      WHERE id IN (${placeholders}) AND kind = 'ITEM' AND is_active = true`,
    unique.map((l) => l.itemId)
  );
  const byId = new Map(items.rows.map((r) => [String(r.id), r]));

  // The services, so a name can be reported and an inactive one refused.
  const servicePlaceholders = unique.map(() => '?').join(', ');
  const services = await query<{ id: string; name: string }>(
    `SELECT id, name FROM services
      WHERE id IN (${servicePlaceholders}) AND kind = 'SERVICE_TYPE' AND is_active = true`,
    unique.map((l) => l.serviceId)
  );
  const serviceById = new Map(services.rows.map((r) => [String(r.id), r]));

  const prices = await resolveBusinessPrices(
    businessId,
    unique.map((l) => ({ itemId: l.itemId, serviceId: l.serviceId })),
    laundryType
  );

  return unique.map((line) => {
    const item = byId.get(line.itemId);
    if (!item) throw new AppError(`Item ${line.itemId} is not in the catalogue, or is no longer active.`, 400);
    if (!serviceById.has(line.serviceId)) {
      throw new AppError(`${item.name}: that service type is not available.`, 400);
    }

    const rate = prices.get(priceKey(line.itemId, line.serviceId));
    if (rate === undefined) {
      throw new AppError(
        `${item.name} (${serviceById.get(line.serviceId)!.name}) has no price for this business ` +
          `at the ${LAUNDRY_TYPE_LABELS[laundryType]} rate. Set one before entering the order.`,
        400
      );
    }

    const weightKg = Number(item.weight_kg ?? 0);
    return {
      item_id: line.itemId,
      category_id: item.category_id ? String(item.category_id) : null,
      item_name: item.name,
      service_id: line.serviceId,
      // The operator's choice for THIS line when there is one, else the
      // item's own unit. Validated against the two the catalogue offers so
      // a typed value cannot land in the column.
      unit: parseLineUnit(line.unit, item.unit),
      weight_kg: weightKg,
      quantity: line.quantity,
      rate,
      amount: Number((rate * line.quantity).toFixed(2)),
    };
  });
}

/**
 * Creates the backdated order, in ONE transaction.
 *
 * Either the order and all of its lines exist, or nothing does -- there is no
 * state in which half an entry is recorded.
 */
export async function createDirectEntry(
  businessIdInput: string,
  orderDateInput: unknown,
  orderTimeInput: unknown,
  laundryType: InvoiceLaundryType,
  orderType: 'standard' | 'quick',
  lines: DirectEntryLine[],
  superAdminUserId: string
): Promise<DirectEntryResult> {
  const businessId = String(businessIdInput ?? '').trim();
  if (!/^\d+$/.test(businessId)) throw new AppError('Choose a business.', 400);

  const business = await query<{ id: string; name: string }>(
    `SELECT id, COALESCE(NULLIF(establishment_name, ''), name) AS name
       FROM businesses WHERE id = ?`,
    [businessId]
  );
  if (business.rows.length === 0) throw new AppError('That business was not found.', 404);

  const orderDate = normaliseOrderDate(orderDateInput);
  const orderTime = normaliseOrderTime(orderTimeInput);
  const resolved = await resolveLines(businessId, laundryType, lines);

  /*
   * WHOSE ORDER IT IS: the business's own login account, the same row a
   * normal business order is placed under, so the Business Account list and
   * every report attribute it to the business rather than to the admin.
   */
  const owner = await query<{ id: string }>(
    `SELECT id FROM business_users
      WHERE business_id = ? AND is_active = true
      ORDER BY (contact_type = 'PRIMARY') DESC, id ASC LIMIT 1`,
    [businessId]
  );
  const businessUserId = owner.rows[0]?.id;
  if (!businessUserId) {
    throw new AppError('That business has no active contact to file the order against.', 400);
  }

  const subtotal = Number(resolved.reduce((sum, r) => sum + r.amount, 0).toFixed(2));
  const totalQuantity = resolved.reduce((sum, r) => sum + r.quantity, 0);
  const lineWeight = (r: ResolvedLine) => Number((r.weight_kg * r.quantity).toFixed(3));
  const totalWeightKg = Number(resolved.reduce((sum, r) => sum + lineWeight(r), 0).toFixed(3));

  // Every line's service, or null when the entry mixes them -- the rule
  // `createOrder` applies to `orders.service_id`.
  const distinct = Array.from(new Set(resolved.map((r) => r.service_id)));
  const orderServiceId = distinct.length === 1 ? distinct[0] : null;

  const connection = await getClient();
  try {
    await connection.beginTransaction();

    // Numbered against the ORDER's day, not today.
    const orderNumber = await generateBusinessOrderNumber(connection, laundryType, orderDate);

    const [orderInsert]: any = await connection.execute(
      /*
       * `created_at` IS SET FROM AN EPOCH, NOT FROM A CONVERTED LITERAL.
       *
       * This column is a MySQL `TIMESTAMP`, and MySQL interprets any literal
       * written to one IN THE SESSION TIME ZONE before converting it to UTC
       * itself. Handing it `CONVERT_TZ(TIMESTAMP(date, time), '+05:30',
       * '+00:00')` -- a value already converted to UTC -- therefore converts
       * it a SECOND time: 07:30 became 02:00, was read as 02:00 IST, and was
       * stored as 20:30 UTC ON THE PREVIOUS DAY. Any time before 05:30 IST
       * crossed midnight backwards and the order was filed a day early.
       *
       * `FROM_UNIXTIME` takes an absolute instant and renders it in whatever
       * the session zone happens to be; the column's own conversion then maps
       * it straight back to that same instant. The round trip is exact for
       * ANY session time zone, so this cannot break again if the pool's
       * `DATABASE_TIMEZONE` is ever changed.
       */
      `INSERT INTO orders (order_number, business_user_id, laundry_type, order_type,
                           service_id, status, subtotal, total_weight_kg, total,
                           special_notes, created_at,
                           is_backdated, entry_source, entered_by, entered_at)
       VALUES (?, ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, ?,
               FROM_UNIXTIME(?),
               -- NOW(), not UTC_TIMESTAMP(): entered_at is a DATETIME, which
               -- stores exactly what it is given. Every other DATETIME in the
               -- schema is written by NOW() and therefore holds a business-zone
               -- wall clock, and mysql2 now reads them all back as that zone.
               -- UTC_TIMESTAMP() here made this the one column that disagreed.
               TRUE, 'direct_entry_admin', ?, NOW())`,
      [
        orderNumber,
        businessUserId,
        laundryType,
        orderType,
        orderServiceId,
        subtotal,
        totalWeightKg,
        subtotal,
        `Direct entry by admin for ${orderDate} ${orderTime}.`,
        epochFor(orderDate, orderTime),
        superAdminUserId,
      ]
    );
    const orderId = orderInsert.insertId;

    for (const row of resolved) {
      /*
       * The price, the laundry type and the service are SNAPSHOTTED onto the
       * line, so a later change to this business's price list cannot rewrite
       * what this order cost. `original_quantity` equals `quantity` because
       * nothing has been found defective -- this order is already complete.
       */
      await connection.execute(
        `INSERT INTO order_items (order_id, service_id, category_id, service_name,
                                  laundry_service_id, laundry_type, unit, weight_kg,
                                  total_weight_kg, quantity, original_quantity,
                                  defective_quantity, unit_price, total_price)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [
          orderId,
          row.item_id,
          row.category_id,
          row.item_name,
          row.service_id,
          laundryType,
          row.unit,
          row.weight_kg,
          lineWeight(row),
          row.quantity,
          row.quantity,
          row.rate,
          row.amount,
        ]
      );
    }

    /*
     * NO GARMENT BARCODES, for the reason the walking-order import gives:
     * the pieces were handed over and returned before this record existed,
     * and minting labels now would put work that is already done into the
     * Sorter's queue.
     */

    await connection.execute(
      `INSERT INTO order_status_history (order_id, status, notes, changed_by)
       VALUES (?, 'COMPLETED', ?, ?)`,
      [orderId, `Backdated direct entry by admin for ${orderDate} ${orderTime}.`, superAdminUserId]
    );

    await connection.commit();

    logger.info(
      `[DirectEntry] ${orderNumber} created for business ${businessId} (${laundryType}/${orderType}) ` +
        `dated ${orderDate} ${orderTime}: ${resolved.length} line(s), ${totalQuantity} piece(s), ${subtotal} ` +
        `— by super admin ${superAdminUserId}`
    );

    return {
      order_id: String(orderId),
      order_number: orderNumber,
      business_name: business.rows[0].name,
      order_date: orderDate,
      order_time: orderTime,
      laundry_type_label: LAUNDRY_TYPE_LABELS[laundryType],
      order_type: orderType,
      items_entered: resolved.length,
      total_quantity: totalQuantity,
      total_amount: subtotal,
    };
  } catch (error) {
    await connection.rollback();
    logger.error('[DirectEntry] transaction failed, rolled back:', error);
    throw error;
  } finally {
    connection.release();
  }
}
