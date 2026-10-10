import { query } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import {
  InvoiceLaundryType,
  LAUNDRY_TYPE_LABELS,
  invoiceNumberFor,
  issuedInvoiceNumberFor,
  displayInvoiceNumber,
  findInvoiceForPeriod,
} from './gstInvoice.service';
/*
 * `stateKey` from the GST REPORT, which is where the exported one lives.
 * `gstInvoice` keeps a private copy of the same comparison; the two are
 * character-for-character identical and that file says so. Importing the
 * exported one rather than adding a third copy is what keeps all the
 * readers of a customer's state agreeing about the CGST/SGST split.
 */
import { stateKey } from './gstReport.service';
// The Invoice PDF's own whole-rupee rule, so the Rounding line is the same.
import { wholeRupees } from './pdfTheme';

/**
 * THE DAY-WISE ITEM QUANTITY REPORT.
 *
 * The second document the Business Account produces, alongside the invoice:
 * a grid of ITEM NAME down the side, the DATES across the top, and the
 * quantity of that item collected on that date in each cell — with a Total
 * row closing every date column.
 *
 *              | 01-08 | 02-08 | 03-08 | Total
 *   Face Towel |     5 |       |     2 |     7
 *   Bath Towel |    10 |     3 |       |    13
 *   Total      |    15 |     3 |     2 |    20
 *
 * It answers a different question from the invoice. The invoice says what is
 * owed and groups every line by rate, so one item at two prices is two rows
 * and the dates are gone. This says how much of each item moved on each day,
 * which is what a hotel's housekeeping reconciles against its own counts.
 *
 * IT IS BUILT FROM THE SAME INPUTS AS THE INVOICE, deliberately: the same
 * business, the same two dates, the same laundry type, the same exclusion of
 * cancelled orders, and the same `CONVERT_TZ` into the business timezone that
 * decides which day an order near midnight belongs to. Two documents covering
 * "the same period" have to mean the same thing by it.
 *
 * QUANTITY IS THE BILLABLE QUANTITY — `order_items.quantity` WITH THE
 * DEFECTIVE PIECES ADDED BACK, which is exactly what the invoice now charges
 * for. A damaged piece was still collected, sorted and handled, so it is
 * billed; the Sorter's finding is reported at the foot of the sheet rather
 * than deducted from it.
 *
 * This sheet goes out WITH the invoice, so it has to bill the same pieces the
 * invoice does — the expression above is the one `gstInvoice.service` uses,
 * for that reason.
 */

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** One row of the grid: an item, its quantity per date, and what it came to. */
export interface ItemQuantityRow {
  item_name: string;
  /** Quantity per date key (`YYYY-MM-DD`). Dates with none are absent. */
  by_date: Record<string, number>;
  /** The row's total across every date in the report. */
  total: number;
  /** Pieces collected before any defective adjustment. Equals `total`. */
  ordered_total: number;
  /** Pieces the Sorter found defective. Billed all the same; 0 on most rows. */
  defective_total: number;

  /**
   * The price per piece this item was charged at, ex-tax.
   *
   * DERIVED AS `amount / total`, not read from one row, and that is exact
   * rather than approximate: when an item carried a single price all period,
   * `SUM(qty x price)` is `price x SUM(qty)`, so dividing back gives that
   * price to the paisa. Only an item whose price CHANGED mid-period gets an
   * effective rate here — and for that item there is no single "the rate" to
   * print anyway.
   *
   * The snapshot price the order was placed at, never the live price list, so
   * this sheet cannot drift from the invoice beside it.
   */
  rate: number;
  /** Quantity x rate, ex-tax — the money this item accounts for. */
  amount: number;
}

export interface ItemQuantityReport {
  /** The invoice this report accompanies — same business, period and type. */
  invoice_number: string;
  invoice_number_display: string;
  report_date: string;

  business: {
    id: string;
    name: string;
    legal_name: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    pincode: string | null;
    gstin: string | null;
  };

  supplier: {
    legal_name: string;
    address: string;
    gstin: string | null;
    email: string | null;
    phone: string | null;
  };

