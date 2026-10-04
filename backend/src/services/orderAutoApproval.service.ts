import { query } from '../config/database';
import { logger } from '../utils/logger';
import { acceptOrder, PENDING_STATUS } from './managerOrderApproval.service';
import {
  provisionalPickup,
  PICKUP_TIMES,
  PickupTime,
  formatClockLabel,
} from './pickupSlot.service';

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
 * One minute, as specified. Short enough that an order never stalls; long
 * enough that someone watching the queue gets first refusal.
 */
export const AUTO_APPROVE_AFTER_MS = 60 * 1000;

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
 * The collection an automatic acceptance should name.
 *
 * THE ONE THE ORDER ALREADY CARRIES, wherever possible. Every booking is
 * created with a provisional pickup -- tomorrow, first thing -- and that is
 * what the business was told when they placed it, so honouring it is both
 * the least surprising answer and the one a Manager would most likely have
 * chosen. It is only replaced when it can no longer be assigned, which means
 * it has gone past: an order that sat through its own pickup time gets the
 * next one that is still ahead.
 */
async function pickupForAutoAccept(orderId: string): Promise<{ date: string; timeId: string }> {
  const existing = await query<{ scheduled_date: string; time_slot_start: string }>(
    `SELECT DATE_FORMAT(scheduled_date, '%Y-%m-%d') AS scheduled_date,
            TIME_FORMAT(time_slot_start, '%H:%i') AS time_slot_start
       FROM pickups
      WHERE order_id = ?
      ORDER BY id DESC
      LIMIT 1`,
    [orderId]
  );

  const row = existing.rows[0];
  const fallback = await provisionalPickup();

  if (!row) {
    return { date: fallback.date, timeId: fallback.slot.start.slice(0, 5) };
  }

  /*
   * The stored window's START is the moment to assign. A booked slot is two
   * hours wide and the assignment is a single time, so the slot's opening is
   * the appointment inside it -- which is also exactly what the provisional
   * pickup means.
   */
  const offered = PICKUP_TIMES.find((time) => time.id === row.time_slot_start);
  if (offered && row.scheduled_date >= fallback.date) {
    return { date: row.scheduled_date, timeId: offered.id };
  }

  /*
   * Either the stored time is not one that can be assigned, or the date has
   * gone by. Tomorrow, at the hour the booking would have had, which
   * `provisionalPickup` already decides.
   */
  const time = offered ?? nextAssignableTime(-1);
  return { date: fallback.date, timeId: time.id };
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
      const pickup = await pickupForAutoAccept(String(order.id));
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
