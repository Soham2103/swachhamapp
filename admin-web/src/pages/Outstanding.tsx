import { useEffect, useState } from 'react';
import { api, inr, OutstandingReport } from '../api';

export default function Outstanding() {
  const [report, setReport] = useState<OutstandingReport | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('outstanding_desc');
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => {
      api<OutstandingReport>('GET', '/api/super-admin/reports/outstanding', { params: { search, sort, limit: 500 } })
        .then(setReport).catch((e) => setError(e.message));
    }, 250);
    return () => clearTimeout(t);
  }, [search, sort]);

  return (
    <>
      <header className="page-head"><h2>Outstanding</h2></header>
      <div className="kpis">
        <div className="card kpi"><div className="muted small">Total outstanding</div><div className="kpi-value">{report ? inr(report.totals.total_outstanding) : '—'}</div></div>
        <div className="card kpi"><div className="muted small">Establishments owing</div><div className="kpi-value">{report?.totals.establishments ?? '—'}</div><div className="muted small">of {report?.totals.considered ?? '—'}</div></div>
      </div>
      <section className="card">
        <div className="form-row">
          <label>Search<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Establishment name" /></label>
          <label>Sort
            <select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="outstanding_desc">Highest outstanding</option>
              <option value="outstanding_asc">Lowest outstanding</option>
              <option value="name_asc">Name A–Z</option>
              <option value="name_desc">Name Z–A</option>
            </select>
          </label>
        </div>
        {error && <div className="error">{error}</div>}
        <table>
          <thead><tr><th>Establishment</th><th>Contact</th><th className="num">Outstanding</th><th></th></tr></thead>
          <tbody>
            {report?.rows.map((r) => (
              <tr key={r.business_id}>
                <td>{r.establishment_name}{r.legal_name && <div className="muted small">{r.legal_name}</div>}</td>
                <td>{r.primary_contact_name || '—'}<div className="muted small">{r.primary_contact_number}</div></td>
                <td className="num">{inr(r.outstanding)}</td>
                <td />
              </tr>
            ))}
            {report && !report.rows.length && <tr><td colSpan={4} className="muted">Nothing outstanding.</td></tr>}
          </tbody>
        </table>
      </section>
    </>
  );
}
