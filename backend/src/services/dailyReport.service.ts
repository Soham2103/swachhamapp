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
 * THE FIGURES ARE THE INVOICE'S
 * ============================================================
 *
 * A business order's Basic, Discount, Taxable, CGST, SGST, Round Off and
 * Total are its share of the invoice it was billed on — the invoice's own
 * stored figures, split across that invoice's orders by billed amount and
 * settled to the paisa, so they add up to the invoice exactly and its
 * discount is counted once. See `billedValues` at the foot of this file.
 * An order not invoiced yet is priced with the invoice formula and no
 * discount; a direct customer order (never invoiced) as described below.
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
  /**
   * The order's charge before any discount: billed quantity x rate, as the
   * invoice lines compute it (for a direct customer order, its charge less
   * any coupon).
   */
  basic_amount: number;
  /** The invoice discount on this order. 0 when not invoiced or no discount. */
  discount: number;
  /** Basic less discount — what GST is charged on, as on the invoice. */
  taxable_amount: number;
  cgst: number;
  sgst: number;
  /**
   * The order's share of the invoice's rounding to whole rupees, so the
   * Totals of one invoice's orders add up to the invoice Total. 0 when the
   * order is not on an invoice.
   */
  round_off: number;
  /**
   * What is billed for the order: taxable + CGST + SGST (+ IGST, which is
   * zero on every intra-state order) + round off.
   */
  total: number;
  /** Non-zero only for an inter-state order. Not a printed column. */
  igst: number;
  /** The invoice the figures came from, or null when not invoiced yet. */
  invoice_number: string | null;
  /** Not printed. Carried so a figure can be traced back to its order. */
  order_number: string;
  /** Not printed. The business the order belongs to; null for a direct customer. */
  business_id?: string | null;
  /** Not printed. 'hotel' or 'guest' laundry. */
  laundry_type?: string | null;
}

