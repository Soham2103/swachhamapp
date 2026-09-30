import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import { config } from '../config/env';
import {
  THEME,
  LOGO_SIZE,
  logoPath,
  drawPageWatermark,
  inr,
  dmy,
} from './pdfTheme';
import { GstReport, GstReportRow } from './gstReport.service';

/**
 * THE GST REPORT AS A DOCUMENT — PDF and Excel from the same figures.
 *
 * BOTH TAKE A BUILT REPORT, never a period. `gstReport.service` decides what
 * the rows and totals are, exactly once; these two render them. A PDF and an
 * Excel of the same period are therefore the same numbers by construction
 * rather than by two functions agreeing.
 *
 * THE COLUMNS ARE THE REFERENCE LAYOUT'S, in its order:
 *
 *   Name (Customer/Business) | GST No. | Invoice No | Invoice Date |
 *   Total Invoice Value | Taxable Value | Tax Rate | CGST | SGST
 *
 * with a Total row beneath. IGST is added ONLY when the period contains an
 * inter-state invoice: the layout has no column for it because Swachham
 * supplies within Maharashtra, but dropping it silently would lose tax from
 * a report that is used to file a return.
 */

const MARGIN = 28;

/** A4 landscape: nine money-and-text columns do not fit portrait. */
const PAGE = { size: 'A4' as const, layout: 'landscape' as const };

interface Column {
  key: string;
  head: string;
  width: number;
  align: 'left' | 'right';
  value: (row: any) => string;
}

/**
 * B2C IS A CONSOLIDATED LINE, NOT A LIST.
 *
 * A return does not name unregistered customers, so the B2C reference
 * layout is one summary row for the month rather than one row per invoice:
 *
 *   Total Count | Total Sale Value | Taxable Sale Value | CGST | SGST
 *
 * NOTHING NEW IS COMPUTED. Those five are the totals `gstReport.service`
 * already sums for any segment -- the same figures the B2B footer prints --
 * so the two reports cannot disagree about what a month came to.
 */
function b2cColumns(): Column[] {
  return [
    { key: 'count', head: 'Total Count', width: 90, align: 'right',
      value: (t) => String(t.invoice_count) },
    { key: 'total', head: 'Total Sale Value', width: 130, align: 'right',
      value: (t) => inr(t.total_invoice_value) },
    { key: 'taxable', head: 'Taxable Sale Value', width: 130, align: 'right',
      value: (t) => inr(t.taxable_value) },
    { key: 'cgst', head: 'CGST', width: 110, align: 'right',
      value: (t) => inr(t.cgst) },
    { key: 'sgst', head: 'SGST', width: 110, align: 'right',
      value: (t) => inr(t.sgst) },
  ];
}

/** True when this report is the consolidated one. */
const isSummary = (report: GstReport) => report.segment === 'B2C';

/**
 * What the table draws: an invoice per row for B2B, one totals row for B2C.
 *
 * Returning the rows alongside the columns keeps ONE drawing routine for
 * both layouts -- the PDF and the Excel below neither know nor care which
 * shape they were handed.
 */
function tableFor(report: GstReport): { cols: Column[]; rows: any[] } {
  return isSummary(report)
    ? { cols: b2cColumns(), rows: [report.totals] }
    : { cols: columnsFor(report), rows: report.rows };
}

/**
 * The columns, in the reference layout's order.
 *
 * Widths are points and are summed to lay the table out, so changing one
 * moves its neighbours rather than needing every offset recomputed.
 */
function columnsFor(report: GstReport): Column[] {
  const cols: Column[] = [
    // Establishment first: it is what the business is known and searched
    // by, and the legal name is the formality beside it.
    { key: 'establishment', head: 'Establishment Name', width: 120, align: 'left',
      value: (r) => r.establishment_name },
    { key: 'name', head: 'Name (Customer/Business)', width: 130, align: 'left',
      value: (r) => r.name },
    { key: 'gst', head: 'GST No.', width: 105, align: 'left',
      // A B2C customer has no GSTIN; an em dash is the answer, not a gap.
      value: (r) => r.gst_number || '-' },
    { key: 'inv', head: 'Invoice No', width: 150, align: 'left',
      value: (r) => r.invoice_number },
    { key: 'date', head: 'Invoice Date', width: 62, align: 'left',
      value: (r) => dmy(r.invoice_date) },
    { key: 'total', head: 'Total Invoice Value', width: 78, align: 'right',
      value: (r) => inr(r.total_invoice_value) },
    { key: 'taxable', head: 'Taxable Value', width: 74, align: 'right',
      value: (r) => inr(r.taxable_value) },
    { key: 'rate', head: 'Tax Rate', width: 46, align: 'right',
      value: (r) => `${r.tax_rate}%` },
    { key: 'cgst', head: 'CGST', width: 62, align: 'right',
      value: (r) => inr(r.cgst) },
    { key: 'sgst', head: 'SGST', width: 62, align: 'right',
      value: (r) => inr(r.sgst) },
  ];
  // Only when it would otherwise be lost. See the note at the top.
  if (report.totals.igst > 0) {
    cols.push({ key: 'igst', head: 'IGST', width: 62, align: 'right',
      value: (r) => inr(r.igst) });
  }
  return cols;
}

