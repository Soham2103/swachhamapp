import PDFDocument from 'pdfkit';
import { config } from '../config/env';
import { THEME, LOGO_SIZE, logoPath, drawPageWatermark, inr, dmy } from './pdfTheme';
import { DailyReport, DailyReportRow } from './dailyReport.service';

/**
 * THE DAILY REPORT AS A DOCUMENT.
 *
 * IT TAKES A BUILT REPORT, never a query. `dailyReport.service` decides what
 * the rows are, exactly once, and this renders them — so what the screen
 * counts and what the PDF prints cannot be two different days' work.
 *
 * NINE COLUMNS:
 *
 *   Date | Establishment Name | Basic Amount | Discount | Taxable |
 *   CGST | SGST | Round Off | Total
 *
 * The money columns are the invoice's own figures (see dailyReport.service),
 * so the document reconciles with the invoices for the same orders.
 *
 * A4 LANDSCAPE: with seven money columns a portrait page would have to cut
 * large amounts short. Everything else — the mark, the heading block, the zebra table,
 * the measured truncation, the repeated head on a continued page — is the
 * same as its neighbours, so a reader opening two of these documents does not
 * have to learn a second layout.
 */

const MARGIN = 32;
const PAGE = { size: 'A4' as const, layout: 'landscape' as const };

interface Column {
  head: string;
  /** Points, before scaling. The proportion is what matters. */
  width: number;
  /** Money sits right, so the figures line up on their last digit. */
  align: 'left' | 'right';
  value: (row: DailyReportRow) => string;
}

const COLUMNS: Column[] = [
  { head: 'Date', width: 60, align: 'left', value: (r) => dmy(r.date) },
  // The widest share by far: an establishment name is the only free text here
  // and the only column a reader scans down.
  { head: 'Establishment Name', width: 128, align: 'left', value: (r) => r.establishment_name },
  // The invoice's own figures — see the note in dailyReport.service.
  { head: 'Basic Amount', width: 70, align: 'right', value: (r) => inr(r.basic_amount) },
  { head: 'Discount', width: 58, align: 'right', value: (r) => inr(r.discount) },
  { head: 'Taxable', width: 70, align: 'right', value: (r) => inr(r.taxable_amount) },
  { head: 'CGST', width: 58, align: 'right', value: (r) => inr(r.cgst) },
  { head: 'SGST', width: 58, align: 'right', value: (r) => inr(r.sgst) },
  { head: 'Round Off', width: 50, align: 'right', value: (r) => inr(r.round_off) },
  /*
   * Basic + CGST + SGST, added by the service from the printed parts so the
   * row adds up to what is in the three cells to its left. Given the most
   * width of the money columns because it is the figure a reader is looking
   * for and the largest number on the line.
   */
  { head: 'Total', width: 92, align: 'right', value: (r) => inr(r.total) },
];

