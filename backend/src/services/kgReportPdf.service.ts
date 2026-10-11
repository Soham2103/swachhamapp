import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import {
  THEME, LOGO_SIZE, logoPath, drawPageWatermark, safeFileNamePart,
} from './pdfTheme';

/**
 * Renders a KG report to PDF, on the server.
 *
 * ONE RENDERER FOR EVERY KG REPORT. All four are tables — three grids and one
 * day-wise list — so they are drawn by the same code from the same shape
 * rather than by four layouts that would drift apart. The caller hands over
 * finished strings; nothing here reads the database and nothing here adds up.
 *
 * IT FORMATS, IT DOES NOT CALCULATE. Every figure printed, including the
 * totals row, arrives already computed by the report service. A number on the
 * page is therefore the same number the screen shows, by construction.
 *
 * The chrome — palette, logo, watermark — comes from `pdfTheme`, shared with
 * the invoice and the Order Summary, so the documents read as one family.
 */

const MARGIN = 20;
/** Shortest a body row is drawn; rows with wrapped names grow from here. */
const ROW_MIN_H = 16;
/** Shortest the heading band is drawn; wrapped headings grow from here. */
const HEAD_MIN_H = 20;
/** Room the footer note needs, measured from what it draws. */
const FOOT_H = 30;
/** Inner padding on either side of every cell. */
const PAD_X = 4;
const PAD_Y = 4;
/** Body, totals and heading type sizes. */
const BODY_PT = 7.5;
const HEAD_PT = 7;
/** A figure is shrunk to fit its column, never cut, and never below this. */
const MIN_PT = 5;
/** The smallest type a fit-to-page table steps down to. */
const FIT_MIN_PT = 4;
/** Narrowest a figure column is ever drawn, so it stays readable. */
const MIN_VALUE_W = 26;
/** Column rules, the same soft grey-green the Order Summary uses. */
const GRID_LINE = '#C3CEC8';

const PORTRAIT_W = 595.28;
const LANDSCAPE_W = 841.89;

/** A column of the table, and how its cells are aligned. */
export interface ReportColumn {
  label: string;
  /**
   * Points. For a text column it is the widest the column is allowed to be
   * (long names wrap inside it); figure columns are sized from the figures
   * they actually hold, so this is only a hint for them.
   */
  width: number;
  align?: 'left' | 'right';
}

export interface ReportTable {
  /** What the document is: 'Hotel-wise Monthly KG', and so on. */
  title: string;
  /** Who and what window it covers, printed under the title. */
  subtitle: string;
  /** Filter highlights (e.g. ESTABLISHMENT: LOTUS) drawn as green banner boxes. */
  highlights?: string[];
  columns: ReportColumn[];
  /** Already formatted — the renderer prints these strings verbatim. */
  rows: string[][];
  /** The banded row at the foot, when the report has one. */
  totalsRow?: string[];
  /**
   * How many leading columns name the row (Hotel Name, Item Name). When the
   * table is too wide for one page width it is printed in parts, and these
   * columns are repeated at the left of every part so each row can still be
   * read on its own. Defaults to 1.
   */
  keyColumns?: number;
  /**
   * The note printed under the table. Omitted on every KG report, which
   * keeps the KG wording; another report sharing this renderer states its own.
   */
  footnote?: string;
  /**
   * Keep every column on one page width (landscape), shrinking the type to
   * fit, instead of printing a wide table in parts. Off for the KG reports.
   */
  fitToPage?: boolean;
  /**
   * The last column is a row total: drawn banded and bold like the totals
   * row. Off for the KG reports.
   */
  totalColumn?: boolean;
}

/**
 * Renders a KG report table.
 *
 * LAYOUT, IN ORDER:
 *  1. Every column is measured from what it will actually print — figures
 *     at their own width, names up to the column's allowed width (longer
 *     names wrap onto a second line rather than being cut).
 *  2. Portrait if that fits, landscape if not.
 *  3. If even landscape is too narrow for every column at a readable size,
 *     the figure columns are split into parts of about equal size, each
 *     printed with the row names repeated on the left and the Total column
 *     in the last part — never squeezed until the figures overlap.
 *  4. Every part is stretched to the page width, ruled with a vertical line
 *     between every column, and its heading repeated on each new page.
 */
