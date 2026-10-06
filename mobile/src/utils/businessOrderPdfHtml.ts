import { BusinessOrderDetail } from '../services/businessOrderApi';
import { guestLaundryLine } from './guestLaundryLabel';
/*
 * Pure data — a generated string constant, no Expo import — so this file
 * stays buildable and checkable off-device as its header promises.
 */
import { PDF_BRANDING_CSS, pdfLogoElement, brandedPage } from './pdfBranding';

/**
 * The Business Order PDF's HTML, and nothing else.
 *
 * Pure on purpose, and in its own file with no Expo imports, so the document
 * the app prints can be built and inspected without a device — which is what
 * `backend/scripts/smoke_documents.ts` does. A layout that can only be seen by
 * printing it on a phone is a layout nobody can check.
 *
 * `businessOrderPdf.ts` is the other half: it takes this HTML, renders it
 * through expo-print, and shares or saves the result.
 *
 * Everything here is read-only. It renders the order the API already returned
 * and never writes back, and it prints NO AMOUNTS — a business order is
 * weight-based from the business's point of view and the API deliberately
 * sends no price, so there is nothing on this document the business was not
 * meant to see.
 */

export const LAUNDRY_LABEL: Record<string, string> = { hotel: 'Hotel Laundry', guest: 'Guest Laundry' };
export const ORDER_LABEL: Record<string, string> = { standard: 'Standard Order', quick: 'Quick Order' };
/* The order PDF's service column. Wash & Fold is the TOWEL service — left
   out, a towel line printed the bare code `wash_fold` on the document. */
export const SERVICE_LABEL: Record<string, string> = {
  wash_fold: 'Wash & Fold',
  wash_iron: 'Wash & Iron',
  dry_clean: 'Dry Clean',
};

/**
 * Weights are stored numerically in kilograms, so the unit is always rendered
 * next to the number. Trailing zeros are trimmed: 2.500 -> "2.5 kg".
 */
export function formatWeightKg(value: unknown) {
  const kg = Number(value ?? 0);
  if (!Number.isFinite(kg)) return '0 kg';
  return `${Number(kg.toFixed(3))} kg`;
}

export function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { date: '', time: '' };
  return {
    date: date.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }),
    time: date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
  };
}

const escapeHtml = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string)
  );

/**
 * PDF file name: the business's ESTABLISHMENT NAME, then the order number.
 *
 *   "CHIRA MEDOWS_SWH#16082026000001.pdf"
 *
 * The establishment name is what the business is known by, so a folder of
 * downloaded orders sorts and reads by business rather than by an opaque
 * number. The order number is kept in full, because it is what identifies the
 * order and what the Order Details page shows.
 *
 * Only characters a filesystem actually rejects are removed. `#`, `-` and
 * spaces are legal on Android and iOS, so they are kept — the name is far more
 * readable with them.
 */
// Reserved on Windows and/or POSIX, plus control characters.
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001F]/g;

