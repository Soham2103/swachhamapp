import { PDF_BRANDING_CSS, pdfLogoElement, brandedPage } from './pdfBranding';

/**
 * THE DISPATCHED GATE PASS — one order, what has left the facility so far.
 *
 * A separate document with its own template and file name. Nothing here is
 * shared with, or changes, any other PDF in the app.
 *
 * Heading: the establishment, the order number and the order date. One row
 * per item of the order: the ordered quantity, the quantity dispatched so far
 * (from the order's dispatch records), and the pending quantity, which is
 * always Ordered − Dispatched.
 *
 * No Expo imports, deliberately, so the document can be built off-device —
 * the same arrangement as the other document templates.
 */

export interface DispatchedGatePassRow {
  item_name: string;
  ordered_quantity: number;
  dispatched_quantity: number;
  /**
   * Dispatched in THIS (the latest) batch only — not the running total and
   * not the order quantity. Null when the batch is not known.
   */
  batch_quantity?: number | null;
}

export interface DispatchedGatePassDocument {
  /** The ESTABLISHMENT name, as every Swachham document leads with. */
  establishment_name: string;
  order_number: string;
  /** Already formatted for print, e.g. "07 Oct 2026". */
  order_date: string;
  /** The latest dispatch of the order, formatted for print; "—" if none. */
  dispatched_date: string;
  /** The time of that dispatch, formatted for print; "—" if none. */
  dispatched_time: string;
  rows: DispatchedGatePassRow[];
}

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Ordered − Dispatched, never below zero. */
export function pendingOf(row: DispatchedGatePassRow): number {
  return Math.max(0, row.ordered_quantity - row.dispatched_quantity);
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
  .items td { padding: 8px; border-bottom: 1px solid #EDF2EF; vertical-align: top; font-size: 12px; }
  .items tfoot td { font-weight: 700; border-top: 2px solid #D8E6DD; border-bottom: none; }
  .num, .items th.num { text-align: right; white-space: nowrap; }
  .col-item { width: 36%; }
  .col-qty { width: 16%; }
  .pending { color: #B45309; font-weight: 700; }
  .wrap { word-break: break-word; overflow-wrap: anywhere; }
  .empty { font-size: 12px; color: #6B7280; margin: 10px 0 0; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  footer { margin-top: 28px; border-top: 1px solid #E5E7EB; padding-top: 10px; text-align: center; color: #9AA3AE; font-size: 10px; }
</style></head><body>`;

const DOC_CLOSE = `</body></html>`;

export function buildDispatchedGatePassPdfHtml(
  data: DispatchedGatePassDocument,
  logo: string | null
) {
  const { date, time } = printedAt();
  const totals = data.rows.reduce(
    (sum, row) => ({
      ordered: sum.ordered + row.ordered_quantity,
      dispatched: sum.dispatched + row.dispatched_quantity,
      pending: sum.pending + pendingOf(row),
      batch: sum.batch + (row.batch_quantity ?? 0),
    }),
    { ordered: 0, dispatched: 0, pending: 0, batch: 0 }
  );
  const batchKnown = data.rows.some((row) => row.batch_quantity !== null && row.batch_quantity !== undefined);
  const batchCell = (value: number | null | undefined) =>
    value === null || value === undefined ? '—' : escapeHtml(value);

  const rows = data.rows
    .map((row) => {
      const pending = pendingOf(row);
      return `
    <tr>
      <td class="wrap">${escapeHtml(row.item_name)}</td>
      <td class="num">${escapeHtml(row.ordered_quantity)}</td>
      <td class="num">${escapeHtml(row.dispatched_quantity)}</td>
      <td class="num">${batchCell(row.batch_quantity)}</td>
      <td class="num${pending > 0 ? ' pending' : ''}">${escapeHtml(pending)}</td>
    </tr>`;
    })
    .join('');

  const table = data.rows.length
    ? `
  <table class="items">
    <thead>
      <tr>
        <th class="col-item">Item Name</th>
        <th class="col-qty num">Ordered Quantity</th>
        <th class="col-qty num">Dispatched Quantity</th>
        <th class="col-qty num">Dispatch in This Batch</th>
        <th class="col-qty num">Pending Quantity</th>
      </tr>
    </thead>
    <tbody>${rows}
    </tbody>
    <tfoot>
      <tr>
        <td>Total</td>
        <td class="num">${escapeHtml(totals.ordered)}</td>
        <td class="num">${escapeHtml(totals.dispatched)}</td>
        <td class="num">${batchKnown ? escapeHtml(totals.batch) : '—'}</td>
        <td class="num">${escapeHtml(totals.pending)}</td>
      </tr>
    </tfoot>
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

  <p class="doctitle">Dispatched Gate Pass</p>

  <table class="meta">
    <tr>
      <td class="label">Establishment Name</td><td class="value">${escapeHtml(data.establishment_name)}</td>
      <td class="label">Order Number</td><td class="value">${escapeHtml(data.order_number)}</td>
    </tr>
    <tr>
      <td class="label">Dispatched Date</td><td class="value">${escapeHtml(data.dispatched_date)}</td>
      <td class="label">Order Date</td><td class="value">${escapeHtml(data.order_date)}</td>
    </tr>
    <tr>
      <td class="label">Dispatched Time</td><td class="value">${escapeHtml(data.dispatched_time)}</td>
      <td class="blank" colspan="2"></td>
    </tr>
  </table>
${table}

  <footer>Generated by SWACHHAM · ${escapeHtml(date)} ${escapeHtml(time)}</footer>
`)}${DOC_CLOSE}`;
}

/** Named for the order and the document, so it cannot be mistaken for another. */
export function buildDispatchedGatePassFileName(orderNumber: string) {
  const safe = String(orderNumber).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `dispatched-gate-pass-${safe || 'order'}.pdf`;
}
