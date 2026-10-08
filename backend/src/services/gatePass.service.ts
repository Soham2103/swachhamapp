import { query } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';

/**
 * THE GATE PASS.
 *
 * One business, one day: what was already out with them, what came back,
 * and what is on their floor now. It is the sheet the gate checks a
 * delivery against, so every figure on it has to be derivable from records
 * that already exist — nothing here writes anything.
 *
 * THE ARITHMETIC, PER ITEM:
 *
 *   Opening Balance   the quantity on that item in the business's
 *                     IMMEDIATELY PREVIOUS order — the last one before the
 *                     report date that carried the item at all.
 *   Proceed Quantity  how much of that previous order's line was ACTUALLY
 *                     SENT OUT from the facility — the pieces recorded as
 *                     dispatched (`order_items.dispatched_quantity`, every
 *                     Send Ready / Send Remaining batch added up). Pieces
 *                     still pending, or finished but not yet sent, are not
 *                     counted. Never more than the Opening Balance.
 *   Balanced Total    Opening - Proceed: what was left with the hotel.
 *   Soiled Received   the quantity of that item in the business's order(s)
 *                     that REACHED THE FACILITY on the report date — see
 *                     `arrivalSql`. An order placed but not yet delivered
 *                     to the facility is not counted yet.
 *   Closing Balance   Balanced Total + Soiled Received.
 *
 *     17 opening - 15 proceeded = 2 balanced, + 20 soiled = 22 closing.
 *
 *   Remark            deliberately blank. It is filled in by hand at the
 *                     gate, which is the whole reason the column exists.
 *
 * MATCHED BY BUSINESS AND ITEM NAME, as the request specifies. The item
 * name is `order_items.service_name`, which is the name the rest of the
 * application prints and the name a person at a gate would recognise.
 *
 * "THE IMMEDIATELY PREVIOUS ORDER" IS RESOLVED PER ITEM, not per order. A
 * hotel's last order may not have carried every item on today's; taking
 * one order and reading all items off it would report an opening balance
 * of zero for anything absent from it, which is a different and false
 * statement. Each item looks back for the last order that actually had it.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * WHEN AN ORDER REACHED THE FACILITY, as an SQL expression for alias `o`.
 *
 * The earlier of:
 *   - the rider dropping the collected pickup at the facility (the PICKUP
 *     job's `completed_at`, written by the facility drop-off), and
 *   - the Sorter checking the order in (`accepted_at`, the moment it
 *     becomes Received at Facility),
 * whichever exists. A backdated / direct-entry order is recorded as already
 * received on the day it was entered for, so its `created_at` is used.
 *
 * NULL when none of these has happened: the linen has not arrived, so it is not
 * on the gate pass yet. Every date filter below uses this, so the Soiled
 * Received day and the Opening Balance look-back can never count the same
 * order twice.
 */
function arrivalSql(o: string): string {
  const pickup = `(SELECT MIN(rj.completed_at) FROM rider_jobs rj
                    WHERE rj.order_id = ${o}.id AND rj.job_type = 'PICKUP'
                      AND rj.status = 'COMPLETED')`;
  // Past the facility already but with no arrival recorded (older orders,
  // from before these timestamps were kept): its order date stands in, so
  // the opening-balance history is not lost.
  const pastFacility = `${o}.status IN ('RECEIVED_AT_FACILITY','SORTING','WASHING','DRYING',
      'IRONING','QUALITY_CHECK','READY_FOR_DELIVERY','PARTIALLY_COMPLETED',
      'DELIVERY_ASSIGNED','OUT_FOR_DELIVERY','DELIVERED','COMPLETED')`;
  return `(CASE WHEN COALESCE(${o}.is_backdated, FALSE) THEN ${o}.created_at
               ELSE COALESCE(
                 LEAST(COALESCE(${pickup}, ${o}.accepted_at),
                       COALESCE(${o}.accepted_at, ${pickup})),
                 CASE WHEN ${pastFacility} THEN ${o}.created_at END
               ) END)`;
}

/** The business-time calendar day an order reached the facility. */
const arrivalDaySql = (o: string) =>
  `DATE(CONVERT_TZ(${arrivalSql(o)}, @@session.time_zone, ?))`;

/** One line of the gate pass. */
export interface GatePassRow {
  /** 1-based, as printed in the Sr. No. column. */
  sr_no: number;
  /** The item, from `order_items.service_name`. */
  description: string;
  opening_balance: number;
  proceed_quantity: number;
  /** Opening - Proceed. */
  balanced_total: number;
  soiled_received: number;
  /** Balanced + Soiled. */
  closing_balance: number;
  /** Always empty: filled in by hand at the gate. */
  remark: string;
}

