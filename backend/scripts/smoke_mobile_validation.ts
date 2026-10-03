/**
 * EVERY PLACE A MOBILE NUMBER IS VALIDATED, HELD TO ONE RULE.
 *
 * The rule: ten digits beginning 6-9. `+91` is a country code wherever it
 * appears; a bare `91` is a country code only on a twelve-digit number and a
 * leading `0` only on an eleven-digit one. On a TEN-digit number those
 * digits belong to the number, so `9123456789` is an ordinary mobile and
 * must be accepted as typed.
 *
 * That last case is what this exists for. Three validators stripped a
 * leading `91` from anything, cutting `9123456789` to `23456789` and
 * refusing it -- while every number starting 6-8 went through, so the fault
 * looked like bad data rather than a bug.
 *
 * Needs no database: these are pure functions.
 */
import { normaliseMobile as contactMobile } from '../src/services/businessContact.service';
import { normaliseMobile as registrationMobile } from '../src/services/creationRequest.service';
import { normalizeMobile as authMobile } from '../src/services/auth.service';
import { parseManualAddress } from '../src/services/manualAddress.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

/** The same number, however it was punctuated. */
function same(a: string, b: string): boolean {
  const bare = (s: string) => s.replace(/[\s\-()]/g, '');
  return bare(a) === bare(b);
}

/** Every typed form that means 9123456789, the number the bug refused. */
const NINETY_ONE = [
  ['as typed, ten digits', '9123456789'],
  ['with the country code', '+919123456789'],
  ['country code, no plus', '919123456789'],
  ['with a trunk zero', '09123456789'],
  ['spaced', '91 234 56789'],
  ['dashed', '91-234-56789'],
];

/** The same, for a number that never tripped the bug — the control. */
const ORDINARY = [
  ['as typed', '9876543210'],
  ['with the country code', '+919876543210'],
  ['country code, no plus', '919876543210'],
  ['with a trunk zero', '09876543210'],
];

const REJECT = [
  ['starts with 1', '1234567890'],
  ['starts with 5', '5123456789'],
  ['nine digits', '912345678'],
  ['eleven digits, no trunk zero', '91234567890'],
  ['thirteen digits', '9191234567890'],
  ['letters', 'nine one two'],
  ['empty', ''],
];

type Validator = { name: string; run: (v: string) => string };

const VALIDATORS: Validator[] = [
  // The Business Head and alternative contacts on a registration request.
  { name: 'registration (Business Head)', run: (v) => registrationMobile(v) },
  // The same contacts once the account exists.
  { name: 'business contact', run: (v) => contactMobile(v) },
  // Sign-in and OTP.
  { name: 'auth / OTP', run: (v) => {
      const out = authMobile(v);
      if (!/^[6-9]\d{9}$/.test(out)) throw new Error(`not a mobile: ${out}`);
      return out;
    } },
  // The pickup address a customer types at checkout.
  { name: 'manual address (checkout)', run: (v) => {
      const parsed: any = parseManualAddress({
        address_line: '12 Market Road',
        city: 'Dapoli',
        pincode: '415712',
        contact_mobile: v,
      });
      return String(parsed.contactMobile ?? parsed.contact_mobile ?? '');
    } },
];

function main() {
  console.log('\nMOBILE NUMBER VALIDATION\n');

  for (const v of VALIDATORS) {
    console.log(`  --- ${v.name}`);

    for (const [label, input] of NINETY_ONE) {
      let out = '';
      let err = '';
      try {
        out = v.run(input);
      } catch (e: any) {
        err = e.message;
      }
      // The manual-address parser keeps the number as typed rather than
      // rewriting it, so either the national form or the input itself is a
      // pass; what matters is that it was not refused. Separators are
      // stripped from BOTH sides, or "91 234 56789" would never match the
      // string it came from.
      const ok = !err && (out === '9123456789' || same(out, input));
      check(`9123456789 ${label}`, ok, err || out);
    }

    for (const [label, input] of ORDINARY) {
      let out = '';
      let err = '';
      try {
        out = v.run(input);
      } catch (e: any) {
        err = e.message;
      }
      const ok = !err && (out === '9876543210' || same(out, input));
      check(`9876543210 ${label}`, ok, err || out);
    }

    for (const [label, input] of REJECT) {
      let refused = false;
      try {
        v.run(input);
      } catch {
        refused = true;
      }
      // An empty contact number is OPTIONAL on a manual address, so there it
      // is rightly accepted rather than refused.
      const optionalBlank = v.name.startsWith('manual address') && input === '';
      check(`refuses ${label} (${input || 'blank'})`, optionalBlank ? !refused : refused);
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