/* ===================================================================
 * PDF
 * =================================================================== */

export function buildGstReportPdf(report: GstReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    /*
     * `autoFirstPage: false` then an explicit addPage, so the watermark
     * listener is attached BEFORE the first page exists -- `pageAdded` does
     * not fire for a page created during construction, which is how the
     * first page of the other documents used to come out unmarked.
     */
    const pdf = new PDFDocument({ ...PAGE, margin: MARGIN, autoFirstPage: false, bufferPages: true });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.on('pageAdded', () => drawPageWatermark(pdf));
    pdf.addPage();

    const { cols: declared, rows: bodyRows } = tableFor(report);

    /*
     * SCALED TO THE PAGE, not assumed to fit.
     *
     * The declared widths summed to three points MORE than A4 landscape
     * leaves between the margins, so the last column ran off the edge -- and
     * adding the IGST column would have pushed it 60 points over. Scaling
     * keeps the proportions and guarantees the table ends inside the margin
     * whatever set of columns is in play.
     */
    const available = pdf.page.width - MARGIN * 2;
    const declaredWidth = declared.reduce((sum, c) => sum + c.width, 0);
    const scale = declaredWidth > available ? available / declaredWidth : 1;
    const cols = declared.map((c) => ({ ...c, width: Math.floor(c.width * scale) }));

    const left = MARGIN;
    const tableWidth = cols.reduce((sum, c) => sum + c.width, 0);

    /*
     * TRUNCATED HERE RATHER THAN BY PDFKit.
     *
     * `lineBreak: false` with `ellipsis` did not stop a long invoice number
     * wrapping: the second line was drawn over the row beneath, and every
     * row after it read against the wrong customer. A report that silently
     * attributes an invoice to another business is far worse than one that
     * shortens a number. Measuring and cutting in JS cannot wrap, whatever
     * PDFKit does with the options.
     *
     * Nothing is lost: the Excel export carries every value in full, and
     * that is the copy anyone reconciling a return will work from.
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

    /* ---- Header: the mark, the supplier, the period ---- */
    const logo = logoPath();
    if (logo) {
      try {
        pdf.image(logo, left, MARGIN, { fit: [LOGO_SIZE, LOGO_SIZE] });
      } catch {
        // A missing or unreadable mark must not cost the report.
      }
    }

    const textLeft = left + (logo ? LOGO_SIZE + 14 : 0);
    pdf.fillColor(THEME.PRIMARY).font('Helvetica-Bold').fontSize(16)
      .text(config.COMPANY_LEGAL_NAME, textLeft, MARGIN + 4);
    pdf.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(12)
      .text(`GST Report - ${report.segment}`, textLeft, pdf.y + 2);
    pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(9)
      .text(report.period.label, textLeft, pdf.y + 2);
    pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(8)
      .text(
        `Period ${dmy(report.period.from)} to ${dmy(report.period.to)}   |   `
          + `Supplier state ${report.supplier_state}`
          + (config.COMPANY_GSTIN ? `   |   GSTIN ${config.COMPANY_GSTIN}` : ''),
        textLeft,
        pdf.y + 2
      );

    let y = Math.max(pdf.y + 12, MARGIN + LOGO_SIZE + 10);

    /* ---- The table ---- */
    const ROW_H = 16;
    const HEAD_H = 20;

    const drawHead = () => {
      pdf.rect(left, y, tableWidth, HEAD_H).fill(THEME.PRIMARY);
      let x = left;
      pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5);
      for (const col of cols) {
        pdf.text(fit(col.head, col.width), x + 4, y + 6, {
          width: col.width - 8,
          align: col.align,
          lineBreak: false,
        });
        x += col.width;
      }
      y += HEAD_H;
    };

    drawHead();

    const bottomLimit = pdf.page.height - MARGIN - ROW_H - 24;

    bodyRows.forEach((row, index) => {
      if (y > bottomLimit) {
        pdf.addPage();
        y = MARGIN;
        drawHead();
      }
      if (index % 2 === 1) {
        pdf.rect(left, y, tableWidth, ROW_H).fill(THEME.ZEBRA);
      }
      let x = left;
      pdf.fillColor(THEME.TEXT).font('Helvetica').fontSize(7.5);
      for (const col of cols) {
        pdf.text(fit(col.value(row), col.width), x + 4, y + 5, {
          width: col.width - 8,
          align: col.align,
          lineBreak: false,
        });
        x += col.width;
      }
      pdf.moveTo(left, y + ROW_H).lineTo(left + tableWidth, y + ROW_H)
        .strokeColor(THEME.RULE).lineWidth(0.4).stroke();
      y += ROW_H;
    });

    /* ---- Total, on the band the other documents use ----
       Skipped for B2C: its single row already IS the total, and a band
       restating it would read as twice the month's sales. */
    if (!isSummary(report)) {
    if (y > bottomLimit) {
      pdf.addPage();
      y = MARGIN;
      drawHead();
    }
    pdf.rect(left, y, tableWidth, ROW_H + 4).fill(THEME.BAND);
    let x = left;
    pdf.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(8);
    for (const col of cols) {
      let text = '';
      if (col.key === 'establishment') text = `Total - ${report.totals.invoice_count} invoice(s)`;
      else if (col.key === 'total') text = inr(report.totals.total_invoice_value);
      else if (col.key === 'taxable') text = inr(report.totals.taxable_value);
      else if (col.key === 'cgst') text = inr(report.totals.cgst);
      else if (col.key === 'sgst') text = inr(report.totals.sgst);
      else if (col.key === 'igst') text = inr(report.totals.igst);
      if (text) {
        pdf.text(fit(text, col.width), x + 4, y + 7, { width: col.width - 8, align: col.align, lineBreak: false });
      }
      x += col.width;
    }
    y += ROW_H + 10;
    }

    if (!isSummary(report) && report.rows.length === 0) {
      pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(9)
        .text(`No ${report.segment} invoices are dated within this period.`, left, y + 6);
    }

    pdf.end();
  });
}

