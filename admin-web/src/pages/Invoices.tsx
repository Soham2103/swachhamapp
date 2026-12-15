import { useEffect, useMemo, useState } from 'react';
import {
  AccountBusiness, api, BillingPeriod, download, GstInvoice, inr, InvoiceHistoryEntry, num,
} from '../api';

type Laundry = '' | 'hotel' | 'guest';
type Mode = 'cycle' | 'custom';

export default function Invoices() {
  const [businesses, setBusinesses] = useState<AccountBusiness[]>([]);
  const [search, setSearch] = useState('');
  const [biz, setBiz] = useState<AccountBusiness | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      api<AccountBusiness[]>('GET', '/api/super-admin/business-account/businesses', { params: { search } })
        .then(setBusinesses).catch(() => setBusinesses([]));
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  return (
    <>
      <header className="page-head"><h2>Invoices</h2></header>
      <div className="split">
        <section className="card biz-list">
          <input placeholder="Search name, legal name or GSTIN" value={search} onChange={(e) => setSearch(e.target.value)} />
          <ul>
            {businesses.map((b) => (
              <li key={b.id} className={biz?.id === b.id ? 'active' : ''} onClick={() => setBiz(b)}>
                <div>{b.name}</div>
                <div className="muted small">{b.gst_number || 'No GSTIN'} · {num(b.order_count)} orders</div>
              </li>
            ))}
            {!businesses.length && <li className="muted">No businesses found.</li>}
          </ul>
        </section>
        <div className="stack">
          {biz ? <InvoiceBuilder key={biz.id} biz={biz} /> : <section className="card muted">Select a business to build an invoice.</section>}
        </div>
      </div>
    </>
  );
}

