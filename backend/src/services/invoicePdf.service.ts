import PDFDocument from 'pdfkit';
import { GstInvoice, amountInWords } from './gstInvoice.service';
import {
  THEME,
  LOGO_SIZE,
  logoPath,
  drawPageWatermark,
  inr,
  inrWhole,
  wholeRupees,
  dmy,
  periodFileNamePart,
  safeFileNamePart,
} from './pdfTheme';

/**
 * Renders a tax invoice to PDF, on the server.
 *
 * The layout follows the Swachham reference invoice (Sale_21, 18-07-2026):
 * a blue-banded header carrying the company block, a Bill To / Invoice
 * Details pair, the `# | Item name | Quantity | Unit | Price/ unit | Amount`
 * table with a totals row, the amount in words, terms, the Pay To bank
 * block, the authorised-signatory line, and the tear-off acknowledgment at
 * the foot.
 *
 * NO GST COLUMN. The tax is still computed, still summed and still printed —
 * in the summary block under the table, as SGST/CGST or IGST — but it is no
 * longer a column of the line table. `Amount` is quantity x price/unit, so
 * the three money columns read as one multiplication.
 *
 * Every figure comes from the invoice object the service computed, so the page
 * shows what the database produced — the app receives finished bytes and has
 * nothing left to calculate. Fields the invoice does not carry are omitted
 * rather than filled with a placeholder.
 */

/*
 * THE PALETTE, THE MARK'S SIZE AND THE FORMATTERS NOW LIVE IN `pdfTheme`,
 * shared with the Order Summary so the two documents cannot drift apart.
 *
 * The local aliases below are kept deliberately: `BLUE` names the ACCENT
 * ROLE in this layout — the banded header, the table head, the section
 * rules — and renaming it at every use site would have meant touching thirty
 * lines that are not part of this change. It is teal now, not blue.
 */
const BLUE = THEME.PRIMARY;
const TEXT = THEME.TEXT;
const MUTED = THEME.MUTED;
const RULE = THEME.RULE;
const ZEBRA = THEME.ZEBRA;
/** The tinted band behind a totals/section strip. */
const BAND = THEME.BAND;

const MARGIN = 36;

/**
 * "For: <company>" and "Authorized Signatory", kept together.
 *
 * The two lines are 48pt apart -- the gap a signature is written in -- so the
 * pair needs about 68pt. Declared here because the page-fit calculation needs
 * it before the block is drawn.
 */
const SIGNATURE_BLOCK_H = 68;

/*
 * THE WATERMARK NOW LIVES IN `pdfTheme` as `drawPageWatermark`.
 *
 * It was defined here and used only by this document. The Order Summary needs
 * the identical behaviour — same asset, same alpha, same centred `fit` box —
 * so it moved beside the palette rather than being copied into a second file.
 * Nothing about what this document draws changed with the move.
 */

/**
 * The tax invoice's file name.
 *
 *   "The_Taj_Mumbai_01-Aug-2026_to_15-Aug-2026_Hotel_Laundry.pdf"
 *
 * NAMED BY THE ESTABLISHMENT AND THE PERIOD, not by the invoice number: a
 * folder of downloads then sorts and reads by business and date, which is how
 * an accounts inbox is actually searched. The full invoice number stays on
 * the document and in the log line, where it remains the identifier.
 *
 * `customer.name` is the establishment name — `buildInvoice` resolves it as
 * `establishment_name || name` — so nothing here is hardcoded, and a business
 * whose two names differ is filed under the one it trades as.
 *
 * The laundry type is appended when the invoice has one, because Hotel and
 * Guest are two different invoices over the same business and dates and would
 * otherwise download over each other.
 */
export function invoiceFileName(invoice: GstInvoice): string {
  const name = safeFileNamePart(invoice.customer.name) || 'Invoice';
  const period = periodFileNamePart(invoice.period.from, invoice.period.to);
  const type = invoice.laundry_type_label
    ? `_${safeFileNamePart(invoice.laundry_type_label)}`
    : '';
  return `${name}_${period}${type}.pdf`;
}

