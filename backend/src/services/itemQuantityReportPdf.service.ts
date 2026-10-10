import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { ItemQuantityReport } from './itemQuantityReport.service';
import {
  THEME,
  LOGO_SIZE,
  logoPath,
  drawPageWatermark,
  inr,
  inrWhole,
  dmy,
  periodFileNamePart,
  safeFileNamePart,
} from './pdfTheme';

/**
 * Renders the Order Summary to PDF, on the server.
 *
 * The structure follows the supplied reference sheet: a single table with
 * ITEM NAME down the first column, one column per DATE across the top, the
 * quantity in each cell, and a TOTAL row ruled off at the foot — now closed
 * by the money the sheet accounts for.
 *
 *   Item Name    | Date 1 | Date 2 | ... | Total | Rate | Amount
 *   Face Towel   |      5 |      - |     |     5 | 12.50|   62.50
 *   Bath Towel   |     10 |      3 |     |    13 | 25.00|  325.00
 *   Total        |     15 |      3 |     |    18 |      |  387.50
 *
 * LANDSCAPE A4. Dates run across, and a fortnight of them does not fit the
 * portrait width the invoice uses. Even so a long period can outrun one page,
 * so the table WRAPS INTO BLOCKS: the date columns are split into chunks that
 * fit, each chunk drawn as its own table with the Item Name column repeated.
 * The Total, Rate and Amount columns ride on the FINAL block only, so the
 * money is stated once rather than repeated per chunk.
 *
 * EMPTY CELLS READ "-", NOT BLANK. A day an item did not move is a fact the
 * sheet states, and an empty cell is ambiguous between "none" and "not
 * filled in" when the sheet is checked against a hotel's own counts.
 *
 * The chrome — palette, banded header, zebra rows, totals band — comes from
 * `pdfTheme`, shared with the invoice, so the two documents are one pair.
 */

const MARGIN = 20;

/**
 * The item-name column, at its widest and its narrowest.
 *
 * It gives width back to the date columns as the period lengthens — a month
 * of dates is worth more than the tail of a long item name, and names
 * ellipsis rather than wrap, so the row height never changes.
 */
const ITEM_W_MAX = 148;
/**
 * The floor, sized so a real item name fits rather than ellipsises.
 *
 * IT WAS 82, AND THAT CUT NAMES OFF. The floor applies on the longest
 * periods, which is exactly when a report is hardest to read, and 82 less
 * the 12pt of cell padding leaves 70pt of text. Measured against the
 * catalogue actually in use -- 63 distinct names at the 8.5pt the rows are
 * drawn in -- that truncated 8 of them, including "Restaurant Full-Length
 * Curtain" at 116.5pt and "Housekeeping Uniform Set" at 101.4pt.
 *
 * 130 clears the widest of them with padding to spare: 0 of the 63 are cut.
 * The width comes out of the date columns, where it is spread across every
 * date and so costs each one very little -- and `itemBonus` still hands
 * back every unused point, so a short period is unaffected and still gets
 * the full `ITEM_W_FILL`.
 */
const ITEM_W_MIN = 130;

/**
 * A date column, at its widest and its narrowest.
 *
 * THE WIDTH IS CHOSEN TO FIT THE PERIOD, not fixed — that is the whole point.
 * A fixed 44pt column meant a 31-day month ALWAYS split into four blocks
 * however little data it held, and the last block plus the footer then spilled
 * onto a page that was otherwise empty. Sized to the period, a month fits one
 * table and one page.
 *
 * The floor is set by what a cell has to hold: a four-digit quantity at the
 * dense font is about 15pt, plus the 3pt gutter.
 */
const DATE_W_MAX = 44;
/**
 * 18pt leaves a 15pt cell, which holds a four-digit quantity at the dense
 * 7pt font (about 15.6pt for "9999", right-aligned into a 15pt box). It is
 * the smallest column that still fits the largest daily count a hotel
 * realistically sends, and it is what lets a 31-day month be ONE table.
 */
const DATE_W_MIN = 18;

/** The three closing columns, on the final block only. */
const TOTAL_W_BASE = 36;
const RATE_W_BASE = 44;
const AMOUNT_W_BASE = 60;

/*
 * ------------------------------------------------------------------
 * FILLING THE PAGE
 * ------------------------------------------------------------------
 *
 * The two constants above `DATE_W_MAX` and `ITEM_W_MAX` are COMFORTABLE
 * widths, not maxima for the sheet — and treating them as maxima is what left
 * the sheet with a blank strip down its right-hand side. A week of dates was
 * laid out as 148 + 7x44 + 140 = 596pt of table on 802pt of printable width:
 * a quarter of the page, blank, on every page of the document.
 *
 * The two below are the ceilings the fill pass may grow to once the
 * comfortable widths have been assigned. Every point between the two goes
 * back to the columns that can use it — the date grid first, then the item
 * name, which is the column that ellipsises and so gains the most from width.
 *
 * A long period never reaches them: it is already using the whole width, its
 * slack is nil, and the fill pass changes nothing about it.
 */

/** A date column may grow to this once the comfortable width is met. */
const DATE_W_FILL = 72;
/**
 * And the item name to this.
 *
 * Deliberately not unbounded. A report with one or two date columns cannot
 * fill the sheet however the width is shared out, and a 600pt column holding
 * "Bath Towel" reads worse than an honest margin does.
 */
