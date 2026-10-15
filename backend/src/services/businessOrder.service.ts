import { getClient, query } from '../config/database';
import { AppError } from '../utils/appError';
import { BUSINESS_DISPLAY_NAME_SQL } from '../utils/businessName';
import { logger } from '../utils/logger';
import { config } from '../config/env';
import { getCart, BusinessCart } from './businessCart.service';
import { assertComplete } from './businessCompleteness';
import { alertApproversOfPendingOrder } from './approvalAlert.service';
import { notifyOrderStage } from './orderStageNotice.service';
import { generateGarmentsForOrder } from './garment.service';
import { OrderSchedule, resolveDeliverySchedule } from './pickupSlot.service';
import { pickupAddressOf, OrderPickupAddress } from './manualAddress.service';
import { resolveBusinessPrices, priceKey } from './priceList.service';
import { offeredServicesByItem } from './businessServiceOffer';
import { normaliseMobileOrNull } from './businessContact.service';
import { catalogueScope, guestCategoryFilter, isGuest } from './guestCatalogue';
import { buildInvoice } from './gstInvoice.service';
import { deleteInvoiceForBusiness, recordInvoice } from './invoiceHistory.service';
import { dispatchedByItem } from './partialDispatch';

const LAUNDRY_TYPE_CODE: Record<string, string> = { hotel: 'H', guest: 'G' };

/**
 * THE THREE BUSINESS LAUNDRY SERVICES: Wash & Fold for towels, Wash & Iron
 * and Dry Clean for everything else. Wash + Iron is one combined service.
 *
 * This gate is what puts the chosen service ON THE ORDER: a cart line whose
 * code is not here is refused before the order is created, so `wash_fold` had
 * to be added or a towel could be added to a basket and never checked out.
 * Which service each ITEM may use is the Super Admin's saved per-service
 * prices for the business (businessServiceOffer.ts), not this list.
 */
const VALID_SERVICE_TYPES = ['wash_fold', 'wash_iron', 'dry_clean'];

/**
 * What a Quick Order costs: DOUBLE the business's standard rate.
 *
 * Exported because the app has to state the same figure before the user
 * confirms — "2x" on the Cart and 2x on the invoice must come from one
 * number, or the warning stops matching the bill.
 */
export const QUICK_ORDER_MULTIPLIER = 2;

/**
 * Business order number: SW + H|G + '#' + DDMMYYYY + the daily sequence
 * e.g. SWH#160820261
 *
 * SW is always uppercase.
 *
 * NO LEADING ZEROS. The sequence used to be padded to six digits, so a day's
 * first order read SWH#16082026000001 and five of those six characters were
 * always zero — the number was five characters of nothing wrapped around the
 * one digit that said anything. The sequence now sits straight after the date,
 * which makes the order numbers VARIABLE LENGTH: nothing may slice or measure
 * one to find its parts, and nothing does (the number is only ever stored,
 * compared whole, and displayed).
 *
 * ALREADY-ISSUED NUMBERS ARE LEFT ALONE. Invoices, PDFs, notifications and
 * the sorter's own records all cite the number they were given, so renumbering
 * history would make those documents disagree with the order they name. This
 * decides what NEW orders are called, and nothing else.
 *
 * The sequence is per calendar day and shared between Hotel and Guest, so the
 * first Business order of every new day ends in 1.
 *
 * Concurrency: the counter is bumped with a single atomic upsert on a table
 * keyed by the date. The PK serialises concurrent inserts, and
 * LAST_INSERT_ID(expr) publishes the new value on this connection only — so
 * two simultaneous orders can never read the same number. No MAX()+1, no
 * randomness, no timestamps as the sequence.
 *
 * The calendar day comes from the database clock shifted into the configured
 * business timezone (the DB server runs UTC), never from the device.
 */
export async function generateBusinessOrderNumber(
  connection: any,
  laundryType: string,
  /**
   * The day the order belongs to, as YYYY-MM-DD. Omitted means TODAY, which
   * is what every order placed through the app is and how this has always
   * behaved.
   *
   * A BACKDATED WALKING ORDER PASSES ITS OWN DATE, so its number carries the
   * day the laundry was actually taken in and it draws from that day's
   * counter — an order filed under 15 August whose number said 28 August
   * would be the one thing on the document contradicting the rest of it.
   */
  onDate?: string | null
): Promise<string> {
  const code = LAUNDRY_TYPE_CODE[laundryType];
  if (!code) {
    throw new AppError('Invalid laundry type', 400);
  }

  const tz = config.BUSINESS_TZ_OFFSET;

  // One source of truth for the day: the same instant formats both the
  // counter key and the printed DDMMYYYY, so they can never disagree.
  const [dateRows]: any = onDate
    ? await connection.execute(
        `SELECT DATE(?) AS ymd, DATE_FORMAT(DATE(?), '%d%m%Y') AS ddmmyyyy`,
        [onDate, onDate]
      )
    : await connection.execute(
        `SELECT DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', ?)) AS ymd,
                DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', ?), '%d%m%Y') AS ddmmyyyy`,
        [tz, tz]
      );
  const { ymd, ddmmyyyy } = dateRows[0];

  await connection.execute(
    `INSERT INTO business_order_daily_sequence (sequence_date, last_number)
     VALUES (?, LAST_INSERT_ID(1))
     ON DUPLICATE KEY UPDATE last_number = LAST_INSERT_ID(last_number + 1)`,
    [ymd]
  );

  const [seqRows]: any = await connection.execute(`SELECT LAST_INSERT_ID() AS seq`);
  const sequence = String(seqRows[0].seq);

  return `SW${code}#${ddmmyyyy}${sequence}`;
}

/**
 * What a business gets back after placing an order.
 *
 * NO MONEY. The business app never shows a price, so no amount is put
 * on the wire for it to show. The order is priced and totalled on the
 * server, and those figures are read back by the super admin invoice.
 */
export interface BusinessOrderResult {
  id: string;
  order_number: string;
  laundry_type: string;
  order_type: string;
  service_type: string;
  status: string;
  /** SUM(item weight x quantity) for the whole order, in kg. */
  total_weight_kg: number;
  /** The pickup booked with the order, from the `pickups` row. */
  pickup: { date: string; slot_label: string; slot_start: string; slot_end: string };
  /**
   * The delivery, when one was booked. Null when the order was placed with
   * the pickup alone — the delivery can be arranged afterwards.
   */
  delivery: { date: string; slot_label: string; slot_start: string; slot_end: string } | null;
  items: Array<{
    item_id: string;
    item_name: string;
    category_id: string;
    quantity: number;
    unit: string;
    weight_kg: number | null;
    total_weight_kg: number;
  }>;
}

/* ===================================================================
 * GUEST LAUNDRY: WHO THE ORDER IS FOR
 * =================================================================== */

/** A Guest Laundry order is for a room, or for the hotel's own staff. */
export type GuestLaundryFor = 'ROOM' | 'STAFF';

export interface GuestLaundrySelection {
  choice: GuestLaundryFor;
  /** The room, for a ROOM order. Always null for STAFF. */
  roomNumber: string | null;
  /** The staff detail, for a STAFF order. Always null for ROOM. */
  staffDetails: string | null;
}

/** The columns are VARCHAR(20)/(120); a longer value would be truncated. */
const ROOM_NUMBER_MAX = 20;
const STAFF_DETAILS_MAX = 120;

export const GUEST_SELECTION_REQUIRED_MESSAGE =
  'Please select Room Number or Staff Laundry.';
export const ROOM_NUMBER_REQUIRED_MESSAGE = 'Please enter the room number.';
export const STAFF_DETAILS_REQUIRED_MESSAGE = 'Please enter the staff laundry details.';

/**
 * Reads the Guest Laundry selection off an order request.
 *
 * GUEST LAUNDRY ONLY. A Hotel Laundry order returns null and is never asked
 * for a choice, so nothing about the Hotel flow — or the Customer one, which
 * does not come through here at all — changes. Anything a hotel order happens
 * to send in these fields is ignored rather than refused: the fields do not
 * apply to it, and rejecting an order over a field it should not have sent
 * would break a flow this feature is not meant to touch.
 *
 * ON A GUEST ORDER THE CHOICE IS COMPULSORY, and enforced HERE rather than
 * only on the screen — a request that skips the app is refused on the same
 * terms, with the same wording the app shows.
 */