/** The order number, cleaned for use as a file name, with no extension. */
export function buildPdfBaseName(orderNumber: string, businessName?: string | null) {
  const order = String(orderNumber ?? '')
    .replace(INVALID_FILENAME_CHARS, '')
    .trim() || 'Order';

  const establishment = String(businessName ?? '')
    .replace(INVALID_FILENAME_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim()
    // A trailing dot or space is legal in the string and rejected by Windows.
    .replace(/[. ]+$/, '')
    .slice(0, 60);

  return establishment ? `${establishment}_${order}` : order;
}

/**
 * The file name both Share PDF and Download PDF use.
 *
 * `businessName` is optional so an older caller that passes only the order
 * number still gets a working name — it simply loses the prefix.
 */
export function buildPdfFileName(orderNumber: string, businessName?: string | null) {
  return `${buildPdfBaseName(orderNumber, businessName)}.pdf`;
}

/*
 * NO SERVICE COLUMN.
 *
 * The item table prints #, Item, Category, Qty and Unit and nothing else. The
 * per-line service was removed from every Order Detail PDF: it repeated a
 * value the order already carries at its head, and on a narrow page it cost a
 * column that Item and Category are better spending on their own names.
 *
 * This is the ONLY Order Detail template in the app — the Business app, the
 * Sorter, the Super Admin row action and Super Admin More Options all render
 * through `buildBusinessOrderPdfHtml` — so the column is gone from all of them
 * by construction rather than by four separate edits kept in step by hand.
 */

/**
 * THE DOCUMENT SHELL — doctype, meta and the stylesheet.
 *
 * Lifted out of the builder VERBATIM so a combined document can carry many
 * orders under one stylesheet instead of repeating or altering it. Nothing
 * in the CSS below was touched; a single-order PDF is byte-for-byte what it
 * was before.
 */
const ORDER_PDF_DOC_OPEN = `<!DOCTYPE html><html><head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  /* ONE LOGO ON THIS DOCUMENT, and it is the one in the header block below.
     The small mark that used to be pinned to the top-left of every page is
     gone, and with it the extra top padding that existed only to stop page
     content sitting underneath it — so the header now starts where the rest
     of the page margin does, with no blank strip above it. */
  body { font-family: -apple-system, Roboto, Helvetica, Arial, sans-serif; color: #1B1B1B; padding: 28px; }
  .head { display: flex; align-items: center; gap: 14px; border-bottom: 3px solid #2D6A4F; padding-bottom: 14px; }
  .docbusiness { text-align: center; font-size: 20px; font-weight: 700; color: #1B4332;
                 margin: 16px 0 0; }
  .doctitle { text-align: center; font-size: 15px; font-weight: 700; letter-spacing: 1px;
              text-transform: uppercase; color: #2D6A4F; margin: 2px 0 0; }
  .brand { font-size: 26px; font-weight: 700; color: #2D6A4F; margin: 0; letter-spacing: 1px; }
  .tagline { display: block; font-size: 12px; color: #6B7280; font-weight: 400; letter-spacing: .4px; margin: 2px 0 0; }
  /* Logo, watermark, and the stacking that keeps the mark behind the order.
     Shared with every other document this app prints -- the size, position
     and opacity all live in pdfBranding.ts, so they cannot drift between the
     order, batch and socked documents.
     NOTE: this whole stylesheet sits inside a TS template literal, so no
     backtick may appear in these comments. */
  ${PDF_BRANDING_CSS}
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .6px; color: #2D6A4F; margin: 22px 0 8px; }
  .grid { display: flex; flex-wrap: wrap; }
  .cell { width: 50%; padding: 5px 0; font-size: 12px; }
  .k { color: #6B7280; }
  .v { font-weight: 600; }
  table { width: 100%; border-collapse: collapse; margin-top: 6px; font-size: 12px; }
  th { background: #F1F7F3; text-align: left; padding: 8px; border-bottom: 2px solid #D8E6DD; font-size: 11px; text-transform: uppercase; color: #2D6A4F; }
  td { padding: 8px; border-bottom: 1px solid #EDF2EF; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }
  /* The two adjustment columns, when the table carries them. The defective
     count is the one a reader is looking for, so it is the one that is
     coloured; the final quantity is what the order bills, so it is the one
     that is bold. */
  .defect { color: #B42318; font-weight: 700; }
  /* An item still being processed, so the document never reads as though the
     whole order were finished. */
  .pending { color: #8A5200; font-weight: 700; }
  .ready { color: #1B4332; }
  .final { font-weight: 700; color: #1B4332; }
  /* Long orders paginate cleanly: the column headers repeat on every page,
     a row is never split across a page break, and long item or service names
     wrap instead of overflowing. */
  thead { display: table-header-group; }
  tfoot { display: table-row-group; }
  tr { page-break-inside: avoid; }
  h2 { page-break-after: avoid; }
  .wrap { word-break: break-word; overflow-wrap: anywhere; }
  /* The width the Service and Category columns used to take is given back to the
     Item column. Percentages, so the table still fits any page. */
  .col-item { width: 72%; }
  tfoot td { border-top: 2px solid #D8E6DD; border-bottom: none; padding-top: 10px; }
  .tfoot-label { text-align: right; text-transform: uppercase; font-size: 11px; letter-spacing: .5px; color: #2D6A4F; font-weight: 700; }
  .tfoot-value { font-weight: 700; color: #1B4332; }
  .pill { display: inline-block; background: #E8F3EC; color: #1B4332; border-radius: 10px; padding: 3px 10px; font-size: 11px; font-weight: 700; }
  .adjnote { font-size: 11px; color: #6B7280; margin: 8px 0 0; line-height: 1.5; }
  footer { margin-top: 28px; border-top: 1px solid #E5E7EB; padding-top: 10px; text-align: center; color: #9AA3AE; font-size: 10px; }
</style></head><body>`;

const ORDER_PDF_DOC_CLOSE = `</body></html>`;

/**
 * ONE ORDER, as it appears inside the document — everything between <body>
 * and </body>. Held apart from the shell only so that more than one order
 * can be laid into the SAME document; not a line of the markup changed.
 */
/*
 * `logo` NOW SAYS WHETHER TO DRAW THE MARK, NOT WHICH MARK TO DRAW.
 *
 * The art moved into the stylesheet so a combined document carries one copy
 * instead of one per order (see the `.logo` rule). The parameter is kept,
 * and kept nullable, because it is what every caller already passes and
 * because a null still has to produce the header without a mark -- the
 * behaviour the header has always had when the logo could not be loaded.
 */
export function buildBusinessOrderPdfBody(
  data: BusinessOrderDetail,
  logo: string | null
) {
    const { date, time } = formatDateTime(data.created_at);

    /*
     * GUEST LAUNDRY: WHO THE ORDER IS FOR.
     *
     * "Room Number: 205", or "Staff Laundry" on its own — the same string the
     * Order Detail screen shows, from the same helper, so the document and
     * the screen cannot disagree about one order.
     *
     * PRINTED AS A WHOLE LINE, with no key span. The cells around it are
     * "Label: value" pairs, but a staff order must read "Staff Laundry" and
     * nothing else — no "Laundry Type:" and no "Type:" — so the line carries
     * its own wording and is rendered as one value.
     *
     * Empty string for a Hotel order, for an order placed before the field
     * existed, and for any caller whose payload does not carry it (the Sorter
     * screen shares this generator) — nothing is drawn at all in those cases,
     * so no other document gains a blank cell.
     */
    const guestLine = guestLaundryLine(data);
    const guestCell = guestLine
      ? `<div class="cell"><span class="v">${escapeHtml(guestLine)}</span></div>`
      : '';

    /*
     * WHO PLACED THIS ORDER.
     *
     * Shows both the business user's name and mobile number.
     */
    const placedByName = data.contact_person_name ? String(data.contact_person_name).trim() : '';
    const placedByMobile = data.placed_by_mobile ? String(data.placed_by_mobile).trim() : '';
    const placedBy =
      placedByName && placedByMobile
        ? `${placedByName} (${placedByMobile})`
        : placedByName || placedByMobile || '';

    // NO AMOUNTS. A business order is weight-based from the business's
    // point of view: the price is an internal figure used to raise the
    // invoice, and the API deliberately sends none of it here. There is
    // no price column and no totals block, so nothing on this document
    // can show a figure the business was never meant to see.

    /*
     * THE DEFECTIVE ADJUSTMENT, SHOWN ONLY WHEN THERE IS ONE.
     *
     * An order nobody has adjusted prints the table it has always printed:
     * one Qty column, same six headings, same widths. The moment a Sorter
     * records a damaged piece, Qty splits into three — Ordered, Defective,
     * Final — so the document states the movement rather than quietly
     * showing a smaller number than the customer handed over.
     *
     * Gating on `has_adjustment` rather than always splitting is what keeps
     * the existing layout intact for the overwhelming majority of orders,
     * and stops three columns of "10 / 0 / 10" appearing on every document.
     */
    const adjusted = data.has_adjustment === true;

    /*
     * THE STATUS COLUMN, shown only when the order actually has a mixture.
     *
     * A document must not show a pending item as completed, so once part of
     * an order is still being processed each line says which it is. An order
     * where everything is in the same state prints the table it always has —
     * a column reading READY on every row would say nothing.
     */
    const partial = data.has_pending_items === true;

    /**
     * What a line says when the order is split.
     *
     * The QUANTITIES, not just a word: "3 sent / 2 pending" is the fact the
     * reader needs, and a bare "Pending" against a line of five would leave
     * them guessing whether any of it arrived at all.
     */
    const statusCell = (item: BusinessOrderDetail['items'][number]) => {
      if (item.pending_quantity <= 0) return 'Ready';
      if (item.delivery_quantity <= 0) return `Pending (${item.pending_quantity})`;
      return `${item.delivery_quantity} sent / ${item.pending_quantity} pending`;
    };

    const rows = data.items
      .map(
        (item, index) => `
      <tr>
        <td>${index + 1}</td>
        <td class="wrap">${escapeHtml(item.service_name)}</td>
        ${
          adjusted
            ? `<td class="num">${escapeHtml(item.original_quantity)}</td>
        <td class="num${Number(item.defective_quantity) > 0 ? ' defect' : ''}">${escapeHtml(
                item.defective_quantity
              )}</td>
        <td class="num final">${escapeHtml(item.quantity)}</td>`
            : `<td class="num">${escapeHtml(item.quantity)}</td>`
        }
        <td>${escapeHtml(item.unit)}</td>${
          partial
            ? `
        <td class="${item.pending_quantity > 0 ? 'pending' : 'ready'}">${escapeHtml(
                statusCell(item)
              )}</td>`
            : ''
        }
      </tr>`
      )
      .join('');

    /*
     * ORDER SUMMARY — two counts, and they are different questions.
     *
     *   Total Items     how many distinct lines the order has
     *   Total Quantity  how many pieces those lines add up to
     *
     * Both come from the API, which computes them from the order's own lines,
     * so nothing is counted twice here or drifts from what the app shows.
     */
    const summary = `
  <h2>Order Summary</h2>
  <div class="grid">
    <div class="cell"><span class="k">Total Items:</span> <span class="v">${escapeHtml(
      data.item_count
    )}</span></div>
    <div class="cell"><span class="k">Total Quantity:</span> <span class="v">${escapeHtml(
      data.total_quantity
    )}</span></div>
  </div>${
    // Says plainly what the split columns mean, so the smaller Final Qty is
    // never read as pieces having gone missing.
    adjusted
      ? `
  <p class="adjnote">Defective pieces were found during sorting. Final Qty is what this order is
  billed for; the defective pieces were received and are excluded from the charge.</p>`
      : ''
  }${
    // Pending is not defective: the item is still being worked on and is
    // charged in full, so this says so rather than leaving it to be guessed.
    partial
      ? `
  <p class="adjnote">This order is partially completed. The pieces shown as sent have gone out for
  delivery; the pieces shown as pending are still being processed at Swachham and will follow under
  this same order number. Pending pieces are charged as ordered — they are not defective.</p>`
      : ''
  }`;

    return brandedPage(`
  <div class="head">
    ${pdfLogoElement(logo)}
    <div>
      <p class="brand">SWACHHAM</p>
      <p class="tagline">Business of Laundering</p>
    </div>
  </div>

  <!-- The BUSINESS, then what the document is, both centred under the
       existing branding. business_name is the ESTABLISHMENT name: the API
       resolves it as the establishment name with the record's own name as the
       fallback, so the legal name is never what leads a document. -->
  <p class="docbusiness">${escapeHtml(data.business_name)}</p>
  <p class="doctitle">Order Details</p>

  <!-- NO BUSINESS INFORMATION SECTION. The establishment name already heads
       the document, and this order belongs to the business reading it: a
       block repeating its own name and address back to it is not information
       about the order. Everything below concerns the order itself. -->

  <h2>Order Information</h2>
  <div class="grid">
    <div class="cell"><span class="k">Order Number:</span> <span class="v">${escapeHtml(data.order_number)}</span></div>
    <div class="cell"><span class="k">Order Status:</span> <span class="pill">${escapeHtml((data.status || '').replace(/_/g, ' '))}</span></div>
    <div class="cell"><span class="k">Order Date:</span> <span class="v">${escapeHtml(date)}</span></div>
    <div class="cell"><span class="k">Order Time:</span> <span class="v">${escapeHtml(time)}</span></div>
    <div class="cell"><span class="k">Laundry Type:</span> <span class="v">${escapeHtml(LAUNDRY_LABEL[data.laundry_type || ''] || '-')}</span></div>
    ${guestCell}
    <div class="cell"><span class="k">Order Type:</span> <span class="v">${escapeHtml(ORDER_LABEL[data.order_type || ''] || '-')}</span></div>
    <div class="cell"><span class="k">Items:</span> <span class="v">${escapeHtml(data.item_count)} (Qty ${escapeHtml(data.total_quantity)})</span></div>
    <div class="cell"><span class="k">Placed By:</span> <span class="v">${escapeHtml(placedBy)}</span></div>
  </div>

  <h2>Items</h2>
  <table>
    <thead><tr>
      <th>#</th><th class="col-item">Item</th>${
        adjusted
          ? `<th class="num">Ordered Qty</th><th class="num">Defective Qty</th><th class="num">Final Qty</th>`
          : `<th class="num">Qty</th>`
      }<th>Unit</th>${partial ? `<th>Status</th>` : ''}
    </tr></thead>
    <tbody>${rows}</tbody>
    <tfoot>
      <tr>
        <!-- The label spans everything left of the figure it belongs to, so
             the total sits under Final Qty when the table is split and under
             Qty when it is not. -->
        <!-- Counts the columns to the LEFT of the quantity total: #, Item (2),
             plus the Ordered and Defective columns when the table is split (4). -->
        <td colspan="${adjusted ? 4 : 2}" class="tfoot-label">Total Quantity</td>
        <td class="num tfoot-value">${escapeHtml(data.total_quantity)}</td>
        <td${partial ? ` colspan="2"` : ''}></td>
      </tr>
    </tfoot>
  </table>

  ${summary}

  <footer>Generated by SWACHHAM · ${escapeHtml(date)} ${escapeHtml(time)}</footer>
`);
}

/**
 * The Order Details PDF for ONE order — the existing document, unchanged.
 */
export function buildBusinessOrderPdfHtml(
  data: BusinessOrderDetail,
  logo: string | null
) {
  return `${ORDER_PDF_DOC_OPEN}${buildBusinessOrderPdfBody(data, logo)}${ORDER_PDF_DOC_CLOSE}`;
}

/**
 * MANY ORDERS, ONE DOCUMENT.
 *
 * Each order is rendered by the very function the single-order PDF uses, so
 * every page is the existing Order Details layout — same header, same table,
 * same footer. The only thing added between them is a page break, carried
 * inline so the shared stylesheet stays exactly as it is.
 *
 * The caller decides the order of the array; this puts them on pages in that
 * order and nothing else.
 */
export function buildCombinedOrderPdfHtml(
  orders: BusinessOrderDetail[],
  logo: string | null
) {
  const pages = orders
    .map((order) => buildBusinessOrderPdfBody(order, logo))
    .join('<div style="page-break-after: always;"></div>');
  return `${ORDER_PDF_DOC_OPEN}${pages}${ORDER_PDF_DOC_CLOSE}`;
}
