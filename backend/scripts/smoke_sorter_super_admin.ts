/**
 * THE SUPER ADMIN'S SORTER SECTION IS THE SORTER'S OWN API.
 *
 * The section is the Sorter's screens mounted in the admin stack, so the
 * only thing that could stop it working is the guard: `/api/sorter` was
 * SORTER-only. This drives the REAL app over HTTP with real tokens and
 * checks who the door now opens for.
 *
 * WHY THE GUARD IS WHAT IS TESTED. Everything else about the section is
 * reuse — the same screens, the same endpoints, the same services, the same
 * rows. There is no second sorting flow to verify, which is the point of
 * building it this way. What CAN break is authorisation, in either
 * direction: a Super Admin still refused, or a role let in that should not
 * be.
 *
 * READ-ONLY. It calls GET endpoints only: no batch is created, no order
 * moves, nothing is written.
 */
import http from 'http';
import jwt from 'jsonwebtoken';

/*
 * PORT IS SET BEFORE ANYTHING ELSE LOADS, and everything else is `require`d
 * rather than imported for exactly that reason.
 *
 * ES imports hoist: an `import { config }` at the top would run config/env
 * -- which reads PORT once, at module load -- BEFORE this assignment, and
 * the app would bind 5000 and collide with a server already running there.
 * That is not a theoretical ordering problem; it is how the first run of
 * this file failed.
 */
const PORT = 54073;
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

function get(path: string, token?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path,
        method: 'GET',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      },
      (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); }
    );
    req.on('error', reject);
    req.end();
  });
}

/**
 * A token for one real account.
 *
 * Signed with the server's own secret and the same claims `authenticate`
 * reads, so this exercises the real middleware rather than a stub of it.
 */
function tokenFor(id: string, role: string): string {
  return jwt.sign({ id, role }, config.JWT_SECRET as string, { expiresIn: '5m' });
}

async function anyUser(role: string): Promise<string | null> {
  const r = await query(
    `SELECT id FROM users WHERE UPPER(role) = ? ORDER BY id LIMIT 1`,
    [role]
  ).catch(() => ({ rows: [] }));
  return r.rows[0] ? String(r.rows[0].id) : null;
}

/* The sorting endpoints the section actually opens, read-only. */
const SORTER_PATHS = [
  '/api/sorter/orders',
  '/api/sorter/batches',
  // The eligible-lines endpoint is '/batch-eligible-orders', NOT
  // '/batches/eligibility' -- the latter is matched by '/batches/:id' and
  // comes back 404 looking for a batch called "eligibility".
  '/api/sorter/batch-eligible-orders',
  '/api/sorter/machines',
];

async function main() {
  console.log('\nTHE SORTER API, AND WHO IT OPENS FOR\n');
  await new Promise((r) => setTimeout(r, 1500));

  const superAdminId = await anyUser('SUPER_ADMIN');
  const sorterId = await anyUser('SORTER');
  const riderId = await anyUser('RIDER');

  console.log(`  --- super admin ${superAdminId ?? '(none)'} | sorter ${sorterId ?? '(none)'}`
    + ` | rider ${riderId ?? '(none)'}\n`);

  /* ---- No token is still no entry ---- */
  const anon = await get(SORTER_PATHS[0]);
  check('an unauthenticated request is still refused', anon === 401, `HTTP ${anon}`);

  /* ---- THE CHANGE: a super admin reaches every sorting endpoint ---- */
  if (!superAdminId) {
    console.log('  SKIP  no SUPER_ADMIN account to sign a token for');
  } else {
    const token = tokenFor(superAdminId, 'SUPER_ADMIN');
    for (const path of SORTER_PATHS) {
      const code = await get(path, token);
      check(`a super admin reaches ${path}`, code === 200, `HTTP ${code}`);
    }
  }

  /* ---- AND THE SORTER IS UNAFFECTED, which is the other half of the ask ---- */
  if (!sorterId) {
    console.log('  SKIP  no SORTER account to sign a token for');
  } else {
    const token = tokenFor(sorterId, 'SORTER');
    const code = await get(SORTER_PATHS[0], token);
    check('a sorter still reaches the sorter API', code === 200, `HTTP ${code}`);
  }

  /*
   * ---- AND NOBODY ELSE GOT IN ----
   *
   * Widening a guard is the kind of change that quietly widens further than
   * intended, so a role that was refused before is checked to still be
   * refused. A rider is a staff account with a real token, which makes it a
   * sharper test than an anonymous request.
   */
  if (!riderId) {
    console.log('  SKIP  no RIDER account to sign a token for');
  } else {
    const token = tokenFor(riderId, 'RIDER');
    const code = await get(SORTER_PATHS[0], token);
    check('a rider is still refused', code === 403, `HTTP ${code}`);
  }

  const businessToken = tokenFor('1', 'BUSINESS');
  const businessCode = await get(SORTER_PATHS[0], businessToken);
  check('a business is still refused', businessCode === 403, `HTTP ${businessCode}`);

  const customerToken = tokenFor('1', 'CUSTOMER');
  const customerCode = await get(SORTER_PATHS[0], customerToken);
  check('a customer is still refused', customerCode === 403, `HTTP ${customerCode}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