  period: { from: string; to: string };

  laundry_type: InvoiceLaundryType | null;
  laundry_type_label: string | null;

  /**
   * The date columns, ascending — ONLY the dates that actually carry orders.
   *
   * A fortnight with orders on four days is four columns, not fourteen. Empty
   * columns would push the ones that matter off the page for no information.
   */
  dates: string[];
  /** Map of date (YYYY-MM-DD) -> list of order_numbers on that date. */
  orders_by_date?: Record<string, string[]>;
  rows: ItemQuantityRow[];

  /** Column totals, keyed by the same date keys. */
  totals_by_date: Record<string, number>;
  /**
   * What each day came to, ex-tax, keyed by the same date keys.
   *
   * The money behind the piece counts above it. Summed from the per-item,
   * per-day figures the query returns rather than from pieces x rate: an
   * item whose price changed mid-period has two rates in one column, and
   * multiplying the column by one of them would be wrong on every day it
   * was not in force.
   *
   * These add up to `amount_total`.
   */
  amounts_by_date: Record<string, number>;
  /**
   * TOTAL ITEM CATEGORIES: how many distinct items on the sheet had a
   * quantity above zero, per day and across the period. An item with a zero
   * or empty quantity is not counted. Taken from the same rows as the grid,
   * so it covers exactly the period, laundry type and orders shown.
   */
  item_categories_by_date: Record<string, number>;
  item_categories_total: number;
  /** The bottom-right cell: every piece in the period. */
  grand_total: number;
  /** Every row's amount added up, ex-tax. */
  amount_total: number;
  /** How many orders the grid was built from. */
  order_count: number;

  /**
   * THE TAX, AND THE FINAL AMOUNT — THE INVOICE'S, NOT A SECOND OPINION.
   *
   * This document accompanies an invoice for the same business, period and
   * laundry type, and the two used to disagree about what the customer
   * owes: the summary printed `amount_total`, which is EX-TAX, while the
   * invoice printed a grand total WITH GST. Two documents in one envelope
   * quoting different figures is the kind of thing a customer notices and
   * nobody can explain.
   *
   * WHERE THESE COME FROM, in order of preference:
   *
   *   1. THE ISSUED INVOICE'S OWN STORED AMOUNTS, when one exists for this
   *      period. Not recomputed — read. Whatever that invoice was raised
   *      with, including any deduction applied at the time, is what the
   *      customer was billed, and this document must agree with THAT rather
   *      than with a fresh calculation that might land a rupee away.
   *
   *   2. Otherwise the same arithmetic the invoice would use: the
   *      configured rate on the ex-tax total, halved, with the remainder to
   *      SGST so an odd paisa still adds up.
   *
   * The CGST/SGST SPLIT is derived the way `gstReport.service` derives it
   * from a stored row — the invoices table keeps one `tax_amount`, not the
   * two halves — using the same `stateKey` comparison, so all three readers
   * of that column split it identically.
   */
  tax: {
    gst_rate: number;
    /** What GST is charged on. Equals `amount_total` when no deduction. */
    taxable_value: number;
    cgst: number;
    sgst: number;
    /** Non-zero only for an inter-state supply. */
    igst: number;
    total_tax: number;
    /** Taxable + tax. THE figure, and the invoice's own. */
    grand_total: number;
    intra_state: boolean;
    /** True when these came from an issued invoice rather than arithmetic. */
    from_issued_invoice: boolean;
    /**
     * THE STARTING AMOUNT: the Order Summary's own Total Amount
     * (`amount_total`, quantity x rate, ex-tax) — not the invoice's taxable
     * amount.
     */
    total_amount: number;
    /** The billing-cycle invoice's discount %, when one was applied; else 0. */
    discount_percent: number;
    /** That discount on `total_amount`; 0 when none applies. */
    discount_amount: number;
    /**
     * What rounding the total to whole rupees takes off (or adds, negative),
     * exactly as the Invoice PDF prints it: grand_total − wholeRupees(grand_total).
     */
    rounding: number;
    /** The payable figure in whole rupees: grand_total − rounding. */
    rounded_total: number;
  };
}