export interface GatePass {
  /** The document's own number — see `gatePassSerial`. */
  serial_number: string;
  /** The name the gate knows the customer by. */
  establishment_name: string;
  /** The registered name, when it differs. Printed small, under the above. */
  legal_name: string | null;
  business_id: string;
  /** YYYY-MM-DD, the day being reported. */
  date: string;
  /** The same date as the documents print it: 08-10-2026. */
  date_label: string;
  rows: GatePassRow[];
  /** Column totals, so the foot of the table adds up. */
  totals: {
    opening_balance: number;
    proceed_quantity: number;
    balanced_total: number;
    soiled_received: number;
    closing_balance: number;
  };
}

/** Today in business time, as the rest of the reporting code reads it. */
export async function gatePassToday(): Promise<string> {
  const result = await query<any>(
    `SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', ?), '%Y-%m-%d') AS d`,
    [config.BUSINESS_TZ_OFFSET]
  );
  return String(result.rows[0].d);
}

/** The requested date, or today. Validated here so every caller agrees. */
export async function resolveGatePassDate(input: unknown): Promise<string> {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return gatePassToday();
  if (!DATE_ONLY.test(raw)) {
    throw new AppError('Please choose a valid date for the gate pass.', 400);
  }
  return raw;
}

/**
 * The document's number: GP/<business>/<date>/<n>.
 *
 * DERIVED, NOT STORED. A gate pass is a VIEW of orders that already exist —
 * reprinting one for the same business and day must produce the same
 * document, and a stored counter would hand out a new number every time
 * somebody pressed the button twice. The parts are the business and the
 * day, which is exactly what identifies the pass.
 *
 * `n` is how many orders that business placed on the day, which makes two
 * passes for the same day distinguishable if the hotel ordered twice and
 * one of them is reprinted after the second arrived.
 */
function gatePassSerial(businessId: string, date: string, orderCount: number): string {
  return `GP/${businessId}/${date.replace(/-/g, '')}/${orderCount}`;
}

/**
 * Builds the gate pass for one business on one date.
 *
 * READ-ONLY. Three selects and some arithmetic; no order, dispatch record
 * or any other row is written or changed.
 */
