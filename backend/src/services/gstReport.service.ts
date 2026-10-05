import { query } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { invoiceDateFor } from './gstInvoice.service';

/**
 * THE GST REPORT — every issued invoice in a period, as the return needs it.
 *
 * A READ OVER `business_invoices`, and nothing more. It issues nothing,
 * regenerates nothing and changes no row: the invoices already exist and
 * this lists them. Every figure printed is one the invoice itself already
 * carries, so the report and the document a customer holds cannot disagree.
 *
 * THE DATE IT FILES BY IS THE INVOICE DATE, not the period the invoice
 * covers and not the day it was generated. `invoiceDateFor` is the project's
 * existing derivation -- the same one the invoice history and the PDF use --
 * so an invoice appears in the return for the month it is dated, which is
 * what a return is keyed on.
 *
 * NOTHING IS INVENTED. The columns are the reference layout's, and each is
 * either stored on the invoice row or split from it by the rule
 * `gstInvoice.service` already applies. Where the data cannot answer a
 * column, it says so rather than guessing.
 */

/* ===================================================================
 * INDIAN FINANCIAL PERIODS
 *
 * The financial year runs April to March and is named for the year it
 * starts in: FY 2026-27 is 1 Apr 2026 to 31 Mar 2027. Quarters and halves
 * are counted from that April, NOT from January -- Q3 is Oct-Dec, and H2
 * is Oct-Mar, which crosses into the next calendar year.
 * =================================================================== */

export type ReportSegment = 'B2B' | 'B2C';
export type PeriodType = 'MONTHLY' | 'QUARTERLY' | 'HALF_YEARLY' | 'YEARLY';

/** Q1..Q4 of a financial year, as month offsets from April. */
const QUARTER_MONTHS: Record<number, [number, number]> = {
  1: [4, 6],   // Apr - Jun
  2: [7, 9],   // Jul - Sep
  3: [10, 12], // Oct - Dec
  4: [1, 3],   // Jan - Mar, in the NEXT calendar year
};

/** H1 and H2 of a financial year. */
const HALF_MONTHS: Record<number, [number, number]> = {
  1: [4, 9],   // Apr - Sep
  2: [10, 3],  // Oct - Mar, crossing the calendar year
};

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const pad = (n: number) => String(n).padStart(2, '0');