function requireDate(value: unknown, label: string): string {
  const date = typeof value === 'string' ? value.trim() : '';
  if (!date || !DATE_ONLY.test(date)) {
    throw new AppError(`${label} must be a date in YYYY-MM-DD format.`, 400);
  }
  return date;
}

/**
 * Builds the report for one business, one date range and one laundry type.
 *
 * Both dates are REQUIRED here, unlike `buildInvoice` — this document is only
 * ever generated for the range an invoice was just generated for, so there is
 * no billing-cycle fallback to guess with. The caller passes the invoice's
 * own period, which is what keeps the two documents on the same window.
 */
export async function buildItemQuantityReport(
  businessId: string,
  fromDate: unknown,
  toDate: unknown,
  laundryType?: InvoiceLaundryType | null
): Promise<ItemQuantityReport> {
  const from = requireDate(fromDate, 'From date');
  const to = requireDate(toDate, 'To date');
  if (from > to) {
    throw new AppError('From date cannot be after To date.', 400);
  }

  const businessResult = await query<any>(
    `SELECT id, name, establishment_name, legal_name, gst_number,
            address, establishment_address, city, state, pincode
       FROM businesses WHERE id = ?`,
    [businessId]
  );
  const business = businessResult.rows[0];
  if (!business) {
    throw new AppError('Business not found', 404);
  }

  const typeLabel = laundryType ? LAUNDRY_TYPE_LABELS[laundryType] : null;

  /*
   * ONE ROW PER ITEM PER DAY.
   *
   * Grouped by the item's name and the order's date in the BUSINESS's
   * timezone — the same `CONVERT_TZ` expression the invoice filters on, so
   * the two documents agree about which day an order near midnight fell on.
   *
   * Not grouped by rate, unlike the invoice: this is a count of pieces, and
   * the same towel at two prices is still the same towel here.
   */
  const rowsResult = await query<any>(
    `SELECT oi.service_name AS item_name,
            DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)), '%Y-%m-%d') AS order_date,
            -- THE BILLED COUNT: the line's quantity with the defective
            -- pieces added back, which is exactly what the invoice charges.
            -- Deliberately not original_quantity -- that column can exceed
            -- what was collected for reasons unrelated to damage; see the
            -- note in gstInvoice.service.
            SUM(oi.quantity + COALESCE(oi.defective_quantity, 0)) AS quantity,
            SUM(COALESCE(oi.original_quantity, oi.quantity)) AS ordered_quantity,
            SUM(COALESCE(oi.defective_quantity, 0)) AS defective_quantity,
            -- The money this item accounts for on this day, from the SNAPSHOT
            -- price the order was placed at. Multiplied per row before it is
            -- summed, so an item whose price changed mid-period still totals
            -- correctly instead of being averaged first. On the SAME quantity
            -- the invoice bills, or the two documents would disagree.
            SUM((oi.quantity + COALESCE(oi.defective_quantity, 0)) * COALESCE(oi.unit_price, 0))
              AS amount
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
        AND o.status <> 'CANCELLED'
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) BETWEEN ? AND ?
        ${laundryType ? 'AND o.laundry_type = ? AND oi.laundry_type = ?' : ''}
      GROUP BY oi.service_name, order_date
      ORDER BY oi.service_name ASC, order_date ASC`,
    laundryType
      ? [
          config.BUSINESS_TZ_OFFSET,
          businessId,
          config.BUSINESS_TZ_OFFSET,
          from,
          to,
          laundryType,
          laundryType,
        ]
      : [config.BUSINESS_TZ_OFFSET, businessId, config.BUSINESS_TZ_OFFSET, from, to]
  );

  if (rowsResult.rows.length === 0) {
    throw new AppError(
      typeLabel
        ? `This business has no ${typeLabel} orders in the selected period.`
        : 'This business has no orders in the selected period.',
      404
    );
  }

  // How many orders stand behind the grid — stated on the report so it can be
  // reconciled against the invoice's own order count.
  const orderCountResult = await query<{ c: number }>(
    `SELECT COUNT(*) AS c
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
        AND o.status <> 'CANCELLED'
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) BETWEEN ? AND ?
        ${laundryType ? 'AND o.laundry_type = ?' : ''}`,
    laundryType
      ? [businessId, config.BUSINESS_TZ_OFFSET, from, to, laundryType]
      : [businessId, config.BUSINESS_TZ_OFFSET, from, to]
  );

  // Pivot the flat (item, date, qty) rows into the grid.
  const dateSet = new Set<string>();
  const byItem = new Map<string, ItemQuantityRow>();
  /*
   * WHAT EACH DAY CAME TO, accumulated here rather than derived later.
   *
   * The SQL above returns one row per item per day carrying that day's own
   * money, and `entry.amount` adds it across the whole period — so once the
   * pivot is done the per-day split is gone. It cannot be recovered from
   * the grid either: `by_date` holds PIECES, and pieces x the row's rate is
   * not the day's amount when an item's price changed mid-period, which is
   * exactly the case the per-row multiplication upstream exists to handle.
   */
  const amountByDate = new Map<string, number>();

  for (const row of rowsResult.rows) {
    const date = String(row.order_date);
    const name = String(row.item_name ?? '').trim() || 'Unnamed item';
    const quantity = Number(row.quantity || 0);

    dateSet.add(date);

    let entry = byItem.get(name);
    if (!entry) {
      entry = {
        item_name: name, by_date: {}, total: 0, ordered_total: 0, defective_total: 0,
        rate: 0, amount: 0,
      };
      byItem.set(name, entry);
    }
    // Summed rather than assigned: the group above is already one row per
    // item per day, but an item whose name differs only by trimming would
    // otherwise overwrite instead of adding.
    entry.by_date[date] = (entry.by_date[date] || 0) + quantity;
    entry.total += quantity;
    entry.ordered_total += Number(row.ordered_quantity || row.quantity || 0);
    entry.defective_total += Number(row.defective_quantity || 0);
    entry.amount += Number(row.amount || 0);
    // The same figure, kept against the day as well as against the item.
    amountByDate.set(date, (amountByDate.get(date) || 0) + Number(row.amount || 0));
  }

  /** Rounds to paise, so the parts always add up to the total shown. */
  const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

  // The rate falls out of the money and the pieces — see `rate` on the row.
  for (const entry of byItem.values()) {
    entry.amount = money(entry.amount);
    entry.rate = entry.total > 0 ? money(entry.amount / entry.total) : 0;
  }

  const dates = Array.from(dateSet).sort();
  const rows = Array.from(byItem.values()).sort((a, b) =>
    a.item_name.localeCompare(b.item_name)
  );

  const totalsByDate: Record<string, number> = {};
  const amountsByDate: Record<string, number> = {};
  for (const date of dates) {
    totalsByDate[date] = rows.reduce((sum, row) => sum + (row.by_date[date] || 0), 0);
    // Rounded to the paisa per day, so each printed figure is what it says
    // and the days still add to the period's own total.
    amountsByDate[date] = money(amountByDate.get(date) || 0);
  }
  const grandTotal = rows.reduce((sum, row) => sum + row.total, 0);
  const itemCategoriesByDate: Record<string, number> = {};
  for (const date of dates) {
    itemCategoriesByDate[date] = rows.filter((row) => Number(row.by_date[date] || 0) > 0).length;
  }
  const itemCategoriesTotal = rows.filter((row) => Number(row.total || 0) > 0).length;
  const amountTotal = money(rows.reduce((sum, row) => sum + row.amount, 0));

  const ordersPerDateResult = await query<{ order_date: string; order_number: string }>(
    `SELECT DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)), '%Y-%m-%d') AS order_date,
            o.order_number
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
        AND o.status <> 'CANCELLED'
        AND DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)) BETWEEN ? AND ?
        ${laundryType ? 'AND o.laundry_type = ?' : ''}
      ORDER BY o.created_at ASC`,
    laundryType
      ? [config.BUSINESS_TZ_OFFSET, businessId, config.BUSINESS_TZ_OFFSET, from, to, laundryType]
      : [config.BUSINESS_TZ_OFFSET, businessId, config.BUSINESS_TZ_OFFSET, from, to]
  );

  const ordersByDate: Record<string, string[]> = {};
  for (const row of ordersPerDateResult.rows) {
    const d = String(row.order_date);
    if (!ordersByDate[d]) ordersByDate[d] = [];
    if (!ordersByDate[d].includes(row.order_number)) {
      ordersByDate[d].push(row.order_number);
    }
  }

  const reportDateResult = await query<{ d: string }>(
    `SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', ?), '%Y-%m-%d') AS d`,
    [config.BUSINESS_TZ_OFFSET]
  );

  /*
   * The SAME number the invoice for this business, period and type carries, so
   * the two documents are visibly one pair rather than two loose files.
   *
   * READ, not derived. The invoice's number comes from a counter now, so
   * rebuilding it from the business and the dates would print a number that
   * names no invoice — and this sheet exists precisely to be read alongside
   * one. The derived form remains the fallback for a period whose invoice has
   * not been issued yet, which is what this always showed.
   */
  const invoiceNumber =
    (await issuedInvoiceNumberFor(String(business.id), from, to, laundryType ?? null)) ??
    invoiceNumberFor(String(business.id), from, to, laundryType ?? null);

  logger.info(
    `[ItemReport] built for ${invoiceNumber}: ${rows.length} item(s) over ${dates.length} date(s), ` +
      `type ${typeLabel ?? 'all'}, ${grandTotal} piece(s)`
  );

  return {
    invoice_number: invoiceNumber,
    invoice_number_display: displayInvoiceNumber(invoiceNumber),
    report_date: String(reportDateResult.rows[0].d),

    business: {
      id: String(business.id),
      name: business.establishment_name || business.name,
      legal_name: business.legal_name || null,
      address: business.address || business.establishment_address || null,
      city: business.city || null,
      state: business.state || null,
      pincode: business.pincode || null,
      gstin: business.gst_number || null,
    },

    supplier: {
      legal_name: config.COMPANY_LEGAL_NAME,
      address: config.COMPANY_ADDRESS,
      gstin: config.COMPANY_GSTIN || null,
      email: config.COMPANY_EMAIL || null,
      phone: config.COMPANY_PHONE || null,
    },

    period: { from, to },
    laundry_type: laundryType ?? null,
    laundry_type_label: typeLabel,

    dates,
    orders_by_date: ordersByDate,
    rows,
    totals_by_date: totalsByDate,
    amounts_by_date: amountsByDate,
    item_categories_by_date: itemCategoriesByDate,
    item_categories_total: itemCategoriesTotal,
    grand_total: grandTotal,
    amount_total: amountTotal,
    order_count: Number(orderCountResult.rows[0]?.c || 0),
    tax: await resolveTax(businessId, from, to, laundryType ?? null, amountTotal, business.state),
  };
}

