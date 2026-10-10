import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { buildDailyReport, DailyReportRow } from './dailyReport.service';
import { THEME, drawPageWatermark } from './pdfTheme';

/**
 * ===================================================================
 * DAILY BILLING FOR THE MONTH — dates down, hotels across
 * ===================================================================
 *
 * The layout of the hand-kept "DAILY BILLING FOR THE MONTH OF SEP-26" sheet:
 *
 *   SR | DATE       | COMFORT INN | COMFORT INN G | ... | TOTAL
 *    1 | 01.09.2026 |         908 |            46 | ... |  4769
 *   ...
 *      | TOTAL      |       26701 |           ... | ... | 95929
 *
 * EVERY CELL IS THE INVOICE AMOUNT. Each order's billed Total comes from
 * `buildDailyReport`, which takes it from the invoice the order was billed
 * on — after any discount, with CGST/SGST and the invoice's rounding — so a
 * hotel's day here is exactly its daily invoice. Orders not invoiced yet are
 * priced with the invoice formula and no discount, the same as the Daily
 * Report. Nothing is calculated a second time here; this only adds up.
 *
 * ONE COLUMN PER HOTEL AND LAUNDRY TYPE. A hotel whose guest laundry is
 * billed separately gets a second column with " G" after its name, as on
 * the sheet (COMFORT INN / COMFORT INN G). A hotel with only one type keeps
 * its plain name.
 *
 * Business orders only — direct customer orders are not hotel billing.
 * Cancelled orders are excluded, as everywhere.
 */

export interface DailyBillingColumn {
  /** `<businessId>:<laundryType>` */
  key: string;
  label: string;
}

export interface DailyBillingDay {
  sr_no: number;
  /** YYYY-MM-DD */
  date: string;
  /** 01.09.2026, as on the sheet. */
  date_label: string;
  /** Keyed by column key. Only columns with billing that day are present. */
  amounts: Record<string, number>;
  total: number;
}

export interface DailyBillingSheet {
  /** YYYY-MM */
  month: string;
  /** SEP-26 */
  month_label: string;
  from: string;
  to: string;
  columns: DailyBillingColumn[];
  days: DailyBillingDay[];
  column_totals: Record<string, number>;
  grand_total: number;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const money = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

/** Whole rupees, as the sheet (and the invoice Total) prints them. */
export const rupees = (value: number) => Math.sign(value) * Math.round(Math.abs(value));

export function resolveBillingMonth(input: unknown): string {
  const month = String(input ?? '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new AppError('Please choose a month (YYYY-MM).', 400);
  }
  return month;
}

export async function buildDailyBillingSheet(month: string): Promise<DailyBillingSheet> {
  const [year, mon] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const from = `${month}-01`;
  const to = `${month}-${String(lastDay).padStart(2, '0')}`;

  // Both segments, so every business is on the sheet; the invoice figures
  // per order come from the Daily Report, unchanged.
  const [b2b, b2c] = await Promise.all([
    buildDailyReport('B2B', from, to),
    buildDailyReport('B2C', from, to),
  ]);
  const rows: DailyReportRow[] = [...b2b.rows, ...b2c.rows].filter((r) => !!r.business_id);

  // Which laundry types each business has this month, to decide the " G" columns.
  const typesByBusiness = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  for (const r of rows) {
    const id = String(r.business_id);
    names.set(id, r.establishment_name);
    if (!typesByBusiness.has(id)) typesByBusiness.set(id, new Set());
    typesByBusiness.get(id)!.add(r.laundry_type === 'guest' ? 'guest' : 'hotel');
  }

  const columnFor = (r: DailyReportRow) => `${r.business_id}:${r.laundry_type === 'guest' ? 'guest' : 'hotel'}`;

  const columns: DailyBillingColumn[] = [];
  for (const [id, types] of typesByBusiness) {
    const name = String(names.get(id) || '').toUpperCase();
    for (const type of ['hotel', 'guest']) {
      if (!types.has(type)) continue;
      const split = types.size > 1 && type === 'guest';
      columns.push({ key: `${id}:${type}`, label: split ? `${name} G` : name });
    }
  }
  columns.sort((a, b) => a.label.localeCompare(b.label));

  const byDay = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const day = byDay.get(r.date) || {};
    const key = columnFor(r);
    day[key] = money((day[key] || 0) + Number(r.total || 0));
    byDay.set(r.date, day);
  }

  const column_totals: Record<string, number> = {};
  for (const c of columns) column_totals[c.key] = 0;

  const days: DailyBillingDay[] = [];
  for (let d = 1; d <= lastDay; d += 1) {
    const dd = String(d).padStart(2, '0');
    const date = `${month}-${dd}`;
    const amounts = byDay.get(date) || {};
    let total = 0;
    for (const c of columns) {
      if (amounts[c.key]) {
        total = money(total + amounts[c.key]);
        column_totals[c.key] = money(column_totals[c.key] + amounts[c.key]);
      }
    }
    days.push({
      sr_no: d,
      date,
      date_label: `${dd}.${String(mon).padStart(2, '0')}.${year}`,
      amounts,
      total,
    });
  }

