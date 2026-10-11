import express, { Router, Request, Response, NextFunction } from 'express';
import { query } from '../config/database';
import { sendSuccess } from '../utils/response';
import { AppError } from '../utils/appError';
import {
  buildDailyBillingSheet, buildDailyBillingPdf, buildDailyBillingXlsx,
  dailyBillingFileName, resolveBillingMonth,
} from '../services/dailyBilling.service';
import {
  perCustomerKg, totalKg, reportableBusinesses, itemWiseKg,
  hotelMonthlyKg, itemMonthlyKg, hotelItemKg, dayWiseHotelItemKg, hotelDailyKg,
  PivotReport, scopeLabel, KgReport, ItemKgReport, DayWiseKgReport,
} from '../services/kgReport.service';
import {
  renderKgReportPdf, renderKgReportXlsx, kgReportFileName, ReportTable,
} from '../services/kgReportPdf.service';
import { dMonY } from '../services/pdfTheme';
import { outstandingReport } from '../services/outstandingReport.service';
import {
  buildRegisteredUserReport, registeredUserReportFileName,
} from '../services/registeredUserReport.service';
import {
  buildRegisteredUserPdf, buildRegisteredUserXlsx,
} from '../services/registeredUserReportExport.service';
import {
  buildDailyReport, dailyReportFileName, resolveReportDate, resolveReportDateRange, resolveSegment,
} from '../services/dailyReport.service';
import { buildDailyReportPdf } from '../services/dailyReportPdf.service';
import {
  readiness, setRecipient, sendDailyReportNow,
} from '../services/dailyReportWhatsApp.service';
import { buildGatePass, gatePassFileName } from '../services/gatePass.service';
import { buildGatePassPdf, buildGatePassXlsx } from '../services/gatePassExport.service';
import { AuthenticatedRequest } from '../middleware/auth';
import {
  buildOrderInformationReport, OrderInformationReport,
} from '../services/orderInformationReport.service';

const router: Router = express.Router();

/**
 * Super Admin -> Reports.
 *
 *   /reports/kg/businesses        the customers there is a report for
 *   /reports/kg/total             every business customer, month by month
 *   /reports/kg/business/:id      one business customer, month by month
 *   /reports/kg/hotel-monthly     hotels down, months across
 *   /reports/kg/item-monthly      items down, months across
 *   /reports/kg/hotel-item        hotels down, items across
 *   /reports/kg/day-wise          day, hotel, item, kg — one line each
 *   /reports/kg/<any>.pdf         the same report, rendered
 *
 * NO AUTHENTICATION IS SET UP HERE. This router is mounted inside
 * `superAdmin.routes`, which has already applied `authenticate` and
 * `authorize('SUPER_ADMIN')`, so every route below inherits both — the same
 * arrangement as the price list, the business account and the purchase
 * module. Repeating the guard here would be a second place for it to drift.
 *
 * EVERY FIGURE IS COMPUTED IN SQL by `kgReport.service`; these handlers only
 * read the window off the query string and hand it over.
 */

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/**
 * The reporting window, however the client chose to express it.
 *
 * `from`/`to` for a date range, or `year` (+ optional `month`) for the way a
 * person asks. The service resolves whichever arrived; both are passed
 * through so it can decide rather than the shape being settled twice.
 */
const window = (req: Request) => ({
  from: asString(req.query.from),
  to: asString(req.query.to),
  year: asString(req.query.year),
  month: asString(req.query.month),
});

/** The dropdown's list: business customers with countable orders. */
router.get('/reports/kg/businesses', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, { businesses: await reportableBusinesses() }, 'Reportable businesses fetched');
  } catch (error) { next(error); }
});

/** TOTAL KG — declared before /:businessId so "total" is never read as an id. */
router.get('/reports/kg/total', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await totalKg(window(req)), 'Total KG report fetched');
  } catch (error) { next(error); }
});

/**
 * ITEM WISE KG.
 *
 * `business_id` is OPTIONAL on this one: omitted (or 'all') means every
 * business customer combined, which is the report's ALL BUSINESS option.
 * Declared before /business/:businessId so the paths cannot shadow.
 */
router.get('/reports/kg/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(
      res,
      await itemWiseKg(asString(req.query.business_id), window(req), {
        sort: asString(req.query.sort),
      }),
      'Item wise KG report fetched'
    );
  } catch (error) { next(error); }
});