export function renderKgReportPdf(table: ReportTable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: MARGIN, autoFirstPage: false });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    try {
      layOut(doc, table);
    } catch (error) {
      reject(error);
      return;
    }
    doc.end();
  });
}

function layOut(doc: PDFKit.PDFDocument, table: ReportTable): void {
  const columns = table.columns;
  const count = columns.length;
  const cellOf = (row: string[] | undefined, index: number) => String(row?.[index] ?? '');
  const isRight = (index: number) => columns[index].align === 'right';

  // ---- 1. Measure every column ----
  const widestWord = (text: string) =>
    text.split(/\s+/).reduce((max, word) => Math.max(max, doc.widthOfString(word)), 0);

  /** Cell padding; a fit-to-page table that is still too wide tightens it. */
  let padX = PAD_X;

  /**
   * Every column's narrowest readable width at the given type sizes.
   * `ratio` scales the fixed floors with the type, for a fit-to-page table.
   */
  const measure = (bodyPt: number, headPt: number, ratio: number) => columns.map((column, index) => {
    doc.font('Helvetica-Bold').fontSize(headPt);
    // A heading may wrap, but a single word of it should not be broken.
    const headWord = Math.min(widestWord(column.label), 70 * ratio) + padX * 2;

    if (isRight(index)) {
      doc.font('Helvetica').fontSize(bodyPt);
      let widest = 0;
      for (const row of table.rows) widest = Math.max(widest, doc.widthOfString(cellOf(row, index)));
      doc.font('Helvetica-Bold');
      if (table.totalsRow) widest = Math.max(widest, doc.widthOfString(cellOf(table.totalsRow, index)));
      return Math.ceil(Math.max(MIN_VALUE_W * ratio, headWord, widest + padX * 2));
    }

    // A text column: as wide as its longest entry, up to the caller's limit.
    doc.font('Helvetica').fontSize(bodyPt);
    let natural = 0;
    let longestWord = 0;
    for (const row of table.rows) {
      const text = cellOf(row, index);
      natural = Math.max(natural, doc.widthOfString(text));
      longestWord = Math.max(longestWord, widestWord(text));
    }
    doc.font('Helvetica-Bold');
    if (table.totalsRow) natural = Math.max(natural, doc.widthOfString(cellOf(table.totalsRow, index)));
    const cap = Math.max(40 * ratio, column.width * ratio);
    const wanted = Math.max(natural, Math.min(longestWord, cap)) + padX * 2;
    return Math.ceil(Math.max(40 * ratio, headWord, Math.min(wanted, cap)));
  });

  let bodyPt = BODY_PT;
  let headPt = HEAD_PT;
  let minWidths = measure(bodyPt, headPt, 1);

  /*
   * FIT TO ONE PAGE WIDTH, when the table asks for it: rather than printing
   * in parts, the type steps down until every column fits across a
   * landscape page; past the smallest readable size the columns themselves
   * are narrowed to fit (figures then shrink to fit their cells).
   */
  if (table.fitToPage) {
    const landscapeRoom = LANDSCAPE_W - MARGIN * 2;
    const total = () => minWidths.reduce((a, b) => a + b, 0);
    if (total() > landscapeRoom) {
      padX = 2.5;
      minWidths = measure(bodyPt, headPt, 1);
    }
    while (total() > landscapeRoom && bodyPt > FIT_MIN_PT) {
      bodyPt = Math.max(FIT_MIN_PT, bodyPt - 0.25);
      headPt = Math.max(FIT_MIN_PT, bodyPt - 0.5);
      minWidths = measure(bodyPt, headPt, bodyPt / BODY_PT);
    }
  }

  // ---- 2 & 3. Page, and parts when one page width is not enough ----
  const sum = (indexes: number[]) => indexes.reduce((total, i) => total + minWidths[i], 0);
  const all = columns.map((_, i) => i);
  const portraitW = PORTRAIT_W - MARGIN * 2;
  const landscapeW = LANDSCAPE_W - MARGIN * 2;
  const layout: 'portrait' | 'landscape' = sum(all) <= portraitW ? 'portrait' : 'landscape';
  const pageW = layout === 'portrait' ? portraitW : landscapeW;

  const keyCount = Math.max(0, Math.min(count - 1, table.keyColumns ?? 1));
  const keys = all.slice(0, keyCount);
  const values = all.slice(keyCount);

  let parts: number[][] = [all];
  if (!table.fitToPage && sum(all) > pageW && values.length > 1) {
    const room = pageW - sum(keys);
    // How many parts the figures need, packed greedily…
    let needed = 1;
    let used = 0;
    for (const i of values) {
      if (used > 0 && used + minWidths[i] > room) { needed += 1; used = 0; }
      used += minWidths[i];
    }
    // …then shared out evenly, so no part is a lonely column or two.
    for (let n = needed; n <= values.length; n += 1) {
      const size = Math.ceil(values.length / n);
      const split: number[][] = [];
      for (let start = 0; start < values.length; start += size) {
        split.push(values.slice(start, start + size));
      }
      if (split.every((part) => sum(part) <= room)) {
        parts = split.map((part) => [...keys, ...part]);
        break;
      }
    }
  }

  // ---- 4. Draw ----
  doc.on('pageAdded', () => drawPageWatermark(doc));
  doc.addPage({ size: 'A4', layout, margin: MARGIN });

  const left = MARGIN;
  const right = doc.page.width - MARGIN;
  const width = right - left;
  const bottomLimit = () => doc.page.height - MARGIN - FOOT_H;

  // Title band
  doc.rect(left, MARGIN, width, 24).fill(THEME.PRIMARY);
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(13)
    .text(table.title, left, MARGIN + 6, { width, align: 'center' });

  let y = MARGIN + 34;

  const logo = logoPath();
  if (logo) {
    try {
      doc.image(logo, left, y, { fit: [LOGO_SIZE, LOGO_SIZE] });
    } catch {
      // A missing or unreadable mark must never cost the report.
    }
  }

  const textX = left + (logo ? LOGO_SIZE + 12 : 0);
  doc.fillColor(THEME.TEXT).font('Helvetica').fontSize(9)
    .text(table.subtitle, textX, y + 4, { width: width - (textX - left) });
  y = Math.max(doc.y, y + (logo ? LOGO_SIZE : 0));

  // Filter highlights (green banner boxes)
  if (table.highlights && table.highlights.length > 0) {
    y += 6;
    for (const hl of table.highlights) {
      const BANNER_H = 18;
      doc.rect(textX, y, width - (textX - left), BANNER_H).fill('#E8F3EC');
      doc.rect(textX, y, 4, BANNER_H).fill('#2B6B4C');
      doc.fillColor('#2B6B4C').font('Helvetica-Bold').fontSize(8.5)
        .text(hl, textX + 10, y + 4, { width: width - (textX - left) - 14, lineBreak: false, ellipsis: true });
      y += BANNER_H + 4;
    }
  }

  y += 4;
  doc.moveTo(left, y).lineTo(right, y).strokeColor(THEME.PRIMARY).lineWidth(1).stroke();
  y += 10;

  parts.forEach((part, partIndex) => {
    // Stretch this part to the page width, keeping the measured proportions.
    const natural = sum(part);
    const stretch = width / Math.max(1, natural);
    const widths = part.map((i) => minWidths[i] * stretch);
    const xs: number[] = [];
    let edge = left;
    for (const w of widths) { xs.push(edge); edge += w; }
    const tableW = edge - left;

    /** Measured height of a text in a column of this part. */
    const textHeight = (text: string, w: number) =>
      text === '' ? 0 : doc.heightOfString(text, { width: Math.max(4, w - padX * 2) });

    /** One cell: text columns wrap, figures shrink to fit; nothing is cut. */
    const drawCell = (
      text: string, k: number, top: number, rowH: number, bold: boolean, size: number, color: string
    ) => {
      if (text === '') return;
      const index = part[k];
      const inner = Math.max(4, widths[k] - padX * 2);
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor(color);
      if (isRight(index)) {
        let pt = size;
        doc.fontSize(pt);
        // A fit-to-page table may go smaller still, rather than overlap.
        const floor = table.fitToPage ? Math.min(MIN_PT, size * 0.5) : Math.min(MIN_PT, size * 0.75);
        while (pt > floor && doc.widthOfString(text) > inner) {
          pt -= 0.25;
          doc.fontSize(pt);
        }
        const h = doc.currentLineHeight();
        doc.text(text, xs[k] + padX, top + (rowH - h) / 2, {
          width: inner, align: 'right', lineBreak: false,
        });
      } else {
        doc.fontSize(size);
        const h = doc.heightOfString(text, { width: inner });
        doc.text(text, xs[k] + padX, top + Math.max(PAD_Y, (rowH - h) / 2), {
          width: inner, align: 'left',
        });
      }
    };

    // Heading band height, measured from the wrapped labels.
    doc.font('Helvetica-Bold').fontSize(headPt);
    const headH = Math.max(
      HEAD_MIN_H,
      ...part.map((index, k) => textHeight(columns[index].label, widths[k]) + PAD_Y * 2)
    );

    /** The vertical rules of the stretch of table drawn on this page. */
    let segTop = y;
    const closeSegment = (bottom: number) => {
      if (bottom <= segTop) return;
      doc.save();
      doc.strokeColor(GRID_LINE).lineWidth(0.5);
      for (let k = 1; k < xs.length; k += 1) {
        doc.moveTo(xs[k], segTop).lineTo(xs[k], bottom).stroke();
      }
      doc.strokeColor(THEME.RULE).lineWidth(0.75);
      doc.rect(left, segTop, tableW, bottom - segTop).stroke();
      doc.restore();
    };

    const head = () => {
      segTop = y;
      doc.rect(left, y, tableW, headH).fill(THEME.PRIMARY);
      doc.font('Helvetica-Bold').fontSize(headPt);
      part.forEach((index, k) => {
        const label = columns[index].label;
        const inner = Math.max(4, widths[k] - padX * 2);
        const h = doc.heightOfString(label, { width: inner });
        doc.fillColor('#FFFFFF').text(label, xs[k] + padX, y + (headH - h) / 2, {
          width: inner, align: isRight(index) ? 'right' : 'left',
        });
      });
      y += headH;
    };

    const newPage = () => {
      closeSegment(y);
      doc.addPage({ size: 'A4', layout, margin: MARGIN });
      y = MARGIN;
    };

    // A caption naming the part, when the table is printed in parts.
    if (parts.length > 1) {
      // Named by its figure columns; the closing Total column is not one of them.
      const named = part.slice(keyCount).filter((i, _k, list) => !(i === count - 1 && list.length > 1));
      const first = columns[named[0]]?.label ?? '';
      const last = columns[named[named.length - 1]]?.label ?? '';
      const caption = `Part ${partIndex + 1} of ${parts.length}:  ${first}${first !== last ? `  to  ${last}` : ''}`;
      if (y + 14 + headH + ROW_MIN_H * 2 > bottomLimit()) { doc.addPage({ size: 'A4', layout, margin: MARGIN }); y = MARGIN; }
      doc.fillColor(THEME.PRIMARY).font('Helvetica-Bold').fontSize(8.5)
        .text(caption, left, y, { width, lineBreak: false, ellipsis: true });
      y += 14;
    } else if (y + headH + ROW_MIN_H * 2 > bottomLimit()) {
      doc.addPage({ size: 'A4', layout, margin: MARGIN });
      y = MARGIN;
    }

    head();

    const rowHeight = (row: string[] | undefined, bold: boolean) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bodyPt);
      let h = ROW_MIN_H;
      part.forEach((index, k) => {
        if (!isRight(index)) h = Math.max(h, textHeight(cellOf(row, index), widths[k]) + PAD_Y * 2);
      });
      return Math.ceil(h);
    };

    table.rows.forEach((row, rowIndex) => {
      const h = rowHeight(row, false);
      if (y + h > bottomLimit()) { newPage(); head(); }
      if (rowIndex % 2 === 1) doc.rect(left, y, tableW, h).fill(THEME.ZEBRA);
      // A totals column is banded and bold, exactly like the totals row.
      const isTotalCol = (index: number) => table.totalColumn === true && index === count - 1;
      part.forEach((index, k) => {
        if (isTotalCol(index)) doc.rect(xs[k], y, widths[k], h).fill(THEME.BAND);
      });
      part.forEach((index, k) =>
        drawCell(cellOf(row, index), k, y, h, isTotalCol(index), bodyPt, THEME.TEXT));
      y += h;
      doc.strokeColor(THEME.RULE).lineWidth(0.5).moveTo(left, y).lineTo(left + tableW, y).stroke();
    });

    // Totals, banded the way the grids band them on screen
    if (table.totalsRow) {
      const h = rowHeight(table.totalsRow, true) + 2;
      if (y + h > bottomLimit()) { newPage(); head(); }
      doc.rect(left, y, tableW, h).fill(THEME.BAND);
      part.forEach((index, k) => drawCell(cellOf(table.totalsRow, index), k, y, h, true, bodyPt, THEME.TEXT));
      y += h;
      doc.strokeColor(THEME.PRIMARY).lineWidth(1).moveTo(left, y).lineTo(left + tableW, y).stroke();
    }

    closeSegment(y);
    y += 14;
  });

  if (y + 25 > bottomLimit()) {
    doc.addPage({ size: 'A4', layout, margin: MARGIN });
    y = MARGIN;
  }

  doc.fillColor(THEME.MUTED).font('Helvetica').fontSize(7.5)
    .text(
      table.footnote ??
        'Weights are the kilograms already recorded against the orders in the period stated above. ' +
          'This sheet reports them; it does not recalculate them.',
      left, y, { width }
    );
}

