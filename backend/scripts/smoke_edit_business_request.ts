/**
 * EDITING A BUSINESS REQUEST BEFORE IT IS APPROVED.
 *
 * What it holds the new endpoint to:
 *   - a pending BUSINESS request's details can be corrected
 *   - the correction is REVALIDATED, so an edit cannot store something a
 *     Manager could not have submitted
 *   - the list's own columns follow the payload, or the list and the
 *     request would disagree about who it is for
 *   - a DECIDED request is refused: it is a record of what was decided
 *   - a STAFF request is refused: it has no Business Information page
 *   - nothing is approved by editing
 *
 * It creates its own request, edits it, and deletes it again in the
 * `finally`. No real request is touched, and nothing is approved — approval
 * creates accounts and sends email.
 */
import { query } from '../src/config/database';
import {
  submitRequest,
  updateRequestPayload,
  getRequestById,
} from '../src/services/creationRequest.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}
async function refuses(label: string, fn: () => Promise<unknown>, expect?: RegExp) {
  try { await fn(); check(label, false, 'it was accepted'); }
  catch (e: any) {
    const m = String(e?.message ?? '');
    check(label, expect ? expect.test(m) : true, expect ? m : undefined);
  }
}

const probe: string[] = [];

/** A complete, valid business request. */
function payload(over: Record<string, any> = {}) {
  return {
    registration_type: 'B2C',
    legal_name: 'Smoke Edit Establishment',
    legal_address: 'A road somewhere on the coast',
    establishment_name: 'Smoke Edit',
    establishment_address: 'A road somewhere on the coast',
    billing_cycle: 'MONTHLY',
    city: 'Ratnagiri',
    state: 'Maharashtra',
    pincode: '415612',
    latitude: 16.9902,
    longitude: 73.312,
    business_head: {
      name: 'Smoke Head',
      designation: 'Owner',
      mobile: '9000000055',
      email: 'smoke.edit.probe@example.com',
    },
    alternative_contacts: [],
    ...over,
  };
}

async function main() {
  console.log('\nEDITING A BUSINESS REQUEST\n');

  const manager = await query<{ id: string }>(
    `SELECT id FROM users ORDER BY id LIMIT 1`
  );
  if (manager.rows.length === 0) { console.log('  SKIP  no user to raise a request as'); return; }
  const managerId = String(manager.rows[0].id);

  /* ---- A pending business request, as a Manager would raise it ---- */
  const created = await submitRequest(managerId, 'BUSINESS', payload());
  probe.push(String(created.id));
  check('a business request is raised and is PENDING',
    created.status === 'PENDING', created.status);
  check('and it carries the details it was given',
    created.payload?.legal_name === 'Smoke Edit Establishment');

  /* ---- The correction ---- */
  const edited = await updateRequestPayload(managerId, String(created.id), payload({
    legal_name: 'Smoke Edit Establishment LTD',
    establishment_name: 'Smoke Edit Resort',
    city: 'Dapoli',
    latitude: 17.76,
    longitude: 73.19,
  }));

  check('the corrected details are stored',
    edited.payload?.legal_name === 'Smoke Edit Establishment LTD'
      && edited.payload?.city === 'Dapoli',
    `${edited.payload?.legal_name} / ${edited.payload?.city}`);
  check('including the location, which the rider flow needs',
    Number(edited.payload?.latitude) === 17.76 && Number(edited.payload?.longitude) === 73.19,
    `${edited.payload?.latitude}, ${edited.payload?.longitude}`);

  /*
   * THE LIST'S OWN COLUMNS FOLLOW. `subject_name` is what the requests list
   * shows; left behind, the list would name the business something the
   * request no longer says.
   */
  check('the name the list shows follows the payload',
    edited.subject_name === 'Smoke Edit Resort', edited.subject_name);

  /* ---- Editing approves nothing ---- */
  check('the request is still PENDING after an edit',
    edited.status === 'PENDING', edited.status);
  check('and no business was created by editing',
    edited.created_entity_id === null, String(edited.created_entity_id));

  /* ---- The payload is revalidated, not trusted ---- */
  await refuses('a B2B edit with no GSTIN is refused',
    () => updateRequestPayload(managerId, String(created.id),
      payload({ registration_type: 'B2B', gstin: '' })));

  await refuses('an edit with no location is refused',
    () => updateRequestPayload(managerId, String(created.id),
      payload({ latitude: null, longitude: null })),
    /select your establishment location on the map/i);

  await refuses('an edit with a bad mobile is refused',
    () => updateRequestPayload(managerId, String(created.id),
      payload({ business_head: { name: 'X', mobile: '123', email: 'a@b.com' } })));

  // A refused edit must leave the stored request as it was.
  const after = await getRequestById(String(created.id));
  check('a refused edit changes nothing',
    after.payload?.legal_name === 'Smoke Edit Establishment LTD',
    after.payload?.legal_name);

  /* ---- A staff request has no Business Information page ---- */
  const staff = await submitRequest(managerId, 'RIDER', {
    name: 'Smoke Rider',
    email: 'smoke.rider.probe@example.com',
    mobile_number: '9000000056',
  }).catch(() => null);
  if (staff) {
    probe.push(String(staff.id));
    await refuses('a staff request cannot be edited this way',
      () => updateRequestPayload(managerId, String(staff.id), payload()),
      /Only business requests/i);
  } else {
    console.log('  SKIP  could not raise a staff request to check it is refused');
  }

  /* ---- A decided request is a record ---- */
  await query(`UPDATE creation_requests SET status = 'REJECTED' WHERE id = ?`, [created.id]);
  await refuses('a decided request cannot be edited',
    () => updateRequestPayload(managerId, String(created.id), payload()),
    /already been rejected/i);
}

async function cleanup() {
  for (const id of probe) {
    await query(`DELETE FROM creation_requests WHERE id = ?`, [id]).catch(() => undefined);
  }
  const left = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM creation_requests WHERE subject_email LIKE 'smoke.%probe@example.com'`
  );
  check('every probe request was removed', Number(left.rows[0].n) === 0, `${left.rows[0].n} left`);
}

main()
  .then(cleanup, async (e) => { console.error(e); await cleanup(); failed++; })
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
