import express, { Router, Request, Response, NextFunction } from 'express';
import { logger } from '../utils/logger';
import {
  getSlotsForDate,
  slotStartMinutes,
  resolveSchedule,
} from '../services/pickupSlot.service';
import {
  getMainCategories,
  getSubCategories,
  getItemsByCategory,
  searchItems,
  getServiceCategory,
  getServiceTypes,
  PriceScope,
} from '../services/businessCatalog.service';
import {
  getCart,
  addItem,
  setCartContext,
  updateItemQuantity,
  removeItem,
  clearCart,
} from '../services/businessCart.service';
import { getNearbyStores } from '../services/store.service';
import {
  createOrder,
  scheduleDelivery,
  getOrders,
  getOrderById,
  getOrderTracking,
  repeatOrder,
  cancelOrder,
  QUICK_ORDER_MULTIPLIER,
} from '../services/businessOrder.service';
import { getProfile, updateProfile, getOwnedBusinessId } from '../services/businessProfile.service';
import {
  advanceChatOrder,
  confirmChatOrder,
  ChatOrderDraft,
} from '../services/chatOrder.service';
import { scanOrderImage } from '../services/scanOrder.service';
import {
  listPendingTicketsForBusiness,
  listDoorTicketsForBusiness,
  acceptTicketAsBusiness,
  rejectTicketAsBusiness,
  listItemTicketsForBusiness,
  acceptItemTicketAsBusiness,
  rejectItemTicketAsBusiness,
  listMessagesForBusiness,
  businessInboxCounts,
  markBusinessMessagesRead,
} from '../services/riderDoorAcceptance.service';
import { sendSuccess } from '../utils/response';
import { query } from '../config/database';
import { AppError } from '../utils/appError';
import { authenticate, authorize, AuthenticatedRequest } from '../middleware/auth';

const router = Router();
router.use(authenticate);
router.use(authorize('BUSINESS'));

/**
 * Holding a BUSINESS token is not the same as being an approved
 * business. Registration still hands back a session so the app can
 * show a "waiting for approval" state, which means the token alone
 * cannot be the gate — the live status has to be read per request.
 *
 * Checked here rather than in each handler so a new endpoint added
 * later is covered by default instead of by remembering.
 */
router.use(async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await query<{ status: string }>(
      `SELECT b.status FROM business_users bu
         JOIN businesses b ON b.id = bu.business_id
        WHERE bu.id = ?`,
      [authReq.user!.id]
    );
    const status = result.rows[0]?.status;

    if (status === 'PENDING') {
      throw new AppError('Your business registration is awaiting approval.', 403);
    }
    if (status !== 'ACTIVE') {
      throw new AppError('This business account is not active.', 403);
    }
    next();
  } catch (error) {
    next(error);
  }
});

// ---- Pickup scheduling ----

/**
 * The slots the app offers, for pickup and for delivery alike.
 *
 * Served from the same list that validates an order, so the buttons on screen
 * and the rule on the server cannot drift.
 *
 * `?date=YYYY-MM-DD` marks each slot available or not FOR THAT DAY, decided
 * in the business timezone: on today, a slot whose start has already passed
 * comes back `available: false`. Without the parameter every slot is returned
 * as available, which is the plain working-day list.
 */
router.get('/time-slots', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const slots = await getSlotsForDate(req.query.date);
    sendSuccess(
      res,
      slots.map((slot) => ({
        id: slot.id,
        label: slot.label,
        // Minutes since midnight, so the app can apply the same cutoff
        // between polls without re-fetching.
        start_minutes: slotStartMinutes(slot),
        available: slot.available,
      })),
      'Time slots fetched successfully'
    );
  } catch (error) {
    next(error);
  }
});

// ---- Business profile ----

router.get('/profile', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const profile = await getProfile(authReq.user!.id);
    sendSuccess(res, profile, 'Profile fetched successfully');
  } catch (error) {
    next(error);
  }
});