/**
 * `Hotel-wise_Monthly_KG_2026-01-01_to_2026-12-31.pdf`.
 *
 * The same shape the other documents are named in, so a folder of downloads
 * sorts together and the period is visible without opening anything.
 */
export function kgReportFileName(title: string, from: string, to: string, ext: 'pdf' | 'xlsx' = 'pdf'): string {
  return `${safeFileNamePart(title) || 'KG_Report'}_${from}_to_${to}.${ext}`;
}

/** '12.500' -> 12.5 with the format '0.000'; anything else stays text. */
function asSheetValue(text: string): { v: string | number; z?: string } {
  const match = /^-?\d+(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return { v: text };
  const decimals = match[1]?.length ?? 0;
  return { v: Number(text), z: decimals > 0 ? `0.${'0'.repeat(decimals)}` : '0' };
}

/**
 * The SAME table as a worksheet.
 *
 * Built from the very `ReportTable` the PDF is drawn from — so the rows, the
 * order, the totals and the filters stated at the top are identical. Figures
 * are written as numbers (with the decimals the report prints), so they can
 * be added up and sorted in Excel.
 */
export function renderKgReportXlsx(table: ReportTable): Buffer {
  const header = table.columns.map((column) => column.label);
  const toRow = (row: string[]) => table.columns.map((column, i) => {
    const text = String(row[i] ?? '');
    return column.align === 'right' ? asSheetValue(text).v : text;
  });

  const top: Array<Array<string | number>> = [[table.title], [table.subtitle]];
  for (const hl of table.highlights ?? []) top.push([hl]);
  top.push([]);

  const body = table.rows.map(toRow);
  const aoa: Array<Array<string | number>> = [...top, header, ...body];
  if (table.totalsRow) aoa.push(toRow(table.totalsRow));

  const ws = XLSX.utils.aoa_to_sheet(aoa);

  // Keep each figure's printed decimals as the cell's number format.
  const firstDataRow = top.length + 1;
  const sources = [...table.rows, ...(table.totalsRow ? [table.totalsRow] : [])];
  sources.forEach((row, r) => {
    table.columns.forEach((column, c) => {
      if (column.align !== 'right') return;
      const { z } = asSheetValue(String(row[c] ?? ''));
      const ref = XLSX.utils.encode_cell({ r: firstDataRow + r, c });
      if (z && ws[ref]) ws[ref].z = z;
    });
  });

  ws['!cols'] = table.columns.map((column, c) => {
    const longest = Math.max(
      column.label.length,
      ...sources.map((row) => String(row[c] ?? '').length)
    );
    return { wch: Math.min(48, Math.max(8, longest + 2)) };
  });

  const book = XLSX.utils.book_new();
  const sheetName = (table.title.replace(/[\\/?*[\]:]/g, ' ').trim() || 'KG Report').slice(0, 31);
  XLSX.utils.book_append_sheet(book, ws, sheetName);
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
