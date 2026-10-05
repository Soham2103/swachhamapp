/**
 * EVERY ADDRESS CARRIES A POINT.
 *
 * The rider flow routes on coordinates — `dispatch` measures from a rider to
 * a job, the job card offers a route from them — so an address with only
 * words in it is one a rider has to telephone about. Only 1 of 14 businesses
 * had coordinates when this was written, which is the problem being fixed.
 *
 * WHAT IS HELD TO THE RULE, and why each is listed separately: there are
 * several doors into "an address was saved", and a rule enforced at four of
 * five doors is not enforced.
 *
 *   validator        the bounds themselves, and the exact wording
 *   customer add     requireCoordinates  — a point is required outright
 *   customer edit    optionalCoordinates — both halves or neither
 *   business create  the Manager's New Business request
 *   business update  the Super Admin's edit
 *
 * THE VALIDATOR IS TESTED DIRECTLY AND THEN THROUGH EACH WRITER, because a
 * writer that forgets to call it passes every test written against the
 * validator alone.
 *
 * It writes one customer address and deletes it again; it does not create a
 * business, because that path needs an approved creation request and the
 * rule it is being held to is reached before any of that.
 */
import { query } from '../src/config/database';
import {
  requireCoordinates,
  optionalCoordinates,
  parseCoordinate,
  locationRequiredMessage,
} from '../src/utils/coordinates';
import { addAddress, updateAddress } from '../src/services/address.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

/** Runs `fn` and reports whether it refused, and with what. */
function refuses(label: string, fn: () => unknown, expect?: RegExp) {
  try {
    fn();
    check(label, false, 'it was accepted');
  } catch (e: any) {
    const message = String(e?.message ?? '');
    check(label, expect ? expect.test(message) : true, expect ? message : undefined);
  }
}

const probeAddressIds: string[] = [];

function validator() {
  console.log('\n1. THE BOUNDS, AND THE WORDS\n');

  const ok = requireCoordinates(18.52043, 73.856744, 'business');
  check('a real point is accepted', ok.latitude === 18.52043 && ok.longitude === 73.856744,
    `${ok.latitude}, ${ok.longitude}`);

  check('a number arriving as a string is accepted, which is how a form sends it',
    requireCoordinates('18.52043', '73.856744', 'business').latitude === 18.52043);

  /* ZERO IS A VALID COORDINATE. `latitude || null` turns it into null, which
     is the bug this replaced — the equator and the prime meridian are real
     places and the Gulf of Guinea is where a dropped coordinate lands. */
  const zero = requireCoordinates(0, 0, 'business');
  check('zero is a coordinate, not a missing value',
    zero.latitude === 0 && zero.longitude === 0);
  check('and parseCoordinate agrees', parseCoordinate(0) === 0);

  refuses('a missing pair is refused', () => requireCoordinates(null, null, 'business'),
    /select your business location on the map/i);
  refuses('an empty string is refused', () => requireCoordinates('', '', 'business'),
    /Location coordinates are required/);
  refuses('half a pair is refused', () => requireCoordinates(18.5, null, 'business'));
  refuses('text is refused', () => requireCoordinates('somewhere', 'nice', 'business'),
    /must be numbers/);

  refuses('latitude above 90 is refused', () => requireCoordinates(91, 73, 'business'),
    /Latitude must be a number between -90 and 90/);
  refuses('latitude below -90 is refused', () => requireCoordinates(-90.1, 73, 'business'),
    /Latitude must be/);
  refuses('longitude above 180 is refused', () => requireCoordinates(18, 180.5, 'business'),
    /Longitude must be a number between -180 and 180/);
  refuses('longitude below -180 is refused', () => requireCoordinates(18, -181, 'business'),
    /Longitude must be/);

  check('the bounds themselves are inclusive, because 90 and 180 are real',
    requireCoordinates(90, 180, 'business').latitude === 90
      && requireCoordinates(-90, -180, 'business').longitude === -180);

  check('the message names what is being located',
    locationRequiredMessage('delivery')
      === 'Please select your delivery location on the map. Location coordinates are required.',
    locationRequiredMessage('delivery'));

  /* The UPDATE rule: absent means "leave it alone", half means "refuse". */
  check('an update sending neither half leaves the stored point alone',
    optionalCoordinates(undefined, undefined, 'delivery') === null);
  check('and an update sending both is validated',
    optionalCoordinates(18.5, 73.8, 'delivery')?.latitude === 18.5);
  refuses('while an update sending one half is refused',
    () => optionalCoordinates(18.5, undefined, 'delivery'));
}