/**
 * SELECT ESTABLISHMENT and TYPE OF BUSINESS, off the query string.
 *
 * Both default to "all" by being absent, so a request that sends neither is
 * the report exactly as it was before the filters existed.
 */
function scope(req: Request) {
  return {
    businessId: asString(req.query.business_id),
    laundryType: asString(req.query.laundry_type),
  };
}

/*
 * THE THREE PIVOTS.
 *
 * Same window handling as every report above, and the same KG definitions —
 * these lay the existing figures out as a grid rather than recomputing them.
 * Declared before /business/:businessId so the paths cannot shadow.
 */

/** REPORT 1 — hotels down the side, months across the top. */
router.get('/reports/kg/hotel-monthly', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await hotelMonthlyKg(window(req), scope(req)), 'Hotel wise monthly KG report fetched');
  } catch (error) { next(error); }
});

/** REPORT 2 — items down the side, months across the top. */
router.get('/reports/kg/item-monthly', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await itemMonthlyKg(window(req), scope(req)), 'Item wise monthly KG report fetched');
  } catch (error) { next(error); }
});

/** REPORT 3 — hotels down the side, items across the top. */
router.get('/reports/kg/hotel-item', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await hotelItemKg(window(req), scope(req)), 'Hotel wise item KG report fetched');
  } catch (error) { next(error); }
});

/** HOTELWISE PER DAY REPORT — hotels down the side, days across the top. */
router.get('/reports/kg/hotel-daily', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await hotelDailyKg(window(req), scope(req)), 'Hotelwise per day KG report fetched');
  } catch (error) { next(error); }
});

/** PER CUSTOMER KG. */
router.get(
  '/reports/kg/business/:businessId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      sendSuccess(
        res,
        await perCustomerKg(req.params.businessId, window(req)),
        'Per customer KG report fetched'
      );
    } catch (error) { next(error); }
  }
);

/* ===================================================================
 * OUTSTANDING
 * =================================================================== */

/**
 * What each establishment still owes.
 *
 * The balance itself comes from `getPaymentContext` — the same function the
 * Business Account screen and the Record Payment form use — so this report
 * can never disagree with them. See `outstandingReport.service`.
 */
router.get('/reports/outstanding', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await outstandingReport({
      search: asString(req.query.search),
      minOutstanding: asString(req.query.min_outstanding),
      includeSettled: String(req.query.include_settled) === 'true',
      sort: asString(req.query.sort),
      limit: req.query.limit === undefined ? undefined : Number(req.query.limit),
      offset: req.query.offset === undefined ? undefined : Number(req.query.offset),
    }), 'Outstanding report fetched');
  } catch (error) { next(error); }
});


/* ===================================================================
 * THE KG REPORTS AS PDF
 * ===================================================================
 *
 * Each endpoint fetches the SAME report its JSON sibling above returns and
 * hands it to the shared renderer. The document therefore holds exactly what
 * the screen holds — the figures are fetched once, by the same service, and
 * only laid out differently.
 */

/** '2026-01-01' and '2026-12-31' -> '1 Jan 2026 to 31 Dec 2026'. */
function periodLabel(from: string, to: string): string {
  return `${dMonY(from)} to ${dMonY(to)}`;
}

const KG3 = (value: number) => Number(value || 0).toFixed(3);
/** The Hotelwise Per Day Report prints its weights to two decimals. */
const KG2 = (value: number) => Number(value || 0).toFixed(2);

async function scopeHighlights(sc: { businessId?: string; laundryType?: string }): Promise<string[]> {
  const highlights: string[] = [];

  const rawBiz = String(sc.businessId ?? '').trim();
  if (rawBiz !== '' && rawBiz.toLowerCase() !== 'all') {
    const found = await query<{ name: string }>(
      `SELECT COALESCE(NULLIF(establishment_name, ''), name) AS name FROM businesses WHERE id = ?`,
      [rawBiz]
    );
    const estName = found.rows[0]?.name || `Establishment ${rawBiz}`;
    highlights.push(`ESTABLISHMENT: ${estName.toUpperCase()}`);
  }

  const rawType = String(sc.laundryType ?? '').trim().toLowerCase();
  if (rawType !== '' && rawType !== 'all') {
    const typeLabel = rawType === 'guest' ? 'GUEST' : 'HOTEL';
    highlights.push(`TYPE OF BUSINESS: ${typeLabel}`);
  }

  return highlights;
}

