import { useEffect, useState } from 'react';
import { api, inr, num, SalesTimeseries, SummaryMetric, TransactionSummary } from '../api';

const PERIODS: Array<[keyof SummaryMetric, string]> = [
  ['today', 'Today'], ['month', 'This month'], ['year', 'This year'], ['total', 'All time'],
];

export default function Dashboard() {
  const [summary, setSummary] = useState<TransactionSummary | null>(null);
  const [series, setSeries] = useState<SalesTimeseries | null>(null);
  const [pending, setPending] = useState({ businesses: 0, riders: 0, requests: 0 });
  const [error, setError] = useState('');

  useEffect(() => {
    api<TransactionSummary>('GET', '/api/super-admin/transaction-summary').then(setSummary).catch((e) => setError(e.message));
    api<SalesTimeseries>('GET', '/api/super-admin/sales/timeseries', { params: { granularity: 'day' } }).then(setSeries).catch(() => {});
    Promise.allSettled([
      api<any[]>('GET', '/api/super-admin/approvals/businesses', { params: { status: 'PENDING' } }),
      api<any[]>('GET', '/api/super-admin/approvals/riders', { params: { status: 'PENDING' } }),
      api<any>('GET', '/api/super-admin/requests', { params: { status: 'PENDING' } }),
    ]).then(([b, r, q]) => {
      const len = (x: PromiseSettledResult<any>) =>
        x.status === 'fulfilled' ? (Array.isArray(x.value) ? x.value.length : x.value?.requests?.length ?? 0) : 0;
      setPending({ businesses: len(b), riders: len(r), requests: len(q) });
    });
  }, []);

  const rows: Array<[string, SummaryMetric | undefined, boolean]> = [
    ['Sale', summary?.sale, true],
    ['  Business sale', summary?.sale_business, true],
    ['  Customer sale', summary?.sale_customer, true],
    ['Collection', summary?.collection, true],
    ['Expense', summary?.expense, true],
    ['Product count', summary?.product_count, false],
  ];

  return (
    <>
      <header className="page-head">
        <h2>Dashboard</h2>
        {summary && <span className="muted">As of {summary.as_of}</span>}
      </header>
      {error && <div className="error">{error}</div>}

      <div className="kpis">
        {PERIODS.map(([key, label]) => (
          <div className="card kpi" key={key}>
            <div className="muted small">{label} sale</div>
            <div className="kpi-value">{summary ? inr(summary.sale[key].amount) : '—'}</div>
            <div className="muted small">{summary ? `${num(summary.sale[key].count)} orders · collected ${inr(summary.collection[key].amount)}` : ''}</div>
          </div>
        ))}
      </div>

      <div className="grid-2">
        <section className="card">
          <h3>Transaction summary</h3>
          <table>
            <thead><tr><th></th>{PERIODS.map(([k, l]) => <th key={k} className="num">{l}</th>)}</tr></thead>
            <tbody>
              {rows.map(([label, m, money]) => (
                <tr key={label}>
                  <td className={label.startsWith('  ') ? 'indent' : ''}>{label.trim()}</td>
                  {PERIODS.map(([k]) => (
                    <td key={k} className="num">{m ? (money ? inr(m[k].amount) : num(m[k].amount)) : '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="card">
          <h3>Needs attention</h3>
          <ul className="attention">
            <li><span>Pending business approvals</span><b>{pending.businesses}</b></li>
            <li><span>Pending rider approvals</span><b>{pending.riders}</b></li>
            <li><span>Pending manager requests</span><b>{pending.requests}</b></li>
          </ul>
          <p className="muted small">Approvals are still handled in the mobile app.</p>
        </section>
      </div>

      <section className="card">
        <h3>Daily revenue {series && <span className="muted small">{series.from} → {series.to}</span>}</h3>
        {series ? <SalesChart points={series.points} /> : <p className="muted">Loading…</p>}
      </section>
    </>
  );
}

/** Stacked daily bars: business (B2B) + customer (B2C) revenue. */
function SalesChart({ points }: { points: SalesTimeseries['points'] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length) return <p className="muted">No sales in this period.</p>;
  const W = 900, H = 220, pad = 28;
  const max = Math.max(1, ...points.map((p) => p.b2b_revenue + p.b2c_revenue));
  const bw = (W - pad) / points.length;
  const y = (v: number) => (H - pad) * (v / max);
  const h = hover !== null ? points[hover] : null;
  return (
    <div className="chart">
      <div className="legend">
        <span><i className="sw b2b" />Business</span><span><i className="sw b2c" />Customer</span>
        {h && <span className="hover-read"><b>{h.period}</b> · Business {inr(h.b2b_revenue)} · Customer {inr(h.b2c_revenue)}</span>}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Daily revenue chart">
        <line x1={pad} x2={W} y1={H - pad} y2={H - pad} className="axis" />
        <text x={pad - 4} y={12} className="tick" textAnchor="end">{inr(max)}</text>
        {points.map((p, i) => {
          const x = pad + i * bw + bw * 0.15, w = Math.max(1, bw * 0.7);
          const hb = y(p.b2b_revenue), hc = y(p.b2c_revenue);
          return (
            <g key={p.period} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad + i * bw} y={0} width={bw} height={H - pad} fill="transparent" />
              <rect x={x} y={H - pad - hb} width={w} height={hb} className="b2b" />
              <rect x={x} y={H - pad - hb - hc} width={w} height={hc} className="b2c" />
            </g>
          );
        })}
        <text x={pad} y={H - 8} className="tick">{points[0].period}</text>
        <text x={W} y={H - 8} className="tick" textAnchor="end">{points[points.length - 1].period}</text>
      </svg>
    </div>
  );
}
