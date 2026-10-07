import { logger } from '../utils/logger';
import { notifyOrderPartyOnce } from './orderNotification.service';

/**
 * TELLING THE CUSTOMER -- OR THE HOTEL -- WHERE THEIR ORDER HAS GOT TO.
 *
 * Several moments in the workflow already speak for themselves and are left
 * exactly as they are: a Manager scheduling the collection, a rider taking
 * the job, arriving, collecting and delivering all send their own message
 * with the detail only they know -- the time, the handover code, the name.
 * Nothing here duplicates them.
 *
 * WHAT WAS MISSING WAS THE MIDDLE. Between "collected" and "delivered" an
 * order passed through the facility in silence: checked in, finished,
 * sent out, with nothing said. These are those stages, and the first
 * acknowledgement at the very start.
 *
 * IT DOES NOT MOVE ANYTHING. Every function here is called AFTER the status
 * has already been written by the service that owns that step; this only
 * reports what has happened. No status is decided, no transition is made,
 * and a failure to notify can never fail the step -- `notifyOrderPartyOnce`
 * swallows its own errors and every call site fires it without awaiting.
 *
 * ONE MESSAGE PER STAGE, EVER. The key is the stage itself, so an order
 * re-derived back into a status it has already been in -- which the Sorter
 * does whenever pending items are recounted -- does not buzz the same phone
 * twice. That is `notifyOrderPartyOnce` and the claims table behind it.
 *
 * IT REACHES A HOTEL AS WELL AS A CUSTOMER. `notifyOrderParty` resolves the
 * party from the order rather than assuming a `user_id`, which is what makes
 * a business order notify the business instead of nobody.
 */

interface StageNotice {
  /** One of the types `notifications.type` already allows. */
  type: string;
  title: string;
  body: string;
}

/**
 * What is said at each stage, and nothing about how it got there.
 *
 * WORDED FOR THE PERSON WAITING FOR THEIR CLOTHES. No status names, no
 * facility jargon, no mention of sorters, batches or riders being
 * dispatched -- "RECEIVED_AT_FACILITY" is not a sentence anyone wants at
 * seven in the morning.
 */
export const STAGE_NOTICES: Record<string, StageNotice> = {
  /*
   * THE FIRST THING ANYONE HEARS, the moment the order exists.
   *
   * A booking waits for a Manager to accept it and name a collection time,
   * and until this there was nothing at all between tapping Place Order and
   * that acceptance arriving -- a silence long enough to make a customer
   * wonder whether the order had gone through. It sets the expectation
   * instead.
   */
  PENDING_APPROVAL: {
    type: 'ORDER_PLACED',
    title: 'Order received',
    body: 'Scheduling your pickup. Please wait up to 5 minutes.',
  },

  /** The bag has arrived and is being checked in. */
  RECEIVED_AT_FACILITY: {
    type: 'PRODUCTION_STARTED',
    title: 'Received at our facility',
    body: 'Your laundry has reached our facility and is being checked in.',
  },

  /*
   * Some of it is finished and some of it is not. Said plainly, because a
   * part-delivery that arrives unannounced reads as a short delivery.
   */
  PARTIALLY_COMPLETED: {
    type: 'ORDER_STATUS_UPDATE',
    title: 'Part of your order is ready',
    body: 'Some items are ready to come back to you. The rest are still being worked on.',
  },

  /** Finished, on the shelf, waiting to be sent out. */
  READY_FOR_DELIVERY: {
    type: 'ORDER_READY',
    title: 'Your laundry is ready',
    body: 'Your laundry is clean and ready. We will send it out for delivery shortly.',
  },

  /** On its way back. */
  OUT_FOR_DELIVERY: {
    type: 'OUT_FOR_DELIVERY',
    title: 'Out for delivery',
    body: 'Your order is on its way back to you.',
  },
};

/**
 * Says whatever this stage has to say, if it has anything.
 *
 * A status with no entry above is one that already speaks for itself
 * elsewhere -- ORDER_PLACED, PICKUP_ASSIGNED, PICKED_UP, DELIVERED -- or one
 * that is not progress at all. Those return without doing anything, so a
 * caller can hand this every transition it makes without having to know
 * which ones are interesting.
 *
 * NEVER AWAITED BY ITS CALLERS and never throws: the step has already
 * happened and been committed by the time this runs.
 */
export function notifyOrderStage(orderId: string, status: string, detail?: string): void {
  const notice = STAGE_NOTICES[String(status ?? '')];
  if (!notice) return;

  /*
   * `detail` NAMES WHAT THE STAGE LEAVES UNSAID.
   *
   * The notices above are written for every order, so they can only speak in
   * generalities — "the rest are still being worked on" tells a hotel that
   * something is held but not WHICH something, which is the first thing they
   * ask. A caller that knows the particulars passes them here and they are
   * appended to the body; a caller that does not changes nothing.
   *
   * APPENDED, NOT SUBSTITUTED: the wording every other order gets is still
   * the wording this one gets, with the specifics after it.
   */
  const body = detail ? `${notice.body} ${detail}` : notice.body;

  void notifyOrderPartyOnce(String(orderId), `stage:${status}`, {
    type: notice.type,
    title: notice.title,
    body,
    data: { orderStatus: String(status) },
  }).catch((error) => {
    logger.warn(
      `[StageNotice] could not tell the customer about ${status} on order ${orderId}: `
        + (error instanceof Error ? error.message : String(error))
    );
  });
}
