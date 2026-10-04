import { query } from '../config/database';
import { logger } from '../utils/logger';
import { sendPushNotification, NOTIFICATION_TYPES } from './orderNotification.service';
import socketService from './socket.service';

/**
 * TELLING THE PEOPLE WHO CAN APPROVE AN ORDER THAT ONE IS WAITING.
 *
 * A business booking is created at PENDING_APPROVAL and sits in a queue that
 * BOTH a Manager and a Super Admin can see and either can accept -- the
 * `approvers` socket room exists for exactly that pair. Until now nothing
 * reached out to them: the queue was somewhere you had to go and look. This
 * sends the booking to both roles, so the phone says an order is waiting.
 *
 * BOTH ROLES, EVERY ACTIVE ACCOUNT. Not the first manager found, and not one
 * of them -- whoever is on shift should hear it, and which of them accepts
 * is settled by whoever gets there first, exactly as it is on the screen.
 *
 * IT NEVER FAILS THE ORDER. Every send is awaited only to log it; the caller
 * is past its commit and a phone that could not be reached must not turn a
 * placed order into an error. Each recipient is attempted independently, so
 * one dead token does not silence the rest.
 */

/** The two roles that may accept a booking. Both see one queue. */
const APPROVER_ROLES = ['MANAGER', 'SUPER_ADMIN'];

export interface ApproverAccount {
  id: string;
  name: string | null;
  role: string;
}

/** Every active account that can accept a booking. */
export async function listApprovers(): Promise<ApproverAccount[]> {
  const result = await query<ApproverAccount>(
    `SELECT id, name, role
       FROM users
      WHERE role IN (${APPROVER_ROLES.map(() => '?').join(', ')})
        AND is_active = 1
      ORDER BY FIELD(role, 'MANAGER', 'SUPER_ADMIN'), id`,
    APPROVER_ROLES
  );
  return result.rows.map((row) => ({ ...row, id: String(row.id) }));
}

/**
 * Tells every Manager and Super Admin that a booking needs approving.
 *
 * Writes each of them a notification row and pushes it, and puts the same
 * fact on the shared `approvers` socket room so a queue already open on
 * screen updates without waiting for its next poll.
 */
export async function alertApproversOfPendingOrder(input: {
  orderId: string;
  orderNumber: string;
  /** "Hotel Laundry" / "Guest Laundry", for the sentence. */
  laundryTypeLabel?: string | null;
  /** Who it is for, when it is known. */
  businessName?: string | null;
}): Promise<void> {
  const title = 'Order needs approval';
  const who = input.businessName ? ` from ${input.businessName}` : '';
  const what = input.laundryTypeLabel ? ` (${input.laundryTypeLabel})` : '';
  const body = `Order ${input.orderNumber}${who}${what} is waiting to be accepted.`;

  try {
    const approvers = await listApprovers();
    if (approvers.length === 0) {
      // Worth a line in the log: a deployment with nobody who can approve
      // means every booking waits for the timer rather than a person.
      logger.warn('[ApprovalAlert] no active Manager or Super Admin to notify');
    }

    for (const approver of approvers) {
      /*
       * The row first, then the push. The row is what the notifications
       * screen reads, so it has to exist even on a device that has never
       * registered for push -- which is the normal state of a desk account.
       */
      try {
        await query(
          `INSERT INTO notifications (user_id, order_id, type, title, body, data)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            approver.id,
            input.orderId,
            NOTIFICATION_TYPES.ORDER_NEEDS_APPROVAL,
            title,
            body,
            JSON.stringify({ orderId: input.orderId, orderNumber: input.orderNumber }),
          ]
        );
      } catch (error) {
        logger.warn(
          `[ApprovalAlert] could not record the alert for ${approver.role} ${approver.id}: `
            + (error instanceof Error ? error.message : String(error))
        );
      }

      await sendPushNotification({ userId: approver.id }, title, body, {
        orderId: input.orderId,
        orderNumber: input.orderNumber,
      } as any);
    }

    /*
     * AND TO THE QUEUE ITSELF. A Manager with the Order Requests screen open
     * should see the card arrive, not find it on the next refresh. The same
     * room the acceptance broadcast already uses, so both roles get it.
     */
    try {
      socketService.emitOrderNeedsApproval(input.orderId, {
        orderNumber: input.orderNumber,
      });
    } catch {
      // The socket layer is a convenience here; the rows above are the record.
    }

    logger.info(
      `[ApprovalAlert] ${input.orderNumber} announced to ${approvers.length} approver(s)`
    );
  } catch (error) {
    logger.error(
      `[ApprovalAlert] could not announce ${input.orderNumber}: `
        + (error instanceof Error ? error.message : String(error))
    );
  }
}
