import { query } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { stateKey } from './gstReport.service';

/**
 * ===================================================================
 * DAILY REPORT — one day's orders, B2B or B2C
 * ===================================================================
 *
 * A DAY OF ORDERS, NOT A PERIOD OF INVOICES. This is the one thing that
 * separates it from the GST Report sitting beside it in the same section, and
 * the difference matters: the GST Report lists the documents that were ISSUED
 * for a quarter, while this lists the work that was TAKEN IN on a date. An
 * order placed today appears here today and will not appear in a GST return
 * until its billing period is invoiced, so the two will not agree on any
 * given day and are not meant to.
 *
 * ============================================================
 * WHICH DAY AN ORDER BELONGS TO
 * ============================================================
 *
 * `created_at` read in the business timezone — the same instant the order
 * NUMBER's DDMMYYYY comes from, so an order numbered SWH#04102026… falls on
 * 2026-10-04 in this report and nowhere else.
 *
 * `CONVERT_TZ(created_at, @@session.time_zone, tz)`, never
 * `CONVERT_TZ(created_at, '+00:00', tz)`. `created_at` is a TIMESTAMP, which
 * mysql2 has already rendered in the SESSION's timezone by the time it is
 * read; naming '+00:00' as the source shifts it a second time and moves every
 * evening order into the next day. That exact fault was found and fixed in
 * the invoice windows, and this is the same rule stated the same way.
 *
 * ============================================================
 * WHAT B2B AND B2C MEAN HERE
 * ============================================================
 *
 * B2B is a REGISTERED customer: a business whose registration type says B2B
 * and which actually has a GSTIN. That is character-for-character the test
 * `buildGstReport` applies, so an establishment cannot be B2B on one report
 * and B2C on the other.
 *
 * B2C IS EVERYONE ELSE, AND THAT INCLUDES DIRECT CUSTOMER ORDERS. The GST
 * Report's B2C covers only businesses, because only a business is ever
 * invoiced. A DAILY report is a report of the day's takings, so an order
 * placed by an individual (`orders.user_id`, the SWC# numbers) has to be in
 * it or the day is understated by exactly those orders. They have no
 * establishment, so the name column falls back to the customer's own name —
 * the same fallback `dispatch.service` already applies when it tells a rider
 * who a job is for.
 *
 * ============================================================
 * THE TAX IS COMPUTED, BECAUSE AN ORDER DOES NOT CARRY IT
 * ============================================================
 *
 * `orders.tax` is zero on every row in the system: tax is applied when the
 * invoice is raised, not when the order is taken. So CGST and SGST here are
 * what WOULD be charged on this order, derived exactly as
 * `gstInvoice.service` derives them — the configured rate on the basic
 * amount, halved, with the remainder going to SGST so an odd paisa still adds
 * up to the whole tax.
 *
 * Intra-state means CGST + SGST; inter-state means IGST, and a customer with
 * no state recorded is treated as intra-state. The requested layout has no
 * IGST column (Swachham supplies within Maharashtra), but the figure is
 * carried and totalled anyway: a report that silently drops tax is worse than
 * one with a column nobody draws. If it is ever non-zero the totals will say
 * so rather than quietly losing it.
 */

export type DailySegment = 'B2B' | 'B2C';

export interface DailyReportRow {
  /** YYYY-MM-DD — the business day, which is the day asked for. */
  date: string;
  /**
   * The trading name, falling back to the legal name, then the account name,
   * and finally to the individual customer's own name for a direct order.
   */
  establishment_name: string;
  /** The order's charge before tax. */
  basic_amount: number;
  cgst: number;
  sgst: number;
  /**
   * What the order comes to with tax: basic + CGST + SGST (+ IGST, which is
   * zero on every intra-state order and is added so an inter-state one does
   * not read as cheaper than it is).
   */
  total: number;
  /** Non-zero only for an inter-state order. Not a printed column. */
  igst: number;
  /** Not printed. Carried so a figure can be traced back to its order. */
  order_number: string;
}

export interface DailyReportTotals {
  order_count: number;
  basic_amount: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** The Total column added up. */
  total: number;
}

/**
 * How many orders one establishment placed over the period.
 *
 * Tallied from the SAME rows the table is drawn from, never from a second
 * query. A second query would be a second place to write the date range and
 * the B2B/B2C filter, and the day somebody changes one and not the other,
 * the tally and the table above it stop agreeing while both look right.
 */