  return {
    month,
    month_label: `${MONTHS[mon - 1]}-${String(year).slice(-2)}`,
    from,
    to,
    columns,
    days,
    column_totals,
    grand_total: money(days.reduce((s, d) => s + d.total, 0)),
  };
}

export function dailyBillingFileName(sheet: DailyBillingSheet, ext: 'pdf' | 'xlsx'): string {
  return `Daily_Billing_${sheet.month_label}.${ext}`;
}

/** The grid as rows of printable cells, shared by the PDF and the sheet. */
function grid(sheet: DailyBillingSheet): { header: string[]; body: (string | number)[][]; foot: (string | number)[] } {
  const header = ['SR', 'DATE', ...sheet.columns.map((c) => c.label), 'TOTAL'];
  const body = sheet.days.map((d) => [
    d.sr_no,
    d.date_label,
    // Blank where the hotel had no billing that day, as on the sheet.
    ...sheet.columns.map((c) => (d.amounts[c.key] ? rupees(d.amounts[c.key]) : '')),
    rupees(d.total),
  ]);
  const foot = [
    '',
    'TOTAL',
    ...sheet.columns.map((c) => rupees(sheet.column_totals[c.key] || 0)),
    rupees(sheet.grand_total),
  ];
  return { header, body, foot };
}

export function buildDailyBillingXlsx(sheet: DailyBillingSheet): Buffer {
  const { header, body, foot } = grid(sheet);
  const ws = XLSX.utils.aoa_to_sheet([
    [`DAILY BILLING FOR THE MONTH OF ${sheet.month_label}`],
    [config.COMPANY_LEGAL_NAME],
    [],
    header,
    ...body,
    foot,
  ]);
  ws['!cols'] = header.map((_, i) => ({ wch: i === 0 ? 5 : i === 1 ? 12 : 16 }));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, ws, `Billing ${sheet.month_label}`);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function buildDailyBillingPdf(sheet: DailyBillingSheet): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const MARGIN = 20;
    const pdf = new PDFDocument({ size: 'A4', layout: 'landscape', margin: MARGIN, autoFirstPage: false });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.on('pageAdded', () => {
      try { drawPageWatermark(pdf); } catch { /* the mark never costs the report */ }
    });
    pdf.addPage();

    const { header, body, foot } = grid(sheet);
    const left = MARGIN;
    const available = pdf.page.width - MARGIN * 2;
    // SR and DATE fixed; every hotel and the TOTAL share the rest.
    const SR_W = 24;
    const DATE_W = 58;
    const valueW = (available - SR_W - DATE_W) / Math.max(1, header.length - 2);
    const widths = header.map((_, i) => (i === 0 ? SR_W : i === 1 ? DATE_W : valueW));
    const tableW = widths.reduce((s, w) => s + w, 0);
    const ROW_H = 14;
    const headFont = valueW < 45 ? 5.5 : valueW < 60 ? 6.5 : 7.5;
    const bodyFont = valueW < 45 ? 6.5 : 7.5;

    pdf.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(13)
      .text(`DAILY BILLING FOR THE MONTH OF ${sheet.month_label}`, left, MARGIN, { width: tableW, align: 'center' });
    pdf.font('Helvetica').fontSize(8).fillColor(THEME.MUTED)
      .text(`${config.COMPANY_LEGAL_NAME} · Invoice amounts after discount, incl. GST, in rupees`,
        left, pdf.y + 2, { width: tableW, align: 'center' });
    let y = pdf.y + 8;

    const drawRow = (cells: (string | number)[], top: number, opts: { bold?: boolean; fill?: string; font: number; height: number }) => {
      if (opts.fill) pdf.rect(left, top, tableW, opts.height).fill(opts.fill);
      let x = left;
      pdf.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.font).fillColor(THEME.TEXT);
      cells.forEach((cell, i) => {
        pdf.rect(x, top, widths[i], opts.height).lineWidth(0.4).strokeColor('#9AA3AE').stroke();
        const text = String(cell);
        pdf.fillColor(THEME.TEXT).text(text, x + 2, top + 3, {
          width: widths[i] - 4,
          align: i >= 2 || i === 0 ? 'right' : 'left',
          lineBreak: i >= 2 && opts.height > ROW_H, // only the header wraps
          ellipsis: true,
          height: opts.height - 3,
        });
        x += widths[i];
      });
    };

    const HEAD_H = 26;
    const head = () => {
      drawRow(header, y, { bold: true, fill: THEME.BAND, font: headFont, height: HEAD_H });
      y += HEAD_H;
    };
    head();

    for (const row of body) {
      if (y + ROW_H > pdf.page.height - MARGIN - ROW_H) {
        pdf.addPage();
        y = MARGIN;
        head();
      }
      drawRow(row, y, { font: bodyFont, height: ROW_H });
      y += ROW_H;
    }
    drawRow(foot, y, { bold: true, fill: THEME.BAND, font: bodyFont, height: ROW_H + 2 });

    pdf.end();
  });
}
