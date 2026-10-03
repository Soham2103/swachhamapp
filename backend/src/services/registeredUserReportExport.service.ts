import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import { config } from '../config/env';
import { THEME, LOGO_SIZE, logoPath, drawPageWatermark, dmy } from './pdfTheme';
import { RegisteredUserReport, RegisteredUserRow } from './registeredUserReport.service';

/**
 * THE REGISTERED USER REPORT AS A DOCUMENT — PDF and Excel, one set of rows.
 *
 * BOTH TAKE A BUILT REPORT, never a query. `registeredUserReport.service`
 * decides what the rows are, exactly once; these two render them, so the
 * printed copy and the spreadsheet cannot describe a different register.
 *
 * TEN COLUMNS, IN THE ORDER THEY WERE ASKED FOR:
 *
 *   Registration Type | Establishment Name | Legal Name | Contact Person |
 *   Contact Mobile | Alternative Contact | Alternative Mobile |
 *   Designation | Email ID | GST Number
 *
 * Built alongside the GST report's exporter and deliberately shaped like it:
 * A4 landscape, the same mark and heading, the same zebra table, the same
 * measured truncation. A reader opening the two should not have to learn a
 * second document.
 */

const MARGIN = 28;

/** A4 landscape: ten columns of names, numbers and addresses need the width. */
const PAGE = { size: 'A4' as const, layout: 'landscape' as const };

interface Column {
  key: keyof RegisteredUserRow;
  head: string;
  /** Points, before scaling. Relative weight matters more than the figure. */
  width: number;
}

/*
 * THE WIDTHS ARE SHARES, NOT MEASUREMENTS. They are scaled to the page
 * below, so what matters is their proportion: the email and the two legal
 * names need room, a registration type needs almost none.
 */
const COLUMNS: Column[] = [
  { key: 'registration_type', head: 'Type', width: 44 },
  { key: 'establishment_name', head: 'Establishment Name', width: 116 },
  { key: 'legal_name', head: 'Legal Name', width: 116 },
  { key: 'contact_name', head: 'Contact Person', width: 92 },
  { key: 'contact_mobile', head: 'Contact Mobile', width: 72 },
  { key: 'alternative_name', head: 'Alternative Contact', width: 92 },
  // Wide enough for its own HEADING, not just its ten digits: "Alternative
  // Mobile" was the one column title that did not fit and came out cut.
  { key: 'alternative_mobile', head: 'Alternative Mobile', width: 88 },
  { key: 'designation', head: 'Designation', width: 78 },
  { key: 'email', head: 'Email ID', width: 112 },
  { key: 'gst_number', head: 'GST Number', width: 90 },
];

/* ===================================================================
 * PDF
 * =================================================================== */

export function buildRegisteredUserPdf(report: RegisteredUserReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    /*
     * `autoFirstPage: false` then an explicit addPage, so the watermark
     * listener is attached BEFORE the first page exists -- `pageAdded` does
     * not fire for a page created during construction, which is how a first
     * page comes out unmarked.
     */
    const pdf = new PDFDocument({ ...PAGE, margin: MARGIN, autoFirstPage: false });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.on('pageAdded', () => drawPageWatermark(pdf));
    pdf.addPage();

    /*
     * SCALED TO THE PAGE, not assumed to fit. The declared widths are
     * proportions; this turns them into points that end inside the right
     * margin whatever the page size turns out to be.
     */
    const available = pdf.page.width - MARGIN * 2;
    const declaredWidth = COLUMNS.reduce((sum, c) => sum + c.width, 0);
    const scale = available / declaredWidth;
    const cols = COLUMNS.map((c) => ({ ...c, width: Math.floor(c.width * scale) }));

    const left = MARGIN;
    const tableWidth = cols.reduce((sum, c) => sum + c.width, 0);

    /*
     * TRUNCATED HERE RATHER THAN BY PDFKit. `lineBreak: false` with
     * `ellipsis` still lets a long email wrap, and the second line is drawn
     * over the row beneath -- so every row after it reads against the wrong
     * business. Measuring and cutting in JS cannot wrap, whatever PDFKit
     * does with the options. Nothing is lost: the Excel carries every value
     * in full, and that is the copy anyone working through the list uses.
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

    /* ---- Header: the mark, the company, what this is ---- */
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
      .text('Registered Users', textLeft, pdf.y + 2);
    pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(8)
      .text(
        `${report.counts.total} registered business user(s)   |   `
          + `B2B ${report.counts.b2b}   |   B2C ${report.counts.b2c}   |   `
          + `As on ${dmy(report.generated_on)}`,
        textLeft,
        pdf.y + 3
      );

    let y = Math.max(pdf.y + 12, MARGIN + LOGO_SIZE + 10);

    /* ---- The table ---- */
    const ROW_H = 16;
    const HEAD_H = 20;

    const drawHead = () => {
      pdf.rect(left, y, tableWidth, HEAD_H).fill(THEME.PRIMARY);
      let x = left;
      pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7);
      for (const col of cols) {
        pdf.text(fit(col.head, col.width), x + 4, y + 7, {
          width: col.width - 8,
          lineBreak: false,
        });
        x += col.width;
      }
      y += HEAD_H;
    };

    drawHead();

    const bottomLimit = pdf.page.height - MARGIN - ROW_H;

    report.rows.forEach((row, index) => {
      // A continued table keeps its headings, so page two is still readable.
      if (y > bottomLimit) {
        pdf.addPage();
        y = MARGIN;
        drawHead();
      }
      if (index % 2 === 1) {
        pdf.rect(left, y, tableWidth, ROW_H).fill(THEME.ZEBRA);
      }
      let x = left;
      pdf.fillColor(THEME.TEXT).font('Helvetica').fontSize(7);
      for (const col of cols) {
        pdf.text(fit(row[col.key], col.width), x + 4, y + 5, {
          width: col.width - 8,
          lineBreak: false,
        });
        x += col.width;
      }
      pdf.moveTo(left, y + ROW_H).lineTo(left + tableWidth, y + ROW_H)
        .strokeColor(THEME.RULE).lineWidth(0.4).stroke();
      y += ROW_H;
    });

    if (report.rows.length === 0) {
      pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(9)
        .text('No business users are registered yet.', left, y + 6);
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
 * EVERY VALUE IN FULL, including the ones the PDF had to shorten to fit a
 * column. A mobile number and a GSTIN are written as TEXT rather than left
 * to the spreadsheet to interpret: read as numbers they lose a leading zero
 * and turn into scientific notation, which is how a phone list becomes
 * useless.
 */
export function buildRegisteredUserXlsx(report: RegisteredUserReport): Buffer {
  const header = COLUMNS.map((c) => c.head);
  const body = report.rows.map((row) => COLUMNS.map((col) => row[col.key]));

  // Two title lines above the table, so a saved sheet still says what it is.
  const sheet = XLSX.utils.aoa_to_sheet([
    [`${config.COMPANY_LEGAL_NAME} — Registered Users`],
    [
      `${report.counts.total} registered business user(s)`,
      `B2B ${report.counts.b2b}`,
      `B2C ${report.counts.b2c}`,
      `As on ${report.generated_on}`,
    ],
    [],
    header,
    ...body,
  ]);

  sheet['!cols'] = COLUMNS.map((c) => ({ wch: Math.round(c.width / 5.5) }));

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Registered Users');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