export async function buildGatePass(
  businessIdInput: unknown,
  dateInput: unknown
): Promise<GatePass> {
  const businessId = String(businessIdInput ?? '').trim();
  if (!/^\d+$/.test(businessId)) {
    throw new AppError('Please choose a business for the gate pass.', 400);
  }
  const date = await resolveGatePassDate(dateInput);

  /* ---- Who it is for ---- */
  const business = await query<any>(
    `SELECT id, name, legal_name, NULLIF(TRIM(establishment_name), '') AS establishment_name
       FROM businesses WHERE id = ?`,
    [businessId]
  );
  if (business.rows.length === 0) throw new AppError('That business was not found.', 404);
  const row = business.rows[0];

  /*
   * ---- WHAT CAME IN ON THE DAY: Soiled Received ----
   *
   * Summed per item across every order of the business that REACHED THE
   * FACILITY that day (see `arrivalSql`), so a hotel that sent two
   * collections gets one line per item rather than two.
   * Cancelled orders are excluded — nothing was collected for an order that
   * never happened — which is the same rule every other report here uses.
   */
  const todayRows = await query<any>(
    `SELECT oi.service_name AS description,
            SUM(oi.quantity) AS soiled_received
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
        AND o.status <> 'CANCELLED'
        AND ${arrivalDaySql('o')} = ?
      GROUP BY oi.service_name
      ORDER BY oi.service_name ASC`,
    [businessId, config.BUSINESS_TZ_OFFSET, date]
  );

  /*
   * ---- WHAT WAS ALREADY OUT: Opening and Proceed ----
   *
   * THE LAST ORDER BEFORE THIS DATE THAT CARRIED EACH ITEM.
   *
   * Resolved per item with a correlated subquery picking the newest
   * qualifying `order_items.id`, rather than by joining to "the last order"
   * — see the note at the top of this file for why one order is the wrong
   * unit.
   *
   * `quantity` is the line as it stands and `pending_quantity` is what is
   * still held back, so `quantity - pending` is what actually went out:
   * the same expression `sorter.service.deliveryQuantityOf` uses, so the
   * gate pass and the Sorter's own screens cannot disagree about what was
   * dispatched.
   *
   * STRICTLY BEFORE THE REPORT DATE, by facility arrival (`arrivalSql`). An
   * order that reached the facility on the day is today's collection, not
   * the previous balance, and letting it answer both would
   * count the same linen twice.
   */
  /*
   * PROCEED = WHAT WAS ACTUALLY SENT. `dispatched_quantity` (migration 083)
   * is what the Sorter's dispatches recorded for the line, capped at the
   * opening balance so the balanced total never goes negative. Until that
   * migration is applied the column does not exist, and the old figure —
   * quantity less what is still held — is used instead (see the fallback
   * below), so the gate pass keeps working either way.
   */
  const previousSql = (proceedExpr: string) => `SELECT oi.service_name AS description,
            oi.quantity AS opening_balance,
            ${proceedExpr} AS proceed_quantity
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
        AND o.status <> 'CANCELLED'
        AND ${arrivalDaySql('o')} < ?
        AND oi.id = (
          SELECT oi2.id
            FROM order_items oi2
            JOIN orders o2 ON o2.id = oi2.order_id
            JOIN business_users bu2 ON bu2.id = o2.business_user_id
           WHERE bu2.business_id = bu.business_id
             AND oi2.service_name = oi.service_name
             AND o2.status <> 'CANCELLED'
             AND ${arrivalDaySql('o2')} < ?
           ORDER BY ${arrivalSql('o2')} DESC, oi2.id DESC
           LIMIT 1
        )`;
  const previousParams = [
    businessId, config.BUSINESS_TZ_OFFSET, date,
    config.BUSINESS_TZ_OFFSET, date,
  ];
  let previousRows: any;
  try {
    previousRows = await query<any>(
      previousSql(
        `GREATEST(LEAST(COALESCE(oi.dispatched_quantity, 0), oi.quantity), 0)`
      ),
      previousParams
    );
  } catch (error: any) {
    // Migration 083 not applied yet: no per-line dispatch record exists.
    if (error?.code !== 'ER_BAD_FIELD_ERROR' && error?.errno !== 1054) throw error;
    previousRows = await query<any>(
      previousSql(`GREATEST(oi.quantity - COALESCE(oi.pending_quantity, 0), 0)`),
      previousParams
    );
  }

  const previous = new Map<string, { opening: number; proceed: number }>();
  for (const r of previousRows.rows) {
    previous.set(String(r.description), {
      opening: Number(r.opening_balance || 0),
      proceed: Number(r.proceed_quantity || 0),
    });
  }

  /*
   * ---- THE LINES ----
   *
   * EVERY ITEM THAT APPEARS ON EITHER SIDE gets a row. An item received
   * today with no history opens at zero; an item with a balance still out
   * and nothing received today is still on the hotel's floor and must be
   * on the sheet, or the gate pass understates what they are holding.
   */
  const names = new Set<string>([
    ...todayRows.rows.map((r: any) => String(r.description)),
    ...previous.keys(),
  ]);

  const soiled = new Map<string, number>(
    todayRows.rows.map((r: any) => [String(r.description), Number(r.soiled_received || 0)])
  );

  const rows: GatePassRow[] = [...names]
    .sort((a, b) => a.localeCompare(b))
    .map((description, index) => {
      const history = previous.get(description);
      const openingBalance = history?.opening ?? 0;
      const proceedQuantity = history?.proceed ?? 0;
      // Floored at zero: a negative balance would describe a hotel holding
      // less than nothing, which is a data problem and not a figure to print.
      const balancedTotal = Math.max(0, openingBalance - proceedQuantity);
      const soiledReceived = soiled.get(description) ?? 0;

      return {
        sr_no: index + 1,
        description,
        opening_balance: openingBalance,
        proceed_quantity: proceedQuantity,
        balanced_total: balancedTotal,
        soiled_received: soiledReceived,
        closing_balance: balancedTotal + soiledReceived,
        remark: '',
      };
    });

  const totals = rows.reduce(
    (sum, r) => ({
      opening_balance: sum.opening_balance + r.opening_balance,
      proceed_quantity: sum.proceed_quantity + r.proceed_quantity,
      balanced_total: sum.balanced_total + r.balanced_total,
      soiled_received: sum.soiled_received + r.soiled_received,
      closing_balance: sum.closing_balance + r.closing_balance,
    }),
    {
      opening_balance: 0, proceed_quantity: 0, balanced_total: 0,
      soiled_received: 0, closing_balance: 0,
    }
  );

  /* How many of the business's orders reached the facility that day — part of the serial. */
  const orderCount = await query<any>(
    `SELECT COUNT(*) AS n
       FROM orders o JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ? AND o.status <> 'CANCELLED'
        AND ${arrivalDaySql('o')} = ?`,
    [businessId, config.BUSINESS_TZ_OFFSET, date]
  );

  const establishment = row.establishment_name || row.name || 'Customer';
  const [y, m, d] = date.split('-');

  return {
    serial_number: gatePassSerial(businessId, date, Number(orderCount.rows[0].n || 0)),
    establishment_name: String(establishment),
    // Only when it says something the line above does not.
    legal_name: row.legal_name && row.legal_name !== establishment ? String(row.legal_name) : null,
    business_id: businessId,
    date,
    date_label: `${d}-${m}-${y}`,
    rows,
    totals,
  };
}

/** `GatePass_CHIRA-MEDOWS_08-10-2026`, safe on every filesystem. */
export function gatePassFileName(pass: GatePass, extension: 'pdf' | 'xlsx'): string {
  const safe = pass.establishment_name
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toUpperCase() || 'BUSINESS';
  return `GatePass_${safe}_${pass.date_label}.${extension}`;
}
