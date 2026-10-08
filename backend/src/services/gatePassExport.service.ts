import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import { config } from '../config/env';
import { THEME, LOGO_SIZE, logoPath, drawPageWatermark } from './pdfTheme';
import { GatePass, GatePassRow } from './gatePass.service';

/**
 * THE GATE PASS, AS A DOCUMENT AND AS A WORKSHEET.
 *
 * BOTH ARE RENDERED FROM ONE BUILT PASS, never from a query of their own.
 * `gatePass.service` decides what the rows are, exactly once, and these two
 * print them — which is what makes "the PDF and the Excel must match" true
 * by construction rather than by two pieces of SQL happening to agree.
 *
 * EIGHT COLUMNS, IN THE ORDER THEY WERE ASKED FOR:
 *
 *   Sr. No. | Description | Opening Balance | Proceed Quantity |
 *   Balanced Total | Soiled Received | Closing Balance | Remark
 *
 * A4 LANDSCAPE. Eight columns, of which one is a free-text item name and
 * one is a Remark wide enough to write in by hand, do not fit a portrait
 * page without squeezing the description to the point of truncating every
 * row. The Daily Report stays portrait because it has six narrow ones.
 *
 * THE REMARK COLUMN IS DRAWN EMPTY AND WIDE, on purpose: it is filled in
 * with a pen at the gate, so it needs the room more than it needs content.
 */

const MARGIN = 28;
const PAGE = { size: 'A4' as const, layout: 'landscape' as const };

interface Column {
  head: string;
  /** Points, before scaling. The proportion is what matters. */
  width: number;
  align: 'left' | 'right';
  value: (row: GatePassRow) => string;
  /** The column's total, when one makes sense. Sr. No. and Remark have none. */
  total?: (pass: GatePass) => string;
}

const COLUMNS: Column[] = [
  { head: 'Sr. No.', width: 42, align: 'left', value: (r) => String(r.sr_no) },
  // The only free text on the line, and the column a reader scans down.
  { head: 'Description', width: 190, align: 'left', value: (r) => r.description },
  {
    head: 'Opening Balance', width: 78, align: 'right',
    value: (r) => String(r.opening_balance),
    total: (p) => String(p.totals.opening_balance),
  },
  {
    head: 'Proceed Quantity', width: 78, align: 'right',
    value: (r) => String(r.proceed_quantity),
    total: (p) => String(p.totals.proceed_quantity),
  },
  {
    head: 'Balanced Total', width: 74, align: 'right',
    value: (r) => String(r.balanced_total),
    total: (p) => String(p.totals.balanced_total),
  },
  {
    head: 'Soiled Received', width: 74, align: 'right',
    value: (r) => String(r.soiled_received),
    total: (p) => String(p.totals.soiled_received),
  },
  {
    head: 'Closing Balance', width: 78, align: 'right',
    value: (r) => String(r.closing_balance),
    total: (p) => String(p.totals.closing_balance),
  },
  // Blank by design — see the note at the top.
  { head: 'Remark', width: 150, align: 'left', value: (r) => r.remark },
];

/* ===================================================================
 * PDF
 * =================================================================== */