/** A pivot laid out as a table: row heading, one column per axis, then Total. */
function pivotTable(
  report: PivotReport,
  title: string,
  rowHeading: string,
  highlights: string[] = [],
  options: {
    /** How a weight is printed. Three decimals unless the report says otherwise. */
    format?: (value: number) => string;
    /**
     * Whether each column heading carries " KG". The per-day report leaves
     * it off — thirty-one "01 Sep KG" headings are noise — and says the unit
     * once in the subtitle instead.
     */
    unitInHeadings?: boolean;
  } = {}
): ReportTable {
  const fmt = options.format ?? KG3;
  const unit = options.unitInHeadings !== false;
  // Widths are limits and hints; the renderer measures the figures itself.
  const ROW_W = 150;
  const VALUE_W = 60;

  return {
    title,
    subtitle: `${periodLabel(report.from, report.to)}  ·  ${report.rows.length} rows  ·  ` +
      `${fmt(report.grand_total_kg)} kg in total${unit ? '' : '  ·  all figures in KG'}`,
    highlights,
    keyColumns: 1,
    columns: [
      { label: rowHeading, width: ROW_W },
      ...report.columns.map((column) => ({
        label: unit ? `${column.label} KG` : column.label, width: VALUE_W, align: 'right' as const,
      })),
      { label: 'Total KG', width: VALUE_W, align: 'right' as const },
    ],
    rows: report.rows.map((row) => [
      row.label,
      ...report.columns.map((column) => fmt(row.cells[column.key])),
      fmt(row.total_kg),
    ]),
    totalsRow: [
      'Total',
      ...report.columns.map((column) => fmt(report.column_totals[column.key])),
      fmt(report.grand_total_kg),
    ],
  };
}

/** The Hotelwise Per Day Report's table: two-decimal weights, days as plain headings. */
function hotelDailyTable(report: PivotReport, highlights: string[]): ReportTable {
  return pivotTable(report, 'Hotelwise Per Day Report', 'Hotel Name', highlights, {
    format: KG2,
    unitInHeadings: false,
  });
}

/** Streams a rendered report, named for what it is and the window it covers. */
function sendPdf(res: Response, pdf: Buffer, title: string, from: string, to: string): void {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${kgReportFileName(title, from, to)}"`);
  res.setHeader('Content-Length', String(pdf.length));
  res.end(pdf);
}

/** REPORT 1 as PDF. */
router.get('/reports/kg/hotel-monthly.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await hotelMonthlyKg(window(req), scope(req));
    const title = 'Hotel-wise Monthly KG';
    const highlights = await scopeHighlights(scope(req));
    sendPdf(res, await renderKgReportPdf(pivotTable(report, title, 'Hotel Name', highlights)),
      title, report.from, report.to);
  } catch (error) { next(error); }
});

/** HOTELWISE PER DAY REPORT as PDF — one month at a time, so the days fit. */
router.get('/reports/kg/hotel-daily.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await hotelDailyKg(window(req), scope(req));
    if (report.columns.length > 31) {
      throw new AppError(
        'Choose a single month to download the Hotelwise Per Day Report as a PDF.',
        400
      );
    }
    const highlights = await scopeHighlights(scope(req));
    const table = hotelDailyTable(report, highlights);
    sendPdf(res, await renderKgReportPdf(table), table.title, report.from, report.to);
  } catch (error) { next(error); }
});

/** REPORT 2 as PDF. */
router.get('/reports/kg/item-monthly.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await itemMonthlyKg(window(req), scope(req));
    const title = 'Item-wise Monthly KG';
    const highlights = await scopeHighlights(scope(req));
    sendPdf(res, await renderKgReportPdf(pivotTable(report, title, 'Item Name', highlights)),
      title, report.from, report.to);
  } catch (error) { next(error); }
});

/** REPORT 3 as PDF. */
router.get('/reports/kg/hotel-item.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await hotelItemKg(window(req), scope(req));
    const title = 'Hotel-wise Item KG';
    const highlights = await scopeHighlights(scope(req));
    sendPdf(res, await renderKgReportPdf(pivotTable(report, title, 'Hotel Name', highlights)),
      title, report.from, report.to);
  } catch (error) { next(error); }
});

/**
 * THE NEW REPORT — day, hotel, item, KG.
 *
 * Four columns and one line per combination, in the order the report is read:
 * day ascending, then hotel, then item. The sort is the service's, so the
 * document and the screen cannot disagree about it.
 */
router.get('/reports/kg/day-wise', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await dayWiseHotelItemKg(window(req), scope(req)), 'Day wise KG report fetched');
  } catch (error) { next(error); }
});