export function resolveGuestLaundry(
  laundryType: string | null,
  input: { guestLaundryFor?: unknown; guestRoomNumber?: unknown; guestStaffDetails?: unknown }
): GuestLaundrySelection | null {
  if (!isGuest(laundryType)) return null;

  const choice = String(input.guestLaundryFor ?? '').trim().toUpperCase();

  if (choice === 'STAFF') {
    const staffDetails = String(input.guestStaffDetails ?? '').trim();
    if (!staffDetails) {
      throw new AppError(STAFF_DETAILS_REQUIRED_MESSAGE, 400);
    }
    if (staffDetails.length > STAFF_DETAILS_MAX) {
      throw new AppError(
        `Staff laundry details cannot be longer than ${STAFF_DETAILS_MAX} characters.`,
        400
      );
    }
    // No room number is kept for staff laundry, even if one was sent: the
    // order is not for a room, and storing one would make it print as though
    // it were.
    return { choice: 'STAFF', roomNumber: null, staffDetails };
  }

  if (choice === 'ROOM') {
    const roomNumber = String(input.guestRoomNumber ?? '').trim();
    if (!roomNumber) {
      throw new AppError(ROOM_NUMBER_REQUIRED_MESSAGE, 400);
    }
    if (roomNumber.length > ROOM_NUMBER_MAX) {
      throw new AppError(
        `Room number cannot be longer than ${ROOM_NUMBER_MAX} characters.`,
        400
      );
    }
    // Symmetrically, a room order keeps no staff detail.
    return { choice: 'ROOM', roomNumber, staffDetails: null };
  }

  throw new AppError(GUEST_SELECTION_REQUIRED_MESSAGE, 400);
}

/**
 * Creates the order and books its pickup and delivery.
 *
 * `schedule` has already been validated by resolveSchedule, so by the time it
 * reaches here the day and both slots are known-good; both rows are written
 * inside the same transaction as the order, so an order can never exist
 * without the slots the customer chose.
 */