export function buildGatePassPdf(pass: GatePass): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    /*
     * `autoFirstPage: false` then an explicit addPage, so the watermark
     * listener is attached BEFORE the first page exists — `pageAdded` does
     * not fire for a page created during construction, which is how a first
     * page comes out unmarked. The same arrangement as every other document
     * in this folder.
     */
    const pdf = new PDFDocument({ ...PAGE, margin: MARGIN, autoFirstPage: false });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.on('pageAdded', () => drawPageWatermark(pdf));
    pdf.addPage();

    const available = pdf.page.width - MARGIN * 2;
    const declared = COLUMNS.reduce((sum, c) => sum + c.width, 0);
    const scale = available / declared;
    const cols = COLUMNS.map((c) => ({ ...c, width: Math.floor(c.width * scale) }));

    const left = MARGIN;
    const tableWidth = cols.reduce((sum, c) => sum + c.width, 0);

    /*
     * TRUNCATED HERE RATHER THAN BY PDFKit: `lineBreak: false` with
     * `ellipsis` still lets a long name wrap, and the second line is drawn
     * over the row beneath, so every row after it reads against the wrong
     * item.
     */
    const fit = (text: string, width: number): string => {
      const usable = width - 8;
      if (pdf.widthOfString(text) <= usable) return text;
      let cut = text;
      while (cut.length > 1 && pdf.widthOfString(`${cut}...`) > usable) {
        cut = cut.slice(0, -1);
      }
      return `${cut}...`;
    };

    /* ---- Header: the mark, SWACHHAM, who and when ---- */
    const logo = logoPath();
    if (logo) {
      try {
        pdf.image(logo, left, MARGIN, { fit: [LOGO_SIZE, LOGO_SIZE] });
      } catch {
        // A missing or unreadable mark must not cost the document.
      }
    }

    const textLeft = left + (logo ? LOGO_SIZE + 14 : 0);
    pdf.fillColor(THEME.PRIMARY).font('Helvetica-Bold').fontSize(16)
      .text(config.COMPANY_LEGAL_NAME, textLeft, MARGIN + 4);
    pdf.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(12)
      .text('Gate Pass', textLeft, pdf.y + 2);

    /*
     * The serial, the establishment and the date on one line, because those
     * three together are what identifies the sheet when it is one of a pile
     * on a gate desk.
     */
    pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(8)
      .text(
        `No. ${pass.serial_number}   |   ${pass.establishment_name}   |   ${pass.date_label}`,
        textLeft,
        pdf.y + 3
      );
    if (pass.legal_name) {
      pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(7.5)
        .text(pass.legal_name, textLeft, pdf.y + 1);
    }

    let y = Math.max(pdf.y + 12, MARGIN + LOGO_SIZE + 10);

    const ROW_H = 20;
    const HEAD_H = 24;

    const cell = (
      text: string,
      x: number,
      top: number,
      col: { width: number; align: 'left' | 'right' }
    ) => {
      pdf.text(fit(text, col.width), x + 4, top, {
        width: col.width - 8,
        align: col.align,
        lineBreak: false,
      });
    };

    const drawHead = () => {
      pdf.rect(left, y, tableWidth, HEAD_H).fill(THEME.PRIMARY);
      let x = left;
      pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      for (const col of cols) {
        cell(col.head, x, y + 8, col);
        x += col.width;
      }
      y += HEAD_H;
    };
    drawHead();

    const bottomLimit = pdf.page.height - MARGIN - ROW_H * 2;
    pass.rows.forEach((row, index) => {
      if (y > bottomLimit) {
        pdf.addPage();
        y = MARGIN;
        drawHead();
      }
      if (index % 2 === 1) pdf.rect(left, y, tableWidth, ROW_H).fill(THEME.ZEBRA);

      let x = left;
      pdf.fillColor(THEME.TEXT).font('Helvetica').fontSize(8.5);
      for (const col of cols) {
        cell(col.value(row), x, y + 6, col);
        x += col.width;
      }

      /*
       * VERTICAL RULES AS WELL AS HORIZONTAL. The Remark column is written
       * in by hand, and without a line down its left edge there is nothing
       * telling the writer where it starts.
       */
      let gx = left;
      pdf.strokeColor(THEME.RULE).lineWidth(0.4);
      for (const col of cols) {
        pdf.moveTo(gx, y).lineTo(gx, y + ROW_H).stroke();
        gx += col.width;
      }
      pdf.moveTo(left + tableWidth, y).lineTo(left + tableWidth, y + ROW_H).stroke();
      pdf.moveTo(left, y + ROW_H).lineTo(left + tableWidth, y + ROW_H).stroke();

      y += ROW_H;
    });

    if (pass.rows.length === 0) {
      pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(9)
        .text(
          `No items were received from ${pass.establishment_name} on ${pass.date_label}, `
            + 'and nothing is outstanding from an earlier order.',
          left, y + 8
        );
    } else {
      /* ---- Totals, under the columns they total ---- */
      pdf.rect(left, y, tableWidth, ROW_H + 3).fill(THEME.PRIMARY);
      let x = left;
      pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      cols.forEach((col, index) => {
        // Sr. No. carries the word, Description stays clear, the numeric
        // columns carry their sums and Remark stays blank.
        const text = index === 0 ? 'Total' : (col.total ? col.total(pass) : '');
        cell(text, x, y + 7, col);
        x += col.width;
      });
      y += ROW_H + 3;
    }

    /*
     * THE SIGNATURE BLOCK. A gate pass is handed over and signed for; a
     * sheet with nowhere to sign gets signed in the margin.
     */
    y += 28;
    if (y > pdf.page.height - MARGIN - 40) {
      pdf.addPage();
      y = MARGIN + 20;
    }
    const third = tableWidth / 3;
    pdf.strokeColor(THEME.RULE).lineWidth(0.6);
    ['Prepared by', 'Security / Gate', 'Received by'].forEach((label, index) => {
      const x = left + third * index;
      pdf.moveTo(x + 10, y).lineTo(x + third - 20, y).stroke();
      pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(8)
        .text(label, x + 10, y + 4, { width: third - 30 });
    });

    pdf.end();
  });
}

/* ===================================================================
 * EXCEL
 * =================================================================== */

/**
 * The same table as a worksheet.
 *
 * THE SAME ROWS AND THE SAME TOTALS as the PDF, because both read the one
 * built pass — the figures cannot differ between the two formats.
 *
 * NUMBERS AS NUMBERS. The PDF prints strings; a spreadsheet exists to be
 * summed and filtered, so the quantity columns are written as numeric
 * cells. Sr. No. stays numeric too, which keeps a sort on it meaningful.
 */
export function buildGatePassXlsx(pass: GatePass): Buffer {
  const header = COLUMNS.map((c) => c.head);

  const body = pass.rows.map((row) => [
    row.sr_no,
    row.description,
    row.opening_balance,
    row.proceed_quantity,
    row.balanced_total,
    row.soiled_received,
    row.closing_balance,
    row.remark,
  ]);

  const totals = pass.rows.length
    ? [[
        'Total', '',
        pass.totals.opening_balance,
        pass.totals.proceed_quantity,
        pass.totals.balanced_total,
        pass.totals.soiled_received,
        pass.totals.closing_balance,
        '',
      ]]
    : [];

  // Three title lines above the table, so a saved sheet still says what it
  // is and who it is for without the filename.
  const sheet = XLSX.utils.aoa_to_sheet([
    [`${config.COMPANY_LEGAL_NAME} — Gate Pass`],
    [`No. ${pass.serial_number}`, pass.establishment_name, pass.date_label],
    [],
    header,
    ...body,
    ...totals,
  ]);

  sheet['!cols'] = COLUMNS.map((c) => ({ wch: Math.round(c.width / 5.5) }));

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Gate Pass');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
