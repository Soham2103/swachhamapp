import { PDF_BRANDING_CSS, pdfLogoElement, brandedPage } from './pdfBranding';

/**
 * THE LINEN PENDING REPORT — one partly-dispatched order, dispatch by dispatch.
 *
 * Its own template and file name; no other document is touched. Heading:
 * Establishment Name, Order Number and Order Date. One block per item: its
 * order quantity, then one line per dispatch of that item in date order with
 * the pending quantity after it (order − cumulative dispatched). An item with
 * nothing dispatched yet still gets a line, with everything pending.
 *
 * No Expo imports, so the document can be built off-device.
 */

export interface LinenPendingDocDispatch {
  dispatched_date: string;
  dispatched_quantity: number;
  pending_quantity: number;
}

export interface LinenPendingDocItem {
  item_name: string;
  order_quantity: number;
  dispatches: LinenPendingDocDispatch[];
  pending_quantity: number;
}

export interface LinenPendingDocument {
  establishment_name: string;
  order_number: string;
  order_date: string;
  items: LinenPendingDocItem[];
}

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function printedAt() {
  const now = new Date();
  return {
    date: now.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
    time: now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
  };
}

/* Inside a TS template literal: no backticks in these comments. */
const DOC_OPEN = `<!DOCTYPE html><html><head><meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, Roboto, Helvetica, Arial, sans-serif; color: #1B1B1B; padding: 28px; }
  .head { display: flex; align-items: center; gap: 14px; border-bottom: 3px solid #2D6A4F; padding-bottom: 14px; }
  ${PDF_BRANDING_CSS}
  .brand { font-size: 26px; font-weight: 700; color: #2D6A4F; margin: 0; letter-spacing: 1px; }
  .tagline { display: block; font-size: 12px; color: #6B7280; font-weight: 400; letter-spacing: .4px; margin: 2px 0 0; }
  .doctitle { text-align: center; font-size: 15px; font-weight: 700; letter-spacing: 1px;
              text-transform: uppercase; color: #2D6A4F; margin: 16px 0 10px; }
  .meta { width: 100%; border-collapse: collapse; margin: 0 0 16px; }
  .meta td { padding: 6px 8px; font-size: 13px; border: 1px solid #D8E6DD; }
  .meta .label { width: 20%; background: #F3F8F5; color: #1B4332; font-weight: 700; }
  .meta .value { width: 30%; }
  table.items { width: 100%; border-collapse: collapse; }
  .items th { background: #F3F8F5; color: #1B4332; text-align: left; font-size: 11px; text-transform: uppercase;
       letter-spacing: .5px; padding: 8px; border-bottom: 2px solid #D8E6DD; }
  .items td { padding: 7px 8px; border-bottom: 1px solid #EDF2EF; vertical-align: top; font-size: 12px; }
  .items tbody.item td { border-bottom: 1px solid #EDF2EF; }
  .items tbody.item tr:first-child td { border-top: 2px solid #D8E6DD; }
  .num, .items th.num { text-align: right; white-space: nowrap; }
  .name { font-weight: 700; color: #1B4332; }
  .none { color: #9AA3AE; font-style: italic; }
  .pending { color: #B45309; font-weight: 700; }
  .wrap { word-break: break-word; overflow-wrap: anywhere; }
  .empty { font-size: 12px; color: #6B7280; margin: 10px 0 0; }
  thead { display: table-header-group; }
  tbody.item { page-break-inside: avoid; }
  footer { margin-top: 28px; border-top: 1px solid #E5E7EB; padding-top: 10px; text-align: center; color: #9AA3AE; font-size: 10px; }
</style></head><body>`;

const DOC_CLOSE = `</body></html>`;

export function buildLinenPendingPdfHtml(data: LinenPendingDocument, logo: string | null) {
  const { date, time } = printedAt();

  const pendingCell = (n: number) =>
    `<td class="num${n > 0 ? ' pending' : ''}">${escapeHtml(n)}</td>`;

  const blocks = data.items
    .map((item) => {
      // Not dispatched yet: one line, everything pending.
      const lines = item.dispatches.length
        ? item.dispatches
        : [{ dispatched_date: '', dispatched_quantity: 0, pending_quantity: item.order_quantity }];
      const span = lines.length;
      const rows = lines
        .map((d, i) => `
      <tr>
        ${i === 0
          ? `<td class="wrap name" rowspan="${span}">${escapeHtml(item.item_name)}</td>
        <td class="num" rowspan="${span}">${escapeHtml(item.order_quantity)}</td>`
          : ''}
        <td>${item.dispatches.length ? escapeHtml(d.dispatched_date) : '<span class="none">Not dispatched</span>'}</td>
        <td class="num">${escapeHtml(d.dispatched_quantity)}</td>
        ${pendingCell(d.pending_quantity)}
      </tr>`)
        .join('');
      return `<tbody class="item">${rows}
    </tbody>`;
    })
    .join('');

  const table = data.items.length
    ? `
  <table class="items">
    <thead>
      <tr>
        <th style="width:30%">Item Name</th>
        <th class="num" style="width:15%">Order Quantity</th>
        <th style="width:21%">Dispatched Date</th>
        <th class="num" style="width:17%">Dispatched Quantity</th>
        <th class="num" style="width:17%">Pending Quantity</th>
      </tr>
    </thead>${blocks}
  </table>`
    : `<p class="empty">This order has no items.</p>`;

  return `${DOC_OPEN}${brandedPage(`
  <div class="head">
    ${pdfLogoElement(logo)}
    <div>
      <p class="brand">SWACHHAM</p>
      <p class="tagline">Business of Laundering</p>
    </div>
  </div>

  <p class="doctitle">Linen Pending Report</p>

  <table class="meta">
    <tr>
      <td class="label">Establishment Name</td><td class="value">${escapeHtml(data.establishment_name)}</td>
      <td class="label">Order Number</td><td class="value">${escapeHtml(data.order_number)}</td>
    </tr>
    <tr>
      <td class="label">Order Date</td><td class="value">${escapeHtml(data.order_date)}</td>
      <td class="blank" colspan="2"></td>
    </tr>
  </table>
${table}

  <footer>Generated by SWACHHAM · ${escapeHtml(date)} ${escapeHtml(time)}</footer>
`)}${DOC_CLOSE}`;
}

export function buildLinenPendingFileName(orderNumber: string) {
  const safe = String(orderNumber).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `linen-pending-${safe || 'order'}.pdf`;
}