router.put('/profile', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const profile = await updateProfile(authReq.user!.id, req.body);
    sendSuccess(res, profile, 'Profile updated successfully');
  } catch (error) {
    next(error);
  }
});

// ---- Laundry service structure ----

/**
 * Which business is browsing, and at which rate.
 *
 * The business comes from the authenticated token — never a query parameter,
 * so one business cannot browse another's catalogue. The laundry type comes
 * from the cart the user has already set up; `?laundryType=` is accepted as
 * an override for the case where the catalogue is browsed before the cart
 * context is chosen, and is validated against the enum.
 *
 * Defaults to 'hotel', which is the type an order carries when nothing else
 * has been said.
 */
async function priceScope(req: Request): Promise<PriceScope> {
  const authReq = req as AuthenticatedRequest;
  const owner = await query<{ business_id: string }>(
    `SELECT business_id FROM business_users WHERE id = ?`,
    [authReq.user!.id]
  );
  if (!owner.rows[0]) {
    throw new AppError('Business account not found', 404);
  }

  const requested = String(req.query.laundryType ?? '').trim().toLowerCase();
  if (requested === 'hotel' || requested === 'guest') {
    return { businessId: String(owner.rows[0].business_id), laundryType: requested };
  }

  const cart = await query<{ laundry_type: string | null }>(
    `SELECT laundry_type FROM carts WHERE business_user_id = ?`,
    [authReq.user!.id]
  );
  const fromCart = cart.rows[0]?.laundry_type;
  return {
    businessId: String(owner.rows[0].business_id),
    laundryType: fromCart === 'guest' ? 'guest' : 'hotel',
  };
}

/**
 * The laundry services, and what a Quick Order costs.
 *
 * `quickOrderMultiplier` rides along on a call the app already makes, so the
 * Cart can state the surcharge from the SAME constant the order is priced
 * with. A number hard-coded in the app instead would be free to drift away
 * from what the invoice actually charges.
 */
router.get('/services', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const [category, serviceTypes] = await Promise.all([getServiceCategory(), getServiceTypes()]);
    sendSuccess(
      res,
      { category, serviceTypes, quickOrderMultiplier: QUICK_ORDER_MULTIPLIER },
      'Laundry services fetched successfully'
    );
  } catch (error) {
    next(error);
  }
});

router.get('/categories', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const categories = await getMainCategories(
      await priceScope(req),
      req.query.serviceType as string | undefined
    );
    sendSuccess(res, categories, 'Categories fetched successfully');
  } catch (error) {
    next(error);
  }
});

router.get('/categories/:categoryId/subcategories', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const subcategories = await getSubCategories(
      req.params.categoryId,
      await priceScope(req),
      req.query.serviceType as string | undefined
    );
    sendSuccess(res, subcategories, 'Sub-categories fetched successfully');
  } catch (error) {
    next(error);
  }
});

router.get('/categories/:categoryId/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const items = await getItemsByCategory(
      req.params.categoryId,
      await priceScope(req),
      req.query.serviceType as string | undefined
    );
    sendSuccess(res, items, 'Items fetched successfully');
  } catch (error) {
    next(error);
  }
});

// `serviceType` filters the catalogue to items that support that service.
// Leaving it off is the "All" case and returns the whole catalogue.
router.get('/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const items = await searchItems({
      search: req.query.search as string | undefined,
      categoryId: req.query.categoryId as string | undefined,
      serviceType: req.query.serviceType as string | undefined,
      scope: await priceScope(req),
    });
    sendSuccess(res, items, 'Items fetched successfully');
  } catch (error) {
    next(error);
  }
});

// ---- Store locator ----

router.get('/stores/nearby', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const stores = await getNearbyStores({
      latitude: req.query.latitude,
      longitude: req.query.longitude,
      radiusKm: req.query.radiusKm,
    });
    sendSuccess(res, stores, 'Nearby stores fetched successfully');
  } catch (error) {
    next(error);
  }
});