function InvoiceBuilder({ biz }: { biz: AccountBusiness }) {
  const [periods, setPeriods] = useState<BillingPeriod[]>([]);
  const [mode, setMode] = useState<Mode>('cycle');
  const [periodIdx, setPeriodIdx] = useState(0);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [laundry, setLaundry] = useState<Laundry>('hotel');
  const [discount, setDiscount] = useState('');
  const [preview, setPreview] = useState<GstInvoice | null>(null);
  const [history, setHistory] = useState<InvoiceHistoryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadHistory = () =>
    api<{ invoices: InvoiceHistoryEntry[] }>('GET', `/api/super-admin/business-account/${biz.id}/invoices`, { params: { limit: 50 } })
      .then((r) => setHistory(r.invoices)).catch(() => setHistory([]));

  useEffect(() => {
    api<BillingPeriod[]>('GET', `/api/super-admin/businesses/${biz.id}/billing-periods`, { params: { count: 12 } })
      .then((p) => { setPeriods(p); if (p[0]) { setFrom(p[0].from); setTo(p[0].to); } })
      .catch((e) => setError(e.message));
    loadHistory();
  }, [biz.id]);

  const params = useMemo(() => {
    const p = mode === 'cycle' ? periods[periodIdx] : { from, to };
    return {
      from: p?.from, to: p?.to,
      laundry_type: laundry || undefined,
      discount_percent: Number(discount) > 0 ? Number(discount) : undefined,
      period_mode: mode === 'custom' ? 'custom' : undefined,
    };
  }, [mode, periods, periodIdx, from, to, laundry, discount]);

  useEffect(() => setPreview(null), [params]);

  async function run(fn: () => Promise<void>) {
    setError(''); setBusy(true);
    try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  const valid = !!params.from && !!params.to && params.from <= params.to;

  return (
    <>
      <section className="card">
        <h3>{biz.name}</h3>
        <div className="form-row">
          <label>Period
            <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
              <option value="cycle">Billing cycle</option>
              <option value="custom">Custom dates</option>
            </select>
          </label>
          {mode === 'cycle' ? (
            <label>Cycle
              <select value={periodIdx} onChange={(e) => setPeriodIdx(Number(e.target.value))}>
                {periods.map((p, i) => <option key={p.from + p.to} value={i}>{p.label}</option>)}
              </select>
            </label>
          ) : (
            <>
              <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
              <label>To<input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            </>
          )}
          <label>Laundry type
            <select value={laundry} onChange={(e) => setLaundry(e.target.value as Laundry)}>
              <option value="hotel">Hotel laundry</option>
              <option value="guest">Guest laundry</option>
              <option value="">Both</option>
            </select>
          </label>
          <label>Discount %
            <input type="number" min={0} max={100} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" />
          </label>
        </div>
        <div className="actions">
          <button disabled={!valid || busy} onClick={() => run(async () => {
            setPreview(await api<GstInvoice>('GET', `/api/super-admin/businesses/${biz.id}/invoice`, { params }));
          })}>Preview</button>
          <button className="primary" disabled={!valid || busy || !preview} title={preview ? '' : 'Preview first'}
            onClick={() => run(async () => {
              await download(`/api/super-admin/businesses/${biz.id}/invoice.pdf`, params, 'invoice.pdf');
              await loadHistory();
            })}>Issue &amp; download PDF</button>
          <button disabled={!valid || busy} onClick={() => run(() =>
            download(`/api/super-admin/businesses/${biz.id}/item-report.pdf`,
              { from: params.from, to: params.to, laundry_type: params.laundry_type }, 'item-report.pdf'))}>
            Item report PDF
          </button>
        </div>
        <p className="muted small">Downloading the PDF issues the invoice: it takes the next invoice number and appears in the history below.</p>
        {error && <div className="error">{error}</div>}
      </section>

      {preview && (
        <section className="card">
          <h3>Preview · {preview.period.label || `${preview.period.from} → ${preview.period.to}`} {preview.laundry_type_label && <span className="muted small">({preview.laundry_type_label})</span>}</h3>
          <p className="muted small">
            Bill to {preview.customer.legal_name || preview.customer.name} · GSTIN {preview.customer.gstin || '—'} · {preview.orders.length} orders
          </p>
          <table>
            <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Rate</th><th className="num">Taxable</th><th className="num">GST</th><th className="num">Amount</th></tr></thead>
            <tbody>
              {preview.lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.description}{l.service ? <span className="muted small"> · {l.service}</span> : null}</td>
                  <td className="num">{num(l.quantity)} {l.unit}</td>
                  <td className="num">{inr(l.rate)}</td>
                  <td className="num">{inr(l.taxable)}</td>
                  <td className="num">{inr(l.gst_amount)}</td>
                  <td className="num">{inr(l.amount)}</td>
                </tr>
              ))}
              {!preview.lines.length && <tr><td colSpan={6} className="muted">Nothing to bill in this period.</td></tr>}
            </tbody>
          </table>
          <dl className="totals">
            <dt>Subtotal</dt><dd>{inr(preview.totals.subtotal)}</dd>
            {preview.totals.discount_amount > 0 && <><dt>Discount ({preview.totals.discount_percent}%)</dt><dd>−{inr(preview.totals.discount_amount)}</dd></>}
            <dt>Taxable value</dt><dd>{inr(preview.totals.taxable_value)}</dd>
            {preview.totals.intra_state
              ? <><dt>CGST</dt><dd>{inr(preview.totals.cgst)}</dd><dt>SGST</dt><dd>{inr(preview.totals.sgst)}</dd></>
              : <><dt>IGST</dt><dd>{inr(preview.totals.igst)}</dd></>}
            <dt className="grand">Grand total</dt><dd className="grand">{inr(preview.totals.grand_total)}</dd>
          </dl>
        </section>
      )}

      <section className="card">
        <h3>Issued invoices</h3>
        <table>
          <thead><tr><th>Invoice</th><th>Period</th><th>Type</th><th className="num">Total</th><th className="num">Due</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {history.map((h) => (
              <tr key={h.id}>
                <td title={h.invoice_number}>{h.invoice_number_display}<div className="muted small">{h.invoice_date}</div></td>
                <td>{h.period_label}</td>
                <td>{h.laundry_type_label || 'Both'}</td>
                <td className="num">{inr(h.total_amount)}</td>
                <td className="num">{inr(h.amount_due)}</td>
                <td><span className={`badge ${h.status.toLowerCase()}`}>{h.status.replace('_', ' ')}</span></td>
                <td>
                  <button className="link" disabled={busy} onClick={() => run(() => download(
                    `/api/super-admin/businesses/${biz.id}/invoice.pdf`,
                    {
                      from: h.period_from, to: h.period_to, laundry_type: h.laundry_type || undefined,
                      discount_percent: h.discount_percent || undefined,
                    },
                    `${h.invoice_number_display}.pdf`
                  ))}>Re-download</button>
                </td>
              </tr>
            ))}
            {!history.length && <tr><td colSpan={7} className="muted">No invoices issued yet.</td></tr>}
          </tbody>
        </table>
      </section>
    </>
  );
}