const ITEM_W_FILL = 320;

/** Below this column width the grid switches to its dense font and day-only heads. */
const DENSE_BELOW = 30;

const HEAD_H = 20;
const ROW_H = 17;
/**
 * The air between one date block and the next.
 *
 * Tight on purpose: this gap is multiplied by the number of blocks, and it
 * was the difference between a fortnight's grid closing on one page and its
 * FOOTER ALONE spilling onto a second — the table itself had always fitted.
 */
const BLOCK_GAP = 10;
/** Height the closing notes and signature need, measured from what they draw. */
const FOOT_H = 46;

/** What a cell with nothing in it says. */
const EMPTY = '-';

/** "2026-08-21" -> "21-08", the compact form the date columns carry. */
function dm(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${d}-${m}`;
}

/** "2026-08-21" -> "21". Used only where every date shares one month. */
function dayOnly(iso: string): string {
  return iso.split('-')[2];
}

/**
 * How the whole grid is proportioned for THIS period.
 *
 * One decision, made once from the number of dates and the width available,
 * so the column widths, the fonts and the date-heading format cannot end up
 * disagreeing with each other.
 */
function planColumns(dateCount: number, available: number) {
  // What every date would get if they all shared one table.
  const ideal = dateCount > 0 ? available / dateCount : DATE_W_MAX;

  if (ideal >= DATE_W_MIN) {
    // They all fit. Cap the width so three dates do not get a third of the
    // page each, and hand whatever is left back to the item name.
    const dateW = Math.min(DATE_W_MAX, ideal);
    return {
      dateW,
      perBlock: dateCount || 1,
      itemBonus: Math.max(0, available - dateW * dateCount),
      dense: dateW < DENSE_BELOW,
    };
  }

  // Too many dates for one table even at the floor: fall back to blocks, each
  // holding as many floor-width columns as the page can carry.
  const perBlock = Math.max(1, Math.floor(available / DATE_W_MIN));
  return { dateW: DATE_W_MIN, perBlock, itemBonus: 0, dense: true };
}

/** Splits the dates into groups that each fit the page width. */
function chunkDates(dates: string[], perBlock: number): string[][] {
  if (dates.length === 0) return [[]];
  const blocks: string[][] = [];
  for (let i = 0; i < dates.length; i += perBlock) {
    blocks.push(dates.slice(i, i + perBlock));
  }
  return blocks;
}

/** The column separators: light enough for the rows, visible on the heading band. */
const GRID_LINE = '#C3CEC8';

export function renderItemQuantityReportPdf(report: ItemQuantityReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    /*
     * NO AUTOMATIC FIRST PAGE, so the watermark handler can be attached
     * before any page exists. PDFKit creates the first page during
     * construction, which would fire `pageAdded` before there is a listener
     * for it — page one would be the single page in the document with no
     * watermark. Adding it by hand below means every page, first included,
     * goes through the identical path, and so does every page PDFKit adds
     * itself when the grid overflows.
     */
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: MARGIN,
      autoFirstPage: false,
    });
    doc.on('pageAdded', () => drawPageWatermark(doc));
    doc.addPage();
    const chunks: Buffer[] = [];

    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = MARGIN;
    const right = doc.page.width - MARGIN;
    const width = right - left;
    const bottomLimit = doc.page.height - MARGIN - 16;

    /*
     * THE GRID'S PROPORTIONS, decided once for this period.
     *
     * Measured against the FINAL block's width, which is the widest — sizing
     * to a middle block would let the last one overflow the page.
     */
    /*
     * The closing three start at their comfortable widths and, like the item
     * and date columns, may grow in the fill pass below. Held as locals so
     * every reference further down reads the width actually used.
     */
    let TOTAL_W = TOTAL_W_BASE;
    let RATE_W = RATE_W_BASE;
    let AMOUNT_W = AMOUNT_W_BASE;
    let closingW = TOTAL_W + RATE_W + AMOUNT_W;
    const plan = planColumns(report.dates.length, width - ITEM_W_MIN - closingW);
    let DATE_W = plan.dateW;
    // Whatever the dates did not need goes back to the item name, up to its
    // full width — a short period gets roomy names, a month gets ellipsis.
    let ITEM_W = Math.min(ITEM_W_MAX, ITEM_W_MIN + plan.itemBonus);
    const blocks = chunkDates(report.dates, plan.perBlock);

    /*
     * ---------------------------------------------------------------
     * THE FILL PASS — spend the width the plan left on the table
     * ---------------------------------------------------------------
     *
     * MEASURED AGAINST THE WIDEST BLOCK, not against one of them. Blocks do
     * not all have the same width: every block but the last carries
     * `perBlock` date columns, while the last carries the remainder PLUS the
     * three closing money columns. Growing to fit one of those can overflow
     * the other, so the widest is what the growth is bounded by, and the
     * page can then hold every block.
     */
    const widestBlock = (itemW: number, dateW: number) =>
      Math.max(
        ...blocks.map(
          (block, index) =>
            itemW +
            block.length * dateW +
            (index === blocks.length - 1 ? closingW : 0)
        )
      );

    /*
     * Growing a date column by one point widens a block by as many points as
     * it has date columns, so the largest block's count is the exchange rate
     * the growth is divided by. It is the largest, so no block can overflow.
     */
    const widestDateCount = Math.max(1, ...blocks.map((block) => block.length));

    // 1. The date grid, up to its fill ceiling.
    const dateRoom = Math.max(0, width - widestBlock(ITEM_W, DATE_W));
    DATE_W += Math.max(0, Math.min(DATE_W_FILL - DATE_W, dateRoom / widestDateCount));

    // 2. Then the item name, which ellipsises and so gains most from the rest.
    const itemRoom = Math.max(0, width - widestBlock(ITEM_W, DATE_W));
    ITEM_W += Math.max(0, Math.min(ITEM_W_FILL - ITEM_W, itemRoom));

    /*
     * 3. ANYTHING STILL LEFT IS SHARED OUT, IN PROPORTION.
     *
     * Steps 1 and 2 stop at their ceilings, and with only a few date columns
     * those ceilings leave a blank strip down the right of the page — 270pt
     * of it on a one-date report, a third of the sheet. The remainder is
     * handed to EVERY column in proportion to the width it already holds, so
     * the grid reaches the margin without any one column being stretched out
     * of scale with the others.
     *
     * A long period never gets here: its slack is already nil, the factor is
     * 1, and nothing about it changes. Only widths move — the fonts, and the
     * dense/roomy decision that was taken from them, are untouched.
     */
    const grown = widestBlock(ITEM_W, DATE_W);
    if (grown > 0 && width - grown > 0.5) {
      const factor = width / grown;
      ITEM_W *= factor;
      DATE_W *= factor;
      TOTAL_W *= factor;
      RATE_W *= factor;
      AMOUNT_W *= factor;
      closingW = TOTAL_W + RATE_W + AMOUNT_W;
    }

    /*
     * A dense grid drops to a smaller figure font and to DAY-ONLY headings.
     * Dropping the month is safe only when every date shares one — otherwise
     * "01" after "31" would be genuinely ambiguous — so it is checked rather
     * than assumed. The full range is stated in the header either way.
     */
    const oneMonth =
      report.dates.length > 0 &&
      new Set(report.dates.map((d) => d.slice(0, 7))).size === 1;
    /*
     * DENSE IS DECIDED ON THE FINAL COLUMN WIDTH, not on the planned one.
     *
     * `plan.dense` was measured before the fill pass widened the columns. A
     * grid that was cramped at 26pt and is now 72pt would still have been set
     * in the 7pt figure font and headed "21" instead of "21-08" — small type
     * in a wide column, which is the opposite of what the extra width was
     * taken for. Re-reading it here is what lets a widened grid also be a
     * readable one.
     */
    const dense = DATE_W < DENSE_BELOW;
    const useDayOnly = dense && oneMonth;
    const gridFont = dense ? 7 : 8.5;
    const headFont = dense ? 6.8 : 8;
    const dateHead = (iso: string) => (useDayOnly ? dayOnly(iso) : dm(iso));

    /**
     * Draws one right-aligned figure, SHRUNK TO FIT rather than clipped.
     *
     * A cell sized for a four-digit quantity meets a five-digit one the day a
     * large hotel sends ten thousand of something, and a figure that silently
     * loses a digit is worse than a small one. Glyph widths scale linearly
     * with font size, so the size that fits is arithmetic, not a search.
     *
     * `ellipsis` is the backstop: past the floor the number is visibly
     * truncated instead of running into the next column.
     */
    const figure = (
      value: string,
      x: number,
      top: number,
      boxW: number,
      maxFont: number,
      bold = false
    ) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(maxFont);
      const w = doc.widthOfString(value);
      if (w > boxW) {
        doc.fontSize(Math.max(5.2, (maxFont * boxW) / w));
      }
      doc.text(value, x, top, { width: boxW, align: 'right', lineBreak: false, ellipsis: true });
      doc.fontSize(maxFont);
    };

    // =================================================================
    // HEADER — logo, company, then who and what period this is for
    // =================================================================
    doc.rect(left, MARGIN, width, 24).fill(THEME.PRIMARY);
    doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(13)
      .text('Order Summary', left, MARGIN + 6, { width, align: 'center' });

    let y = MARGIN + 34;

    /*
     * THE MARK, AT `LOGO_SIZE`. Square source art and a square `fit` box, so
     * PDFKit scales it without distortion. It is laid out BESIDE the company
     * block rather than above it, so a larger logo widens the header instead
     * of pushing the table down the page.
     */
    const logo = logoPath();
    if (logo) {
      try {
        doc.image(logo, left, y, { fit: [LOGO_SIZE, LOGO_SIZE] });
      } catch {
        // A missing or unreadable image must never cost the report.
      }
    }

    const companyX = left + (logo ? LOGO_SIZE + 12 : 0);
    /** Where the company block must stop, so it can never run into the details. */
    const companyW = left + width / 2 - 16 - companyX;

    doc.fillColor(THEME.PRIMARY).font('Helvetica-Bold').fontSize(14)
      .text(report.supplier.legal_name, companyX, y, { width: companyW });
    doc.font('Helvetica').fontSize(8.5).fillColor(THEME.TEXT)
      .text(report.supplier.address, companyX, doc.y + 1, { width: companyW });
    if (report.supplier.phone) {
      doc.text(`Phone no.: ${report.supplier.phone}`, companyX, doc.y, { width: companyW });
    }
    if (report.supplier.gstin) {
      doc.font('Helvetica-Bold')
        .text(`GSTIN: ${report.supplier.gstin}`, companyX, doc.y, { width: companyW });
    }
    const companyBottom = doc.y;

    // The right-hand block: who this is for, and exactly what window and type
    // it covers — the same facts the invoice is headed with.
    const detailX = left + width / 2 + 8;
    let detailY = y;

    doc.fillColor(THEME.PRIMARY).font('Helvetica-Bold').fontSize(9.5)
      .text('Order Summary Details', detailX, detailY);
    detailY = doc.y + 3;

    const detail = (label: string, value: string) => {
      const valueX = detailX + 112;
      const valueW = right - valueX;
      const text = value || EMPTY;

      doc.fillColor(THEME.TEXT).font('Helvetica').fontSize(8.5)
        .text(label, detailX, detailY, { width: 108 });
      doc.font('Helvetica-Bold')
        .text(text, valueX, detailY, { width: valueW, align: 'right' });

      /*
       * A VALUE THAT WRAPPED TAKES THE ROWS IT NEEDS.
       *
       * The row used to advance a flat 12pt however many lines the value
       * actually ran to. A long business address wraps to three lines inside
       * `valueW`, so the next two labels were written straight over lines two
       * and three of it — the address read as truncated because it was
       * overprinted, not because it was cut.
       *
       * Stepping by the lines drawn keeps the 12pt rhythm for every one-line
       * row exactly as before, and lets only a wrapping value grow. Both
       * heights are measured the same way, so their ratio is the line count.
       */
      const lines = Math.max(
        1,
        Math.round(doc.heightOfString(text, { width: valueW }) /
                   doc.heightOfString('M', { width: valueW }))
      );
      detailY += 12 * lines;
    };

    detail('Business:', report.business.name);
    // The business's own address, so the sheet is addressed as well as titled.
    detail(
      'Address:',
      [report.business.address, report.business.city, report.business.pincode]
        .filter(Boolean).join(', ')
    );
    detail('Invoice No.:', report.invoice_number_display);
    detail('Type:', report.laundry_type_label || EMPTY);
    detail('Date Range:', `${dmy(report.period.from)} to ${dmy(report.period.to)}`);
    detail('Orders:', String(report.order_count));

    // The taller of the two columns decides where the rule goes, so neither
    // block can ever be written over by it.
    y = Math.max(companyBottom, detailY, y + (logo ? LOGO_SIZE : 0)) + 8;
    doc.moveTo(left, y).lineTo(right, y).strokeColor(THEME.PRIMARY).lineWidth(1).stroke();
    y += 10;

    // =================================================================
    // THE GRID
    // =================================================================
    blocks.forEach((blockDates, blockIndex) => {
      const isLastBlock = blockIndex === blocks.length - 1;
      // The closing columns ride on the final block only.
      const closingX = left + ITEM_W + blockDates.length * DATE_W;
      const tableW = ITEM_W + blockDates.length * DATE_W + (isLastBlock ? closingW : 0);

      /*
       * HOW TALL THE HEADING BAND HAS TO BE.
       *
       * MEASURED, not counted. An order number is much wider than a date
       * column — about 55pt of ink against a column of 19-51pt — so it needs
       * more than one line inside that column. Counting one line per order
       * is what left the numbers nowhere to go but sideways, across the
       * columns beside them. Each date's stack is measured at the very font
       * and width it is drawn in, and the tallest stack sets the band.
       */
      const ORDER_FONT_MAX = Math.min(headFont, 6.5);
      const ORDER_W = DATE_W - 3;

      /**
       * One order number, broken into the lines its column can hold.
       *
       * PDFKIT BREAKS LINES AT SPACES, AND AN ORDER NUMBER HAS NONE. Giving
       * `text` a `width` therefore never contained it: the number was laid
       * out as one unbreakable word and simply ran on past the column, across
       * whatever was drawn beside it. Splitting at the character the column
       * runs out at is what actually keeps it inside.
       *
       * The size is the one `figure` would have chosen — shrink to fit, and
       * no smaller than 5.2pt — so the digits stay exactly the size they are
       * on the sheet today and only their arrangement changes.
       */
      const orderLinesFor = (text: string) => {
        doc.font('Helvetica').fontSize(ORDER_FONT_MAX);
        const full = doc.widthOfString(text);
        const size =
          full > ORDER_W ? Math.max(5.2, (ORDER_FONT_MAX * ORDER_W) / full) : ORDER_FONT_MAX;
        doc.fontSize(size);

        const lines: string[] = [];
        let current = '';
        for (const ch of text) {
          if (current && doc.widthOfString(current + ch) > ORDER_W) {
            lines.push(current);
            current = ch;
          } else {
            current += ch;
          }
        }
        if (current) lines.push(current);
        return { size, lineH: doc.currentLineHeight(), lines: lines.length ? lines : [text] };
      };

      /*
       * HOW TALL THE HEADING BAND HAS TO BE — measured, not counted.
       *
       * A number that needs three lines is given three lines' worth of band,
       * so the rows underneath start below it rather than through it.
       */
      // 8pt is the one order line the band has always carried, so a block
      // with no order numbers keeps exactly the height it had.
      let orderStackH = 8;
      blockDates.forEach((date) => {
        const list = report.orders_by_date?.[date] || [];
        const stack = list.reduce((sum, orderNo) => {
          const { lines, lineH } = orderLinesFor(orderNo);
          return sum + lines.length * lineH;
        }, 0);
        orderStackH = Math.max(orderStackH, stack);
      });
      const blockHeadH = HEAD_H + orderStackH;

      /*
       * VERTICAL LINES BETWEEN THE COLUMNS.
       *
       * One line at every column edge — the item name, each date, and the
       * Total / Rate / Amount columns — drawn over each stretch of the table
       * that sits on one page (heading to last row drawn), so a table that
       * continues onto the next page gets its own lines there too. The rows,
       * their order and the horizontal rules are untouched; every figure is
       * already inset from its column's edge, so no line runs through one.
       */
      const columnXs = Array.from(new Set([
        left,
        left + ITEM_W,
        ...blockDates.map((_, i) => left + ITEM_W + (i + 1) * DATE_W),
        ...(isLastBlock ? [closingX + TOTAL_W, closingX + TOTAL_W + RATE_W, left + tableW] : []),
      ]));
      let segTop: number | null = null;
      const closeSegment = () => {
        if (segTop !== null && y > segTop) {
          doc.save();
          doc.strokeColor(GRID_LINE).lineWidth(0.5);
          for (const x of columnXs) doc.moveTo(x, segTop).lineTo(x, y).stroke();
          doc.restore();
        }
        segTop = null;
      };

      const head = (top: number): number => {
        if (segTop === null) segTop = top;
        doc.rect(left, top, tableW, blockHeadH).fill(THEME.PRIMARY);
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(headFont);
        doc.text('Item Name', left + 6, top + 5, {
          width: ITEM_W - 12, lineBreak: false, ellipsis: true,
        });

        // Crisp vector downward arrow (↓) after Item Name
        const w1 = doc.widthOfString('Item Name');
        const arrow1X = left + 6 + w1 + 4;
        if (arrow1X < left + ITEM_W - 4) {
          doc.strokeColor('#FFFFFF').lineWidth(1)
            .moveTo(arrow1X, top + 5.5).lineTo(arrow1X, top + 10.5).stroke()
            .moveTo(arrow1X - 1.8, top + 8.8).lineTo(arrow1X, top + 11).lineTo(arrow1X + 1.8, top + 8.8).stroke();
        }

        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(Math.min(headFont, 6.5));
        doc.text('Order Number', left + 6, top + 13, {
          width: ITEM_W - 12, lineBreak: false, ellipsis: true,
        });

        // Crisp vector rightward arrow (→) after Order Number
        const w2 = doc.widthOfString('Order Number');
        const arrow2X = left + 6 + w2 + 3;
        const arrow2Y = top + 16;
        if (arrow2X + 6 < left + ITEM_W - 4) {
          doc.strokeColor('#FFFFFF').lineWidth(1)
            .moveTo(arrow2X, arrow2Y).lineTo(arrow2X + 5, arrow2Y).stroke()
            .moveTo(arrow2X + 3.5, arrow2Y - 1.8).lineTo(arrow2X + 5.2, arrow2Y).lineTo(arrow2X + 3.5, arrow2Y + 1.8).stroke();
        }
        blockDates.forEach((date, i) => {
          const dateStr = dateHead(date);
          const orderNumbers = report.orders_by_date?.[date] || [];

          doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(headFont);
          doc.text(dateStr, left + ITEM_W + i * DATE_W, top + 5, {
            width: DATE_W - 3,
            align: 'right',
            lineBreak: false,
          });

          /*
           * EACH NUMBER STAYS INSIDE ITS OWN COLUMN.
           *
           * `figure` draws on ONE line, and past its shrink-to-fit floor it
           * simply overran: at 5.2pt an order number is 55.5pt of ink laid
           * into a column of 19-51pt, so every number ran across the ones
           * beside it — which is the overlap. Drawn as ordinary text bounded
           * by the column, a number that does not fit takes another line
           * within its own column rather than another column's space.
           *
           * The first line sits at top + 13, exactly where it always did, so
           * a single order number is unmoved.
           */
          let orderY = top + 5 + 8;
          orderNumbers.forEach((orderNo) => {
            const { size, lineH, lines } = orderLinesFor(orderNo);
            doc.font('Helvetica').fontSize(size).fillColor('#FFFFFF');
            lines.forEach((line) => {
              doc.text(line, left + ITEM_W + i * DATE_W, orderY, {
                width: ORDER_W,
                align: 'right',
                lineBreak: false,
              });
              orderY += lineH;
            });
          });
        });
        if (isLastBlock) {
          doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(headFont);
          doc.text('Total', closingX, top + 6, { width: TOTAL_W - 6, align: 'right' });
          // PDFKit's built-in fonts are WinAnsi and have no rupee glyph, so
          // the currency is stated in the heading rather than per figure.
          doc.text('Rate (INR)', closingX + TOTAL_W, top + 6, { width: RATE_W - 6, align: 'right' });
          doc.text('Amount (INR)', closingX + TOTAL_W + RATE_W, top + 6, {
            width: AMOUNT_W - 6,
            align: 'right',
          });
        }
        return top + blockHeadH;
      };

      /*
       * WHERE A BLOCK STARTS.
       *
       * Each block is its own table, so one is not begun in the last inch of
       * a page and split after two rows — it takes a fresh page whenever the
       * whole block would fit on one. A block taller than a page still
       * splits, and the row loop below repeats the heading when it does.
       */
      const blockH =
        (blocks.length > 1 ? 12 : 0) +
        blockHeadH +
        report.rows.length * ROW_H +
        // Total, Total Item Categories and Total Amount rows.
        (ROW_H + 2) * 3 +
        BLOCK_GAP +
        // The last block must leave room for the notes and signature under
        // it, or the table fits and the footer alone takes a second page.
        (isLastBlock ? FOOT_H : 0);
      const fitsOnAFreshPage = blockH <= bottomLimit - MARGIN;

      /*
       * THE FIRST BLOCK NEVER TAKES A FRESH PAGE, because it is already on
       * one. Only the header sits above it, so moving it along left page one
       * holding nothing but the header and started the grid on page two —
       * the blank first page. The block is no more likely to fit whole for
       * having been moved; it just splits a page later.
       *
       * For every later block the rule is unchanged: a block that would fit
       * whole on a fresh page takes one rather than being split. Either way a
       * block with no room for its heading and two rows still moves on, so a
       * heading can never be orphaned at the foot of a page.
       */
      if (
        y + blockH > bottomLimit &&
        ((blockIndex > 0 && fitsOnAFreshPage) || y + blockHeadH + ROW_H * 2 > bottomLimit)
      ) {
        doc.addPage();
        y = MARGIN;
      }

      if (blocks.length > 1) {
        doc.fillColor(THEME.MUTED).font('Helvetica').fontSize(7.5)
          .text(
            `Dates ${dmy(blockDates[0])} to ${dmy(blockDates[blockDates.length - 1])}` +
              ` (${blockIndex + 1} of ${blocks.length})`,
            left, y
          );
        y = doc.y + 3;
      }

      y = head(y);

      report.rows.forEach((row, index) => {
        // A continued table keeps its headings, so page two is still readable.
        if (y + ROW_H > bottomLimit) {
          closeSegment();
          doc.addPage();
          y = MARGIN;
          y = head(y);
        }

        if (index % 2 === 1) {
          doc.rect(left, y, tableW, ROW_H).fill(THEME.ZEBRA);
        }

        doc.fillColor(THEME.TEXT).font('Helvetica').fontSize(8.5);
        doc.text(row.item_name || EMPTY, left + 6, y + 5, {
          width: ITEM_W - 12,
          lineBreak: false,
          ellipsis: true,
        });

        blockDates.forEach((date, i) => {
          const value = row.by_date[date];
          // "-", not blank: a day this item did not move is stated, so the
          // cell is never ambiguous between "none" and "not filled in".
          figure(
            value ? String(value) : EMPTY,
            left + ITEM_W + i * DATE_W,
            y + 5,
            DATE_W - 3,
            gridFont
          );
        });

        if (isLastBlock) {
          figure(row.total ? String(row.total) : EMPTY, closingX, y + 5, TOTAL_W - 6, 8.5, true);
          figure(row.rate ? inr(row.rate) : EMPTY, closingX + TOTAL_W, y + 5, RATE_W - 6, 8.5);
          figure(
            row.amount ? inr(row.amount) : EMPTY,
            closingX + TOTAL_W + RATE_W, y + 5, AMOUNT_W - 6, 8.5, true
          );
        }
        doc.font('Helvetica').fontSize(8.5);

        y += ROW_H;
        doc.strokeColor(THEME.RULE).lineWidth(0.5)
          .moveTo(left, y).lineTo(left + tableW, y).stroke();
      });

      // ---- TOTAL row, the way the reference sheet closes the sheet ----
      if (y + ROW_H + 4 > bottomLimit) {
        closeSegment();
        doc.addPage();
        y = MARGIN;
        y = head(y);
      }

      doc.rect(left, y, tableW, ROW_H + 2).fill(THEME.BAND);
      doc.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(8.5);
      doc.text('Total', left + 6, y + 6, {
        width: ITEM_W - 12, lineBreak: false, ellipsis: true,
      });
      blockDates.forEach((date, i) => {
        const value = report.totals_by_date[date];
        figure(
          value ? String(value) : EMPTY,
          left + ITEM_W + i * DATE_W,
          y + 6,
          DATE_W - 3,
          gridFont,
          true
        );
      });
      if (isLastBlock) {
        figure(String(report.grand_total), closingX, y + 6, TOTAL_W - 6, 8.5, true);
        // No total under Rate: a column of prices does not add up to
        // anything, and a figure there would invite being read as one.
        figure(EMPTY, closingX + TOTAL_W, y + 6, RATE_W - 6, 8.5, true);
        /*
         * THE EX-TAX SUM, which is what this column adds up to.
         *
         * It keeps its paise, unlike the payable figure below: the Amount
         * cells above are what it is the sum of, and rounding it here would
         * leave a column that does not add up to its own total. The amount
         * the customer actually owes is in the tax block under the table,
         * where the GST that is missing from this figure is added to it.
         */
        figure(
          inr(report.amount_total),
          closingX + TOTAL_W + RATE_W, y + 6, AMOUNT_W - 6, 8.5, true
        );
      }
      y += ROW_H + 2;

      /*
       * ---- TOTAL ITEM CATEGORIES, between the Total and Total Amount ----
       *
       * How many distinct items had a quantity above zero on each day, and
       * across the period under the Total column. A "-" cell (zero or no
       * quantity) is not counted. From the same rows as the grid above.
       */
      if (y + ROW_H + 4 > bottomLimit) {
        closeSegment();
        doc.addPage();
        y = MARGIN;
        y = head(y);
      }

      doc.rect(left, y, tableW, ROW_H + 2).fill(THEME.BAND);
      doc.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(8.5);
      doc.text('Total Item Categories', left + 6, y + 6, {
        width: ITEM_W - 12, lineBreak: false, ellipsis: true,
      });
      blockDates.forEach((date, i) => {
        const value = report.item_categories_by_date?.[date];
        figure(
          value ? String(value) : EMPTY,
          left + ITEM_W + i * DATE_W,
          y + 6,
          DATE_W - 3,
          gridFont,
          true
        );
      });
      if (isLastBlock) {
        figure(
          report.item_categories_total ? String(report.item_categories_total) : EMPTY,
          closingX, y + 6, TOTAL_W - 6, 8.5, true
        );
        figure(EMPTY, closingX + TOTAL_W, y + 6, RATE_W - 6, 8.5, true);
        figure(EMPTY, closingX + TOTAL_W + RATE_W, y + 6, AMOUNT_W - 6, 8.5, true);
      }
      y += ROW_H + 2;

      /*
       * ---- TOTAL AMOUNT, under the pieces it was charged for ----
       *
       * The row above closes each day's COUNT; this closes each day's
       * MONEY, in the same columns, so a hotel questioning one day's
       * charge can read it off that day rather than deriving it.
       *
       * FROM `amounts_by_date`, NOT FROM PIECES x RATE. An item whose
       * price changed mid-period has two rates in one column, and
       * multiplying the count by either would be wrong on every day the
       * other was in force. The service sums the per-day figures the query
       * already returns, which is right in both cases.
       *
       * EX-TAX, like the Amount column it closes. GST is added once, in
       * the tax block below the table, and adding it here as well would
       * have the sheet charging it twice.
       */
      if (y + ROW_H + 4 > bottomLimit) {
        closeSegment();
        doc.addPage();
        y = MARGIN;
        y = head(y);
      }

      doc.rect(left, y, tableW, ROW_H + 2).fill(THEME.BAND);
      doc.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(8.5);
      doc.text('Total Amount', left + 6, y + 6, {
        width: ITEM_W - 12, lineBreak: false, ellipsis: true,
      });
      /*
       * A DAY'S AMOUNT IS NEVER CUT SHORT.
       *
       * `figure` ellipsises once its shrink-to-fit floor is reached, which is
       * fine for a piece count but would print a partial rupee figure on a
       * long period's narrow columns -- a number that no longer agrees with
       * the day's orders. When the whole figure cannot fit on one line it is
       * split over two (rupees, then paise) inside the same cell instead.
       */
      const amountFigure = (value: string, x: number, top: number, boxW: number, maxFont: number) => {
        doc.font('Helvetica-Bold').fontSize(maxFont);
        const w = doc.widthOfString(value);
        if (w <= boxW || (maxFont * boxW) / w >= 5.2) {
          figure(value, x, top, boxW, maxFont, true);
          return;
        }
        const dot = value.lastIndexOf('.');
        const lines = dot > 0 ? [value.slice(0, dot), value.slice(dot)] : [value];
        const widest = Math.max(...lines.map((line) => doc.widthOfString(line)));
        const size = Math.min(maxFont, Math.max(4, (maxFont * boxW) / widest), 6.5);
        doc.fontSize(size);
        lines.forEach((line, n) => {
          doc.text(line, x, top - 3 + n * (size + 1), { width: boxW, align: 'right', lineBreak: false });
        });
        doc.fontSize(maxFont);
      };

      blockDates.forEach((date, i) => {
        const value = report.amounts_by_date?.[date];
        const x = left + ITEM_W + i * DATE_W;
        // A rupee figure is wider than a piece count, so this row alone
        // steps down a little to keep the widest day inside its column.
        if (value) {
          amountFigure(inr(value), x, y + 6, DATE_W - 3, Math.min(gridFont, 7));
        } else {
          figure(EMPTY, x, y + 6, DATE_W - 3, Math.min(gridFont, 7), true);
        }
      });
      if (isLastBlock) {
        // The period's own ex-tax total, under the Amount column, so the
        // days across and the items down close on the same figure.
        figure(EMPTY, closingX, y + 6, TOTAL_W - 6, 8.5, true);
        figure(EMPTY, closingX + TOTAL_W, y + 6, RATE_W - 6, 8.5, true);
        figure(
          inr(report.amount_total),
          closingX + TOTAL_W + RATE_W, y + 6, AMOUNT_W - 6, 8.5, true
        );
      }
      y += ROW_H + 2;

      closeSegment();
      doc.strokeColor(THEME.PRIMARY).lineWidth(1)
        .moveTo(left, y).lineTo(left + tableW, y).stroke();
      y += BLOCK_GAP;
    });

    // =================================================================
    // FOOT
    // =================================================================
    if (y + FOOT_H > bottomLimit) {
      doc.addPage();
      y = MARGIN;
    }

    /*
     * THE DEFECTIVE NOTE, only where there is one.
     *
     * The grid counts BILLED pieces, which is what the invoice charges for —
     * the pieces collected, damaged ones included. The Sorter's finding is
     * still stated, because a hotel should read it here rather than discover
     * it elsewhere, but it is a note on the count and no longer a deduction
     * from it.
     */
    const defectiveTotal = report.rows.reduce((sum, row) => sum + row.defective_total, 0);
    if (defectiveTotal > 0) {
      const orderedTotal = report.rows.reduce((sum, row) => sum + row.ordered_total, 0);
      doc.fillColor(THEME.MUTED).font('Helvetica').fontSize(8)
        .text(
          `${orderedTotal} piece(s) collected, of which ${defectiveTotal} `
            + `found defective; all ${report.grand_total} are billed.`,
          left, y, { width }
        );
      y = doc.y + 6;
    }

    /* =================================================================
     * THE TAX, AND WHAT IS ACTUALLY PAYABLE
     *
     * The grid above is ex-tax and always has been, which left this sheet
     * quoting a smaller figure than the invoice it travels with. The two
     * documents go to the customer together, so they have to agree.
     *
     * THESE ARE THE INVOICE'S OWN NUMBERS. Where an invoice has been issued
     * for this period they are read from it rather than recalculated, so
     * whatever it was raised with — including any deduction — is what shows
     * here. `tax.from_issued_invoice` says which happened, and the note
     * below says so in words rather than leaving a reader to wonder whether
     * two documents were computed twice.
     * ================================================================= */
    const tax = report.tax;
    const taxBoxW = 240;
    const taxLeft = left + width - taxBoxW;
    /*
     * The grid above sets its Amount figures `AMOUNT_W - 6` wide, so they
     * stop 6pt short of the column's edge. These figures are read against
     * those, directly beneath them, so they stop 6pt short too — otherwise
     * the same 49,093.00 appears twice, 6pt apart, in what reads as one
     * column of money.
     */
    const taxRow = (label: string, value: string, strong = false) => {
      doc.fillColor(strong ? THEME.TEXT : THEME.MUTED)
        .font(strong ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(strong ? 10 : 8.5);
      doc.text(label, taxLeft, y, { width: taxBoxW - 90 });
      doc.text(value, taxLeft + taxBoxW - 90, y, { width: 90 - 6, align: 'right' });
      y += strong ? 16 : 13;
    };

    if (y + 115 > bottomLimit) {
      doc.addPage();
      y = MARGIN;
    }

    doc.moveTo(taxLeft, y).lineTo(left + width, y)
      .strokeColor(THEME.RULE).lineWidth(0.5).stroke();
    y += 6;

    /*
     * TOTAL AMOUNT − DISCOUNT + CGST + SGST, then ROUNDING, then TOTAL.
     *
     * Starts from this sheet's own Total Amount (the figure closing the
     * Amount column above). The discount line appears only when the
     * billing-cycle invoice applied one, and is not taken twice. Rounding is
     * the Invoice PDF's own line — grand total less the whole-rupee total —
     * so this block reconciles with the invoice's rounded final total.
     */
    taxRow('Total Amount', inr(tax.total_amount ?? report.amount_total));
    if ((tax.discount_amount ?? 0) > 0) {
      taxRow(`Less ${tax.discount_percent}% discount`, `- ${inr(tax.discount_amount)}`);
    }
    if (tax.intra_state) {
      taxRow(`CGST @ ${tax.gst_rate / 2}%`, inr(tax.cgst));
      taxRow(`SGST @ ${tax.gst_rate / 2}%`, inr(tax.sgst));
    } else {
      taxRow(`IGST @ ${tax.gst_rate}%`, inr(tax.igst));
    }
    taxRow('Rounding', inr(tax.rounding ?? 0));

    doc.moveTo(taxLeft, y).lineTo(left + width, y)
      .strokeColor(THEME.PRIMARY).lineWidth(1).stroke();
    y += 5;
    /*
     * THE PAYABLE FIGURE, IN WHOLE RUPEES — the same `inrWhole` the invoice
     * prints its own total with, so the two documents round identically
     * rather than one showing 1,800.68 and the other 1,801.
     */
    taxRow('Total', inrWhole(tax.grand_total), true);
    y += 4;

    doc.fillColor(THEME.MUTED).font('Helvetica').fontSize(7.5)
      .text(
        'Quantities are the billable pieces for the period and laundry type stated above. ' +
          'Amount is quantity x rate, exclusive of tax; the Total above includes GST and '
          + (tax.from_issued_invoice
            ? 'is taken from the tax invoice of the same number.'
            : 'is what the tax invoice for this period will charge.')
          + ' This sheet accompanies that invoice and does not itself demand payment.',
        left, y, { width }
      );

    doc.fillColor(THEME.TEXT).font('Helvetica-Bold').fontSize(9)
      .text(`For: ${report.supplier.legal_name}`, left, doc.y + 10, { width, align: 'right' });
    doc.font('Helvetica').fontSize(8).fillColor(THEME.MUTED)
      .text('Authorized Signatory', left, doc.y + 16, { width, align: 'right' });

    doc.end();
  });
}

/**
 * `EstablishmentName_01-Aug-2026_to_15-Aug-2026_Order_Summary.pdf`.
 *
 * The same establishment-and-period shape the invoice's file name uses, so a
 * folder of downloads sorts the pair together, with the suffix telling the
 * two documents apart.
 */
export function itemQuantityReportFileName(report: ItemQuantityReport): string {
  const name = safeFileNamePart(report.business.name) || 'Business';
  const period = periodFileNamePart(report.period.from, report.period.to);
  const type = report.laundry_type_label ? `_${safeFileNamePart(report.laundry_type_label)}` : '';
  return `${name}_${period}${type}_Order_Summary.pdf`;
}
