import { query } from '../config/database';
import { logger } from '../utils/logger';
import { acceptOrder, PENDING_STATUS } from './managerOrderApproval.service';
import {
  PICKUP_TIMES,
  PickupTime,
  formatClockLabel,
} from './pickupSlot.service';
import { getBusinessNow, addDays } from '../utils/istTime';

/**
 * A BOOKING NOBODY ACCEPTED IN TIME IS ACCEPTED FOR THEM.
 *
 * A business order waits at PENDING_APPROVAL for a Manager or a Super Admin
 * to take it. If neither does within the grace period, this takes it: the
 * order must not sit still because the people who could move it were busy.
 *
 * IT GOES THROUGH `acceptOrder`, WHICH IS THE ONLY WAY AN ORDER IS ACCEPTED.
 * Not a separate UPDATE, not a second status path -- the same function the
 * Accept button calls, in the same transaction, writing the same pickup row,
 * the same status history and sending the same "Pickup Scheduled" message to
 * the hotel. An automatically accepted order and a manually accepted one are
 * the same order afterwards; the only difference is that `manager_approved_by`
 * is NULL, because nobody approved it, and the history line says so.
 *
 * THE RACE IS THE DATABASE'S TO SETTLE. `acceptOrder` locks the row and
 * refuses anything that is no longer PENDING_APPROVAL, so a Manager tapping
 * Accept at the same moment as this sweep does not produce two acceptances:
 * one wins and the other is told the booking has already been accepted.
 */

/**
 * How long a booking may wait before it is accepted automatically.
 *
 * FIVE MINUTES. It was one, which turned out to be too little: a Manager
 * who is mid-task has no realistic chance of reaching the queue and naming
 * a collection time of their own inside a minute, so the timer was taking
 * nearly every order. Five is long enough to be a genuine first refusal and
 * short enough that nothing stalls -- and it is the window the customer is
 * already promised when they place the order ("please wait up to 5
 * minutes").
 */
export const AUTO_APPROVE_AFTER_MS = 5 * 60 * 1000;

/**
 * How often the queue is looked at.
 *
 * Well under the grace period, so the delay between a booking becoming due
 * and being taken is a fraction of the minute rather than another whole one.
 */
const SWEEP_EVERY_MS = 15 * 1000;

/** The time a sweep will assign, when the order's own is no longer usable. */
function nextAssignableTime(afterMinutes: number): PickupTime {
  return (
    PICKUP_TIMES.find((time) => time.minutes > afterMinutes) ?? PICKUP_TIMES[0]
  );
}

/**
 * The collection an automatic acceptance should name: THE VERY NEXT ONE.
 *
 * Not the provisional pickup the booking was created with. That is tomorrow
 * at nine, a placeholder meaning "a Manager has not chosen yet" -- and
 * honouring it meant an order placed at ten in the morning was collected the
 * following day because nobody happened to be watching the queue for five
 * minutes. The point of accepting automatically is that the order keeps
 * moving, so it is given the soonest collection that can still be made.
 *
 * A MINUTE OF HEADROOM. The offers are half-hourly and the sweep runs every
 * fifteen seconds, so the next mark can be moments away; `resolvePickupAssignment`
 * refuses a time that has already passed, and choosing one that lapses between
 * here and the write would fail the acceptance for no reason. Taking the next
 * mark more than a minute out costs at most one extra half hour and cannot
 * race the clock.
 *
 * PAST MIDNIGHT IT ROLLS OVER, which only arises in the last half hour of the
 * day now that a Manager may assign round the clock.
 */
async function pickupForAutoAccept(): Promise<{ date: string; timeId: string }> {
  const now = await getBusinessNow();
  const next = nextAssignableTime(now.minutes + 1);

  // `nextAssignableTime` wraps to the first offer of the day when nothing is
  // left today; that offer belongs to tomorrow.
  const rolledOver = next.minutes <= now.minutes;
  return {
    date: rolledOver ? addDays(now.date, 1) : now.date,
    timeId: next.id,
  };
}

/**
 * Accepts every booking that has waited out its minute. Returns how many.
 *
 * EACH ONE INDEPENDENTLY. One order that cannot be accepted -- a pickup time
 * that has just gone past, a row another process is holding -- must not stop
 * the rest of the queue, so every acceptance has its own try and its own log
 * line.
 *
 * Exported so it can be run and asserted on directly, rather than only by
 * waiting for the timer.
 */
export async function sweepUnacceptedOrders(): Promise<number> {
  const due = await query<{ id: string; order_number: string }>(
    `SELECT id, order_number
       FROM orders
      WHERE status = ?
        AND created_at <= DATE_SUB(NOW(), INTERVAL ? SECOND)
      ORDER BY created_at
      LIMIT 50`,
    [PENDING_STATUS, Math.round(AUTO_APPROVE_AFTER_MS / 1000)]
  );

  let accepted = 0;
  for (const order of due.rows) {
    try {
      const pickup = await pickupForAutoAccept();
      await acceptOrder(String(order.id), null, {
        pickupDate: pickup.date,
        pickupTime: pickup.timeId,
      });
      accepted += 1;
      logger.info(
        `[AutoApprove] ${order.order_number} was not accepted within the grace period `
          + `and has been accepted automatically for ${pickup.date} `
          + `${formatClockLabel(PICKUP_TIMES.find((t) => t.id === pickup.timeId)?.minutes ?? 0)}`
      );
    } catch (error) {
      /*
       * A 409 here is the ordinary, healthy case: somebody accepted it in
       * the moment between the read above and this call. It is logged at
       * debug because it is not a problem.
       */
      const message = error instanceof Error ? error.message : String(error);
      if (/already been accepted|no longer waiting/i.test(message)) {
        logger.debug(`[AutoApprove] ${order.order_number} was taken by a person first`);
      } else {
        logger.error(`[AutoApprove] could not accept ${order.order_number}: ${message}`);
      }
    }
  }
  return accepted;
}

let timer: NodeJS.Timeout | null = null;

/**
 * Starts the sweep, and keeps it from ever overlapping itself.
 *
 * A sweep that takes longer than the interval -- a slow database, a long
 * queue -- must not have a second one start on top of it and try to accept
 * the same orders twice. `running` is what prevents that; the row lock in
 * `acceptOrder` would catch it anyway, but not starting is cheaper than
 * colliding.
 *
 * `unref` so the timer never holds the process open: a shutdown that is
 * waiting on this would hang for up to the interval for no reason.
 */
export function startAutoApprovalSweeper(): void {
  if (timer) return;
  let running = false;

  timer = setInterval(() => {
    if (running) return;
    running = true;
    void sweepUnacceptedOrders()
      .catch((error) => {
        logger.error(
          '[AutoApprove] sweep failed: '
            + (error instanceof Error ? error.message : String(error))
        );
      })
      .finally(() => {
        running = false;
      });
  }, SWEEP_EVERY_MS);

  timer.unref?.();
  logger.info(
    `[AutoApprove] watching for bookings nobody accepts within `
      + `${Math.round(AUTO_APPROVE_AFTER_MS / 1000)}s`
  );
}

/** Stops the sweep. For tests and for a clean shutdown. */
export function stopAutoApprovalSweeper(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