export function renderInvoicePdf(invoice: GstInvoice): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    /*
     * NO AUTOMATIC FIRST PAGE, so the watermark handler can be attached
     * before any page exists. PDFKit creates the first page during
     * construction, which would fire `pageAdded` before there is a listener
     * for it — page one would be the single page in the document with no
     * watermark. Adding it by hand below means every page, first included,
     * goes through the identical path.
     */
    const doc = new PDFDocument({ size: 'A4', margin: MARGIN, autoFirstPage: false });
    doc.on('pageAdded', () => drawPageWatermark(doc));
    doc.addPage();
    const chunks: Buffer[] = [];

    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = MARGIN;
    const right = doc.page.width - MARGIN;
    const width = right - left;
    const mid = left + width / 2;

    /*
     * THE TOTAL IN WORDS, WRITTEN FROM THE ROUNDED FIGURE.
     *
     * The Total row prints whole rupees, so the words have to say whole
     * rupees too -- a document reading "1,801" beside "Eighteen Hundred
     * Rupees and Sixty Eight Paisa" contradicts itself about the one number
     * that matters. Built here rather than read from
     * `invoice.totals.amount_in_words`, which keeps the paise because the
     * stored amount does; nothing about that figure changes.
     */
    const amountWords = amountInWords(Math.round(invoice.totals.grand_total));

    // =================================================================
    // HEADER — company block, with the title on the band
    // =================================================================
    doc.rect(left, MARGIN, width, 26).fill(BLUE);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(13)
      .text('Tax Invoice', left, MARGIN + 7, { width, align: 'center' });

    let y = MARGIN + 38;

    /*
     * THE MARK, AT `LOGO_SIZE` — the same size the Order Summary draws it.
     *
     * The source art is square and this is a square `fit` box, so PDFKit
     * scales it without distortion; the aspect ratio holds by construction.
     * It sits BESIDE the company block, and the block's width is measured
     * from where the logo ends, so a larger mark narrows that column rather
     * than being written over by it.
     */
    const logo = logoPath();
    if (logo) {
      try {
        doc.image(logo, left, y, { fit: [LOGO_SIZE, LOGO_SIZE] });
      } catch {
        // A missing or unreadable image must never cost the invoice.
      }
    }

    const companyX = left + (logo ? LOGO_SIZE + 10 : 0);
    /** Stops short of the page's midpoint, which is where Bill To begins. */
    const companyW = mid - 12 - companyX;

    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(15)
      .text(invoice.supplier.legal_name, companyX, y, { width: companyW });

    doc.font('Helvetica').fontSize(8.5).fillColor(TEXT)
      .text(invoice.supplier.address, companyX, doc.y + 1, { width: companyW });

    if (invoice.supplier.phone) {
      doc.text(`Phone no.: ${invoice.supplier.phone}`, companyX, doc.y, { width: companyW });
    }
    if (invoice.supplier.email) {
      doc.text(`Email: ${invoice.supplier.email}`, companyX, doc.y, { width: companyW });
    }
    if (invoice.supplier.gstin) {
      doc.font('Helvetica-Bold')
        .text(`GSTIN: ${invoice.supplier.gstin}`, companyX, doc.y, { width: companyW });
    }
    doc.font('Helvetica')
      .text(`State: ${invoice.supplier.state}`, companyX, doc.y, { width: companyW });

    // Whichever is taller — the mark or the company block — decides where the
    // rule goes, so the larger logo can never be crossed by it.
    y = Math.max(doc.y + 10, y + LOGO_SIZE + 8);
    doc.moveTo(left, y).lineTo(right, y).strokeColor(BLUE).lineWidth(1).stroke();
    y += 10;

    // =================================================================
    // BILL TO  |  INVOICE DETAILS
    // =================================================================
    const blockTop = y;

    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(9.5).text('Bill To', left, y);
    let leftY = doc.y + 3;

    /*
     * THE ESTABLISHMENT NAME LEADS, THE LEGAL NAME SITS BENEATH IT.
     *
     * These two were the other way round: the legal name took the bold
     * 10.5pt line and the establishment name the muted 8.5pt one. They have
     * swapped places and styles and nothing else about the block moved --
     * same left edge, same width, same two fonts and sizes, and the second
     * line still appears only when the two names actually differ.
     *
     * `customer.name` IS the establishment name; `buildInvoice` resolves it
     * as `establishment_name || name` (see the note on the file's naming).
     * The fallback is reversed with the order, so a business holding only
     * one of the two still gets it on the prominent line rather than
     * leaving that line blank.
     */
    doc.fillColor(TEXT).font('Helvetica-Bold').fontSize(10.5)
      // `legal_name` is nullable where `name` is not, so the chain ends in ''
      // rather than letting a null reach the renderer.
      .text(invoice.customer.name || invoice.customer.legal_name || '', left, leftY, { width: width / 2 - 14 });
    leftY = doc.y;

    // The legal name earns a line only when it differs from the trading one.
    if (invoice.customer.legal_name && invoice.customer.legal_name !== invoice.customer.name) {
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
        .text(invoice.customer.legal_name, left, leftY, { width: width / 2 - 14 });
      leftY = doc.y;
    }

    const addressLine = [
      invoice.customer.address,
      invoice.customer.city,
      invoice.customer.pincode,
    ].filter(Boolean).join(', ');
    if (addressLine) {
      doc.font('Helvetica').fontSize(8.5).fillColor(TEXT)
        .text(addressLine, left, leftY, { width: width / 2 - 14 });
      leftY = doc.y;
    }
    if (invoice.customer.gstin) {
      doc.font('Helvetica-Bold').fontSize(8.5)
        .text(`GSTIN Number: ${invoice.customer.gstin}`, left, leftY, { width: width / 2 - 14 });
      leftY = doc.y;
    }
    if (invoice.customer.state) {
      doc.font('Helvetica').fontSize(8.5)
        .text(`State: ${invoice.customer.state}`, left, leftY, { width: width / 2 - 14 });
      leftY = doc.y;
    }

    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(9.5)
      .text('Invoice Details', mid + 10, blockTop);
    let rightY = doc.y + 3;

    const detail = (label: string, value: string) => {
      doc.fillColor(TEXT).font('Helvetica').fontSize(8.5)
        .text(label, mid + 10, rightY, { width: 110, continued: false });
      doc.font('Helvetica-Bold')
        .text(value, mid + 120, rightY, { width: right - (mid + 120), align: 'right' });
      rightY += 13;
    };

    detail('Invoice No.:', invoice.invoice_number_display);
    /*
     * INVOICE DATE — the billing period's last day plus two, NOT the day the
     * document was produced. Labelled in full because "Date" beside a billing
     * period invited reading it as the generation date, which is what it used
     * to be. `invoice.invoice_date` is the only source; the Acknowledgment at
     * the foot of this page prints the very same field, so the two cannot
     * disagree.
     */
    detail('Invoice Date:', dmy(invoice.invoice_date));
    // WHICH LAUNDRY TYPE THIS INVOICE IS. Hotel and Guest are now two separate
    // invoices over the same business and dates, so the document has to say
    // which of them it is. Omitted on an invoice that covers both, where there
    // is no single type to name.
    if (invoice.laundry_type_label) {
      detail('Type:', invoice.laundry_type_label);
    }
    detail('Billing Period:', `${dmy(invoice.period.from)} to ${dmy(invoice.period.to)}`);
    detail('Place of Supply:', invoice.customer.state || invoice.supplier.state);

    y = Math.max(leftY, rightY) + 12;

    // =================================================================
    // LINE TABLE
    // =================================================================
    /*
     * THE GST COLUMN IS GONE, and the 82pt it held has been given to the item
     * name rather than left as a gap — the remaining five columns keep their
     * own widths and their right-hand positions, so nothing else moved.
     *
     * The tax itself is untouched: it is still computed per line, still
     * summed into the tax summary block below the table, and still printed
     * there as SGST/CGST or IGST. Only the COLUMN was removed.
     */
    const col = {
      sn: left,
      item: left + 24,
      qty: left + 290,
      unit: left + 336,
      rate: left + 380,
      amount: right - 78,
    };
    /**
     * How wide the item name may run before it wraps.
     *
     * The five boxes are laid out so none overlaps the next on an A4 page:
     * item 60-320, qty 326-368, unit 372-410, rate 416-478, amount 481-553.
     * The right-hand four are right-aligned, so their text sits at the far
     * edge of each box and a wide figure still cannot run into its neighbour.
     */
    const ITEM_W = 260;

    /*
     * EVERY ROW'S TEXT, WORKED OUT BEFORE ANYTHING IS DRAWN.
     *
     * These strings used to be built inside the drawing loop. They are built
     * here instead because the height of the table has to be known BEFORE the
     * first row is placed -- that is what decides whether the invoice fits on
     * one page -- and the height comes from measuring these very strings. One
     * list, measured and then printed, so what was measured is what is drawn.
     *
     * The strings themselves are unchanged: the item name, with the service in
     * brackets only when two lines share a name, and the defective movement on
     * a second line only when something was defective.
     */
    const rowLabels = invoice.lines.map((line) => {
      /*
       * THE ITEM NAME, AND NOTHING ELSE.
       *
       * The laundry type and the laundry service used to be appended here as
       * qualifiers, because one invoice could carry the same item at both the
       * Hotel and the Guest rate and needed to say which line was which.
       * Hotel and Guest are now SEPARATE INVOICES, each headed with its Type,
       * so the qualifier the reader needed is on the document rather than
       * repeated down every row.
       */
      const hasDuplicateName =
        invoice.lines.filter((l) => l.description === line.description).length > 1;
      const named =
        hasDuplicateName && line.service ? `${line.description} (${line.service})` : line.description;

      /*
       * WHAT THE SORTER FOUND, WHERE IT FITS.
       *
       * The Quantity column shows what is BILLED, which is the figure the
       * amount is derived from and must stay that. Defective pieces are now
       * billed with the rest, so this line no longer explains a deduction —
       * it reports the finding, which a hotel should still read on the
       * invoice rather than discover elsewhere, and says plainly that those
       * pieces are included in the charge.
       *
       * Stated under the item name: the description column already wraps,
       * and the row height below is measured from this string, so the row
       * grows to fit rather than overlapping the next one. No column is
       * added, resized or moved.
       *
       * Only when something WAS defective: an ordinary line renders exactly
       * as it always has.
       */
      return line.defective_quantity > 0
        ? `${named}
${line.ordered_quantity} ordered, ${line.defective_quantity} defective — ` +
            `all ${line.quantity} billed`
        : named;
    });

    /**
     * How a row is sized. `pad` is the breathing space above and below the
     * text, `minH` the floor for a one-line row.
     *
     * COMPACT IS NOT THE DEFAULT. It is used only to save a page, so an
     * ordinary invoice reads exactly as it did and a long one is tightened
     * rather than broken in two.
     */
    type RowMetric = { font: number; pad: number; minH: number };
    const ROWS_NORMAL: RowMetric = { font: 8.5, pad: 7, minH: 17 };
    const ROWS_COMPACT: RowMetric = { font: 7.5, pad: 4, minH: 13 };
    const ROWS_TIGHT: RowMetric = { font: 7, pad: 2.5, minH: 11 };

    /** Each row's height at a given metric, in the order they are drawn. */
    const measureRows = (metric: RowMetric): number[] => {
      doc.font('Helvetica').fontSize(metric.font);
      return rowLabels.map((label) =>
        Math.max(metric.minH, doc.heightOfString(label, { width: ITEM_W }) + metric.pad)
      );
    };

    const TABLE_HEAD_H = 19;
    /** The Total band plus the gap under it. */
    const TOTAL_BAND_H = 30;

    /**
     * How much room everything BELOW the table needs on its last page.
     *
     * Measured rather than guessed. This used to be a flat 250pt reserve,
     * which was both wrong and the reason invoices broke early: the real
     * block is taller than 250 on most invoices and shorter on some, so the
     * table was cut off at a boundary that matched nothing on the page.
     *
     * The Acknowledgment strip is deliberately left out. It is already
     * optional -- it prints only when there is room for it -- so reserving
     * space for it would cost a page to keep a tear-off slip.
     */
    const footerHeight = (): number => {
      /*
       * EVERY MEASUREMENT PASSES AN EXPLICIT WIDTH.
       *
       * `heightOfString` with no width measures against the room left from
       * the pen's CURRENT x to the right margin, so the same heading
       * measured before the table (pen at the left margin) and after it (pen
       * in the Amount column) came out a line apart. The widths below are
       * the ones the draw calls themselves use.
       */
      doc.font('Helvetica-Bold').fontSize(8.5);
      const wordsHeadH = doc.heightOfString('Invoice Amount In Words', { width });
      doc.font('Helvetica').fontSize(8.5);
      const wordsH = doc.heightOfString(amountWords, { width: width - 230 });

      // The same rows, under the same conditions, as the summary block draws.
      let summaryH = 15; // Sub Total
      if (invoice.totals.discount_amount > 0) summaryH += 30; // deduction + taxable
      summaryH += invoice.totals.intra_state ? 30 : 15; // SGST + CGST, or IGST
      summaryH += 24; // Total, on its band
      let h = Math.max(wordsHeadH + 2 + wordsH, summaryH) + 14;

      doc.font('Helvetica-Bold').fontSize(8.5);
      let termsH = doc.heightOfString('Terms And Conditions', { width });
      if (invoice.supplier.terms) {
        doc.font('Helvetica').fontSize(8.5);
        termsH += 2 + doc.heightOfString(invoice.supplier.terms, { width: width / 2 - 14 });
      }

      let payToH = 0;
      if (invoice.supplier.bank_account) {
        doc.font('Helvetica-Bold').fontSize(8.5);
        payToH = doc.heightOfString('Pay To:', { width }) + 2;
        doc.font('Helvetica').fontSize(8.5);
        const bankLines = [
          invoice.supplier.bank_name,
          invoice.supplier.bank_account,
          invoice.supplier.bank_ifsc,
          invoice.supplier.bank_holder,
        ].filter(Boolean).length;
        payToH += bankLines * doc.heightOfString('Bank Account No.: 0', { width: right - left });
      }

      // `payToTop` is the terms' bottom plus 10, and the signature block sits
      // 16 below whichever of the two runs lower.
      h += termsH + (payToH > 0 ? 10 + payToH : 0) + 16 + SIGNATURE_BLOCK_H;
      return h;
    };

    /*
     * ONE PAGE WHEN ONE PAGE IS POSSIBLE.
     *
     * The budget is what is left of this page once the table's heading, the
     * Total band and the block below it have been accounted for. The rows are
     * measured at the normal metric first; only if they do not fit is the
     * compact metric tried, and only if THAT fits is it used. An invoice with
     * more items than a tightened page can hold still runs onto a second
     * page -- it just no longer does so at twelve items.
     */
    const rowsBudget =
      doc.page.height - MARGIN - y - TABLE_HEAD_H - TOTAL_BAND_H - footerHeight();
    const total = (hs: number[]) => hs.reduce((sum, h) => sum + h, 0);

    let rowMetric = ROWS_NORMAL;
    let rowHeights = measureRows(ROWS_NORMAL);
    if (total(rowHeights) > rowsBudget) {
      // The first metric that fits wins, so a page is never tightened
      // further than it has to be.
      for (const metric of [ROWS_COMPACT, ROWS_TIGHT]) {
        const heights = measureRows(metric);
        if (total(heights) <= rowsBudget) {
          rowMetric = metric;
          rowHeights = heights;
          break;
        }
      }
    }
    /** True when the whole table is known to fit under the budget above. */
    const singlePage = total(rowHeights) <= rowsBudget;

    const tableHead = (top: number): number => {
      doc.rect(left, top, width, TABLE_HEAD_H).fill(BLUE);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8.5);
      doc.text('#', col.sn + 5, top + 6);
      doc.text('Item name', col.item, top + 6);
      doc.text('Quantity', col.qty, top + 6, { width: 42, align: 'right' });
      doc.text('Unit', col.unit, top + 6, { width: 38 });
      // PDFKit's built-in fonts are WinAnsi and have no rupee glyph, so the
      // currency is stated in the heading instead of printed per amount.
      doc.text('Price/ unit', col.rate, top + 6, { width: 62, align: 'right' });
      doc.text('Amount', col.amount, top + 6, { width: 72, align: 'right' });
      return top + TABLE_HEAD_H;
    };

    y = tableHead(y);

    /** Where the text sits inside its row — half the padding, as before. */
    const textPad = rowMetric.pad / 2 + 1.5;

    invoice.lines.forEach((line, index) => {
      const rowHeight = rowHeights[index];

      /*
       * A BREAK ONLY WHEN THE TABLE GENUINELY DOES NOT FIT.
       *
       * `singlePage` was settled above by measuring every row against the
       * room this page has, so when it holds there is nothing to test here
       * and no page can be added. When it does not hold, the rows run to the
       * bottom margin before carrying over -- the block below the table gets
       * its own space on the last page from the guard after the Total band --
       * and a continued table keeps its headings.
       *
       * The Total band is counted in, so the row that ends a page can never
       * leave the band to be written over the margin.
       */
      if (!singlePage && y + rowHeight + TOTAL_BAND_H > doc.page.height - MARGIN) {
        doc.addPage();
        y = MARGIN;
        y = tableHead(y);
      }

      const label = rowLabels[index];

      if (index % 2 === 1) {
        doc.rect(left, y, width, rowHeight).fill(ZEBRA);
      }

      doc.fillColor(TEXT).font('Helvetica').fontSize(rowMetric.font);
      doc.text(String(index + 1), col.sn + 5, y + textPad);
      doc.text(label, col.item, y + textPad, { width: ITEM_W });
      doc.text(String(line.quantity), col.qty, y + textPad, { width: 42, align: 'right' });
      doc.text(line.unit, col.unit, y + textPad, { width: 38 });
      doc.text(`${inr(line.rate)}`, col.rate, y + textPad, { width: 62, align: 'right' });
      // Quantity x Price/ unit — the two columns immediately to its left.
      doc.text(`${inr(line.amount)}`, col.amount, y + textPad, { width: 72, align: 'right' });

      y += rowHeight;
      doc.strokeColor(RULE).lineWidth(0.5).moveTo(left, y).lineTo(right, y).stroke();
    });

    /*
     * Totals row across the foot of the table.
     *
     * IT PRINTS `totals.subtotal`, IT DOES NOT ADD THE COLUMN UP AGAIN.
     * `buildInvoice` sums the very `line.amount` values rendered above into
     * that field, so re-summing them here could only ever produce the same
     * number or — through a second rounding of a floating-point sum — a
     * number a paisa away from the Sub Total in the summary block below. One
     * figure, computed once, printed in both places.
     *
     * The quantity beside it is a COUNT, not money: nothing downstream states
     * a total quantity, so it is summed here and rounding does not arise.
     */
    const quantityTotal = invoice.lines.reduce((sum, line) => sum + line.quantity, 0);

    doc.rect(left, y, width, 19).fill(BAND);
    doc.fillColor(TEXT).font('Helvetica-Bold').fontSize(9);
    doc.text('Total', col.item, y + 5);
    doc.text(String(quantityTotal), col.qty, y + 5, { width: 42, align: 'right' });
    doc.text(inr(invoice.totals.subtotal), col.amount, y + 5, { width: 72, align: 'right' });
    y += TOTAL_BAND_H;

    /*
     * The block below needs its measured height, not a round number. The flat
     * 230pt test this replaces moved the whole block to a new page on
     * invoices where it would have fitted, and left it short on invoices
     * where 230 was not enough.
     */
    if (y + footerHeight() > doc.page.height - MARGIN) {
      doc.addPage();
      y = MARGIN;
    }

    // =================================================================
    // AMOUNT IN WORDS + TERMS   |   TAX SUMMARY
    // =================================================================
    const summaryLeft = right - 210;
    const summaryTop = y;

    doc.fillColor(MUTED).font('Helvetica').fontSize(7.5)
      .text('All amounts in INR', left, y - 12);

    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(8.5)
      .text('Invoice Amount In Words', left, y);
    doc.fillColor(TEXT).font('Helvetica').fontSize(8.5)
      .text(amountWords, left, doc.y + 2, { width: width - 230 });

    let summaryY = summaryTop;
    const summaryRow = (label: string, value: string, strong = false) => {
      if (strong) {
        doc.rect(summaryLeft, summaryY - 2, 210, 20).fill(BLUE);
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10);
      } else {
        doc.fillColor(TEXT).font('Helvetica').fontSize(9);
      }
      doc.text(label, summaryLeft + 8, summaryY + 3, { width: 110 });
      doc.text(value, summaryLeft + 118, summaryY + 3, { width: 84, align: 'right' });
      summaryY += strong ? 24 : 15;
    };

    /*
     * Sub Total is the lines added up, as it always was — `subtotal` equals
     * `taxable_value` on every invoice without a deduction, so this block is
     * unchanged for them.
     *
     * WHERE ONE WAS TAKEN, IT IS SHOWN. The deduction and the value left to
     * tax are stated between the subtotal and the GST rows, so the reader can
     * follow the figure GST was actually charged on rather than finding a
     * taxable value that does not match the column above it.
     */
    summaryRow('Sub Total', inr(invoice.totals.subtotal));
    if (invoice.totals.discount_amount > 0) {
      summaryRow(
        `Less ${invoice.totals.discount_percent}%`,
        `- ${inr(invoice.totals.discount_amount)}`
      );
      summaryRow('Taxable Amount', inr(invoice.totals.taxable_value));
    }
    if (invoice.totals.intra_state) {
      summaryRow(`SGST@${(invoice.totals.gst_rate / 2).toFixed(1)}%`, inr(invoice.totals.sgst));
      summaryRow(`CGST@${(invoice.totals.gst_rate / 2).toFixed(1)}%`, inr(invoice.totals.cgst));
    } else {
      summaryRow(`IGST@${invoice.totals.gst_rate.toFixed(1)}%`, inr(invoice.totals.igst));
    }

    /*
     * THE ROUNDING, BETWEEN THE LAST TAX ROW AND THE TOTAL.
     *
     * The Total has always been printed in whole rupees while every figure
     * above it keeps its paise, so the column did not visibly add up: a
     * reader summing Taxable + SGST + CGST got 115.04 against a Total of
     * 115 and had nothing on the page to explain the 4 paise. This states
     * it, so the block reconciles:
     *
     *     amount before rounding  -  Rounding  =  Total
     *            115.04           -    0.04    =   115
     *            115.68           -   (0.32)   =   116
     *
     * DERIVED FROM THE PRINTED TOTAL, NOT FROM A SECOND RULE.
     * `wholeRupees` is the very function `inrWhole` formats, so this line
     * cannot disagree with the Total beneath it — including if the rounding
     * rule is ever changed, because both would move together.
     *
     * NOTHING IS RECOMPUTED FROM IT. This is a statement about the figure
     * already being printed; `grand_total`, the stored amount and every
     * figure in the API are untouched, exactly as `inrWhole` documents.
     *
     * Rounded to the paisa before printing because the subtraction is
     * floating point: 115.04 - 115 is 0.040000000000000036, and a value
     * only ever shown to two places should not carry the rest of that.
     */
    const roundedTotal = wholeRupees(invoice.totals.grand_total);
    const roundingDelta = Math.round((invoice.totals.grand_total - roundedTotal) * 100) / 100;
    summaryRow('Rounding', inr(roundingDelta));

    summaryRow('Total', inrWhole(invoice.totals.grand_total), true);

    y = Math.max(doc.y, summaryY) + 14;

    // Terms, with the QR + "Pay To" pair on its own row beneath them.
    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(8.5)
      .text('Terms And Conditions', left, y);
    if (invoice.supplier.terms) {
      doc.fillColor(TEXT).font('Helvetica').fontSize(8.5)
        .text(invoice.supplier.terms, left, doc.y + 2, { width: width / 2 - 14 });
    }
    /*
     * THE SCAN-TO-PAY QR WAS HERE AND IS GONE.
     *
     * It used to occupy a 72pt square at the left margin with "Pay To"
     * indented past it, so removing the image alone would have left that
     * indent and an empty column. "Pay To" therefore starts at the left
     * margin now and takes the full width, and the row's top comes from the
     * terms block directly rather than from a QR that no longer sets it.
     *
     * THE UPI ID HAS NOW GONE TOO, by request. The QR was removed first and
     * the typed VPA was kept as its fallback; with both gone the invoice
     * carries no UPI instruction at all and payment is by the bank details
     * below. The condition on this block drops `upi_payment.available` with
     * it -- a supplier with a VPA and no bank account would otherwise print
     * an empty "Pay To:" heading.
     */
    const termsBottom = doc.y;
    const payToTop = termsBottom + 10;

    const payToLeft = left;
    const bankWidth = right - payToLeft;

    if (invoice.supplier.bank_account) {
      doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(8.5).text('Pay To:', payToLeft, payToTop);

      doc.fillColor(TEXT).font('Helvetica').fontSize(8.5);
      const bank = [
        invoice.supplier.bank_name ? `Bank Name: ${invoice.supplier.bank_name}` : null,
        invoice.supplier.bank_account ? `Bank Account No.: ${invoice.supplier.bank_account}` : null,
        invoice.supplier.bank_ifsc ? `Bank IFSC code: ${invoice.supplier.bank_ifsc}` : null,
        invoice.supplier.bank_holder ? `Account Holder's Name: ${invoice.supplier.bank_holder}` : null,
      ].filter(Boolean) as string[];

      let bankY = doc.y + 2;
      bank.forEach((line) => {
        doc.text(line, payToLeft, bankY, { width: bankWidth });
        bankY = doc.y;
      });
    }

    y = Math.max(termsBottom, doc.y) + 16;

    /*
     * THE SIGNATURE BLOCK IS KEPT WHOLE, which is what stopped the blank
     * page at the end.
     *
     * "For: <company>" and "Authorized Signatory" are 48pt apart -- the gap
     * a signature is written in -- so the pair needs about 68pt. Only the
     * acknowledgment strip below was guarded; this was not, so when the
     * first line fitted and the second did not, PDFKit broke the page
     * ITSELF and carried just those two words over. The result was a final
     * page holding nothing but "Authorized Signatory", which is the blank
     * page people were seeing. Measured on a real invoice: 16 lines, page 2
     * contained 20 characters.
     *
     * Moving the whole block when it will not fit means the break happens
     * where a reader expects one, and never leaves a page with a single
     * stranded line on it.
     */
    if (y + SIGNATURE_BLOCK_H > doc.page.height - MARGIN) {
      doc.addPage();
      y = MARGIN;
    }

    // Signature block.
    doc.fillColor(TEXT).font('Helvetica-Bold').fontSize(9)
      .text(`For: ${invoice.supplier.legal_name}`, mid, y, { width: right - mid, align: 'right' });
    /*
     * The gap between the company name and the signatory line is the space a
     * signature is actually written in, so it is sized for a pen rather than
     * for the type: 48pt is a comfortable 17mm.
     */
    doc.font('Helvetica').fontSize(8).fillColor(MUTED)
      .text('Authorized Signatory', mid, y + 48, { width: right - mid, align: 'right' });

    y += 68;

    // =================================================================
    // ACKNOWLEDGMENT — the tear-off strip at the foot of the reference
    // =================================================================
    if (y < doc.page.height - 120) {
      doc.strokeColor(RULE).lineWidth(0.8).dash(3, { space: 3 })
        .moveTo(left, y).lineTo(right, y).stroke().undash();
      y += 10;

      doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(9)
        .text('Acknowledgment', left, y, { width, align: 'center' });
      y = doc.y + 6;

      doc.fillColor(TEXT).font('Helvetica-Bold').fontSize(9)
        .text(invoice.supplier.legal_name, left, y);

      doc.font('Helvetica-Bold').fontSize(8.5).text('Invoice To:', left, doc.y + 4);
      doc.font('Helvetica').fontSize(8.5)
        .text(invoice.customer.legal_name || invoice.customer.name, left, doc.y, { width: 240 });
      if (addressLine) {
        doc.text(addressLine, left, doc.y, { width: 240 });
      }

      doc.font('Helvetica-Bold').fontSize(8.5).text('Invoice Details:', mid + 10, y + 14);
      /*
       * THE SAME `invoice.invoice_date` THE BLOCK AT THE HEAD OF THE PAGE
       * PRINTS. One field, read twice — the date is never recomputed here, so
       * the tear-off strip a customer signs and the invoice it is attached to
       * cannot state different dates.
       */
      doc.font('Helvetica').fontSize(8.5)
        .text(`Invoice No. : ${invoice.invoice_number_display}`, mid + 10, doc.y)
        .text(`Invoice Date : ${dmy(invoice.invoice_date)}`, mid + 10, doc.y)
        // The same rounded figure the Total row prints. The strip is torn off
        // and signed as a receipt for that amount, so the two cannot differ.
        .text(`Invoice Amount : ${inrWhole(invoice.totals.grand_total)}`, mid + 10, doc.y);

      doc.fillColor(MUTED).fontSize(8)
        .text("Receiver's Seal & Sign", mid + 10, doc.y + 14, {
          width: right - (mid + 10),
          align: 'right',
        });
    }

    doc.end();
  });
}