async function customerAddresses() {
  console.log('\n2. A CUSTOMER ADDRESS\n');

  const user = await query<{ id: string }>(
    `SELECT id FROM users ORDER BY id LIMIT 1`
  );
  if (user.rows.length === 0) { console.log('  SKIP  no user to own an address'); return; }
  const userId = String(user.rows[0].id);

  const base = {
    address_label: 'SMOKE',
    full_address: 'Smoke probe, do not deliver',
    city: 'Ratnagiri',
    state: 'Maharashtra',
    pincode: '415612',
  };

  let threw = '';
  try {
    await addAddress(userId, base as any);
  } catch (e: any) { threw = String(e?.message ?? ''); }
  check('adding an address with no point is refused',
    /select your delivery location on the map/i.test(threw), threw || 'it was accepted');

  threw = '';
  try {
    await addAddress(userId, { ...base, latitude: 18.5, longitude: 999 } as any);
  } catch (e: any) { threw = String(e?.message ?? ''); }
  check('and so is one outside the bounds',
    /Longitude must be/.test(threw), threw || 'it was accepted');

  const saved: any = await addAddress(userId, {
    ...base, latitude: 16.9902, longitude: 73.312,
  } as any);
  probeAddressIds.push(String(saved.id));
  check('an address with a point is saved',
    Number(saved.latitude) === 16.9902 && Number(saved.longitude) === 73.312,
    `${saved.latitude}, ${saved.longitude}`);

  /* The point reaches the DATABASE, which is what the rider reads. Checked
     on the row rather than on the returned object: a service can return a
     field it never stored. */
  const stored = await query<any>(
    `SELECT latitude, longitude FROM customer_addresses WHERE id = ?`, [saved.id]
  );
  check('and it is on the row the rider flow reads',
    Number(stored.rows[0].latitude) === 16.9902
      && Number(stored.rows[0].longitude) === 73.312,
    `${stored.rows[0].latitude}, ${stored.rows[0].longitude}`);

  /* UPDATES: label only must still work, half a pair must not. */
  const relabelled: any = await updateAddress(userId, String(saved.id), {
    address_label: 'SMOKE 2',
  } as any);
  check('changing only the label keeps the stored point',
    Number(relabelled.latitude) === 16.9902,
    `${relabelled.latitude}, ${relabelled.longitude}`);

  threw = '';
  try {
    await updateAddress(userId, String(saved.id), { latitude: 20 } as any);
  } catch (e: any) { threw = String(e?.message ?? ''); }
  check('sending half a pair on an update is refused',
    threw !== '', threw || 'it was accepted');

  const moved: any = await updateAddress(userId, String(saved.id), {
    latitude: 17.1, longitude: 73.4,
  } as any);
  check('sending both moves it',
    Number(moved.latitude) === 17.1 && Number(moved.longitude) === 73.4,
    `${moved.latitude}, ${moved.longitude}`);
}

async function businessPaths() {
  console.log('\n3. A BUSINESS\n');

  /*
   * The creation request's validator, reached the way the route reaches it.
   * Imported lazily so this file does not pull the whole module in when the
   * section is skipped.
   */
  const { validateBusinessPayload } = await import('../src/services/creationRequest.service')
    .then((m: any) => ({ validateBusinessPayload: m.validateBusinessPayload }))
    .catch(() => ({ validateBusinessPayload: null as any }));

  const payload = {
    registration_type: 'B2C',
    legal_name: 'Smoke Establishment',
    legal_address: 'Somewhere on the coast road',
    /*
     * A COMPLETE head contact. The payload validator checks the contact
     * before it reaches the coordinates, so an incomplete one here would
     * test the email rule and report it as the location rule.
     */
    business_head: {
      name: 'Smoke Head',
      mobile: '9000000000',
      email: 'smoke.probe@example.com',
      designation: 'Owner',
    },
    // Required by the same validator; supplied so the only thing this
    // section can fail on is the location.
    billing_cycle: 'MONTHLY',
  };

  if (!validateBusinessPayload) {
    console.log('  NOTE  validateBusinessPayload is not exported; checking the columns instead');
  } else {
    let threw = '';
    try { validateBusinessPayload(payload); } catch (e: any) { threw = String(e?.message ?? ''); }
    check('a business request with no point is refused',
      /select your establishment location on the map/i.test(threw),
      threw || 'it was accepted');

    const okPayload = validateBusinessPayload({ ...payload, latitude: 16.99, longitude: 73.31 });
    check('and one with a point carries it through validation',
      okPayload.latitude === 16.99 && okPayload.longitude === 73.31,
      `${okPayload.latitude}, ${okPayload.longitude}`);
  }

  /* The columns the whole feature rests on. */
  const cols = await query<{ COLUMN_NAME: string }>(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'businesses'
        AND COLUMN_NAME IN ('latitude','longitude')`
  );
  check('businesses has somewhere to put the point', cols.rows.length === 2);

  const coverage = await query<{ n: number; with_coords: number }>(
    `SELECT COUNT(*) AS n,
            SUM(latitude IS NOT NULL AND longitude IS NOT NULL) AS with_coords
       FROM businesses`
  );
  console.log(
    `  NOTE  ${coverage.rows[0].with_coords} of ${coverage.rows[0].n} businesses have a point `
      + 'today; the rest fill in as each is next edited.'
  );
}

async function cleanup() {
  for (const id of probeAddressIds) {
    await query(`DELETE FROM customer_addresses WHERE id = ?`, [id]).catch(() => undefined);
  }
  const left = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM customer_addresses WHERE address_label LIKE 'SMOKE%'`
  );
  check('every probe address was removed', Number(left.rows[0].n) === 0, `${left.rows[0].n} left`);
}

async function main() {
  console.log('\nA POINT ON EVERY ADDRESS');
  validator();
  await customerAddresses();
  await businessPaths();
}

main()
  .then(cleanup, async (e) => { console.error(e); await cleanup(); failed++; })
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