/** Last day of a calendar month, as YYYY-MM-DD. */
function lastDayOf(year: number, month: number): string {
  // Day 0 of the next month is the last day of this one.
  const d = new Date(Date.UTC(year, month, 0));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export interface ReportPeriod {
  type: PeriodType;
  /** Inclusive, YYYY-MM-DD. */
  from: string;
  to: string;
  /** For the heading, e.g. "September 2026" or "Q2 (Jul-Sep) FY 2026-27". */
  label: string;
  /** For the file name, e.g. "September_2026" or "Q2_2026-27". */
  fileLabel: string;
}

/** `2026` -> `2026-27`, the way a financial year is written. */
export function financialYearLabel(startYear: number): string {
  return `${startYear}-${pad((startYear + 1) % 100)}`;
}

/**
 * Resolves a period request into real dates, a heading and a file label.
 *
 * VALIDATED HERE RATHER THAN AT THE ROUTE, so every caller -- JSON, PDF and
 * Excel -- gets the identical range and the identical wording. Three exports
 * of the same period cannot disagree about what the period was.
 */
export function resolvePeriod(input: {
  type: unknown;
  year: unknown;
  month?: unknown;
  quarter?: unknown;
  half?: unknown;
}): ReportPeriod {
  const type = String(input.type || '').toUpperCase() as PeriodType;
  const year = Number(input.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new AppError('A valid year is required.', 400);
  }

  if (type === 'MONTHLY') {
    const month = Number(input.month);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new AppError('A month between 1 and 12 is required.', 400);
    }
    // A calendar month, named by its own calendar year -- the file-name
    // pattern the request specifies is GSTReport<month>_<year>.
    return {
      type,
      from: `${year}-${pad(month)}-01`,
      to: lastDayOf(year, month),
      label: `${MONTH_NAMES[month - 1]} ${year}`,
      fileLabel: `${MONTH_NAMES[month - 1]}_${year}`,
    };
  }

  if (type === 'QUARTERLY') {
    const quarter = Number(input.quarter);
    const months = QUARTER_MONTHS[quarter];
    if (!months) throw new AppError('A quarter between 1 and 4 is required.', 400);
    const [startMonth, endMonth] = months;
    // Q4 is Jan-Mar of the year AFTER the one the financial year starts in.
    const startYear = quarter === 4 ? year + 1 : year;
    const endYear = startYear;
    return {
      type,
      from: `${startYear}-${pad(startMonth)}-01`,
      to: lastDayOf(endYear, endMonth),
      label: `Q${quarter} (${MONTH_NAMES[startMonth - 1].slice(0, 3)}-${MONTH_NAMES[endMonth - 1].slice(0, 3)}) FY ${financialYearLabel(year)}`,
      fileLabel: `Q${quarter}_${financialYearLabel(year)}`,
    };
  }

  if (type === 'HALF_YEARLY') {
    const half = Number(input.half);
    const months = HALF_MONTHS[half];
    if (!months) throw new AppError('A half of 1 or 2 is required.', 400);
    const [startMonth, endMonth] = months;
    // H2 starts in October and ends the following March.
    const startYear = year;
    const endYear = half === 2 ? year + 1 : year;
    return {
      type,
      from: `${startYear}-${pad(startMonth)}-01`,
      to: lastDayOf(endYear, endMonth),
      label: `H${half} (${MONTH_NAMES[startMonth - 1].slice(0, 3)}-${MONTH_NAMES[endMonth - 1].slice(0, 3)}) FY ${financialYearLabel(year)}`,
      fileLabel: `H${half}_${financialYearLabel(year)}`,
    };
  }

  if (type === 'YEARLY') {
    return {
      type,
      from: `${year}-04-01`,
      to: lastDayOf(year + 1, 3),
      label: `FY ${financialYearLabel(year)}`,
      fileLabel: financialYearLabel(year),
    };
  }

  throw new AppError(
    'Period must be MONTHLY, QUARTERLY, HALF_YEARLY or YEARLY.',
    400
  );
}

/** `GSTReportSeptember_2026.pdf`, as the request specifies. */
export function gstReportFileName(period: ReportPeriod, extension: 'pdf' | 'xlsx'): string {
  return `GSTReport${period.fileLabel}.${extension}`;
}

/* ===================================================================
 * THE ROWS
 * =================================================================== */

export interface GstReportRow {
  /**
   * The trading name the business is known by, e.g. CHIRA MEDOWS.
   *
   * Falls back to the legal name when a business has none recorded, so the
   * column is never blank -- the same COALESCE the rest of the admin side
   * uses to display a business.
   */
  establishment_name: string;
  /** The customer as the invoice names them: the LEGAL name. */
  name: string;
  /** Their GSTIN, or null when the business has none recorded. */
  gst_number: string | null;
  invoice_number: string;
  /** YYYY-MM-DD, derived the same way the invoice derives it. */
  invoice_date: string;
  total_invoice_value: number;
  taxable_value: number;
  /** Percent, e.g. 18. Derived from the invoice's own two figures. */
  tax_rate: number;
  cgst: number;
  sgst: number;
  /**
   * Non-zero only for an inter-state invoice.
   *
   * The reference layout has no IGST column because Swachham supplies within
   * Maharashtra, so every invoice so far is intra-state. It is carried
   * anyway: an inter-state invoice would otherwise have its tax vanish from
   * the totals, and a report that silently loses tax is worse than one with
   * a column the layout did not draw.
   */
  igst: number;
}