router.get('/cart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const cart = await getCart(authReq.user!.id);
    sendSuccess(res, cart, 'Cart fetched successfully');
  } catch (error) {
    next(error);
  }
});

// Order Type + Laundry Type, both chosen in the Cart. Either may be sent on
// its own, so selecting one never clears the other.
router.put('/cart/context', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { laundryType, orderType } = req.body;
    const cart = await setCartContext(authReq.user!.id, laundryType, orderType);
    sendSuccess(res, cart, 'Cart updated');
  } catch (error) {
    next(error);
  }
});

router.post('/cart/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    // `itemServiceType` is the service this one line is added for, and it is
    // required — there is no order-wide service to fall back on.
    const { itemId, quantity, itemServiceType } = req.body;
    const cart = await addItem(authReq.user!.id, itemId, Number(quantity), itemServiceType);
    sendSuccess(res, cart, 'Item added to cart');
  } catch (error) {
    next(error);
  }
});

/*
 * Updates a cart line: quantity, its service, or both.
 *
 * `:cartItemId` IS THE LINE'S OWN ID (`cart_items.id`), not the item's. The
 * same item can be in the cart at two services — Shirt / Wash & Iron and
 * Shirt / Dry Clean are two lines — so an item id does not name one of them.
 * The param was the item id, which is why updating one changed both.
 */
router.put('/cart/items/:cartItemId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const { quantity, itemServiceType } = req.body;
    const cart = await updateItemQuantity(
      authReq.user!.id,
      req.params.cartItemId,
      quantity === undefined ? undefined : Number(quantity),
      itemServiceType
    );
    sendSuccess(res, cart, 'Cart item updated');
  } catch (error) {
    next(error);
  }
});

/** Removes ONE line. `:cartItemId` is the line's id — see the PUT above. */
router.delete('/cart/items/:cartItemId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const cart = await removeItem(authReq.user!.id, req.params.cartItemId);
    sendSuccess(res, cart, 'Cart item removed');
  } catch (error) {
    next(error);
  }
});

router.delete('/cart', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    await clearCart(authReq.user!.id);
    sendSuccess(res, null, 'Cart cleared');
  } catch (error) {
    next(error);
  }
});

router.get('/orders', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const orders = await getOrders(authReq.user!.id);
    sendSuccess(res, orders, 'Orders fetched successfully');
  } catch (error) {
    next(error);
  }
});

router.get('/orders/:orderId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const order = await getOrderById(authReq.user!.id, req.params.orderId);
    sendSuccess(res, order, 'Order fetched successfully');
  } catch (error) {
    next(error);
  }
});

router.get('/orders/:orderId/tracking', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const tracking = await getOrderTracking(authReq.user!.id, req.params.orderId);
    sendSuccess(res, tracking, 'Tracking fetched successfully');
  } catch (error) {
    next(error);
  }
});

/**
 * PATCH /api/businesses/orders/:orderId/delivery   { deliveryDate, deliverySlot }
 *
 * Books the delivery for an order placed with the pickup alone. Both fields
 * are required here — this call exists to schedule a delivery — and the
 * server checks them against the pickup stored on the order.
 */
router.patch('/orders/:orderId/delivery', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await scheduleDelivery(authReq.user!.id, req.params.orderId, {
      deliveryDate: req.body?.deliveryDate,
      deliverySlot: req.body?.deliverySlot,
    });
    sendSuccess(res, result, 'Delivery scheduled successfully');
  } catch (error) {
    next(error);
  }
});

router.post('/orders/:orderId/repeat', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await repeatOrder(authReq.user!.id, req.params.orderId);
    sendSuccess(res, result, 'Items added to your cart');
  } catch (error) {
    next(error);
  }
});

