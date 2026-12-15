/** Thin fetch client for the Swachham backend's super admin API. */

const TOKEN_KEY = 'swachham_admin_token';
const USER_KEY = 'swachham_admin_user';

// sessionStorage: the admin session ends when the browser is closed.
export const session = {
  token: () => sessionStorage.getItem(TOKEN_KEY),
  user: (): { name?: string; username?: string } | null => {
    try { return JSON.parse(sessionStorage.getItem(USER_KEY) || 'null'); } catch { return null; }
  },
  save(token: string, user: unknown) {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_KEY, JSON.stringify(user ?? {}));
  },
  clear() {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  },
};

export class ApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

function onUnauthorized() {
  session.clear();
  if (!location.pathname.startsWith('/login')) location.assign('/login');
}

type Params = Record<string, string | number | boolean | undefined | null>;

function buildUrl(path: string, params?: Params) {
  const url = new URL(path, location.origin);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }
  return url.toString();
}

async function request(method: string, path: string, opts: { params?: Params; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  const token = session.token();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(buildUrl(path, opts.params), {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return res;
}

async function readError(res: Response) {
  try {
    const j = await res.json();
    return j?.message || j?.error || `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

/** JSON call; returns the `data` field of the backend's { success, data, message } envelope. */
export async function api<T = any>(method: string, path: string, opts: { params?: Params; body?: unknown } = {}): Promise<T> {
  const res = await request(method, path, opts);
  if (res.status === 401 && session.token()) onUnauthorized();
  if (!res.ok) throw new ApiError(await readError(res), res.status);
  const j = await res.json();
  return (j && 'data' in j ? j.data : j) as T;
}

/** Downloads an authenticated file (PDF / XLSX) and saves it with the server's filename. */
export async function download(path: string, params?: Params, fallbackName = 'document.pdf') {
  const res = await request('GET', path, { params });
  if (res.status === 401) onUnauthorized();
  if (!res.ok) throw new ApiError(await readError(res), res.status);
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
  const name = match ? decodeURIComponent(match[1]) : fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const inr = (n: number | null | undefined) =>
  '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 0 });

export const num = (n: number | null | undefined) => Number(n || 0).toLocaleString('en-IN');

/* ---- Types (mirroring mobile/src/services/superAdminApi.ts) ---- */

export interface SummaryCell { amount: number; count: number }
export interface SummaryMetric { today: SummaryCell; month: SummaryCell; year: SummaryCell; total: SummaryCell }
export interface TransactionSummary {
  sale: SummaryMetric; sale_customer: SummaryMetric; sale_business: SummaryMetric;
  collection: SummaryMetric; product_count: SummaryMetric; expense: SummaryMetric; as_of: string;
}
export interface SalesPoint { period: string; b2b_revenue: number; b2c_revenue: number; b2b_orders: number; b2c_orders: number }
export interface SalesTimeseries { from: string; to: string; granularity: string; points: SalesPoint[] }

export interface AccountBusiness {
  id: string; name: string; legal_name: string | null; gst_number: string | null;
  status: string; billing_cycle: string | null; order_count: number; receipt_count: number;
}
export interface BillingPeriod { from: string; to: string; cycle: string; label: string }

export interface InvoiceLine {
  description: string; service: string | null; quantity: number; unit: string;
  rate: number; taxable: number; gst_amount: number; amount: number;
}
export interface GstInvoice {
  invoice_number: string; invoice_number_display: string; invoice_date: string;
  laundry_type_label: string | null;
  period: { from: string; to: string; label?: string };
  customer: { name: string; legal_name: string | null; gstin: string | null };
  lines: InvoiceLine[];
  orders: { order_number: string; placed_on: string; amount: number }[];
  totals: {
    subtotal: number; discount_percent: number; discount_amount: number; taxable_value: number;
    gst_rate: number; cgst: number; sgst: number; igst: number; total_tax: number; grand_total: number;
    intra_state: boolean;
  };
}
export interface InvoiceHistoryEntry {
  id: string; invoice_number: string; invoice_number_display: string;
  period_from: string; period_to: string; period_label: string;
  laundry_type: 'hotel' | 'guest' | null; laundry_type_label: string | null;
  discount_percent: number; total_amount: number; amount_paid: number; amount_due: number;
  status: 'ISSUED' | 'PART_PAID' | 'PAID' | 'CANCELLED'; invoice_date: string; last_generated_on: string;
}
export interface OutstandingRow {
  business_id: string; establishment_name: string; legal_name: string | null;
  primary_contact_name: string | null; primary_contact_number: string | null; outstanding: number;
}
export interface OutstandingReport {
  rows: OutstandingRow[];
  totals: { establishments: number; total_outstanding: number; considered: number };
}