export interface GstReportTotals {
  invoice_count: number;
  total_invoice_value: number;
  taxable_value: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface GstReport {
  segment: ReportSegment;
  period: ReportPeriod;
  rows: GstReportRow[];
  totals: GstReportTotals;
  /** Named on the document so a reader can see which supplier state applied. */
  supplier_state: string;
}

const money = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * The comparison `gstInvoice.service` uses to decide place of supply.
 *
 * EVERYTHING BUT THE LETTERS IS DROPPED, because a state is written down
 * more than one way. The supplier's is `27-Maharashtra`; a business may hold
 * plain `Maharashtra`. Trimming and lowercasing alone left those two
 * different strings, so the invoice charged SGST and CGST while the report
 * on that same invoice called it inter-state and moved the whole tax into
 * IGST -- which the B2C layout has no column for, so the tax disappeared
 * from the report entirely.
 *
 * It read as a B2C-only fault because every B2B business on file stores the
 * state in the supplier's exact spelling, and a string that happens to match
 * matches either way.
 *
 * This is now character-for-character what `gstInvoice.service` applies, so
 * the report and the document it reports on cannot disagree about the split.
 */
export function stateKey(value: string | null | undefined): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

/**
 * ONE ROW PER INVOICE, KEEPING THE VERSION THAT WAS GENERATED LAST.
 *
 * Regenerating an invoice for a period that is not byte-identical leaves the
 * earlier row in place, so the same document can exist several times over:
 *
 *   SWC/INV/0047/20260801-20260829/HOTEL   10,258.92   generated 29 Aug
 *   SWC/INV/0047/20260801-20260831/HOTEL   22,914.42   generated 31 Aug
 *   SWC/INV/0047/20260801-20260830/HOTEL   21,359.18   generated  1 Sep
 *
 * Counting all three would treat one August invoice as three and report
 * 54,532.52 where 21,359.18 was issued.
 *
 * WHICH ONE IS LATEST IS DECIDED BY `last_generated_at`, NOT BY THE PERIOD
 * OR THE NUMBER. That is the project's own revision metadata and the field
 * `findInvoiceForPeriod` already orders by when it resolves "the same
 * invoice", tie-broken by id exactly as that function does. Note what it
 * means above: the version ending on the 30th is the current one, because
 * it was generated AFTER the one ending on the 31st. Reading the dates in
 * the invoice number would pick the other row and contradict the metadata.
 *
 * WHY THE LINEAGE IS KEYED ON `period_from` AND NOT ON PERIOD CONTAINMENT.
 * `findInvoiceForPeriod` matches anything whose period falls INSIDE the one
 * being generated, which is right for "is there already a row to update"
 * but too greedy here: `SWCH/INV/4` covers 15-31 Aug for the same business
 * and laundry type, sits inside 1-31 Aug, and is a separate invoice with
 * its own number -- not a revision of the monthly one. Grouping on the
 * period's START keeps revisions of one billing period together while
 * leaving genuinely different periods alone.
 *
 * Applied before the segment filter, so B2B and B2C are deduplicated by the
 * identical rule.
 */
function latestVersionsOnly(rows: any[]): any[] {
  const latest = new Map<string, any>();
  for (const row of rows) {
    const key = [
      String(row.business_id),
      String(row.laundry_type ?? ''),
      String(row.period_from).slice(0, 10),
    ].join('|');

    const held = latest.get(key);
    if (!held) {
      latest.set(key, row);
      continue;
    }
    // Newer wins; an equal timestamp falls back to the higher id, which is
    // the tie-break findInvoiceForPeriod uses.
    const a = String(row.revised_at ?? '');
    const b = String(held.revised_at ?? '');
    if (a > b || (a === b && Number(row.id) > Number(held.id))) {
      latest.set(key, row);
    }
  }
  return Array.from(latest.values());
}

/**
 * Every issued invoice dated within the period, newest date last.
 *
 * ISSUED ONLY. A draft is not a document anyone has been given, so it is not
 * part of a return.
 *
 * THE DATE IS COMPUTED IN JS, NOT IN SQL, because `invoiceDateFor` is the
 * project's one definition of an invoice's date and duplicating it as a SQL
 * expression is how the two would drift. The row count here is the count of
 * invoices, which is small -- fourteen at the time of writing -- so reading
 * a slightly wider window and filtering in memory costs nothing.
 */
export async function buildGstReport(
  segment: ReportSegment,
  period: ReportPeriod
): Promise<GstReport> {
  const supplierState = config.COMPANY_STATE;

  /*
   * The window is widened by a month at each end before filtering.
   *
   * `invoice_date` is `period_to` plus an offset, so an invoice whose period
   * ends just before the report window can still be DATED inside it. Reading
   * on period_to alone would miss exactly those.
   */
  /*
   * EVERY ISSUED INVOICE, NOT A WINDOW OF THEM.
   *
   * Superseded versions have to be discarded BEFORE the date filter, not
   * after. A revision and the version it replaces can fall on different
   * sides of the report's boundary, and filtering first would let the
   * SUPERSEDED one through simply because the one that replaced it is dated
   * outside the period -- a figure nobody issued, in a return.
   *
   * The table is small (fourteen rows at the time of writing, one per
   * business per billing period) and every row is needed to establish which
   * version is current, so it is read whole and narrowed in memory.
   */
  const { rows } = await query<any>(
    `SELECT i.id,
            i.invoice_number,
            i.business_id,
            i.laundry_type,
            CAST(i.period_from AS CHAR) AS period_from,
            CAST(i.period_to AS CHAR) AS period_to,
            i.total_amount,
            i.taxable_amount,
            i.tax_amount,
            CAST(COALESCE(i.last_generated_at, i.generated_at) AS CHAR) AS revised_at,
            b.gst_number,
            b.state,
            b.registration_type,
            COALESCE(NULLIF(TRIM(b.legal_name), ''), b.name) AS customer_name,
            COALESCE(NULLIF(TRIM(b.establishment_name), ''),
                     NULLIF(TRIM(b.legal_name), ''), b.name) AS establishment_name
       FROM business_invoices i
       JOIN businesses b ON b.id = i.business_id
      WHERE i.status = 'ISSUED'`
  );

  const out: GstReportRow[] = [];

  for (const row of latestVersionsOnly(rows)) {
    const invoiceDate = invoiceDateFor(String(row.period_to).slice(0, 10));
    if (invoiceDate < period.from || invoiceDate > period.to) continue;

    // B2B is a registered customer: one with a GSTIN. B2C is everyone else.
    // Read from the business's own registration_type, falling back to
    // whether a GSTIN exists -- the two agree on every row today.
    const registered =
      String(row.registration_type || '').toUpperCase() === 'B2B' &&
      !!String(row.gst_number || '').trim();
    if (segment === 'B2B' && !registered) continue;
    if (segment === 'B2C' && registered) continue;

    const taxable = money(row.taxable_amount);
    const tax = money(row.tax_amount);

    /*
     * The rate from the invoice's own two figures, not a constant. If a
     * future invoice is raised at a different rate the report shows that
     * rate rather than reprinting 18 over a number that is not 18 percent.
     */
    const rate = taxable > 0 ? Math.round((tax / taxable) * 10000) / 100 : 0;

    // The same split gstInvoice.service applies, on the same condition.
    const intraState =
      !row.state || stateKey(row.state) === stateKey(supplierState);
    const half = money(tax / 2);

    out.push({
      establishment_name: row.establishment_name,
      name: row.customer_name,
      gst_number: String(row.gst_number || '').trim() || null,
      invoice_number: row.invoice_number,
      invoice_date: invoiceDate,
      total_invoice_value: money(row.total_amount),
      taxable_value: taxable,
      tax_rate: rate,
      cgst: intraState ? half : 0,
      // The remainder, not a second halving: an odd number of paise must
      // still add up to the tax on the invoice.
      sgst: intraState ? money(tax - half) : 0,
      igst: intraState ? 0 : tax,
    });
  }

  out.sort((a, b) =>
    a.invoice_date === b.invoice_date
      ? a.invoice_number.localeCompare(b.invoice_number)
      : a.invoice_date.localeCompare(b.invoice_date)
  );

  const totals = out.reduce<GstReportTotals>(
    (sum, r) => ({
      invoice_count: sum.invoice_count + 1,
      total_invoice_value: money(sum.total_invoice_value + r.total_invoice_value),
      taxable_value: money(sum.taxable_value + r.taxable_value),
      cgst: money(sum.cgst + r.cgst),
      sgst: money(sum.sgst + r.sgst),
      igst: money(sum.igst + r.igst),
    }),
    { invoice_count: 0, total_invoice_value: 0, taxable_value: 0, cgst: 0, sgst: 0, igst: 0 }
  );

  return { segment, period, rows: out, totals, supplier_state: supplierState };
}