/** The Day-wise report's table, shared by its PDF and its worksheet. */
async function dayWiseTable(
  report: DayWiseKgReport,
  sc: { businessId?: string; laundryType?: string }
): Promise<ReportTable> {
  const title = 'Day-wise Hotel-wise Item-wise KG';

  const rawBiz = String(sc.businessId ?? '').trim();
  const isAllEst = rawBiz === '' || rawBiz.toLowerCase() === 'all';

  const rawType = String(sc.laundryType ?? '').trim().toLowerCase();
  const isAllTypes = rawType === '' || rawType === 'all';

  const topHighlights = await scopeHighlights(sc);

  const subtitle = `${periodLabel(report.from, report.to)}  ·  ${report.totals.days} day(s)  ·  ` +
    `${report.totals.hotels} hotel(s)  ·  ${report.totals.items} item(s)  ·  ` +
    `${report.totals.total_qty} pcs  ·  ${KG3(report.totals.total_kg)} kg in total`;

  const columns: Array<{ label: string; width: number; align?: 'left' | 'right' }> = [
    { label: 'Date', width: 75 },
  ];

  if (isAllEst) {
    columns.push({ label: 'Hotel Name', width: isAllTypes ? 135 : 170 });
  }

  if (isAllTypes) {
    columns.push({ label: 'Type of Business', width: isAllEst ? 90 : 110 });
  }

  const itemW = (isAllEst && isAllTypes) ? 135 : (!isAllEst && !isAllTypes) ? 260 : 170;
  columns.push({ label: 'Item Name', width: itemW });
  columns.push({ label: 'Qty', width: 50, align: 'right' });
  columns.push({ label: 'KG', width: 60, align: 'right' });

  const rows = report.rows.map((row) => {
    const r: string[] = [row.date_label];
    if (isAllEst) r.push(row.hotel_name);
    if (isAllTypes) r.push(row.laundry_type_label);
    r.push(row.item_name);
    r.push(String(row.total_qty));
    r.push(KG3(row.total_kg));
    return r;
  });

  const totalsRow: string[] = ['Total'];
  if (isAllEst) totalsRow.push('');
  if (isAllTypes) totalsRow.push('');
  totalsRow.push('');
  totalsRow.push(String(report.totals.total_qty));
  totalsRow.push(KG3(report.totals.total_kg));

  // A list, not a grid: it is never split into parts, so no key column.
  return { title, subtitle, highlights: topHighlights, columns, rows, totalsRow, keyColumns: 0 };
}

router.get('/reports/kg/day-wise.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sc = scope(req);
    const report = await dayWiseHotelItemKg(window(req), sc);
    const table = await dayWiseTable(report, sc);
    sendPdf(res, await renderKgReportPdf(table), table.title, report.from, report.to);
  } catch (error) { next(error); }
});

/* ===================================================================
 * THE KG REPORTS AS EXCEL
 * ===================================================================
 *
 * One worksheet per report, built from the SAME table its PDF is drawn from
 * (or, for the three reports without a PDF, from the same rows their screen
 * shows), with the same filters read the same way. Nothing is recomputed.
 */

/** Streams a worksheet, named like the report's PDF. */
function sendXlsx(res: Response, table: ReportTable, from: string, to: string): void {
  const book = renderKgReportXlsx(table);
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${kgReportFileName(table.title, from, to, 'xlsx')}"`);
  res.setHeader('Content-Length', String(book.length));
  res.end(book);
}

/** TOTAL KG and PER CUSTOMER KG — the month table both screens show. */
function monthlyKgTable(report: KgReport, mode: 'total' | 'customer'): ReportTable {
  const total = mode === 'total';
  const who = total ? 'All business customers' : report.business?.name ?? '';
  return {
    title: total ? 'Total KG' : 'Per Customer KG',
    subtitle: `${who}  ·  ${periodLabel(report.from, report.to)}  ·  ${KG3(report.totals.total_kg)} kg in total`,
    keyColumns: 1,
    columns: [
      { label: 'Month', width: 110 },
      total
        ? { label: 'Customers', width: 70, align: 'right' }
        : { label: 'Customer', width: 160 },
      { label: 'Orders', width: 60, align: 'right' },
      { label: 'Items', width: 60, align: 'right' },
      { label: 'Total KG', width: 80, align: 'right' },
    ],
    rows: report.months.map((m) => [
      m.label,
      total ? String(m.customers ?? 0) : report.business?.name ?? '',
      String(m.orders),
      String(m.items),
      KG3(m.total_kg),
    ]),
    totalsRow: [
      'Total',
      total ? String(report.totals.customers) : '',
      String(report.totals.orders),
      String(report.totals.items),
      KG3(report.totals.total_kg),
    ],
  };
}

