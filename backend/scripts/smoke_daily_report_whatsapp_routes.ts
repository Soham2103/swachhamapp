/**
 * THE RECIPIENT ENDPOINTS, THROUGH THE REAL MIDDLEWARE.
 *
 * The service is covered by `smoke_daily_report_whatsapp`. This covers the
 * one thing that can only be proved over HTTP:
 *
 *   ONLY A SUPER ADMIN MAY SEE OR CHANGE THE NUMBER.
 *
 * Every other role, and an unauthenticated caller, must be refused by
 * `authenticate` + `authorize('SUPER_ADMIN')` — the guard the router
 * inherits from where it is mounted. A test that called the service
 * directly would prove nothing about that, which is the whole point of
 * booting the app and going in through the front door.
 *
 * It also checks that a bad number is a 400 with a readable message, and
 * that no response carries a credential.
 *
 * It restores the saved recipient when it finishes and sends no WhatsApp
 * message (the "test send" route is never called).
 */
import http from 'http';
import jwt from 'jsonwebtoken';

/*
 * PORT FIRST, then `require` — ES imports hoist and config/env reads PORT
 * once at module load, so an `import` here would bind the default port and
 * collide with a server already running. See smoke_sorter_super_admin.
 */
const PORT = 54087;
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

const KEY = 'daily_report.whatsapp_recipient';
const PATH = '/api/super-admin/reports/daily/whatsapp';

interface Reply { status: number; body: any; raw: string }

function request(method: string, path: string, token?: string, payload?: any): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = payload === undefined ? null : Buffer.from(JSON.stringify(payload));
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let body: any = null;
          try { body = JSON.parse(raw); } catch { /* not json */ }
          resolve({ status: res.statusCode ?? 0, body, raw });
        });
      }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** A token the real `authenticate` will accept, for one real account. */
function tokenFor(id: string, role: string): string {
  return jwt.sign({ id, role }, config.JWT_SECRET as string, { expiresIn: '5m' });
}

async function anyUser(role: string): Promise<string | null> {
  const r = await query('SELECT id FROM users WHERE UPPER(role) = ? ORDER BY id LIMIT 1', [role])
    .catch(() => ({ rows: [] }));
  return r.rows[0] ? String(r.rows[0].id) : null;
}

async function main() {
  console.log('\nDAILY REPORT WHATSAPP — WHO MAY TOUCH IT\n');

  const before = (await query('SELECT setting_value FROM app_settings WHERE setting_key = ?', [KEY]))
    .rows[0]?.setting_value ?? null;

  try {
    const superAdminId = await anyUser('SUPER_ADMIN');
    if (!superAdminId) { console.log('  SKIP  no SUPER_ADMIN account on this database'); return; }
    const superToken = tokenFor(superAdminId, 'SUPER_ADMIN');

    /* ---- THE GUARD ---- */
    const anon = await request('GET', PATH);
    check('an unauthenticated read is refused', anon.status === 401, `HTTP ${anon.status}`);

    const anonWrite = await request('PUT', PATH, undefined, { number: '+919876543210' });
    check('an unauthenticated write is refused', anonWrite.status === 401, `HTTP ${anonWrite.status}`);

    /*
     * EVERY OTHER ROLE. Checked against real accounts where they exist, so
     * this exercises `authorize` with the role string the system actually
     * issues rather than one invented here.
     */
    for (const role of ['MANAGER', 'SORTER', 'RIDER', 'BUSINESS', 'CUSTOMER']) {
      const id = (await anyUser(role)) || superAdminId; // the claim is what authorize reads
      const token = tokenFor(id, role);
      const read = await request('GET', PATH, token);
      const write = await request('PUT', PATH, token, { number: '+919876543210' });
      check(`${role} cannot read it`, read.status === 403, `HTTP ${read.status}`);
      check(`${role} cannot change it`, write.status === 403, `HTTP ${write.status}`);
    }

    /* ---- THE SUPER ADMIN CAN ---- */
    const read = await request('GET', PATH, superToken);
    check('a Super Admin can read it', read.status === 200, `HTTP ${read.status}`);
    check('and the status comes back', typeof read.body?.data?.status === 'string',
      read.body?.data?.status);

    const bad = await request('PUT', PATH, superToken, { number: '9876543210' });
    check('a number with no country code is a 400', bad.status === 400, `HTTP ${bad.status}`);
    check('and the message explains it',
      /country code/i.test(String(bad.body?.message ?? '')), String(bad.body?.message ?? ''));

    const good = await request('PUT', PATH, superToken, { number: '+91 98765 43210' });
    check('a valid number saves over HTTP', good.status === 200, `HTTP ${good.status}`);
    check('and the saved number comes back', good.body?.data?.recipient === '919876543210',
      String(good.body?.data?.recipient));

    const reread = await request('GET', PATH, superToken);
    check('it is still there on the next read', reread.body?.data?.recipient === '919876543210');

    /* ---- NOTHING SECRET CROSSES THE WIRE ---- */
    const secrets = [config.WHATSAPP_ACCESS_TOKEN, config.WHATSAPP_PHONE_NUMBER_ID]
      .filter((s: string) => s && String(s).length >= 6);
    check('no response body contains a credential',
      secrets.every((s: string) => !reread.raw.includes(String(s)) && !good.raw.includes(String(s))),
      secrets.length ? `${secrets.length} secret(s) checked` : 'none configured to check');
  } finally {
    if (before === null) {
      await query('DELETE FROM app_settings WHERE setting_key = ?', [KEY]);
    } else {
      await query(
        `INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
        [KEY, before]
      );
    }
    console.log(`\n  --- recipient restored to: ${before ?? '(none)'}`);
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