export interface DailyReportEstablishment {
  establishment_name: string;
  order_count: number;
  /** What those orders came to, so the tally reconciles with the table. */
  total: number;
}

export interface DailyReport {
  segment: DailySegment;
  /** YYYY-MM-DD or 'YYYY-MM-DD to YYYY-MM-DD'. */
  date: string;
  from: string;
  to: string;
  rows: DailyReportRow[];
  totals: DailyReportTotals;
  /** One entry per establishment on this report, most orders first. */
  establishments: DailyReportEstablishment[];
  /** Percent, from configuration — named on the document so it is auditable. */
  gst_rate: number;
  supplier_state: string;
}

const money = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** The date asked for, or a refusal naming what was wrong with it. */
export function resolveReportDate(input: unknown): string {
  const date = typeof input === 'string' ? input.trim() : '';
  if (!date) throw new AppError('Please choose a date for the report.', 400);
  if (!DATE_ONLY.test(date)) {
    throw new AppError('The report date must be in YYYY-MM-DD form.', 400);
  }
  return date;
}

/** Resolves the date range (from and to), supporting fallback to a single date. */
export function resolveReportDateRange(
  fromInput: unknown,
  toInput: unknown,
  fallbackDateInput?: unknown
): { from: string; to: string } {
  let from = typeof fromInput === 'string' && fromInput.trim() ? fromInput.trim() : '';
  let to = typeof toInput === 'string' && toInput.trim() ? toInput.trim() : '';
  const fallback =
    typeof fallbackDateInput === 'string' && fallbackDateInput.trim()
      ? fallbackDateInput.trim()
      : '';

  if (!from && fallback) from = fallback;
  if (!to && fallback) to = fallback;
  if (!from && to) from = to;
  if (!to && from) to = from;

  if (!from || !to) {
    throw new AppError('Please choose a start and end date for the report.', 400);
  }
  if (!DATE_ONLY.test(from) || !DATE_ONLY.test(to)) {
    throw new AppError('The report dates must be in YYYY-MM-DD form.', 400);
  }
  if (to < from) {
    throw new AppError('The end date cannot be earlier than the start date.', 400);
  }

  return { from, to };
}

/** The segment asked for, or a refusal. */
export function resolveSegment(input: unknown): DailySegment {
  const segment = String(input ?? '').trim().toUpperCase();
  if (segment === 'B2B' || segment === 'B2C') return segment;
  throw new AppError('Choose either the B2B or the B2C report.', 400);
}

/** `DailyReport_B2B_04-10-2026.pdf` — formatted date, as a person writes it. */
export function dailyReportFileName(report: DailyReport, extension: 'pdf'): string {
  const from = report.from || report.date;
  const to = report.to || report.date;
  if (from === to || !to) {
    const [year, month, day] = from.split('-');
    return `DailyReport_${report.segment}_${day}-${month}-${year}.${extension}`;
  }
  const [y1, m1, d1] = from.split('-');
  const [y2, m2, d2] = to.split('-');
  return `DailyReport_${report.segment}_${d1}-${m1}-${y1}_to_${d2}-${m2}-${y2}.${extension}`;
}

/**
 * Orders for one segment within the date range.
 *
 * CANCELLED ORDERS ARE LEFT OUT. A cancelled order is not takings, and
 * including it would put tax in the totals on work that was never done.
 * Everything else is counted whatever stage it has reached: the report is
 * about what was taken in across the date range, not about what has since been delivered.
 */