/** ITEM WISE KG — the item table its screen shows, in the order it was sorted. */
function itemKgTable(report: ItemKgReport): ReportTable {
  const who = report.business?.name ?? 'ALL BUSINESS';
  return {
    title: 'Item Wise KG',
    subtitle: `${who}  ·  ${periodLabel(report.from, report.to)}  ·  ` +
      `${report.totals.orders} order(s)  ·  ${report.totals.item_count} item(s)  ·  ` +
      `${report.totals.pieces} pcs  ·  ${KG3(report.totals.total_kg)} kg in total`,
    keyColumns: 0,
    columns: [
      { label: '#', width: 30, align: 'right' },
      { label: 'Item Name', width: 220 },
      { label: 'No. of Pieces', width: 80, align: 'right' },
      { label: 'Total KG', width: 80, align: 'right' },
    ],
    rows: report.items.map((item, index) => [
      String(index + 1),
      item.item_name,
      String(item.pieces),
      KG3(item.total_kg),
    ]),
    totalsRow: ['', 'TOTAL', String(report.totals.pieces), KG3(report.totals.total_kg)],
  };
}

/*
 * TOTAL KG, PER CUSTOMER KG and ITEM WISE KG as PDF — the same tables their
 * worksheets carry, drawn by the same renderer as every other KG PDF.
 */
router.get('/reports/kg/total.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await totalKg(window(req));
    const table = monthlyKgTable(report, 'total');
    sendPdf(res, await renderKgReportPdf(table), table.title, report.from, report.to);
  } catch (error) { next(error); }
});

/** PER CUSTOMER KG — the customer comes as `business_id`, as on its worksheet. */
router.get('/reports/kg/business.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await perCustomerKg(asString(req.query.business_id), window(req));
    const table = monthlyKgTable(report, 'customer');
    sendPdf(res, await renderKgReportPdf(table), table.title, report.from, report.to);
  } catch (error) { next(error); }
});

router.get('/reports/kg/items.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await itemWiseKg(asString(req.query.business_id), window(req), {
      sort: asString(req.query.sort),
    });
    const table = itemKgTable(report);
    sendPdf(res, await renderKgReportPdf(table), table.title, report.from, report.to);
  } catch (error) { next(error); }
});

router.get('/reports/kg/total.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await totalKg(window(req));
    sendXlsx(res, monthlyKgTable(report, 'total'), report.from, report.to);
  } catch (error) { next(error); }
});

/** PER CUSTOMER KG — the customer comes as `business_id`, as on the other KG sheets. */
router.get('/reports/kg/business.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await perCustomerKg(asString(req.query.business_id), window(req));
    sendXlsx(res, monthlyKgTable(report, 'customer'), report.from, report.to);
  } catch (error) { next(error); }
});

router.get('/reports/kg/items.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await itemWiseKg(asString(req.query.business_id), window(req), {
      sort: asString(req.query.sort),
    });
    sendXlsx(res, itemKgTable(report), report.from, report.to);
  } catch (error) { next(error); }
});

router.get('/reports/kg/hotel-monthly.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await hotelMonthlyKg(window(req), scope(req));
    const highlights = await scopeHighlights(scope(req));
    sendXlsx(res, pivotTable(report, 'Hotel-wise Monthly KG', 'Hotel Name', highlights), report.from, report.to);
  } catch (error) { next(error); }
});

router.get('/reports/kg/item-monthly.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await itemMonthlyKg(window(req), scope(req));
    const highlights = await scopeHighlights(scope(req));
    sendXlsx(res, pivotTable(report, 'Item-wise Monthly KG', 'Item Name', highlights), report.from, report.to);
  } catch (error) { next(error); }
});

router.get('/reports/kg/hotel-item.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await hotelItemKg(window(req), scope(req));
    const highlights = await scopeHighlights(scope(req));
    sendXlsx(res, pivotTable(report, 'Hotel-wise Item KG', 'Hotel Name', highlights), report.from, report.to);
  } catch (error) { next(error); }
});