export interface DailyReportTotals {
  order_count: number;
  basic_amount: number;
  discount: number;
  taxable_amount: number;
  cgst: number;
  sgst: number;
  igst: number;
  round_off: number;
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
    `SELECT o.id,
            o.order_number,
            o.subtotal,
            o.coupon_discount,
            o.laundry_type,
            bu.business_id,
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

  /*
   * REGISTERED, on the same two conditions `buildGstReport` uses. A
   * business marked B2B with no GSTIN on file is not a registered customer
   * and is reported as B2C, which is also how it would be invoiced.
   */
  const selected = rows.filter((row: any) => {
    const registered =
      String(row.registration_type || '').toUpperCase() === 'B2B' &&
      !!String(row.gst_number || '').trim();
    return segment === 'B2B' ? registered : !registered;
  });

  /*
   * ====== THE BILLED FIGURES, FROM THE INVOICE ======
   *
   * A business order is billed by its invoice, so its figures here are the
   * invoice's own: `billedValues` finds the invoice each order is on and
   * hands the order its share of that invoice's stored Sub Total, discount,
   * taxable value, CGST, SGST, rounding and Total. The shares are split by
   * the order's billed amount and settled to the paisa, so the orders of one
   * invoice add up EXACTLY to that invoice — the discount is taken once, by
   * the invoice, and never applied again here.
   *
   * A business order not on any invoice yet is priced with the invoice's own
   * formula (billed quantity x rate, GST on the taxable value, CGST/SGST
   * halved with the remainder to SGST) and no discount, because no discount
   * has been given on it.
   */
  const billed = await billedValues(
    selected.filter((row: any) => row.business_id),
    gstRate,
    supplierState
  );

  const out: DailyReportRow[] = [];

  for (const row of selected) {
    const fromInvoice = row.business_id ? billed.get(String(row.id)) : undefined;
    if (fromInvoice) {
      out.push({
        date: String(row.order_date),
        establishment_name: String(row.establishment_name),
        ...fromInvoice,
        order_number: String(row.order_number),
        business_id: String(row.business_id),
        laundry_type: row.laundry_type || null,
      });
      continue;
    }

    /*
     * A DIRECT CUSTOMER ORDER — never invoiced — keeps the figures this
     * report has always given it: what was charged for the laundry, less
     * any coupon, with GST computed exactly as the invoice computes it.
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
      discount: 0,
      taxable_amount: basic,
      cgst,
      sgst,
      round_off: 0,
      /*
       * ADDED FROM THE PARTS, not recomputed as basic x (1 + rate). Each
       * half is already rounded to the paisa, so adding what is PRINTED is
       * the only way the Total column agrees with the three columns to its
       * left on every single row.
       */
      total: money(basic + cgst + sgst + igst),
      igst,
      invoice_number: null,
      order_number: String(row.order_number),
      business_id: row.business_id ? String(row.business_id) : null,
      laundry_type: row.laundry_type || null,
    });
  }

  const totals = out.reduce<DailyReportTotals>(
    (sum, r) => ({
      order_count: sum.order_count + 1,
      basic_amount: money(sum.basic_amount + r.basic_amount),
      discount: money(sum.discount + r.discount),
      taxable_amount: money(sum.taxable_amount + r.taxable_amount),
      cgst: money(sum.cgst + r.cgst),
      sgst: money(sum.sgst + r.sgst),
      igst: money(sum.igst + r.igst),
      round_off: money(sum.round_off + r.round_off),
      total: money(sum.total + r.total),
    }),
    {
      order_count: 0, basic_amount: 0, discount: 0, taxable_amount: 0,
      cgst: 0, sgst: 0, igst: 0, round_off: 0, total: 0,
    }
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

/* ===================================================================
 * THE INVOICE'S FIGURES, PER ORDER
 * =================================================================== */

type BilledFigures = Omit<
  DailyReportRow,
  'date' | 'establishment_name' | 'order_number' | 'business_id' | 'laundry_type'
>;

/** Paise, as an integer, so shares can be settled exactly. */
const toPaise = (value: number) => Math.round((Number(value) || 0) * 100);

/**
 * Splits `amount` across `weights` so the parts add up to `amount` exactly,
 * to the paisa (largest remainder). Equal parts when every weight is zero.
 */
function share(amount: number, weights: number[]): number[] {
  const total = toPaise(amount);
  const sumW = weights.reduce((s, w) => s + Math.max(0, w), 0);
  const ws = sumW > 0 ? weights.map((w) => Math.max(0, w)) : weights.map(() => 1);
  const wTotal = sumW > 0 ? sumW : ws.length;
  const raw = ws.map((w) => (total * w) / wTotal);
  const parts = raw.map((r) => Math.trunc(r));
  let left = total - parts.reduce((s, p) => s + p, 0);
  const order = raw
    .map((r, i) => ({ i, rem: Math.abs(r - Math.trunc(r)) }))
    .sort((a, b) => b.rem - a.rem || a.i - b.i);
  const step = left >= 0 ? 1 : -1;
  for (let k = 0; left !== 0 && order.length > 0; k = (k + 1) % order.length) {
    parts[order[k].i] += step;
    left -= step;
  }
  return parts.map((p) => p / 100);
}

/** Whole rupees, as the invoice prints its Total (`pdfTheme.wholeRupees`). */
const wholeRupees = (value: number) => Math.sign(value) * Math.round(Math.abs(value));

/**
 * The billed amount of each order: SUM over its lines of
 * (quantity + defective) x rate, each line rounded to the paisa — the same
 * figure `buildInvoice` puts in its Amount column.
 */
async function orderBilledAmounts(orderIds: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  for (let i = 0; i < orderIds.length; i += 500) {
    const chunk = orderIds.slice(i, i + 500);
    if (chunk.length === 0) continue;
    const { rows } = await query<any>(
      `SELECT oi.order_id,
              (oi.quantity + COALESCE(oi.defective_quantity, 0)) AS qty,
              COALESCE(oi.unit_price, 0) AS rate
         FROM order_items oi
        WHERE oi.order_id IN (${chunk.map(() => '?').join(',')})`,
      chunk
    );
    for (const r of rows) {
      const id = String(r.order_id);
      const line = money(Number(r.qty || 0) * money(Number(r.rate || 0)));
      result.set(id, money((result.get(id) || 0) + line));
    }
  }
  return result;
}

/**
 * The invoice figures for each business order that is on an invoice.
 *
 * WHICH INVOICE: the narrowest non-cancelled invoice of the order's business
 * whose period covers the order's day and whose laundry type matches (or is
 * "all"). A shorter daily or custom invoice inside a cycle period is the one
 * that billed that day — the cycle invoice leaves those days out — so the
 * narrowest is the right one.
 *
 * SHARES ACROSS THE WHOLE INVOICE, not only the orders on this report, so an
 * order's figures do not change with the date range chosen; a report that
 * covers an invoice's whole period adds up to that invoice to the paisa.
 */
async function billedValues(
  businessRows: any[],
  gstRate: number,
  supplierState: string
): Promise<Map<string, BilledFigures>> {
  const figures = new Map<string, BilledFigures>();
  if (businessRows.length === 0) return figures;

  const businessIds = [...new Set(businessRows.map((r) => String(r.business_id)))];
  const minDate = businessRows.reduce((m, r) => (r.order_date < m ? r.order_date : m), businessRows[0].order_date);
  const maxDate = businessRows.reduce((m, r) => (r.order_date > m ? r.order_date : m), businessRows[0].order_date);

  const invoicesResult = await query<any>(
    `SELECT id, invoice_number, business_id, laundry_type,
            DATE_FORMAT(period_from, '%Y-%m-%d') AS period_from,
            DATE_FORMAT(period_to, '%Y-%m-%d') AS period_to,
            discount_percent, subtotal_amount, taxable_amount, tax_amount, total_amount
       FROM business_invoices
      WHERE business_id IN (${businessIds.map(() => '?').join(',')})
        AND status <> 'CANCELLED'
        AND period_from <= ? AND period_to >= ?`,
    [...businessIds, maxDate, minDate]
  );
  const invoices = invoicesResult.rows;

  const states = new Map<string, string | null>();
  for (const r of businessRows) states.set(String(r.business_id), r.state || null);

  /** The narrowest matching invoice for one order, or undefined. */
  const invoiceFor = (businessId: string, day: string, laundryType: string | null) => {
    let best: any;
    let bestSpan = Infinity;
    for (const inv of invoices) {
      if (String(inv.business_id) !== businessId) continue;
      if (inv.period_from > day || inv.period_to < day) continue;
      if (inv.laundry_type && inv.laundry_type !== laundryType) continue;
      const span = Date.parse(inv.period_to) - Date.parse(inv.period_from);
      if (span < bestSpan) {
        best = inv;
        bestSpan = span;
      }
    }
    return best;
  };

  const tz = config.BUSINESS_TZ_OFFSET;

  // Uninvoiced orders: the invoice formula, no discount.
  const uninvoiced = businessRows.filter(
    (r) => !invoiceFor(String(r.business_id), String(r.order_date), r.laundry_type || null)
  );
  const uninvoicedAmounts = await orderBilledAmounts(uninvoiced.map((r) => String(r.id)));
  for (const r of uninvoiced) {
    const basic = uninvoicedAmounts.get(String(r.id)) || 0;
    const tax = money((basic * gstRate) / 100);
    const half = money(tax / 2);
    const intra = !r.state || stateKey(r.state) === stateKey(supplierState);
    const cgst = intra ? half : 0;
    const sgst = intra ? money(tax - half) : 0;
    const igst = intra ? 0 : tax;
    figures.set(String(r.id), {
      basic_amount: basic,
      discount: 0,
      taxable_amount: basic,
      cgst,
      sgst,
      igst,
      round_off: 0,
      total: money(basic + cgst + sgst + igst),
      invoice_number: null,
    });
  }

  // Invoiced orders: one pass per invoice that any order on the report is on.
  const neededInvoices = new Map<string, any>();
  for (const r of businessRows) {
    const inv = invoiceFor(String(r.business_id), String(r.order_date), r.laundry_type || null);
    if (inv) neededInvoices.set(String(inv.id), inv);
  }

  for (const inv of neededInvoices.values()) {
    // Every order of this business in the invoice's period (and laundry
    // type) whose narrowest invoice is THIS one — the invoice's orders.
    const { rows: candidates } = await query<any>(
      `SELECT o.id, o.laundry_type,
              DATE_FORMAT(CONVERT_TZ(o.created_at, @@session.time_zone, ?), '%Y-%m-%d') AS order_date
         FROM orders o
         JOIN business_users bu ON bu.id = o.business_user_id
        WHERE bu.business_id = ?
          AND o.status <> 'CANCELLED'
          AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) BETWEEN ? AND ?
          ${inv.laundry_type ? 'AND o.laundry_type = ?' : ''}
        ORDER BY o.created_at ASC, o.id ASC`,
      inv.laundry_type
        ? [tz, inv.business_id, tz, inv.period_from, inv.period_to, inv.laundry_type]
        : [tz, inv.business_id, tz, inv.period_from, inv.period_to]
    );
    const members = candidates.filter((c: any) => {
      const owner = invoiceFor(String(inv.business_id), String(c.order_date), c.laundry_type || null);
      return owner && String(owner.id) === String(inv.id);
    });
    if (members.length === 0) continue;

    const amounts = await orderBilledAmounts(members.map((m: any) => String(m.id)));
    const weights = members.map((m: any) => amounts.get(String(m.id)) || 0);

    // The invoice as stored when it was issued — its own figures.
    const taxable = money(inv.taxable_amount);
    const pct = Number(inv.discount_percent || 0);
    // Invoices issued before the Sub Total was stored (migration 065) carry
    // 0 there; it is recovered from the taxable value and the discount rate.
    const storedSubtotal = money(inv.subtotal_amount);
    const subtotal =
      storedSubtotal > 0
        ? storedSubtotal
        : pct > 0 && pct < 100
          ? money(taxable / (1 - pct / 100))
          : taxable;
    const discountAmount = money(subtotal - taxable);
    const totalTax = money(inv.tax_amount);
    const grandTotal = money(inv.total_amount);
    const roundOff = money(wholeRupees(grandTotal) - grandTotal);
    const state = states.get(String(inv.business_id)) ?? null;
    const intra = !state || stateKey(state) === stateKey(supplierState);
    const halfTax = money(totalTax / 2);
    const cgstAll = intra ? halfTax : 0;
    const sgstAll = intra ? money(totalTax - halfTax) : 0;
    const igstAll = intra ? 0 : totalTax;

    const basicShares = share(subtotal, weights);
    const discountShares = share(discountAmount, weights);
    const cgstShares = share(cgstAll, weights);
    const sgstShares = share(sgstAll, weights);
    const igstShares = share(igstAll, weights);
    const roundShares = share(roundOff, weights);

    members.forEach((m: any, i: number) => {
      const taxableShare = money(basicShares[i] - discountShares[i]);
      figures.set(String(m.id), {
        basic_amount: basicShares[i],
        discount: discountShares[i],
        taxable_amount: taxableShare,
        cgst: cgstShares[i],
        sgst: sgstShares[i],
        igst: igstShares[i],
        round_off: roundShares[i],
        total: money(taxableShare + cgstShares[i] + sgstShares[i] + igstShares[i] + roundShares[i]),
        invoice_number: String(inv.invoice_number),
      });
    });
  }

  return figures;
}