/* ===================================================================
 * EXCEL
 * =================================================================== */

/**
 * The same table as a worksheet.
 *
 * AS NUMBERS, NOT AS FORMATTED TEXT. The PDF prints `inr()` because a
 * document is read; a spreadsheet is summed and filtered, so every money
 * column is written as a real number and the Total row is a value rather
 * than a label. A reader can re-total the column and get the same figure.
 */
export function buildGstReportXlsx(report: GstReport): Buffer {
  const { cols, rows: bodyRows } = tableFor(report);

  const header = cols.map((c) => c.head);

  /*
   * NUMBERS, NOT FORMATTED TEXT. A spreadsheet is summed and filtered, so
   * every money column is a real number and the rate a real percentage --
   * a reader can re-total a column and get the figure back. The PDF prints
   * inr() because a document is read rather than recalculated.
   */
  const body = bodyRows.map((row) =>
    cols.map((col) => {
      switch (col.key) {
        case 'count': return row.invoice_count;
        case 'total': return isSummary(report) ? row.total_invoice_value : row.total_invoice_value;
        case 'taxable': return row.taxable_value;
        case 'rate': return row.tax_rate / 100;
        case 'cgst': return row.cgst;
        case 'sgst': return row.sgst;
        case 'igst': return row.igst;
        case 'date': return row.invoice_date;
        default: return col.value(row);
      }
    })
  );

  const totalRow = cols.map((col) => {
    switch (col.key) {
      case 'establishment': return `Total - ${report.totals.invoice_count} invoice(s)`;
      case 'total': return report.totals.total_invoice_value;
      case 'taxable': return report.totals.taxable_value;
      case 'cgst': return report.totals.cgst;
      case 'sgst': return report.totals.sgst;
      case 'igst': return report.totals.igst;
      default: return '';
    }
  });

  // Two title lines above the table, so a saved sheet still says what it is.
  const sheet = XLSX.utils.aoa_to_sheet([
    [`${config.COMPANY_LEGAL_NAME} — GST Report (${report.segment})`],
    [report.period.label, '', `Period ${report.period.from} to ${report.period.to}`],
    [],
    header,
    ...body,
    // B2C's single row already IS the total; repeating it would read as
    // twice the month's sales.
    ...(isSummary(report) ? [] : [totalRow]),
  ]);

  sheet['!cols'] = cols.map((c) => ({ wch: Math.round(c.width / 5.5) }));

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'GST Report');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