/** A worksheet has no page width, so — unlike the PDF — any window is allowed. */
router.get('/reports/kg/hotel-daily.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await hotelDailyKg(window(req), scope(req));
    const highlights = await scopeHighlights(scope(req));
    sendXlsx(res, hotelDailyTable(report, highlights), report.from, report.to);
  } catch (error) { next(error); }
});

router.get('/reports/kg/day-wise.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sc = scope(req);
    const report = await dayWiseHotelItemKg(window(req), sc);
    sendXlsx(res, await dayWiseTable(report, sc), report.from, report.to);
  } catch (error) { next(error); }
});

/* ===================================================================
 * ORDER INFORMATION REPORT
 *
 *   /reports/order-information?business_id=&from=&to=
 *
 * One establishment's orders between two dates (both included): one row per
 * order, one column per item with that order's ordered quantity. Read-only;
 * see `orderInformationReport.service`.
 * =================================================================== */
router.get('/reports/order-information', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await buildOrderInformationReport(
      req.query.business_id, req.query.from, req.query.to
    );
    sendSuccess(res, report, `${report.rows.length} order(s) for ${report.business.name}`);
  } catch (error) { next(error); }
});

/**
 * The same report as a table, for its PDF and its Excel file — drawn by the
 * renderer the KG reports use, so it looks and behaves like them.
 */
function orderInformationTable(report: OrderInformationReport): ReportTable {
  return {
    title: 'Order Information Report',
    subtitle: `${report.business.name}  ·  ${periodLabel(report.from, report.to)}  ·  ` +
      `${report.rows.length} order(s)  ·  ${report.items.length} item(s)  ·  ${report.grand_total} pcs in total`,
    highlights: [`ESTABLISHMENT: ${report.business.name.toUpperCase()}`],
    // Ordered Date and Order Number name the row; repeated if the items
    // need more than one page width.
    keyColumns: 2,
    // Every item on one page width, as asked, rather than in parts.
    fitToPage: true,
    // The Total column looks like the Total row: banded and bold.
    totalColumn: true,
    columns: [
      { label: 'Ordered Date', width: 70 },
      { label: 'Order Number', width: 110 },
      ...report.items.map((item) => ({ label: item, width: 60, align: 'right' as const })),
      { label: 'Total', width: 60, align: 'right' as const },
    ],
    rows: report.rows.map((row) => [
      row.ordered_date_label,
      row.order_number,
      ...report.items.map((item) => String(row.quantities[item] ?? 0)),
      String(row.total),
    ]),
    totalsRow: [
      'Total',
      '',
      ...report.items.map((item) => String(report.item_totals[item] ?? 0)),
      String(report.grand_total),
    ],
    footnote: 'Quantities are the pieces ordered on each order, as recorded. ' +
      'This sheet reports them; it does not recalculate them.',
  };
}

router.get('/reports/order-information.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await buildOrderInformationReport(
      req.query.business_id, req.query.from, req.query.to
    );
    const table = orderInformationTable(report);
    sendPdf(res, await renderKgReportPdf(table), `${table.title} ${report.business.name}`, report.from, report.to);
  } catch (error) { next(error); }
});

router.get('/reports/order-information.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await buildOrderInformationReport(
      req.query.business_id, req.query.from, req.query.to
    );
    const table = orderInformationTable(report);
    const book = renderKgReportXlsx(table);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${kgReportFileName(`${table.title} ${report.business.name}`, report.from, report.to, 'xlsx')}"`
    );
    res.setHeader('Content-Length', String(book.length));
    res.end(book);
  } catch (error) { next(error); }
});

/* ===================================================================
 * REGISTERED USERS
 *
 * Who is on the system, B2B and B2C, with the contacts and the identifiers
 * a reader needs to reach or to invoice them. A register rather than a
 * figure, so it takes no period: it is whatever is on file today.
 *
 * THREE REPRESENTATIONS OF ONE REPORT, all built by the same service, so
 * the count a screen shows, the PDF a reader prints and the spreadsheet an
 * office works from cannot list different people.
 * =================================================================== */

/** The rows and the counts, for the screen. */
router.get('/reports/registered-users', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await buildRegisteredUserReport();
    sendSuccess(res, report, `${report.counts.total} registered business user(s).`);
  } catch (error) { next(error); }
});

/**
 * The same report as a document.
 *
 * `inline` rather than `attachment`: the app offers Open, Print, Share and
 * Save from one downloaded file, and a viewer handed an attachment tends to
 * jump straight to a save dialog. The file NAME is still carried.
 */
