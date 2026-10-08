/**
 * THE GATE PASS ENDPOINTS, THROUGH THE REAL MIDDLEWARE.
 *
 * The arithmetic is covered by `smoke_gate_pass`. This covers what only
 * HTTP can show:
 *
 *   1. THE ADMIN GETS BOTH FORMATS and the SORTER GETS PDF ONLY — the
 *      Excel route does not exist on the Sorter side, so it is absent
 *      rather than hidden behind a button nobody rendered.
 *   2. THE PERMISSIONS ARE THE EXISTING ONES: Super Admin for the admin
 *      routes, SORTER or SUPER_ADMIN for the sorter ones, everyone else
 *      refused, unauthenticated refused.
 *   3. BOTH SIDES PRODUCE THE SAME FIGURES for the same business and day.
 *
 * Read-only: every route under test is a GET, and the service writes
 * nothing.
 */
import http from 'http';
import jwt from 'jsonwebtoken';

/* PORT first, then `require` — ES imports hoist and config/env reads PORT
   once at module load. See smoke_sorter_super_admin. */
const PORT = 54093;
process.env.PORT = String(PORT);

/* eslint-disable @typescript-eslint/no-var-requires */
const { query } = require('../src/config/database');
const { config } = require('../src/config/env');
require('../src/server');
/* eslint-enable @typescript-eslint/no-var-requires */

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

interface Reply { status: number; type: string; length: number; body: any }

function get(path: string, token?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path, method: 'GET',
        headers: token ? { Authorization: `Bearer ${token}` } : {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks);
          let body: any = null;
          try { body = JSON.parse(raw.toString('utf8')); } catch { /* binary */ }
          resolve({
            status: res.statusCode ?? 0,
            type: String(res.headers['content-type'] || ''),
            length: raw.length,
            body,
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

const tokenFor = (id: string, role: string) =>
  jwt.sign({ id, role }, config.JWT_SECRET as string, { expiresIn: '5m' });

async function anyUser(role: string): Promise<string | null> {
  const r = await query('SELECT id FROM users WHERE UPPER(role) = ? ORDER BY id LIMIT 1', [role])
    .catch(() => ({ rows: [] }));
  return r.rows[0] ? String(r.rows[0].id) : null;
}

async function main() {
  console.log('\nGATE PASS — THE ENDPOINTS\n');

  const superAdminId = await anyUser('SUPER_ADMIN');
  if (!superAdminId) { console.log('  SKIP  no SUPER_ADMIN account'); process.exit(0); }
  const superToken = tokenFor(superAdminId, 'SUPER_ADMIN');
  const sorterToken = tokenFor((await anyUser('SORTER')) || superAdminId, 'SORTER');

  /* A business and day with orders, so the documents have substance. */
  const target = await query(
    `SELECT b.id AS business_id,
            DATE_FORMAT(DATE(CONVERT_TZ(o.created_at, @@session.time_zone, ?)), '%Y-%m-%d') AS d
       FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
       JOIN businesses b ON b.id = bu.business_id
      WHERE o.status <> 'CANCELLED'
      GROUP BY b.id, d ORDER BY COUNT(*) DESC LIMIT 1`,
    [config.BUSINESS_TZ_OFFSET]
  );
  if (target.rows.length === 0) { console.log('  SKIP  no business orders'); process.exit(0); }
  const q = `businessId=${target.rows[0].business_id}&date=${target.rows[0].d}`;
  console.log(`  --- business ${target.rows[0].business_id} on ${target.rows[0].d}\n`);

  const ADMIN = '/api/super-admin/reports/gate-pass';
  const SORTER = '/api/sorter/gate-pass';

  /* ---- 1. THE FORMATS EACH SIDE OFFERS ---- */
  const adminPdf = await get(`${ADMIN}.pdf?${q}`, superToken);
  check('the Admin gets a PDF', adminPdf.status === 200 && adminPdf.type.includes('pdf'),
    `HTTP ${adminPdf.status} ${adminPdf.type} ${adminPdf.length}b`);

  const adminXlsx = await get(`${ADMIN}.xlsx?${q}`, superToken);
  check('the Admin gets an Excel workbook',
    adminXlsx.status === 200 && adminXlsx.type.includes('spreadsheetml'),
    `HTTP ${adminXlsx.status} ${adminXlsx.length}b`);

  const sorterPdf = await get(`${SORTER}.pdf?${q}`, sorterToken);
  check('the Sorter gets a PDF', sorterPdf.status === 200 && sorterPdf.type.includes('pdf'),
    `HTTP ${sorterPdf.status} ${sorterPdf.type} ${sorterPdf.length}b`);

  /*
   * THE SORTER HAS NO EXCEL ROUTE AT ALL. Not a hidden button — there is
   * nothing at that path for this role to reach, which is what "PDF only"
   * has to mean to be worth anything.
   */
  const sorterXlsx = await get(`${SORTER}.xlsx?${q}`, sorterToken);
  check('THE SORTER HAS NO EXCEL ROUTE', sorterXlsx.status === 404,
    `HTTP ${sorterXlsx.status}`);

  /* ---- 2. THE EXISTING PERMISSIONS ---- */
  check('an unauthenticated caller gets nothing from the Admin route',
    (await get(`${ADMIN}?${q}`)).status === 401);
  check('an unauthenticated caller gets nothing from the Sorter route',
    (await get(`${SORTER}?${q}`)).status === 401);

  for (const role of ['MANAGER', 'RIDER', 'BUSINESS', 'CUSTOMER']) {
    const token = tokenFor((await anyUser(role)) || superAdminId, role);
    check(`${role} cannot reach the Admin gate pass`,
      (await get(`${ADMIN}?${q}`, token)).status === 403);
    check(`${role} cannot reach the Sorter gate pass`,
      (await get(`${SORTER}?${q}`, token)).status === 403);
  }

  // A Sorter must not reach the Admin's Excel route by knowing its path.
  check('a Sorter cannot reach the Admin Excel route',
    (await get(`${ADMIN}.xlsx?${q}`, sorterToken)).status === 403,
    `HTTP ${(await get(`${ADMIN}.xlsx?${q}`, sorterToken)).status}`);

  // A Super Admin may use the Sorter route too — that guard allows both,
  // which is what the Super Admin's own Sorter section relies on.
  check('a Super Admin may also use the Sorter route',
    (await get(`${SORTER}?${q}`, superToken)).status === 200);

  /* ---- 3. BOTH SIDES AGREE ---- */
  const a = await get(`${ADMIN}?${q}`, superToken);
  const s = await get(`${SORTER}?${q}`, sorterToken);
  check('both sides return the same pass',
    a.status === 200 && s.status === 200
      && JSON.stringify(a.body?.data) === JSON.stringify(s.body?.data),
    `${a.body?.data?.rows?.length} row(s) each`);

  check('the serial, establishment and date are on it',
    Boolean(a.body?.data?.serial_number && a.body?.data?.establishment_name
      && a.body?.data?.date_label),
    `${a.body?.data?.serial_number} · ${a.body?.data?.establishment_name}`);

  /* ---- The picker's list ---- */
  const list = await get('/api/sorter/gate-pass/businesses', sorterToken);
  check('the Sorter can list the businesses to choose from',
    list.status === 200 && Array.isArray(list.body?.data) && list.body.data.length > 0,
    `${list.body?.data?.length} business(es)`);

  /* ---- A missing business is a clear refusal, not a 500 ---- */
  const bad = await get(`${ADMIN}?businessId=abc&date=2026-10-08`, superToken);
  check('a bad business id is a 400 with a message', bad.status === 400,
    String(bad.body?.message ?? ''));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