router.patch('/orders/:orderId/cancel', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await cancelOrder(authReq.user!.id, req.params.orderId, req.body?.reason);
    sendSuccess(res, result, 'Order cancelled successfully');
  } catch (error) {
    next(error);
  }
});

/**
 * Place Order.
 *
 * Authenticate, validate, create. The only thing read from the body is the
 * pickup date and slot; everything else about the order comes from the
 * server-side cart.
 *
 * No location is involved at any point: the district check happens once on
 * the app's Allow Permission page, before the user ever reaches a business
 * screen, so nothing here reads coordinates, asks for a fix, or re-tests the
 * service area.
 */
/* ===================================================================
 * THE ASSISTANT'S ORDER FLOW
 *
 * Two endpoints on THIS router, so they inherit its `authenticate` and
 * `authorize('BUSINESS')` and the business is the signed-in one by
 * construction -- there is no business id in either request to tamper with.
 *
 * `/chat-order/draft` reads a sentence and hands back the draft. It writes
 * nothing. `/chat-order/confirm` is the only one that creates anything, and
 * it does so through `POST /orders` below -- the same cart and the same
 * `createOrder`. There is no second order API.
 * =================================================================== */

/**
 * One turn of the conversation. The draft travels with the request and comes
 * back updated; nothing about it is stored, so an abandoned conversation
 * leaves no trace and no order.
 */
router.post('/chat-order/draft', async (req: Request, res: Response, next: NextFunction) => {
  const authReq = req as AuthenticatedRequest;
  try {
    const result = await advanceChatOrder(
      authReq.user!.id,
      String(req.body?.message ?? ''),
      (req.body?.draft ?? null) as ChatOrderDraft | null
    );
    sendSuccess(res, result, 'Draft updated');
  } catch (error) {
    next(error);
  }
});

/**
 * Places the drafted order, through the existing flow.
 *
 * ONE ORDER PER CUSTOMER, however many times the button is pressed. A second
 * request arriving while the first is still running is given the FIRST one's
 * result rather than starting another: the app disables the button, and this
 * is what makes that true even if it did not. The map is keyed by business
 * user and cleared when the first settles.
 */
const inFlightChatOrders = new Map<string, Promise<any>>();

router.post('/chat-order/confirm', async (req: Request, res: Response, next: NextFunction) => {
  const authReq = req as AuthenticatedRequest;
  const businessUserId = authReq.user!.id;
  try {
    let pending = inFlightChatOrders.get(businessUserId);
    if (!pending) {
      pending = confirmChatOrder(
        businessUserId,
        req.body?.draft as ChatOrderDraft,
        authReq.user?.mobile
      ).finally(() => inFlightChatOrders.delete(businessUserId));
      inFlightChatOrders.set(businessUserId, pending);
    }
    const order = await pending;
    sendSuccess(res, order, 'Order placed successfully', 201);
  } catch (error) {
    next(error);
  }
});

/* ===================================================================
 * SCAN ORDER — a photographed laundry list, read into a draft
 *
 * ONE NEW ENDPOINT, AND ONLY ONE. This reads an image and answers with a
 * draft; it writes nothing at all. Confirming a scanned order goes through
 * `/chat-order/confirm` above, unchanged — the same draft shape, the same
 * re-resolution against the business's own catalogue, the same cart and the
 * same `createOrder`. A scanned order and a typed one become the same row
 * by the same code, which is the whole point of not adding a second one.
 *
 * The image travels as base64 JSON, the way the Sorter's defect photo
 * already does, so no upload dependency is introduced for one screen.
 * =================================================================== */
/**
 * The body limit is raised ON THIS ROUTE ALONE, the way the defect photo
 * does it. `MAX_IMAGE_BYTES` caps the decoded image at 10 MB; base64 adds
 * about a third, so 15mb is that ceiling expressed in what actually
 * arrives. The app-wide 100kb default stands everywhere else, and
 * `server.ts` skips this path so that default does not reject the body
 * before this parser is reached.
 */