router.get('/reports/registered-users.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await buildRegisteredUserReport();
    const pdf = await buildRegisteredUserPdf(report);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${registeredUserReportFileName(report, 'pdf')}"`
    );
    res.setHeader('Content-Length', String(pdf.length));
    res.end(pdf);
  } catch (error) { next(error); }
});

/** The same report as a spreadsheet. */
router.get('/reports/registered-users.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const report = await buildRegisteredUserReport();
    const book = buildRegisteredUserXlsx(report);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${registeredUserReportFileName(report, 'xlsx')}"`
    );
    res.setHeader('Content-Length', String(book.length));
    res.end(book);
  } catch (error) { next(error); }
});

/* ===================================================================
 * DAILY REPORT — one day's orders, B2B or B2C
 *
 *   /reports/daily?date=&segment=       the rows and the totals, for screen
 *   /reports/daily.pdf?date=&segment=   the same report, rendered
 *
 * BOTH BUILT BY ONE SERVICE, so the figures an Admin reads before pressing
 * Generate are the figures in the document they then share.
 *
 * The date and the segment are validated in `dailyReport.service` rather than
 * here, so a malformed request is refused by the same rule whichever entry
 * point it arrives at.
 * =================================================================== */

/** The rows and the totals, for the screen. */
router.get('/reports/daily', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { from, to } = resolveReportDateRange(
      req.query.from,
      req.query.to,
      req.query.date
    );
    const report = await buildDailyReport(
      resolveSegment(req.query.segment),
      from,
      to
    );
    sendSuccess(
      res,
      report,
      `${report.totals.order_count} ${report.segment} order(s) on ${report.date}.`
    );
  } catch (error) { next(error); }
});

/**
 * The same report as a document.
 *
 * `inline` rather than `attachment`, for the reason the registered user PDF
 * gives: the app offers Open, Print, Share and Save from one downloaded file,
 * and a viewer handed an attachment tends to jump straight to a save dialog.
 */
/*
 * DAILY BILLING FOR THE MONTH — dates down, hotels across, invoice amounts.
 *
 *   /reports/daily-billing?month=YYYY-MM        the grid, for screen
 *   /reports/daily-billing.pdf?month=YYYY-MM    the same, as a document
 *   /reports/daily-billing.xlsx?month=YYYY-MM   the same, as a worksheet
 *
 * All three from one `buildDailyBillingSheet`, whose amounts are the Daily
 * Report's invoice figures — see dailyBilling.service.
 */
router.get('/reports/daily-billing', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sheet = await buildDailyBillingSheet(resolveBillingMonth(req.query.month));
    sendSuccess(res, sheet, `Daily billing for ${sheet.month_label}`);
  } catch (error) { next(error); }
});

router.get('/reports/daily-billing.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sheet = await buildDailyBillingSheet(resolveBillingMonth(req.query.month));
    const pdf = await buildDailyBillingPdf(sheet);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${dailyBillingFileName(sheet, 'pdf')}"`);
    res.setHeader('Content-Length', String(pdf.length));
    res.end(pdf);
  } catch (error) { next(error); }
});

router.get('/reports/daily-billing.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sheet = await buildDailyBillingSheet(resolveBillingMonth(req.query.month));
    const book = buildDailyBillingXlsx(sheet);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${dailyBillingFileName(sheet, 'xlsx')}"`);
    res.setHeader('Content-Length', String(book.length));
    res.end(book);
  } catch (error) { next(error); }
});

router.get('/reports/daily.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { from, to } = resolveReportDateRange(
      req.query.from,
      req.query.to,
      req.query.date
    );
    const report = await buildDailyReport(
      resolveSegment(req.query.segment),
      from,
      to
    );
    const pdf = await buildDailyReportPdf(report);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${dailyReportFileName(report, 'pdf')}"`
    );
    res.setHeader('Content-Length', String(pdf.length));
    res.end(pdf);
  } catch (error) { next(error); }
});

/* ===================================================================
 * WHO THE SCHEDULED DAILY REPORT GOES TO
 *
 *   GET  /reports/daily/whatsapp    the saved number and the setup status
 *   PUT  /reports/daily/whatsapp    save or change it
 *   POST /reports/daily/whatsapp/test   send the report now, to test it
 *
 * SUPER ADMIN ONLY, by construction rather than by a guard written here:
 * this router is mounted inside `superAdmin.routes`, which has already
 * applied `authenticate` and `authorize('SUPER_ADMIN')` — see the note at
 * the top of this file.
 *
 * NO CREDENTIAL CROSSES THIS BOUNDARY. The status reports whether the
 * server has WhatsApp credentials as a boolean; the token and the phone
 * number id are never read here and never serialised.
 * =================================================================== */