export async function buildDailyReport(
  segment: DailySegment,
  dateOrFrom: string,
  toDate?: string
): Promise<DailyReport> {
  const from = dateOrFrom;
  const to = toDate || dateOrFrom;
  const tz = config.BUSINESS_TZ_OFFSET;
  const gstRate = Number(config.GST_RATE_PERCENT) || 0;
  const supplierState = config.COMPANY_STATE;

  const { rows } = await query<any>(
    `SELECT o.order_number,
            o.subtotal,
            o.coupon_discount,
            DATE_FORMAT(CONVERT_TZ(o.created_at, @@session.time_zone, ?), '%Y-%m-%d') AS order_date,
            b.registration_type,
            b.gst_number,
            b.state,
            COALESCE(
              NULLIF(TRIM(b.establishment_name), ''),
              NULLIF(TRIM(b.legal_name), ''),
              NULLIF(TRIM(b.name), ''),
              -- A direct customer order has no business at all; the person's
              -- own name is who the order is for.
              NULLIF(TRIM(u.name), ''),
              'Unnamed customer'
            ) AS establishment_name
       FROM orders o
       LEFT JOIN business_users bu ON bu.id = o.business_user_id
       LEFT JOIN businesses b      ON b.id = bu.business_id
       LEFT JOIN users u           ON u.id = o.user_id
      WHERE o.status <> 'CANCELLED'
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) BETWEEN ? AND ?
      ORDER BY o.created_at ASC, o.id ASC`,
    [tz, tz, from, to]
  );

  const out: DailyReportRow[] = [];

  for (const row of rows) {
    /*
     * REGISTERED, on the same two conditions `buildGstReport` uses. A
     * business marked B2B with no GSTIN on file is not a registered customer
     * and is reported as B2C, which is also how it would be invoiced.
     */
    const registered =
      String(row.registration_type || '').toUpperCase() === 'B2B' &&
      !!String(row.gst_number || '').trim();
    if (segment === 'B2B' && !registered) continue;
    if (segment === 'B2C' && registered) continue;

    /*
     * The basic amount: what was charged for the laundry, less any coupon.
     * Taken from `subtotal` rather than `total` so a future tax-bearing order
     * does not report its tax inside its own basic amount — they are equal on
     * every row today, which is why this cannot change a figure now.
     */
    const basic = money(Number(row.subtotal || 0) - Number(row.coupon_discount || 0));
    const tax = money((basic * gstRate) / 100);
    const half = money(tax / 2);
    const intraState = !row.state || stateKey(row.state) === stateKey(supplierState);

    const cgst = intraState ? half : 0;
    // The remainder, not a second halving — see the header note.
    const sgst = intraState ? money(tax - half) : 0;
    const igst = intraState ? 0 : tax;

    out.push({
      date: String(row.order_date),
      establishment_name: String(row.establishment_name),
      basic_amount: basic,
      cgst,
      sgst,
      /*
       * ADDED FROM THE PARTS, not recomputed as basic x (1 + rate). Each
       * half is already rounded to the paisa, so adding what is PRINTED is
       * the only way the Total column agrees with the three columns to its
       * left on every single row.
       */
      total: money(basic + cgst + sgst + igst),
      igst,
      order_number: String(row.order_number),
    });
  }

  const totals = out.reduce<DailyReportTotals>(
    (sum, r) => ({
      order_count: sum.order_count + 1,
      basic_amount: money(sum.basic_amount + r.basic_amount),
      cgst: money(sum.cgst + r.cgst),
      sgst: money(sum.sgst + r.sgst),
      igst: money(sum.igst + r.igst),
      total: money(sum.total + r.total),
    }),
    { order_count: 0, basic_amount: 0, cgst: 0, sgst: 0, igst: 0, total: 0 }
  );

  /*
   * THE ESTABLISHMENT TALLY.
   *
   * Built from `out` — the rows that already survived the date range and
   * the segment filter — so it answers to exactly the same filters as the
   * table by construction rather than by being given them again.
   *
   * Most orders first, then alphabetically: the busiest establishment leads,
   * and two on the same count have a stable order instead of whichever the
   * map happened to hold first.
   */
  const byEstablishment = new Map<string, DailyReportEstablishment>();
  for (const row of out) {
    const held = byEstablishment.get(row.establishment_name);
    if (held) {
      held.order_count += 1;
      held.total = money(held.total + row.total);
    } else {
      byEstablishment.set(row.establishment_name, {
        establishment_name: row.establishment_name,
        order_count: 1,
        total: row.total,
      });
    }
  }
  const establishments = [...byEstablishment.values()].sort(
    (a, b) =>
      b.order_count - a.order_count
      || a.establishment_name.localeCompare(b.establishment_name)
  );

  const dateLabel = from === to ? from : `${from} to ${to}`;

  return {
    segment,
    date: dateLabel,
    from,
    to,
    rows: out,
    totals,
    establishments,
    gst_rate: gstRate,
    supplier_state: supplierState,
  };
}