/** Rounded to the paisa, the way every money figure in these services is. */
const money = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * The tax and the final amount for this period — the INVOICE's, wherever
 * there is an invoice to ask.
 *
 * See the `tax` block on `ItemQuantityReport` for why this prefers a stored
 * invoice over its own arithmetic.
 */
async function resolveTax(
  businessId: string,
  from: string,
  to: string,
  laundryType: InvoiceLaundryType | null,
  amountTotal: number,
  customerState: string | null
): Promise<ItemQuantityReport['tax']> {
  const gstRate = Number(config.GST_RATE_PERCENT) || 0;
  const supplierState = config.COMPANY_STATE;
  /*
   * The same comparison `gstInvoice` and `gstReport` make. A customer with
   * no state recorded is treated as intra-state, exactly as the invoice
   * treats them — so the two documents cannot disagree about the split.
   */
  const intraState = !customerState || stateKey(customerState) === stateKey(supplierState);

  /*
   * TOTAL AMOUNT − DISCOUNT + CGST + SGST, THEN THE INVOICE'S ROUNDING.
   *
   * `start` is always this summary's own Total Amount. The discount is the
   * billing-cycle invoice's, taken only when that invoice applied one; the
   * rounding is the Invoice PDF's (`wholeRupees`), so the two documents land
   * on the same whole-rupee total.
   */
  const finish = (
    start: number,
    discountPercent: number,
    discountAmount: number,
    taxable: number,
    tax: number,
    issued: boolean
  ) => {
    const base = split(taxable, tax, issued);
    const roundedTotal = wholeRupees(base.grand_total);
    return {
      ...base,
      total_amount: money(start),
      discount_percent: discountAmount > 0 ? discountPercent : 0,
      discount_amount: money(discountAmount),
      rounding: Math.round((base.grand_total - roundedTotal) * 100) / 100,
      rounded_total: roundedTotal,
    };
  };

  const split = (taxable: number, tax: number, issued: boolean) => {
    const half = money(tax / 2);
    return {
      gst_rate: gstRate,
      taxable_value: money(taxable),
      cgst: intraState ? half : 0,
      // The remainder, not a second halving: an odd paisa must still add up
      // to the tax the invoice charged.
      sgst: intraState ? money(tax - half) : 0,
      igst: intraState ? 0 : money(tax),
      total_tax: money(tax),
      grand_total: money(taxable + tax),
      intra_state: intraState,
      from_issued_invoice: issued,
    };
  };

  /*
   * AN ISSUED INVOICE IS READ, NOT RECOMPUTED. `findInvoiceForPeriod` is the
   * project's one rule for "which invoice covers this period", so the
   * matching cannot drift from the invoice side. Cycle rows are looked at
   * first and ad-hoc rows second, because that is the order a period is
   * normally billed in.
   */
  try {
    const ref =
      (await findInvoiceForPeriod(businessId, from, to, laundryType, false))
      || (await findInvoiceForPeriod(businessId, from, to, laundryType, true));

    if (ref) {
      const stored = await query<{
        taxable_amount: number;
        tax_amount: number;
        subtotal_amount: number | null;
        discount_percent: number | null;
      }>(
        `SELECT taxable_amount, tax_amount, subtotal_amount, discount_percent
           FROM business_invoices WHERE id = ?`,
        [String(ref.id)]
      );
      const row = stored.rows[0];
      if (row && row.taxable_amount !== null && row.tax_amount !== null) {
        const start = money(amountTotal);
        const invoiceTaxable = money(Number(row.taxable_amount));
        const invoiceTax = money(Number(row.tax_amount));
        const pct = Number(row.discount_percent || 0);
        const invoiceSubtotal =
          row.subtotal_amount === null || row.subtotal_amount === undefined
            ? null
            : money(Number(row.subtotal_amount));

        // The same orders as the invoice: its own discount and tax, exactly.
        if (invoiceSubtotal !== null && invoiceSubtotal === start) {
          const discount = money(invoiceSubtotal - invoiceTaxable);
          return finish(start, pct, discount > 0 ? discount : 0, invoiceTaxable, invoiceTax, true);
        }
        // Total Amount already equals the invoice's discounted figure: the
        // discount is already in it, so it is not taken off a second time.
        if (pct > 0 && invoiceTaxable === start) {
          return finish(start, pct, 0, invoiceTaxable, invoiceTax, true);
        }
        // Otherwise the invoice's discount % (if any) and the invoice's tax
        // arithmetic, applied to this summary's Total Amount.
        const discount = pct > 0 ? money((start * pct) / 100) : 0;
        const taxable = money(start - discount);
        return finish(start, pct, discount, taxable, money((taxable * gstRate) / 100), false);
      }
    }
  } catch (error) {
    /*
     * A failure to FIND the invoice must not cost the summary its tax rows.
     * It falls through to the arithmetic below, which is what an un-invoiced
     * period uses anyway.
     */
    logger.warn(
      `[ItemQuantityReport] could not read the issued invoice's amounts; `
        + `computing the tax instead: ${(error as Error)?.message}`
    );
  }

  // No invoice yet: no discount was applied, so none is taken off.
  return finish(amountTotal, 0, 0, money(amountTotal), money((money(amountTotal) * gstRate) / 100), false);
}