router.get('/reports/daily/whatsapp', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const state = await readiness();
    sendSuccess(res, state, state.status);
  } catch (error) { next(error); }
});

/**
 * Saves the recipient.
 *
 * The number is validated in `dailyReportWhatsApp.service`, which throws a
 * 400 carrying the message the Super Admin should read — the same function
 * the screen's own check calls, so the two cannot disagree about what is
 * valid.
 */
router.put('/reports/daily/whatsapp', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    await setRecipient(req.body?.number ?? req.body?.whatsapp_number, authReq.user?.id ?? null);
    // The full status back, not just the number: saving one may change what
    // is still missing, and the screen should not have to ask again.
    const state = await readiness();
    sendSuccess(res, state, 'WhatsApp number saved.');
  } catch (error) { next(error); }
});

/**
 * Sends the report now, to the saved number.
 *
 * So a Super Admin can prove the whole chain — number, template, Meta
 * credentials — without waiting for tomorrow morning. It sends YESTERDAY's
 * report by default, which is what the schedule sends, so a successful test
 * is evidence about the real thing rather than about a different document.
 *
 * 200 EVEN WHEN META REFUSES. The request succeeded; the send did not, and
 * the reason belongs on screen rather than in a 500 the app renders as
 * "something went wrong".
 */
router.post('/reports/daily/whatsapp/test', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { from, to } = resolveReportDateRange(req.query.from, req.query.to, req.query.date);
    const state = await readiness();
    const outcome = await sendDailyReportNow({
      from,
      to,
      // The screen sends the segment it is showing. Falling back to the
      // FIRST configured one rather than to a fixed B2B: a deployment that
      // sends only B2C should test B2C.
      segment: req.query.segment ? resolveSegment(req.query.segment) : state.segments[0],
    });
    sendSuccess(
      res,
      outcome,
      outcome.sent
        ? `Sent to +${outcome.recipient}.`
        : outcome.reason || 'The report could not be sent.'
    );
  } catch (error) { next(error); }
});

/* ===================================================================
 * GATE PASS — one business, one day
 *
 *   /reports/gate-pass?businessId=&date=        the rows, for screen
 *   /reports/gate-pass.pdf?businessId=&date=    the same, as a document
 *   /reports/gate-pass.xlsx?businessId=&date=   the same, as a worksheet
 *
 * SUPER ADMIN ONLY, inherited from where this router is mounted. The
 * Sorter has its own PDF-only route in `sorter.routes`, behind its own
 * guard; both call the SAME `buildGatePass`, so the two sides cannot
 * produce different figures for the same business and day.
 *
 * The business list the picker uses is `/reports/kg/businesses`, which
 * already lists every business with orders.
 *
 * `date` defaults to today in business time when omitted.
 * =================================================================== */

/** The rows and the totals, so the screen can show them before exporting. */
router.get('/reports/gate-pass', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pass = await buildGatePass(req.query.businessId, req.query.date);
    sendSuccess(
      res,
      pass,
      `${pass.rows.length} item(s) for ${pass.establishment_name} on ${pass.date_label}.`
    );
  } catch (error) { next(error); }
});

/**
 * As a document.
 *
 * `inline`, for the reason the other report PDFs give: the app offers
 * Open, Print, Share and Save from one downloaded file, and a viewer
 * handed an attachment tends to jump straight to a save dialog.
 */
router.get('/reports/gate-pass.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pass = await buildGatePass(req.query.businessId, req.query.date);
    const pdf = await buildGatePassPdf(pass);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${gatePassFileName(pass, 'pdf')}"`);
    res.setHeader('Content-Length', String(pdf.length));
    res.end(pdf);
  } catch (error) { next(error); }
});

/**
 * As a worksheet.
 *
 * `attachment` here and not `inline`: no mobile viewer renders a
 * spreadsheet in place, so the only useful outcome is a saved file — the
 * same choice the registered-user export makes.
 */
router.get('/reports/gate-pass.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pass = await buildGatePass(req.query.businessId, req.query.date);
    const book = buildGatePassXlsx(pass);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${gatePassFileName(pass, 'xlsx')}"`);
    res.setHeader('Content-Length', String(book.length));
    res.end(book);
  } catch (error) { next(error); }
});

export default router;