const scanOrderBody = express.json({ limit: '15mb' });

router.post('/scan-order/read', scanOrderBody, async (req: Request, res: Response, next: NextFunction) => {
  const authReq = req as AuthenticatedRequest;
  try {
    /*
     * ONE PHOTO OR SEVERAL.
     *
     * `images` is the shape the app sends now; the single `image_base64`
     * form is still accepted and read as a one-page order, so a build in
     * somebody's hand keeps working against a deployed server.
     */
    const sent = Array.isArray(req.body?.images) ? req.body.images : null;
    const images = sent
      ? sent.map((image: any) => ({
          imageBase64: String(image?.image_base64 ?? image?.imageBase64 ?? ''),
          mimeType: String(image?.mime_type ?? image?.mimeType ?? ''),
        }))
      : [{
          imageBase64: String(req.body?.image_base64 ?? req.body?.imageBase64 ?? ''),
          mimeType: String(req.body?.mime_type ?? req.body?.mimeType ?? ''),
        }];

    const result = await scanOrderImage({
      businessUserId: authReq.user!.id,
      laundryType: req.body?.laundry_type ?? req.body?.laundryType,
      orderType: req.body?.order_type ?? req.body?.orderType,
      images,
    });
    sendSuccess(
      res,
      result,
      `${result.lines.length} line(s) read from ${result.pages} photo(s)`
    );
  } catch (error) {
    next(error);
  }
});

router.post('/orders', async (req: Request, res: Response, next: NextFunction) => {
  const authReq = req as AuthenticatedRequest;
  const businessUserId = authReq.user!.id;
  try {
    logger.info('[BusinessOrder] order request received');
    logger.info(`[BusinessOrder] authenticated business user: ${businessUserId}`);

    // The day and both slots are required: an unscheduled order is refused
    // with 400 here, before any row is written.
    const schedule = await resolveSchedule({
      pickupDate: req.body?.pickupDate,
      pickupSlot: req.body?.pickupSlot,
      deliveryDate: req.body?.deliveryDate,
      deliverySlot: req.body?.deliverySlot,
      pickupNotes: req.body?.pickupNotes,
      serviceNotes: req.body?.serviceNotes,
    });
    logger.info(
      `[BusinessOrder] schedule validated: pickup ${schedule.pickupDate} ${schedule.pickup.label}, ` +
        (schedule.deliveryDate && schedule.delivery
          ? `delivery ${schedule.deliveryDate} ${schedule.delivery.label}`
          : 'delivery not scheduled yet')
    );
    logger.info('[BusinessOrder] validating cart and creating order');

    // Cart validation and the insert both live in the service, inside one
    // transaction; anything invalid throws with its own status code.
    // The number this session was proven on, from the verified token -- never
    // from the request body, which the caller controls.
    /*
     * The Guest Laundry selection travels with the order, not with the cart:
     * it describes THIS order (which room sent the bag), not the catalogue
     * the cart was filled from. The service validates it against the cart's
     * own laundry type and ignores it entirely for a Hotel order.
     */
    const order = await createOrder(businessUserId, schedule, authReq.user?.mobile, {
      guestLaundryFor: req.body?.guestLaundryFor,
      guestRoomNumber: req.body?.guestRoomNumber,
      guestStaffDetails: req.body?.guestStaffDetails,
    });

    logger.info(
      `[BusinessOrder] order created: ${order.order_number} (id ${order.id}) for user ${businessUserId}`
    );
    sendSuccess(res, order, 'Order placed successfully', 201);
  } catch (error: any) {
    // The reason, never the payload: no tokens, no credentials. The driver's
    // own code is included when there is one, because that is what tells a
    // schema or connection failure apart from a validation refusal.
    const driverCode = error?.code || error?.errno;
    logger.error(
      `[BusinessOrder] order failed for user ${businessUserId}. Reason: ${error?.message || 'unknown error'}` +
        (driverCode ? ` (db: ${driverCode})` : '')
    );
    next(error);
  }
});

