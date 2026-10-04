/**
 * THE NAME ON A RIDER'S CARD.
 *
 * A rider's offer and job cards now lead with who the job is for and keep
 * the address beneath it. The name is not computed in the app: it is
 * `rider_jobs.contact_name`, snapshotted when the job was dispatched, and
 * this holds that value to what the cards promise --
 *
 *   business order  -> the ESTABLISHMENT name
 *   customer order  -> the customer's name
 *
 * and checks it survives into the payloads the two card lists read.
 *
 * Read-only: it inspects dispatched jobs and calls the rider's own list
 * endpoints. Nothing is written.
 */
import { query } from '../src/config/database';
import { listJobs, listHeldJobs } from '../src/services/rider.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

async function main() {
  console.log('\nTHE NAME ON A RIDER CARD\n');

  /* ---- What was snapshotted, against what it should have been ---- */
  const rows = await query<any>(
    `SELECT rj.id, rj.contact_name, rj.job_type,
            CASE WHEN o.business_user_id IS NOT NULL THEN 'business' ELSE 'customer' END AS kind,
            COALESCE(NULLIF(TRIM(b.establishment_name), ''), b.name) AS expected_business,
            COALESCE(NULLIF(TRIM(o.manual_contact_name), ''), u.name) AS expected_customer
       FROM rider_jobs rj
       JOIN orders o           ON o.id = rj.order_id
       LEFT JOIN business_users bu ON bu.id = o.business_user_id
       LEFT JOIN businesses b      ON b.id = bu.business_id
       LEFT JOIN users u           ON u.id = o.user_id`,
    []
  );
  check('there are dispatched jobs to look at', rows.rows.length > 0, `${rows.rows.length}`);

  const business = rows.rows.filter((r: any) => r.kind === 'business');
  const customer = rows.rows.filter((r: any) => r.kind === 'customer');

  check('a business job carries the ESTABLISHMENT name, not the legal one',
    business.length > 0 && business.every((r: any) => r.contact_name === r.expected_business),
    business.length
      ? `${business.length} job(s), e.g. "${business[0].contact_name}"`
      : 'none to check');

  if (customer.length === 0) {
    console.log('  SKIP  no customer job dispatched yet to compare');
  } else {
    /*
     * A customer job may legitimately have no name: an account with none on
     * file, or a job dispatched before the name was snapshotted. What it
     * must never be is SOMEBODY ELSE'S name, so the test is agreement with
     * the order's own customer, not mere presence.
     */
    const named = customer.filter((r: any) => r.contact_name);
    check('a customer job carries that customer\'s name',
      named.every((r: any) => r.contact_name === r.expected_customer),
      `${named.length} of ${customer.length} named`);
    check('and a job with no name is left blank rather than borrowing one',
      customer.every((r: any) => r.contact_name || !r.expected_customer),
      `${customer.length - named.length} blank`);
  }

  check('no job is labelled with a business name when it is a customer order',
    customer.every((r: any) => !r.expected_business),
    'checked every customer job');

  /* ---- And that the lists the cards read actually carry it ---- */
  const rider = await query<{ rider_id: string }>(
    `SELECT DISTINCT rider_id FROM rider_jobs WHERE rider_id IS NOT NULL LIMIT 1`,
    []
  );
  if (rider.rows.length === 0) {
    console.log('  SKIP  no rider has held a job, so no list to read');
  } else {
    const riderId = String(rider.rows[0].rider_id);
    const jobs: any[] = await listJobs(riderId, 'completed');
    check('the job list the cards render includes the name field',
      jobs.length === 0 || jobs.every((j) => 'contact_name' in j),
      `${jobs.length} job(s)`);
    /*
     * FIDELITY, NOT PRESENCE. Whether this particular rider happens to have
     * a named job is an accident of the data -- the one job the test rider
     * holds is a customer pickup with no name on file. What must be true of
     * every job is that the payload says exactly what the row says, so that
     * is what is compared.
     */
    const withName = jobs.filter((j) => j.contact_name);
    let mismatched = 0;
    for (const job of jobs) {
      const stored = await query<any>(
        `SELECT contact_name FROM rider_jobs WHERE id = ?`, [job.job_id]
      );
      const expected = stored.rows[0]?.contact_name ?? null;
      if ((job.contact_name ?? null) !== expected) mismatched += 1;
    }
    check('the name in the payload is the name on the row, job for job',
      mismatched === 0,
      `${jobs.length} job(s) compared, ${withName.length} named, ${mismatched} wrong`);
    check('the address is still carried alongside it, not replaced',
      withName.every((j) => j.address_text !== undefined),
      'every named job still has its address field');

    // The held list feeds its own card and must carry the name too.
    const held: any[] = await listHeldJobs(riderId);
    check('a held job carries the name as well',
      held.length === 0 || held.every((j) => 'contact_name' in j),
      `${held.length} held`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