export function buildDailyReportPdf(report: DailyReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    /*
     * `autoFirstPage: false` then an explicit addPage, so the watermark
     * listener is attached BEFORE the first page exists — `pageAdded` does not
     * fire for a page created during construction, which is how a first page
     * comes out unmarked.
     */
    const pdf = new PDFDocument({ ...PAGE, margin: MARGIN, autoFirstPage: false });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.on('pageAdded', () => drawPageWatermark(pdf));
    pdf.addPage();

    // Declared widths are proportions; scaled so the table ends inside the
    // right margin whatever the page size turns out to be.
    const available = pdf.page.width - MARGIN * 2;
    const declared = COLUMNS.reduce((sum, c) => sum + c.width, 0);
    const scale = available / declared;
    const cols = COLUMNS.map((c) => ({ ...c, width: Math.floor(c.width * scale) }));

    const left = MARGIN;
    const tableWidth = cols.reduce((sum, c) => sum + c.width, 0);

    /*
     * TRUNCATED HERE RATHER THAN BY PDFKit, for the reason the Registered
     * User exporter gives: `lineBreak: false` with `ellipsis` still lets a
     * long name wrap, and the second line is drawn over the row beneath, so
     * every row after it reads against the wrong establishment.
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

    /* ---- Header: the mark, the company, which day and which segment ---- */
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
      .text(`Daily Report — ${report.segment}`, textLeft, pdf.y + 2);
    const from = report.from || report.date;
    const to = report.to || report.date;
    const periodStr = from === to || !to ? dmy(from) : `${dmy(from)} to ${dmy(to)}`;

    pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(8)
      .text(
        `${periodStr}   |   ${report.totals.order_count} order`
          + `${report.totals.order_count === 1 ? '' : 's'}   |   GST ${report.gst_rate}%`
          + `   |   Place of supply ${report.supplier_state}`,
        textLeft,
        pdf.y + 3
      );

    let y = Math.max(pdf.y + 12, MARGIN + LOGO_SIZE + 10);

    /* ---- The table ---- */
    const ROW_H = 17;
    const HEAD_H = 21;

    /*
     * Typed to what it actually uses — a width and an alignment — rather
     * than to the row-column type, so the establishment tally at the foot
     * can share it without inventing a `value` function it has no use for.
     */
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
        cell(col.head, x, y + 7, col);
        x += col.width;
      }
      y += HEAD_H;
    };

    drawHead();

    // Room kept for the totals strip, so it can never be orphaned onto a page
    // of its own with no table above it.
    const bottomLimit = pdf.page.height - MARGIN - ROW_H * 2;

    report.rows.forEach((row, index) => {
      if (y > bottomLimit) {
        pdf.addPage();
        y = MARGIN;
        drawHead();
      }
      if (index % 2 === 1) {
        pdf.rect(left, y, tableWidth, ROW_H).fill(THEME.ZEBRA);
      }
      let x = left;
      pdf.fillColor(THEME.TEXT).font('Helvetica').fontSize(8);
      for (const col of cols) {
        cell(col.value(row), x, y + 5, col);
        x += col.width;
      }
      pdf.moveTo(left, y + ROW_H).lineTo(left + tableWidth, y + ROW_H)
        .strokeColor(THEME.RULE).lineWidth(0.4).stroke();
      y += ROW_H;
    });

    if (report.rows.length === 0) {
      const emptyMsg =
        from === to || !to
          ? `No ${report.segment} orders were placed on ${dmy(from)}.`
          : `No ${report.segment} orders were placed between ${dmy(from)} and ${dmy(to)}.`;
      pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(9)
        .text(emptyMsg, left, y + 6);
      pdf.end();
      return;
    }

    /* ---- Totals, under the column they total ---- */
    pdf.rect(left, y, tableWidth, ROW_H + 3).fill(THEME.PRIMARY);
    let x = left;
    pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
    const totalsText = [
      '',
      `Total — ${report.totals.order_count} order${report.totals.order_count === 1 ? '' : 's'}`,
      inr(report.totals.basic_amount),
      inr(report.totals.discount),
      inr(report.totals.taxable_amount),
      inr(report.totals.cgst),
      inr(report.totals.sgst),
      inr(report.totals.round_off),
      inr(report.totals.total),
    ];
    cols.forEach((col, index) => {
      cell(totalsText[index], x, y + 6, col);
      x += col.width;
    });
    y += ROW_H + 3;

    /*
     * IGST IS STATED ONLY WHEN THERE IS SOME. The requested layout has no
     * column for it because Swachham supplies within one state, but an
     * inter-state order would otherwise have its tax vanish from a document
     * that appears to account for all of it.
     */
    if (report.totals.igst > 0) {
      pdf.fillColor(THEME.MUTED).font('Helvetica').fontSize(8)
        .text(
          `Includes ${inr(report.totals.igst)} IGST on inter-state orders, `
            + 'which carry no CGST or SGST.',
          left,
          y + 6
        );
    }

    /* ===================================================================
     * ESTABLISHMENT-WISE ORDER COUNT
     *
     * Who the day's orders came from, and how many each. It sits at the END
     * because it is a summary OF the table above, and a reader reaches it
     * having already seen the lines it counts.
     *
     * IT ANSWERS TO THE SAME FILTERS BY CONSTRUCTION. The service tallies it
     * from the very rows this table was drawn from — the ones that survived
     * the date range and the B2B/B2C segment — rather than counting orders
     * again. There is no second query that could be given a different
     * period and no second filter to forget.
     * =================================================================== */
    if (report.establishments.length > 0) {
      const TALLY_H = 16;
      // Room for the heading, the column head and at least one row, or the
      // section is orphaned at the foot of a page with nothing under it.
      if (y > pdf.page.height - MARGIN - TALLY_H * 4) {
        pdf.addPage();
        y = MARGIN;
      } else {
        y += ROW_H;
      }

      // left + 4, not left: `cell` insets its text by the same 4pt, so this
      // heading lines up with the column label and the names beneath it
      // instead of hanging 4pt off to their left.
      pdf.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(10)
        .text('Establishment-wise Order Count', left + 4, y);
      y += 18;

      /* Three columns: the name, how many orders, and what they came to.
         The amount is carried so this section reconciles with the table
         rather than being a count a reader has to take on trust. */
      const tally = [
        { head: 'Establishment Name', width: 300, align: 'left' as const },
        { head: 'Orders', width: 90, align: 'right' as const },
        { head: 'Total (Rs.)', width: 110, align: 'right' as const },
      ];
      const tallyScale = available / tally.reduce((sum, c) => sum + c.width, 0);
      const tallyCols = tally.map((c) => ({ ...c, width: Math.floor(c.width * tallyScale) }));
      const tallyWidth = tallyCols.reduce((sum, c) => sum + c.width, 0);

      const drawTallyHead = () => {
        pdf.rect(left, y, tallyWidth, HEAD_H).fill(THEME.PRIMARY);
        let tx = left;
        pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
        for (const col of tallyCols) {
          cell(col.head, tx, y + 7, col);
          tx += col.width;
        }
        y += HEAD_H;
      };
      drawTallyHead();

      report.establishments.forEach((entry, index) => {
        if (y > pdf.page.height - MARGIN - TALLY_H * 2) {
          pdf.addPage();
          y = MARGIN;
          drawTallyHead();
        }
        if (index % 2 === 1) {
          pdf.rect(left, y, tallyWidth, TALLY_H).fill(THEME.ZEBRA);
        }
        let tx = left;
        pdf.fillColor(THEME.TEXT).font('Helvetica').fontSize(8);
        const values = [
          entry.establishment_name,
          String(entry.order_count),
          inr(entry.total),
        ];
        tallyCols.forEach((col, i) => {
          cell(values[i], tx, y + 5, col);
          tx += col.width;
        });
        pdf.moveTo(left, y + TALLY_H).lineTo(left + tallyWidth, y + TALLY_H)
          .strokeColor(THEME.RULE).lineWidth(0.4).stroke();
        y += TALLY_H;
      });

      /* The tally's own total. It must equal the table's, and printing both
         is what lets a reader see that it does. */
      pdf.rect(left, y, tallyWidth, TALLY_H + 3).fill(THEME.PRIMARY);
      let tx = left;
      pdf.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
      const tallyTotals = [
        `${report.establishments.length} establishment`
          + `${report.establishments.length === 1 ? '' : 's'}`,
        String(report.totals.order_count),
        inr(report.totals.total),
      ];
      tallyCols.forEach((col, i) => {
        cell(tallyTotals[i], tx, y + 6, col);
        tx += col.width;
      });
    }

    pdf.end();
  });
}