// ======================================================
// DOOR TICKETS AND MESSAGES FROM RIDERS
// ======================================================
//
// The hotel's side of the rider's "Without Counting & Checked" acceptance: a
// ticket it must accept, and the messages its riders have left it.
//
// The hotel is `req.user.id` — the `business_users` row from the token, the
// same id every other route in this file uses. It is never read from the body
// or a path parameter, so one hotel cannot answer another's ticket.

/**
 * Tickets waiting on this hotel.
 *
 * `?scope=recent` returns the ones it has answered in the last 30 days
 * instead; with no scope the response is exactly what it always was.
 */
router.get('/door-tickets', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    if (req.query.scope === 'recent') {
      const recent = await listDoorTicketsForBusiness(String(authReq.user!.id), 'recent');
      return sendSuccess(res, recent, 'Answered door tickets');
    }
    const tickets = await listPendingTicketsForBusiness(String(authReq.user!.id));
    return sendSuccess(res, tickets, 'Pending door tickets');
  } catch (error) {
    return next(error);
  }
});

/**
 * The hotel's "Rejected" on an uncounted pickup. The order does not proceed:
 * the rider is sent back to count it item by item.
 */
router.post('/door-tickets/:ticketId/reject', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await rejectTicketAsBusiness(
      String(req.params.ticketId),
      String(authReq.user!.id)
    );
    return sendSuccess(res, result, 'Ticket rejected');
  } catch (error) {
    return next(error);
  }
});

/**
 * Quantity mismatch tickets from the rider's item-by-item check.
 * `?scope=recent` for the answered ones; pending by default.
 */
router.get('/door-item-tickets', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const scope = req.query.scope === 'recent' ? 'recent' : 'pending';
    const tickets = await listItemTicketsForBusiness(String(authReq.user!.id), scope);
    return sendSuccess(res, tickets, scope === 'recent' ? 'Answered mismatches' : 'Pending mismatches');
  } catch (error) {
    return next(error);
  }
});

/** Accept a mismatch: that order line takes the rider's checked quantity. */
router.post(
  '/door-item-tickets/:checkId/accept',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const result = await acceptItemTicketAsBusiness(
        String(req.params.checkId),
        String(authReq.user!.id)
      );
      return sendSuccess(res, result, 'Mismatch accepted');
    } catch (error) {
      return next(error);
    }
  }
);

/** Reject a mismatch: the quantity stays, and the rider must recheck. */
router.post(
  '/door-item-tickets/:checkId/reject',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const result = await rejectItemTicketAsBusiness(
        String(req.params.checkId),
        String(authReq.user!.id)
      );
      return sendSuccess(res, result, 'Mismatch rejected');
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * The hotel's "Accepted".
 *
 * This is what releases the waiting rider and sends the mismatch notice.
 */
router.post('/door-tickets/:ticketId/accept', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await acceptTicketAsBusiness(
      String(req.params.ticketId),
      String(authReq.user!.id)
    );
    return sendSuccess(res, result, 'Ticket accepted');
  } catch (error) {
    return next(error);
  }
});

/** Messages riders have left this hotel. */
router.get('/messages', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const messages = await listMessagesForBusiness(String(authReq.user!.id));
    return sendSuccess(res, messages, 'Messages');
  } catch (error) {
    return next(error);
  }
});

/** Unread and pending counts, for the badge. */
router.get('/inbox-counts', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const counts = await businessInboxCounts(String(authReq.user!.id));
    return sendSuccess(res, counts, 'Inbox counts');
  } catch (error) {
    return next(error);
  }
});

router.post('/messages/read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await markBusinessMessagesRead(String(authReq.user!.id));
    return sendSuccess(res, result, 'Messages marked read');
  } catch (error) {
    return next(error);
  }
});

export default router;