async function createOrder(
  businessUserId: string,
  schedule: OrderSchedule,
  /**
   * The mobile number this session was PROVEN on, from the token.
   *
   * Recorded on the order so its documents can say which number the person
   * actually placed it from. A business answers on several -- its primary
   * contact's and up to three alternatives' -- and any of them may sign in,
   * so the account's own number is not the answer.
   *
   * Optional: a session minted before the token carried this has none, and the
   * order simply keeps NULL rather than being stamped with a guess.
   */
  placedByMobile?: string,
  /**
   * Room number / Staff Laundry, for a GUEST order.
   *
   * Read from the request by the route through `resolveGuestLaundry`, which
   * is also what enforces that a guest order has one. Undefined here means a
   * caller that predates the field; the guard below still refuses to write a
   * guest order without a selection, so it cannot be skipped by omission.
   */
  guestLaundryInput?: {
    guestLaundryFor?: unknown;
    guestRoomNumber?: unknown;
    guestStaffDetails?: unknown;
  }
): Promise<BusinessOrderResult> {
  const cartResult = await query<{
    id: string;
    laundry_type: string | null;
    order_type: string | null;
    service_type: string | null;
    service_id: string | null;
  }>(
    `SELECT id, laundry_type, order_type, service_type, service_id FROM carts WHERE business_user_id = ?`,
    [businessUserId]
  );
  const cart = cartResult.rows[0];
  if (!cart) {
    throw new AppError('Cart not found', 404);
  }

  // A business must have its mandatory establishment details on file
  // before it can order. Checked here rather than in the UI so a direct
  // API call is refused too, and checked before any of the cart work so
  // an incomplete account fails fast.
  const ownerResult = await query<{ business_id: string }>(
    `SELECT business_id FROM business_users WHERE id = ?`,
    [businessUserId]
  );
  if (!ownerResult.rows[0]) {
    throw new AppError('Business account not found', 404);
  }
  // Which business this order belongs to. Every price below is resolved
  // against THIS id, so one business's rates can never be billed to
  // another's order.
  const businessId = String(ownerResult.rows[0].business_id);
  await assertComplete(businessId);

  /*
   * What to call this business when the approvers are told an order is
   * waiting. The establishment name is what it trades as and is known by;
   * `name` stands in when it has none, which is the fallback every other
   * document in the system uses.
   */
  const businessNameRow = await query<{ display_name: string | null }>(
    `SELECT COALESCE(NULLIF(establishment_name, ''), name) AS display_name
       FROM businesses WHERE id = ?`,
    [businessId]
  );
  const businessDisplayName = businessNameRow.rows[0]?.display_name ?? null;
  if (!cart.laundry_type) {
    throw new AppError('Laundry type has not been selected', 400);
  }
  if (!cart.order_type) {
    throw new AppError('Order type has not been selected', 400);
  }

  /*
   * The Guest Laundry selection, resolved against the cart's OWN laundry
   * type rather than anything the request claims — so "this is a guest order,
   * so it needs a room or staff" is decided by the same value the order is
   * written with. Null for a hotel order. Throws for a guest order with no
   * valid selection, before any row is written.
   */
  const guest = resolveGuestLaundry(cart.laundry_type, guestLaundryInput ?? {});

  // The service belongs to each line, not to the order, so the cart-level
  // service is no longer required — every line having one is.
  //
  // No price column is read here. `services.base_price` holds 0.00 /
  // 1.00 placeholders and is not a price list, and `price_at_add` on the
  // cart line is a staging value the client can influence. The amount
  // billed comes from business_price_list, resolved below.
  const itemsResult = await query<{
    service_id: string;
    name: string;
    category_id: string;
    unit: string;
    weight_kg: number | null;
    is_active: boolean;
    quantity: number;
    laundry_service_id: string | null;
    laundry_service_code: string | null;
  }>(
    `SELECT s.id AS service_id, s.name, s.category_id, s.unit,
            s.weight_kg, s.is_active, ci.quantity,
            ci.laundry_service_id, st.code AS laundry_service_code
     FROM cart_items ci
     JOIN services s ON s.id = ci.service_id
     LEFT JOIN services st ON st.id = ci.laundry_service_id AND st.kind = 'SERVICE_TYPE'
     WHERE ci.cart_id = ? AND s.kind = 'ITEM'`,
    [cart.id]
  );
  const cartItems = itemsResult.rows;
  if (cartItems.length === 0) {
    throw new AppError('Cart is empty', 400);
  }
  const inactiveItem = cartItems.find((item) => !item.is_active);
  if (inactiveItem) {
    throw new AppError(`Item "${inactiveItem.name}" is no longer available. Please remove it from the cart.`, 400);
  }

  // Enforced here so a direct API call is rejected too, not only the UI.
  const itemWithoutService = cartItems.find(
    (item) => !item.laundry_service_code || !VALID_SERVICE_TYPES.includes(item.laundry_service_code)
  );
  if (itemWithoutService) {
    throw new AppError(
      `Please select at least one laundry service for "${itemWithoutService.name}".`,
      400
    );
  }

  // The order records a service only when every line shares the same one;
  // with a mix of services it stays null and each line speaks for itself.
  const distinctServices = Array.from(
    new Set(cartItems.map((item) => item.laundry_service_code as string))
  );
  const orderServiceType = distinctServices.length === 1 ? distinctServices[0] : null;
  const orderServiceId =
    orderServiceType !== null ? cartItems[0].laundry_service_id : null;

  // THE price step. Every line's unit price comes from this business's
  // own row in business_price_list FOR THE LAUNDRY TYPE THIS ORDER IS
  // BEING PLACED AT -- Hotel and Guest are separately priced. There is no
  // fallback: an item this business has no price for at that type throws
  // "No business price configured for this item and laundry type", which
  // stops the order rather than inventing a figure or borrowing the
  // other type's rate.
  //
  // THE SERVICE IS PART OF THE PRICE. An item offered for both Wash & Fold
  // and Dry Clean can carry a different rate for each, so the service the
  // customer actually chose for the line is handed to the lookup. An item
  // priced once, with no per-service row, still resolves to that one price.
  const unitPrices = await resolveBusinessPrices(
    businessId,
    cartItems.map((item) => ({
      itemId: String(item.service_id),
      serviceId: item.laundry_service_id ? String(item.laundry_service_id) : null,
    })),
    cart.laundry_type,
    // Only a service the Super Admin has priced for this business can be
    // ordered -- re-checked here, so a cart filled before a price was removed
    // cannot slip through. The error names the item, as before.
    { offeredOnly: true }
  );
  // QUICK ORDER IS CHARGED AT DOUBLE THE STANDARD RATE.
  //
  // Applied to the UNIT price, so the multiplier is snapshotted onto every
  // order line along with the rate it was derived from — an invoice built
  // later reads the figure that was actually charged and never has to know
  // the order was a quick one to arrive at the right total.
  //
  // Standard is the default and is untouched: `QUICK_ORDER_MULTIPLIER` only
  // applies when the cart says quick, so an ordinary order prices exactly as
  // it did before this rule existed.
  const rateMultiplier = cart.order_type === 'quick' ? QUICK_ORDER_MULTIPLIER : 1;
  const unitPriceOf = (item: { service_id: string; laundry_service_id: string | null }) =>
    // Rounded to paise: doubling a price with two decimals is exact, but
    // rounding here means no other multiplier could ever introduce a
    // fraction the DECIMAL(10,2) column would silently truncate.
    //
    // Looked up by item AND service: the same item at two services is two
    // rates, so the item id alone is not enough to find the right one.
    Math.round(
      unitPrices.get(
        priceKey(
          String(item.service_id),
          item.laundry_service_id ? String(item.laundry_service_id) : null
        )
      )! *
        rateMultiplier *
        100
    ) / 100;

  const subtotal = cartItems.reduce(
    (sum, item) => sum + unitPriceOf(item) * item.quantity,
    0
  );

  // Total order weight = SUM(item weight x quantity). Rounded to 3 decimals
  // per line first, so the stored order total is the exact sum of the lines.
  const lineWeight = (item: { weight_kg: number | null; quantity: number }) =>
    Number((Number(item.weight_kg ?? 0) * item.quantity).toFixed(3));
  const totalWeightKg = Number(
    cartItems.reduce((sum, item) => sum + lineWeight(item), 0).toFixed(3)
  );

  const connection = await getClient();
  try {
    await connection.beginTransaction();

    const orderNumber = await generateBusinessOrderNumber(connection, cart.laundry_type);

    // `special_notes` is the column the orders table already has for notes
    // about the laundry itself — no new field was added for it.
    const [orderInsert]: any = await connection.execute(
      `INSERT INTO orders (order_number, business_user_id, placed_by_mobile, laundry_type, guest_laundry_for, guest_room_number, guest_staff_details, order_type, service_type, service_id, status, subtotal, total_weight_kg, total, special_notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?)`,
      // `placed_by_mobile` is written ONCE, here, and never updated: editing a
      // contact later must not rewrite what an order already says.
      // `guest_laundry_for` / `guest_room_number` are both NULL on a hotel
      // order, which is what `resolveGuestLaundry` returns for one.
      [orderNumber, businessUserId, normaliseMobileOrNull(placedByMobile), cart.laundry_type, guest?.choice ?? null, guest?.roomNumber ?? null, guest?.staffDetails ?? null, cart.order_type, orderServiceType, orderServiceId, subtotal, totalWeightKg, subtotal, schedule.serviceNotes || null]
    );
    const orderId = orderInsert.insertId;

    for (const item of cartItems) {
      const unitPrice = unitPriceOf(item);
      const totalPrice = unitPrice * item.quantity;
      // Price, laundry type and weight are all snapshotted on the line. A
      // later change to this business's price list cannot rewrite what an
      // order that was already placed cost: the invoice reads
      // oi.unit_price and oi.laundry_type, never the live price list.
      await connection.execute(
        // `original_quantity` is written EQUAL to `quantity` here, because at
        // the moment an order is placed they are the same thing: nothing has
        // been found defective yet. Writing it explicitly rather than leaving
        // it NULL means the pieces the order was placed for are recorded on
        // the row from the start, not inferred later.
        //
        // `laundry_service_id` IS THE CUSTOMER'S OWN CHOICE, and it is
        // snapshotted here for the same reason the price is. The service is
        // picked PER ITEM, so a Shirt on Wash & Iron can sit beside Trousers
        // on Dry Clean; before this column existed the choice was dropped at
        // this exact line and the Order Detail screen and PDF were left
        // guessing it back from the order-wide service or the catalogue --
        // which works only when the item had no choice to begin with.
        `INSERT INTO order_items (order_id, service_id, category_id, service_name, laundry_service_id, laundry_type, unit, weight_kg, total_weight_kg, quantity, original_quantity, defective_quantity, unit_price, total_price)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [orderId, item.service_id, item.category_id, item.name, item.laundry_service_id, cart.laundry_type, item.unit, item.weight_kg, lineWeight(item), item.quantity, item.quantity, unitPrice, totalPrice]
      );
    }

    // One barcode per physical piece, inside the same transaction as the
    // order: an order can never exist without its garment labels, and a
    // failure here rolls the whole order back rather than half-creating it.
    await generateGarmentsForOrder(String(orderId), connection);

    /*
     * Seed the tracking history so progression is real data, not a stub.
     *
     * It starts at PENDING_APPROVAL, where the order starts. The
     * ORDER_PLACED row is written by `acceptOrder` when a Manager accepts it,
     * so the trail shows the booking and the decision as two events.
     */
    await connection.execute(
      `INSERT INTO order_status_history (order_id, status, notes)
       VALUES (?, 'PENDING_APPROVAL', 'Booked by business, awaiting manager approval')`,
      [orderId]
    );

    // The chosen slots, into the tables the schema already has for them, each
    // with the pickup-and-drop note in its own `notes` column — the same
    // instruction reaches whoever handles that leg.
    // Same transaction as the order: if either fails, no order is created.
    const pickupNotes = schedule.pickupNotes || null;
    await connection.execute(
      `INSERT INTO pickups (order_id, scheduled_date, time_slot_start, time_slot_end, status, notes)
       VALUES (?, ?, ?, ?, 'SCHEDULED', ?)`,
      [orderId, schedule.pickupDate, schedule.pickup.start, schedule.pickup.end, pickupNotes]
    );
    // Only when a delivery was actually booked. "Not scheduled yet" is the
    // absence of the row, which is what the `deliveries` table already
    // means — a row with nothing in it would say less, not more.
    if (schedule.deliveryDate && schedule.delivery) {
      await connection.execute(
        `INSERT INTO deliveries (order_id, scheduled_date, time_slot_start, time_slot_end, status, notes)
         VALUES (?, ?, ?, ?, 'SCHEDULED', ?)`,
        [orderId, schedule.deliveryDate, schedule.delivery.start, schedule.delivery.end, pickupNotes]
      );
    }

    await connection.execute(`DELETE FROM cart_items WHERE cart_id = ?`, [cart.id]);
    await connection.execute(
      `UPDATE carts SET laundry_type = NULL, order_type = NULL, service_type = NULL, service_id = NULL, updated_at = NOW() WHERE id = ?`,
      [cart.id]
    );

    await connection.commit();

    logger.info(`[BusinessOrderService] Order created: ${orderNumber} for business user ${businessUserId}`);

    /*
     * THE PEOPLE WHO CAN ACCEPT IT ARE TOLD, both roles, now.
     *
     * The booking is PENDING_APPROVAL and sits in a queue a Manager and a
     * Super Admin share; until this, nothing reached out to either of them
     * and the queue was somewhere they had to think to look.
     *
     * AFTER THE COMMIT AND NEVER AWAITED. The order exists and the business
     * is about to be told so; a phone that cannot be reached must not turn
     * that into a failed checkout. `alertApproversOfPendingOrder` swallows
     * and logs its own failures for the same reason.
     */
    /*
     * AND THE BUSINESS IS TOLD ITS ORDER IS IN. The first thing they hear,
     * the moment the order exists -- before this there was nothing between
     * tapping Place Order and a Manager's acceptance arriving.
     */
    notifyOrderStage(String(orderId), 'PENDING_APPROVAL');

    void alertApproversOfPendingOrder({
      orderId: String(orderId),
      orderNumber,
      laundryTypeLabel: cart.laundry_type === 'guest' ? 'Guest Laundry' : 'Hotel Laundry',
      businessName: businessDisplayName,
    });

    return {
      id: String(orderId),
      order_number: orderNumber,
      laundry_type: cart.laundry_type,
      order_type: cart.order_type,
      service_type: orderServiceType || '',
      status: 'PENDING_APPROVAL',
      total_weight_kg: totalWeightKg,
      pickup: {
        date: schedule.pickupDate,
        slot_label: schedule.pickup.label,
        slot_start: schedule.pickup.start,
        slot_end: schedule.pickup.end,
      },
      // Its own date, always a later day than the pickup. Null until one
      // is booked.
      delivery:
        schedule.deliveryDate && schedule.delivery
          ? {
              date: schedule.deliveryDate,
              slot_label: schedule.delivery.label,
              slot_start: schedule.delivery.start,
              slot_end: schedule.delivery.end,
            }
          : null,
      items: cartItems.map((item) => ({
        item_id: item.service_id,
        item_name: item.name,
        category_id: item.category_id,
        quantity: item.quantity,
        unit: item.unit,
        weight_kg: item.weight_kg,
        total_weight_kg: lineWeight(item),
      })),
    };
  } catch (error) {
    await connection.rollback();
    logger.error('[BusinessOrderService] createOrder transaction failed:', error);
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * `created_at` AS AN EXPLICIT UTC INSTANT, e.g. `2026-09-29T04:37:37Z`.
 *
 * WHY THE COLUMN CANNOT BE SELECTED PLAINLY.
 *
 * Every connection runs `SET time_zone = DATABASE_TIMEZONE` (+05:30), so
 * MySQL renders this TIMESTAMP as an IST wall clock: `2026-09-29 10:07:37`.
 * mysql2 then turns that string into a JS Date using ITS OWN `timezone`
 * option, which is not set and therefore defaults to the NODE PROCESS's
 * zone. The two only agree when the process happens to run in IST.
 *
 * On Railway the process runs UTC, so `10:07:37` was read back as
 * 10:07:37 UTC -- serialised as `2026-09-29T10:07:37.000Z` and displayed by
 * the app, in IST, as 3:37 PM. An order placed at 10:07 AM read 3:37 PM,
 * and an evening order crossed midnight and showed the next day's date.
 *
 * Formatting the instant in SQL removes the guess: the string already says
 * which zone it is in, so it survives any process timezone. The same idiom
 * as `sorter.service`, which converts FROM `@@session.time_zone` rather
 * than assuming the column reads as UTC.
 */
const CREATED_AT_UTC_SQL =
  `DATE_FORMAT(CONVERT_TZ(o.created_at, @@session.time_zone, '+00:00'), '%Y-%m-%dT%H:%i:%sZ')`;

export interface BusinessOrderSummary {
  id: string;
  order_number: string;
  laundry_type: string | null;
  order_type: string | null;
  service_type: string | null;
  service_name: string | null;
  status: string;
  item_count: number;
  total_quantity: number;
  /** SUM(item weight x quantity) for the order, in kg. */
  total_weight_kg: number;
  /** ISO-8601 UTC, e.g. `2026-09-29T04:37:37Z`. See CREATED_AT_UTC_SQL. */
  created_at: string;
  /**
   * The collection a Manager assigned, or NULL when none has been.
   *
   * YYYY-MM-DD and HH:MM:SS, the shapes the columns store. Carried on the
   * SUMMARY, not only the detail, so the orders list can show a business when
   * each of its orders will be collected without opening every one.
   */
  assigned_pickup_date: string | null;
  assigned_pickup_time: string | null;
}

/** Orders belonging to the authenticated business only, newest first. */
async function getOrders(businessUserId: string): Promise<BusinessOrderSummary[]> {
  const result = await query<BusinessOrderSummary>(
    `SELECT o.id, o.order_number, o.laundry_type, o.order_type, o.service_type,
            s.name AS service_name, o.status,
            ${CREATED_AT_UTC_SQL} AS created_at,
            DATE_FORMAT(o.assigned_pickup_date, '%Y-%m-%d') AS assigned_pickup_date,
            o.assigned_pickup_time,
            COUNT(oi.id) AS item_count,
            COALESCE(SUM(oi.quantity), 0) AS total_quantity,
            COALESCE(ROUND(SUM(oi.total_weight_kg), 3), 0) AS total_weight_kg
     FROM orders o
     LEFT JOIN order_items oi ON oi.order_id = o.id
     LEFT JOIN services s ON s.id = o.service_id
     WHERE o.business_user_id = ?
     GROUP BY o.id, s.name
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT 100`,
    [businessUserId]
  );
  return result.rows;
}

export interface BusinessOrderDetail extends BusinessOrderSummary {
  business_name: string;
  contact_person_name: string | null;
  /**
   * The code to read out to the rider, while one is at the door.
   *
   * NULL at every other moment -- before a rider arrives there is nothing to
   * confirm, and afterwards the code is spent. See the subquery that fills
   * it for why it is exposed here and why that does not weaken it.
   */
  handover_code: string | null;
  /**
   * The rider job's stage while a code is live: ASSIGNED, EN_ROUTE or
   * ARRIVED. Null whenever handover_code is.
   */
  handover_status: 'ASSIGNED' | 'EN_ROUTE' | 'ARRIVED' | null;
  /**
   * Guest Laundry only: whether this order is for a room or for staff.
   *
   * NULL on every Hotel Laundry order and on every order placed before the
   * column existed — readers show nothing at all for null rather than
   * guessing at one of the two.
   */
  guest_laundry_for: GuestLaundryFor | null;
  /** The room, when `guest_laundry_for` is 'ROOM'. Null otherwise. */
  guest_room_number: string | null;
  /** The staff detail, when `guest_laundry_for` is 'STAFF'. Null otherwise. */
  guest_staff_details: string | null;
  /**
   * The number this order was PLACED ON, or null.
   *
   * `orders.placed_by_mobile` and nothing else. It is not the business's
   * number and it is not the account's -- it is what the person who placed
   * this order proved by OTP for the session that placed it.
   *
   * NULL for orders placed before the column existed. It stays null; the
   * account's number is deliberately NOT substituted, because for a business
   * reached on several numbers that substitution is a guess, and a document
   * stating the wrong number is worse than one stating none. Readers print
   * "N/A".
   */
  placed_by_mobile: string | null;
  business_email: string | null;
  business_address: string | null;
  items: Array<{
    id: string;
    service_id: string | null;
    /** The item's own name — legacy column name, not the laundry service. */
    service_name: string;
    /** The laundry service for this line; null when it cannot be resolved. */
    laundry_service_name: string | null;
    category_id: string | null;
    category_name: string | null;
    image_url: string | null;
    /** The BILLABLE quantity: original_quantity - defective_quantity. */
    quantity: number;
    /**
     * The pieces the order was placed for. Equal to `quantity` until a Sorter
     * records a defective piece against the line.
     */
    original_quantity: number;
    /** Pieces the Sorter found damaged. 0 on a line never adjusted. */
    defective_quantity: number;
    /**
     * Where this line stands on its own.
     *
     *   PROCESSING  with Swachham, being worked on
     *   READY       finished, and free to leave with the next dispatch
     *   PENDING     held back because it needs more time, while the rest of
     *               the order goes out
     *
     * READ-ONLY on this side. Only a Sorter can change it, and only through
     * the Sorter router — a business token cannot reach that endpoint.
     */
    item_status: 'PROCESSING' | 'READY' | 'PARTIALLY_PENDING' | 'PENDING';
    /** Pieces still being processed at Swachham. */
    pending_quantity: number;
    /** ordered - pending: the pieces going out with the next dispatch. */
    delivery_quantity: number;
    /** Why they are being held, when they are. */
    pending_reason: string | null;
    unit: string;
    /** Standard weight per piece as it was when the order was placed. */
    weight_kg: number | null;
    /** weight_kg x quantity. */
    total_weight_kg: number;
  }>;
  /**
   * True when any line on this order carries a defective adjustment.
   *
   * Lets a document decide whether to print the Ordered / Defective / Final
   * columns at all: an order nobody has adjusted reads exactly as it always
   * did, with no empty columns explaining nothing.
   */
  has_adjustment: boolean;
  /**
   * True when some of this order is finished and some is still being worked
   * on, so a document or screen can say "partially completed" rather than
   * implying the whole order is in one state.
   */
  has_pending_items: boolean;
}

/**
 * WHO IS ASKING FOR THIS ORDER, and what that entitles them to see.
 *
 * Two readers, one query. The predicate differs and nothing else does, so the
 * order a Super Admin opens is the same order the business itself opens --
 * and the document built from it is the same document, not a second one that
 * can drift.
 *
 *   ACCOUNT   the business app. Scoped to the ACCOUNT that placed the order,
 *             which is the predicate that stops one business reading
 *             another's.
 *
 *   BUSINESS  Super Admin -> Business Account -> Order Detail. Scoped to the
 *             BUSINESS, reached only through `business_users`, which is what
 *             keeps the selected business's orders -- and no other's --
 *             underneath it.
 *
 * The kind is a literal and the predicate is chosen from it here; no caller
 * supplies a column, so there is no way to pass SQL in.
 */
type OrderScope =
  | { kind: 'ACCOUNT'; businessUserId: string }
  | { kind: 'BUSINESS'; businessId: string };

/** Full order, for whichever reader the scope names. */
async function fetchOrderDetail(
  scope: OrderScope,
  orderId: string
): Promise<BusinessOrderDetail> {
  const scoped =
    scope.kind === 'ACCOUNT'
      ? { predicate: 'o.business_user_id = ?', value: scope.businessUserId }
      : { predicate: 'bu.business_id = ?', value: scope.businessId };

  const orderResult = await query<BusinessOrderDetail>(
    `SELECT o.id, o.order_number, o.laundry_type, o.order_type, o.service_type,
            -- Guest Laundry's room / staff selection. NULL on hotel orders.
            o.guest_laundry_for, o.guest_room_number, o.guest_staff_details,
            s.name AS service_name, o.status,
            ${CREATED_AT_UTC_SQL} AS created_at,
            ${BUSINESS_DISPLAY_NAME_SQL} AS business_name,
            bu.name AS contact_person_name,
            /*
             * THE HANDOVER CODE, WHILE A RIDER IS ACTUALLY AT THE DOOR.
             *
             * WHY IT IS HERE AT ALL. The code reaches the business in ONE
             * way -- the push notification sent when the rider marks
             * ARRIVED. No API returned it, no screen showed it, and there is
             * no SMS for it (sms.service sends login OTPs only). So a
             * business with notifications switched off, or whose FCM token
             * had rotated on an app reinstall, could not obtain the code at
             * all and the handover simply could not be completed. This is
             * the fallback: the push stays the convenience, the app becomes
             * the channel that always works.
             *
             * THE SECURITY PROPERTY IS UNCHANGED. The point of the code is
             * that only the ORDER PARTY knows it, so quoting it proves the
             * rider is standing there. This row is already scoped to the
             * caller's own order by the predicate above, and the rider's own
             * endpoint still returns handover_code_required and never the
             * digits -- so it is still the party who knows it and still not
             * the rider.
             *
             * FROM ACCEPTANCE UNTIL THE HANDOVER, not only at the door.
             *
             * It was 'ARRIVED' alone, on the reasoning that a code readable
             * earlier is a standing secret rather than a proof of presence.
             * That left a real gap: the push also fires only at ARRIVED, so
             * between a rider accepting and reaching the door the business
             * had NO channel at all -- and if that one push was missed, the
             * code could not be obtained until the rider was already
             * waiting. A business cannot prepare for a handover it cannot
             * look up.
             *
             * WHAT THE CODE ACTUALLY PROVES IS UNCHANGED. It is a shared
             * secret between the order party and the job, and quoting it
             * still shows the rider is with the party who holds it. Widening
             * WHEN the party may read their own code does not make it
             * readable by anyone else: this row is already scoped to the
             * caller's own order by the predicate above, and the rider's
             * endpoint still returns handover_code_required and never the
             * digits.
             *
             * STOPS AT THE HANDOVER. The three statuses are the live ones
             * after acceptance; completeJob validates the code and then
             * moves the job to COLLECTED or COMPLETED, so a spent code is
             * no longer returned. PENDING and OFFERED are excluded too --
             * no rider is committed yet, so there is nothing to hand over.
             * Each leg has its own code, so the subquery takes the live job.
             */
            (SELECT rj.handover_code
               FROM rider_jobs rj
              WHERE rj.order_id = o.id
                AND rj.status IN ('ASSIGNED', 'EN_ROUTE', 'ARRIVED')
              ORDER BY rj.id DESC LIMIT 1) AS handover_code,
            /*
             * The stage that code belongs to, so the screen can say whether
             * the rider is on the way or at the door. Same predicate and
             * same ordering as above, so it can only describe the job whose
             * code was returned.
             */
            (SELECT rj.status
               FROM rider_jobs rj
              WHERE rj.order_id = o.id
                AND rj.status IN ('ASSIGNED', 'EN_ROUTE', 'ARRIVED')
              ORDER BY rj.id DESC LIMIT 1) AS handover_status,
            /*
             * THE NUMBER THIS ORDER WAS PLACED ON. Read straight, with no
             * fallback.
             *
             * orders.placed_by_mobile is what the person proved by OTP for
             * the session that placed it -- the primary contact's number, or
             * an alternative contact's, whichever was used. It is a snapshot
             * and is never updated.
             *
             * bu.mobile_number is NOT coalesced in. A business is reached on
             * several numbers and any of its contacts may sign in, so the
             * account's own number answers a different question; substituting
             * it would make an order placed by an alternative contact print
             * the primary contact's number, which is precisely the confusion
             * this column exists to end. Orders from before it existed stay
             * NULL and print "N/A".
             */
            o.placed_by_mobile,
            /*
             * THE PICKUP A MANAGER ASSIGNED. Both NULL until one has been,
             * which is what lets the screen show a collection only when there
             * is one -- the pickups row cannot answer that, because this
             * flow writes a placeholder into it at creation.
             *
             * The SAME TWO COLUMNS the customer's tracking endpoint reads, so
             * a business and its customer can never be shown different times
             * for one order.
             *
             * DATE_FORMAT so a DATE cannot reach the device as a timestamp it
             * then shifts into the previous day.
             */
            DATE_FORMAT(o.assigned_pickup_date, '%Y-%m-%d') AS assigned_pickup_date,
            o.assigned_pickup_time,
            COALESCE(bu.email, b.email) AS business_email,
            COALESCE(b.establishment_address, b.address) AS business_address
     FROM orders o
     JOIN business_users bu ON bu.id = o.business_user_id
     JOIN businesses b ON b.id = bu.business_id
     LEFT JOIN services s ON s.id = o.service_id
     WHERE o.id = ? AND ${scoped.predicate}`,
    [orderId, scoped.value]
  );

  const order = orderResult.rows[0];
  if (!order) {
    throw new AppError('Order not found', 404);
  }

  const itemsResult = await query<
    BusinessOrderDetail['items'][number] & {
      line_service_name: string | null;
      sole_service_name: string | null;
    }
  >(
    `SELECT oi.id, oi.service_id, oi.service_name, oi.category_id,
            c.name AS category_name, s.image_url,
            -- quantity is the BILLABLE figure and always has been; the two
            -- columns beside it say what it was reduced from and why it moved.
            -- COALESCE for lines written before migration 033, where the
            -- current quantity IS the original.
            oi.quantity,
            COALESCE(oi.original_quantity, oi.quantity) AS original_quantity,
            COALESCE(oi.defective_quantity, 0) AS defective_quantity,
            COALESCE(oi.item_status, 'PROCESSING') AS item_status,
            COALESCE(oi.pending_quantity, 0) AS pending_quantity,
            oi.pending_reason,
            oi.unit,
            COALESCE(oi.weight_kg, s.weight_kg) AS weight_kg,
            COALESCE(oi.total_weight_kg, ROUND(s.weight_kg * oi.quantity, 3), 0) AS total_weight_kg,
            -- THE SERVICE THIS LINE WAS ACTUALLY ORDERED FOR.
            -- Stored on the line since migration 040, so a mixed order --
            -- Shirt on Wash & Iron, Trousers on Dry Clean -- reports each
            -- line's own service instead of the order-wide one.
            ls.name AS line_service_name,
            -- The item's service, when the catalogue leaves no doubt: an item
            -- mapped to exactly one service can only have been ordered for
            -- that service. HAVING COUNT(*) = 1 is what makes it definite.
            -- A FALLBACK FOR PRE-040 ROWS ONLY; it cannot answer for an item
            -- that supports both services, which is why the column above
            -- exists.
            (SELECT MIN(st.name)
               FROM item_service_types m
               JOIN services st ON st.id = m.service_id
              WHERE m.item_id = oi.service_id
                AND st.kind = 'SERVICE_TYPE' AND st.is_active = true
             HAVING COUNT(*) = 1) AS sole_service_name
     FROM order_items oi
     LEFT JOIN service_categories c ON c.id = oi.category_id
     LEFT JOIN services s ON s.id = oi.service_id
     LEFT JOIN services ls ON ls.id = oi.laundry_service_id AND ls.kind = 'SERVICE_TYPE'
     WHERE oi.order_id = ?
     ORDER BY oi.id ASC`,
    [orderId]
  );

  /*
   * PER-LINE SERVICE, most specific source first.
   *
   *   1. line_service_name   what the customer actually chose for THIS item,
   *                          stored on the line at order creation. Correct for
   *                          every order placed since migration 040, including
   *                          mixed ones.
   *   2. order.service_name  the order-wide service. Only ever set when every
   *                          line shared one, so it can only agree with (1).
   *                          Covers pre-040 uniform orders.
   *   3. sole_service_name   the item's only supported service. Covers pre-040
   *                          lines on single-service items.
   *
   * THE ORDER MATTERS. The order-wide service used to be consulted FIRST,
   * which is what made a mixed order print one service against every line.
   * Anything still unresolved stays null and is displayed as unknown -- a
   * filed document must not name a service nothing recorded.
   */
  /*
   * AFTER A PARTIAL DISPATCH (migration 083), "sent" is what has actually
   * gone out and "pending" is everything not yet sent — including pieces the
   * Sorter has finished but not yet dispatched with Send Remaining Items. An
   * order with nothing dispatched yet keeps the ordered - pending figures it
   * always showed, so every other order reads exactly as before.
   */
  const sentByItem = await dispatchedByItem(String(order.id));
  const partlySent =
    !!sentByItem &&
    itemsResult.rows.some((item: any) => Number(sentByItem.get(String(item.id)) || 0) > 0);

  const items = itemsResult.rows.map(({ line_service_name, sole_service_name, ...item }) => {
    const ordered = Number(item.original_quantity);
    const sent = partlySent
      ? Math.min(ordered, Math.max(0, Number(sentByItem!.get(String(item.id)) || 0)))
      : null;
    return {
      ...item,
      quantity: Number(item.quantity),
      original_quantity: ordered,
      defective_quantity: Number(item.defective_quantity),
      item_status: String(item.item_status) as
        'PROCESSING' | 'READY' | 'PARTIALLY_PENDING' | 'PENDING',
      pending_quantity: sent === null ? Number(item.pending_quantity || 0) : ordered - sent,
      // ordered - pending, computed here as it is everywhere: one definition.
      delivery_quantity:
        sent === null
          ? Math.max(0, ordered - Number(item.pending_quantity || 0))
          : sent,
      pending_reason: item.pending_reason || null,
      laundry_service_name:
        line_service_name || order.service_name || sole_service_name || null,
    };
  });

  return {
    ...order,
    items,
    item_count: items.length,
    // The BILLABLE pieces, which is what `quantity` holds. The ordered and
    // defective figures stay on the lines, where the adjustment they describe
    // is visible beside the item it applies to.
    total_quantity: items.reduce((sum, item) => sum + Number(item.quantity), 0),
    has_adjustment: items.some((item) => Number(item.defective_quantity) > 0),
    has_pending_items: items.some((item) => item.pending_quantity > 0),
    // Total order weight = SUM(item weight x quantity), summed from the lines
    // so it always agrees with the itemised list shown on screen and in the PDF.
    total_weight_kg: Number(
      items.reduce((sum, item) => sum + Number(item.total_weight_kg || 0), 0).toFixed(3)
    ),
  };
}

/**
 * The business app's reader: this ACCOUNT's order, or a 404.
 *
 * Unchanged in behaviour and in signature -- the scope predicate is exactly
 * the `business_user_id` check it always applied.
 */
async function getOrderById(
  businessUserId: string,
  orderId: string
): Promise<BusinessOrderDetail> {
  return fetchOrderDetail({ kind: 'ACCOUNT', businessUserId }, orderId);
}

/**
 * Super Admin's reader: one order of the NAMED BUSINESS, or a 404.
 *
 * The business id comes from the path and is part of the predicate, so asking
 * for another business's order under this business simply does not find it --
 * the isolation is the query, not a check that could be forgotten.
 *
 * Authorisation itself is the Super Admin router's, which already runs
 * `authenticate` then `authorize('SUPER_ADMIN')` before anything here; there
 * is no second authorisation system, and this function grants nothing on its
 * own.
 *
 * SAME SHAPE, deliberately. It returns the identical `BusinessOrderDetail`
 * the business app gets, so the Order Confirmation PDF is generated from the
 * same data by the same generator -- there is no Super Admin copy of the
 * document to fall out of step.
 */
async function getOrderForBusiness(
  businessId: string,
  orderId: string
): Promise<BusinessOrderDetail> {
  return fetchOrderDetail({ kind: 'BUSINESS', businessId }, orderId);
}

/**
 * Cancellation is only allowed while the order is still in the confirmation
 * phase (ORDER_PLACED). Enforced here, not in the UI, so a direct API call
 * after that point is rejected too.
 */
const CANCELLABLE_STATUSES = [
  // A booking still waiting on a Manager is the most cancellable state there
  // is: nobody has agreed to it, let alone started on it.
  'PENDING_APPROVAL',
  'ORDER_PLACED',
];

/** UI progression, mapped onto the statuses the orders table already uses. */
const TRACKING_STAGES: Array<{ key: string; label: string; statuses: string[] }> = [
  /*
   * The booking exists and is waiting on a Manager. Its own stage rather than
   * folded into "Order Placed": the whole point of the approval step is that
   * the two are different, and a business shown "Order Placed" while nobody
   * had accepted it would be told something untrue.
   */
  { key: 'pending', label: 'Awaiting Confirmation', statuses: ['PENDING_APPROVAL'] },
  { key: 'placed', label: 'Order Placed', statuses: ['ORDER_PLACED'] },
  {
    key: 'confirmed',
    label: 'Confirmed',
    statuses: ['PICKUP_SCHEDULED', 'PICKUP_ASSIGNED', 'PICKED_UP', 'RECEIVED_AT_FACILITY'],
  },
  {
    key: 'processing',
    label: 'Processing',
    statuses: ['SORTING', 'WASHING', 'DRYING', 'IRONING', 'QUALITY_CHECK'],
  },
  /*
   * PARTIALLY_COMPLETED sits at the SAME step as Ready, because that is what
   * it is: the shop floor has finished its pass and some of the order is
   * ready to go. Giving it a step of its own would add a box to everyone's
   * timeline for a case most orders never reach — and would make the
   * progression look like it had gone backwards for the ones that do.
   *
   * WHICH items are still being worked on is on the items themselves, where a
   * reader can see it against the item it concerns.
   */
  {
    key: 'ready',
    label: 'Ready',
    statuses: ['READY_FOR_DELIVERY', 'PARTIALLY_COMPLETED'],
  },
  {
    key: 'out_for_delivery',
    label: 'Out for Delivery',
    statuses: ['DELIVERY_ASSIGNED', 'OUT_FOR_DELIVERY'],
  },
  { key: 'completed', label: 'Completed', statuses: ['DELIVERED', 'COMPLETED'] },
];

export interface BusinessOrderTracking {
  order_id: string;
  order_number: string;
  status: string;
  is_cancelled: boolean;
  can_cancel: boolean;
  current_stage: string | null;
  stages: Array<{ key: string; label: string; completed: boolean; current: boolean; at: Date | null }>;
  history: Array<{ status: string; notes: string | null; created_at: Date }>;
  /**
   * The collection a Manager assigned, or NULL when none has been.
   *
   * The same two `orders` columns the customer's tracking endpoint returns,
   * so the business and its customer read one source and cannot disagree.
   */
  assigned_pickup_date: string | null;
  assigned_pickup_time: string | null;
  /**
   * WHERE THIS ORDER IS COLLECTED FROM, in the one shape every side reads.
   *
   * A business order is collected from the ESTABLISHMENT, so this resolves to
   * the establishment's own address -- the same place `dispatch` sends the
   * rider. It is returned here because the requirement is that the order's
   * address is visible wherever the order is viewed, and a hotel reading its
   * own order was the one side that could not see it.
   *
   * An order carrying a TYPED address (the `orders.manual_*` columns) shows
   * that instead. Nothing on the business side sends one today; the column
   * check costs nothing and means this screen cannot be the one place a
   * typed address fails to appear.
   */
  pickup_address: OrderPickupAddress | null;
}

async function getOrderTracking(
  businessUserId: string,
  orderId: string
): Promise<BusinessOrderTracking> {
  /* `any` for the address columns rather than restating seventeen of them:
     `pickupAddressOf` is the one thing that reads them and it owns their
     shape. The four fields this function itself touches stay declared. */
  const orderResult = await query<{
    id: string;
    order_number: string;
    status: string;
    created_at: Date;
    assigned_pickup_date: string | null;
    assigned_pickup_time: string | null;
    [column: string]: any;
  }>(
    // The assigned pickup travels with the status, so the tracking screen
    // shows both from one read — and from the same two columns the customer's
    // tracker uses for the same order.
    `SELECT o.id, o.order_number, o.status, o.created_at,
            DATE_FORMAT(o.assigned_pickup_date, '%Y-%m-%d') AS assigned_pickup_date,
            o.assigned_pickup_time,
            -- A typed address, if this order ever carries one.
            o.manual_address_line, o.manual_landmark, o.manual_city,
            o.manual_state, o.manual_pincode, o.manual_contact_name,
            o.manual_contact_mobile, o.manual_latitude, o.manual_longitude,
            -- Otherwise the establishment's own address, shaped to look like
            -- a saved address row so one resolver handles both.
            COALESCE(NULLIF(TRIM(b.establishment_name), ''), b.name) AS address_label,
            COALESCE(b.establishment_address, b.address) AS full_address,
            b.area, b.latitude, b.longitude
     FROM orders o
     LEFT JOIN business_users bu ON bu.id = o.business_user_id
     LEFT JOIN businesses b      ON b.id = bu.business_id
     WHERE o.id = ? AND o.business_user_id = ?`,
    [orderId, businessUserId]
  );

  const order = orderResult.rows[0];
  if (!order) {
    throw new AppError('Order not found', 404);
  }

  const historyResult = await query<{ status: string; notes: string | null; created_at: Date }>(
    `SELECT status, notes, created_at
     FROM order_status_history
     WHERE order_id = ?
     ORDER BY created_at ASC, id ASC`,
    [orderId]
  );
  const history = historyResult.rows;

  const isCancelled = order.status === 'CANCELLED';
  const currentIndex = TRACKING_STAGES.findIndex((stage) =>
    stage.statuses.includes(order.status)
  );

  const stages = TRACKING_STAGES.map((stage, index) => {
    const reached = history.find((entry) => stage.statuses.includes(entry.status));
    return {
      key: stage.key,
      label: stage.label,
      completed: !isCancelled && currentIndex >= 0 && index < currentIndex,
      current: !isCancelled && index === currentIndex,
      at:
        reached?.created_at ??
        (stage.key === 'placed' ? order.created_at : null),
    };
  });

  return {
    order_id: order.id,
    order_number: order.order_number,
    status: order.status,
    is_cancelled: isCancelled,
    can_cancel: CANCELLABLE_STATUSES.includes(order.status),
    current_stage: currentIndex >= 0 ? TRACKING_STAGES[currentIndex].key : null,
    stages,
    history,
    assigned_pickup_date: order.assigned_pickup_date ?? null,
    assigned_pickup_time: order.assigned_pickup_time ?? null,
    pickup_address: pickupAddressOf(
      order as any,
      (order as any).full_address ? (order as any) : null
    ),
  };
}

/**
 * Copies a past order's items and selections into the business's cart so the
 * order can be reviewed and then placed through the normal validated
 * create-order flow. Nothing about the old order is copied forward: the new
 * order gets its own id, number, status and timestamps.
 */
async function repeatOrder(
  businessUserId: string,
  orderId: string
): Promise<{ item_count: number; cart: BusinessCart }> {
  const order = await getOrderById(businessUserId, orderId);

  if (!order.laundry_type || !order.order_type) {
    throw new AppError('This order is missing selections and cannot be repeated', 400);
  }

  // Re-validate every item against the catalogue; skip anything retired.
  const itemIds = order.items.map((item) => item.service_id).filter(Boolean) as string[];
  if (itemIds.length === 0) {
    throw new AppError('This order has no items to repeat', 400);
  }

  const placeholders = itemIds.map(() => '?').join(', ');
  /*
   * Re-validated against the catalogue THE ORIGINAL ORDER'S laundry type
   * reads -- Hotel from the business catalogue, Guest from the three customer
   * garment categories. An item that has since left that catalogue is skipped
   * exactly as a deactivated one is, so a repeat can never stage a line the
   * new order could not price.
   */
  const validResult = await query<{ id: string }>(
    `SELECT i.id FROM services i
       LEFT JOIN service_categories c ON c.id = i.category_id
       LEFT JOIN service_categories p ON p.id = c.parent_id
     WHERE i.id IN (${placeholders}) AND i.scope = ? AND i.kind = 'ITEM' AND i.is_active = true
       ${isGuest(order.laundry_type) ? `AND ${guestCategoryFilter('c', 'p')}` : ''}`,
    [...itemIds, catalogueScope(order.laundry_type)]
  );
  const validIds = new Set(validResult.rows.map((row) => String(row.id)));
  const usableItems = order.items.filter(
    (item) => item.service_id && validIds.has(String(item.service_id))
  );
  if (usableItems.length === 0) {
    throw new AppError('None of the items in this order are available anymore', 400);
  }

  // Carry the previous service forward only when it is still one of the two
  // valid services and still active; otherwise the cart asks for it again.
  let serviceType: string | null = null;
  let serviceId: string | null = null;
  if (order.service_type && VALID_SERVICE_TYPES.includes(order.service_type)) {
    const serviceResult = await query<{ id: string }>(
      `SELECT s.id FROM services s
       JOIN service_categories c ON c.id = s.category_id
       WHERE s.code = ? AND s.kind = 'SERVICE_TYPE' AND s.is_active = true AND c.kind = 'SERVICE_CATEGORY'`,
      [order.service_type]
    );
    if (serviceResult.rows[0]) {
      serviceType = order.service_type;
      serviceId = serviceResult.rows[0].id;
    }
  }

  /*
   * Each repeated line needs its own service, since the Cart requires one per
   * item -- and only a service the Super Admin has PRICED for this business
   * at this laundry type (businessServiceOffer.ts). Preference: the service
   * the line itself was ordered for, then the order-wide one, then the item's
   * only priced service; otherwise the Cart asks. An item with no priced
   * service left is skipped, like a retired one.
   */
  const owner = await query<{ business_id: string | null }>(
    `SELECT business_id FROM business_users WHERE id = ?`,
    [businessUserId]
  );
  const ownerBusinessId = owner.rows[0]?.business_id;
  const offeredByItem = ownerBusinessId
    ? await offeredServicesByItem(
        { businessId: String(ownerBusinessId), laundryType: order.laundry_type },
        usableItems.map((item) => String(item.service_id)),
        'positive'
      )
    : new Map();
  const lineServiceRows = await query<{ id: string; laundry_service_id: string | null }>(
    `SELECT id, laundry_service_id FROM order_items WHERE order_id = ?`,
    [order.id]
  );
  const originalServiceOf = new Map<string, string | null>();
  for (const row of lineServiceRows.rows) {
    originalServiceOf.set(
      String(row.id),
      row.laundry_service_id === null || row.laundry_service_id === undefined
        ? null
        : String(row.laundry_service_id)
    );
  }
  const offeredFor = (itemId: string) => offeredByItem.get(String(itemId)) || [];
  const lineServiceFor = (line: { id?: unknown; service_id?: unknown }): string | null => {
    const offered = offeredFor(String(line.service_id));
    if (offered.length === 0) return null;
    const ids = offered.map((service: { service_id: string }) => service.service_id);
    const original = originalServiceOf.get(String(line.id)) ?? null;
    if (original && ids.includes(original)) return original;
    if (serviceId && ids.includes(String(serviceId))) return String(serviceId);
    return ids.length === 1 ? ids[0] : null;
  };
  const stagedPriceFor = (itemId: string, lineServiceId: string | null): number => {
    if (!lineServiceId) return 0;
    const match = offeredFor(itemId).find(
      (service: { service_id: string }) => service.service_id === lineServiceId
    );
    return match ? Number(match.price) : 0;
  };
  const repeatable = usableItems.filter((item) => offeredFor(String(item.service_id)).length > 0);
  if (repeatable.length === 0) {
    throw new AppError('None of the items in this order are available anymore', 400);
  }

  const connection = await getClient();
  try {
    await connection.beginTransaction();

    const [cartRows]: any = await connection.execute(
      `SELECT id FROM carts WHERE business_user_id = ?`,
      [businessUserId]
    );
    let cartId = cartRows[0]?.id;
    if (!cartId) {
      const [inserted]: any = await connection.execute(
        `INSERT INTO carts (business_user_id) VALUES (?)`,
        [businessUserId]
      );
      cartId = inserted.insertId;
    }

    // Start from a clean cart so the repeat reflects the original order.
    await connection.execute(`DELETE FROM cart_items WHERE cart_id = ?`, [cartId]);
    await connection.execute(
      `UPDATE carts SET laundry_type = ?, order_type = ?, service_type = ?, service_id = ?, updated_at = NOW()
       WHERE id = ?`,
      [order.laundry_type, order.order_type, serviceType, serviceId, cartId]
    );

    for (const item of repeatable) {
      const lineServiceId = lineServiceFor(item);
      await connection.execute(
        // price_at_add is staging only -- the order is priced from
        // business_price_list when it is placed. A line whose service is
        // left for the Cart to ask is held at 0.
        `INSERT INTO cart_items (cart_id, service_id, laundry_service_id, quantity, price_at_add)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           quantity = quantity + VALUES(quantity),
           laundry_service_id = COALESCE(VALUES(laundry_service_id), laundry_service_id),
           updated_at = NOW()`,
        /*
         * REPEATING ORDERS WHAT WAS ASKED FOR, not what survived.
         *
         * `original_quantity`, deliberately. If ten towels were sent and two
         * came back damaged, the line now BILLS eight -- but the business
         * still wanted ten, and "order this again" means ten. Repeating the
         * billable figure would quietly shrink every repeat of an order that
         * ever had a defective piece, and shrink it again on each repeat.
         *
         * Identical to `item.quantity` for any order with no adjustment,
         * which is almost all of them.
         */
        [
          cartId,
          item.service_id,
          lineServiceId,
          item.original_quantity,
          stagedPriceFor(String(item.service_id), lineServiceId),
        ]
      );
    }

    await connection.commit();
    logger.info(
      `[BusinessOrderService] Order ${order.order_number} repeated into cart for business user ${businessUserId}`
    );
    // The cart is returned so the client can show the repeated items straight
    // away instead of relying on a follow-up fetch.
    return { item_count: repeatable.length, cart: await getCart(businessUserId) };
  } catch (error) {
    await connection.rollback();
    logger.error('[BusinessOrderService] repeatOrder transaction failed:', error);
    throw error;
  } finally {
    connection.release();
  }
}

/** Matches the reason list in the cancellation window. */
const MAX_CANCEL_REASON_LENGTH = 300;

function normaliseCancelReason(reason?: unknown): string {
  const text = String(reason ?? '').trim();
  if (!text) return 'Cancelled by business';
  return text.slice(0, MAX_CANCEL_REASON_LENGTH);
}

async function cancelOrder(
  businessUserId: string,
  orderId: string,
  reason?: string
): Promise<{ id: string; order_number: string; status: string }> {
  const cancelReason = normaliseCancelReason(reason);
  const connection = await getClient();
  try {
    await connection.beginTransaction();

    // Lock the row so a concurrent status change cannot race the check.
    const [rows]: any = await connection.execute(
      `SELECT id, order_number, status FROM orders
       WHERE id = ? AND business_user_id = ?
       FOR UPDATE`,
      [orderId, businessUserId]
    );

    const order = rows[0];
    if (!order) {
      await connection.rollback();
      throw new AppError('Order not found', 404);
    }

    if (order.status === 'CANCELLED') {
      await connection.rollback();
      throw new AppError('This order has already been cancelled', 409);
    }

    if (!CANCELLABLE_STATUSES.includes(order.status)) {
      await connection.rollback();
      throw new AppError(
        'This order can no longer be cancelled because it has moved past the confirmation phase.',
        409
      );
    }

    await connection.execute(
      `UPDATE orders
       SET status = 'CANCELLED', cancelled_at = NOW(), cancelled_reason = ?, updated_at = NOW()
       WHERE id = ?`,
      [cancelReason, orderId]
    );

    await connection.execute(
      `INSERT INTO order_status_history (order_id, status, notes)
       VALUES (?, 'CANCELLED', ?)`,
      [orderId, cancelReason]
    );

    await connection.commit();
    logger.info(`[BusinessOrderService] Order ${order.order_number} cancelled by business user ${businessUserId}`);

    return { id: String(order.id), order_number: order.order_number, status: 'CANCELLED' };
  } catch (error) {
    if (!(error instanceof AppError)) {
      await connection.rollback();
    }
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Books the delivery for an order that was placed without one.
 *
 * The order must belong to the calling business — the `business_user_id`
 * predicate is what stops one business scheduling another's delivery — and
 * must not already have a delivery, so this can never quietly overwrite a
 * booking someone else made.
 *
 * The pickup it is validated against is the one stored on the order, not
 * anything the caller sends, so "after the pickup" means after the real
 * pickup.
 */
async function scheduleDelivery(
  businessUserId: string,
  orderId: string,
  input: { deliveryDate?: unknown; deliverySlot?: unknown }
): Promise<{
  order_id: string;
  order_number: string;
  delivery: { date: string; slot_label: string; slot_start: string; slot_end: string };
}> {
  const orderResult = await query<{
    id: string;
    order_number: string;
    status: string;
    pickup_date: string | null;
    pickup_start: string | null;
    pickup_notes: string | null;
    delivery_id: string | null;
  }>(
    `SELECT o.id, o.order_number, o.status,
            DATE_FORMAT(p.scheduled_date, '%Y-%m-%d') AS pickup_date,
            p.time_slot_start AS pickup_start,
            p.notes AS pickup_notes,
            d.id AS delivery_id
       FROM orders o
       LEFT JOIN pickups p ON p.order_id = o.id
       LEFT JOIN deliveries d ON d.order_id = o.id
      WHERE o.id = ? AND o.business_user_id = ?`,
    [orderId, businessUserId]
  );

  const order = orderResult.rows[0];
  if (!order) {
    throw new AppError('Order not found', 404);
  }
  if (order.status === 'CANCELLED') {
    throw new AppError('This order has been cancelled.', 400);
  }
  if (order.delivery_id) {
    throw new AppError('A delivery is already scheduled for this order.', 409);
  }
  if (!order.pickup_date || !order.pickup_start) {
    throw new AppError('This order has no pickup to schedule a delivery against.', 400);
  }

  const { deliveryDate, delivery } = await resolveDeliverySchedule(
    order.pickup_date,
    order.pickup_start,
    input
  );

  await query(
    `INSERT INTO deliveries (order_id, scheduled_date, time_slot_start, time_slot_end, status, notes)
     VALUES (?, ?, ?, ?, 'SCHEDULED', ?)`,
    [orderId, deliveryDate, delivery.start, delivery.end, order.pickup_notes || null]
  );

  logger.info(
    `[BusinessOrderService] delivery scheduled for ${order.order_number}: ${deliveryDate} ${delivery.label}`
  );

  return {
    order_id: String(order.id),
    order_number: order.order_number,
    delivery: {
      date: deliveryDate,
      slot_label: delivery.label,
      slot_start: delivery.start,
      slot_end: delivery.end,
    },
  };
}

export async function deleteOrderForBusiness(
  businessId: string,
  orderId: string,
  performedByUserId?: string
): Promise<{ id: string; order_number: string }> {
  const orderRes = await query<any>(
    `SELECT o.id, o.order_number, o.status, o.created_at, o.laundry_type,
            DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)), '%Y-%m-%d') AS order_date
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ? AND o.id = ?`,
    [config.BUSINESS_TZ_OFFSET, businessId, orderId]
  );

  const order = orderRes.rows[0];
  if (!order) {
    throw new AppError('Order not found.', 404);
  }

  const dateOnly = (value: unknown): string =>
    value instanceof Date
      ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(
          value.getDate()
        ).padStart(2, '0')}`
      : String(value ?? '').slice(0, 10);

  // Check if an issued invoice in business_invoices covers this order
  const invoiceRes = await query<any>(
    `SELECT id, invoice_number, period_from, period_to, laundry_type, billing_cycle, discount_percent
       FROM business_invoices
      WHERE business_id = ?
        AND period_from <= ? AND period_to >= ?
        AND (laundry_type = ? OR laundry_type IS NULL)
      ORDER BY id DESC
      LIMIT 1`,
    [businessId, order.order_date, order.order_date, order.laundry_type]
  );

  const invoice = invoiceRes.rows[0];
  if (invoice) {
    const receiptRes = await query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM business_payment_receipts
        WHERE business_id = ? AND invoice_number = ?`,
      [businessId, invoice.invoice_number]
    );
    if (Number(receiptRes.rows[0]?.n || 0) > 0) {
      throw new AppError(
        `Order ${order.order_number} belongs to invoice ${invoice.invoice_number} which has a payment recorded against it and cannot be deleted. Delete the payment receipt first if this order must be removed.`,
        409
      );
    }
  }

  // Find affected laundry batches
  const batchRes = await query<{ batch_id: string }>(
    `SELECT DISTINCT batch_id FROM batch_order_items WHERE order_id = ?`,
    [order.id]
  );
  const affectedBatchIds = batchRes.rows.map((r: any) => String(r.batch_id));

  // Remove messages and notifications directly associated with this order
  await query(`DELETE FROM business_messages WHERE order_id = ?`, [order.id]);
  await query(`DELETE FROM notifications WHERE order_id = ?`, [order.id]);

  // Delete the order (MySQL cascades to all child tables)
  await query(`DELETE FROM orders WHERE id = ?`, [order.id]);

  // Recalculate totals for affected laundry batches
  for (const batchId of affectedBatchIds) {
    await query(
      `UPDATE laundry_batches b
          SET item_count = (SELECT COALESCE(SUM(quantity), 0) FROM batch_order_items boi WHERE boi.batch_id = b.id),
              total_weight_kg = (SELECT COALESCE(SUM(weight_kg), 0) FROM batch_order_items boi WHERE boi.batch_id = b.id)
        WHERE b.id = ?`,
      [batchId]
    );
  }

  // Update or withdraw invoice covering this period
  if (invoice) {
    const fromStr = dateOnly(invoice.period_from);
    const toStr = dateOnly(invoice.period_to);

    const remainingRes = await query<{ n: number }>(
      `SELECT COUNT(*) AS n
         FROM orders o
         JOIN business_users bu ON bu.id = o.business_user_id
        WHERE bu.business_id = ?
          AND o.status <> 'CANCELLED'
          AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) BETWEEN ? AND ?
          AND (o.laundry_type = ? OR ? IS NULL)`,
      [
        businessId,
        config.BUSINESS_TZ_OFFSET,
        fromStr,
        toStr,
        invoice.laundry_type,
        invoice.laundry_type,
      ]
    );
    const remainingCount = Number(remainingRes.rows[0]?.n || 0);
    if (remainingCount === 0) {
      await deleteInvoiceForBusiness(businessId, String(invoice.id));
    } else {
      try {
        const rebuilt = await buildInvoice(
          businessId,
          fromStr,
          toStr,
          invoice.laundry_type,
          Number(invoice.discount_percent || 0),
          false,
          true
        );
        await recordInvoice(rebuilt, { cycle: invoice.billing_cycle });
      } catch (err: any) {
        logger.warn(`[deleteOrderForBusiness] Could not recalculate invoice ${invoice.invoice_number}: ${err?.message}`);
      }
    }
  }

  logger.info(
    `[Order] ${order.order_number} (#${order.id}) deleted for business #${businessId}` +
      (performedByUserId ? ` by super admin ${performedByUserId}` : '')
  );

  return { id: String(order.id), order_number: order.order_number };
}

export {
  createOrder,
  scheduleDelivery,
  getOrders,
  getOrderById,
  getOrderForBusiness,
  getOrderTracking,
  repeatOrder,
  cancelOrder,
  CANCELLABLE_STATUSES,
};