/**
 * THE DAILY REPORT'S WHATSAPP RECIPIENT.
 *
 * What this proves:
 *
 *   1. THE NUMBER IS VALIDATED, country code included, and every refusal
 *      says something a Super Admin can act on.
 *   2. IT ROUND-TRIPS — saved in E.164, read back in E.164, whatever form
 *      it was typed in.
 *   3. NOTHING IS SENT WITHOUT ONE, and the status says which thing is
 *      missing rather than "not configured".
 *   4. NO CREDENTIAL IS EXPOSED by anything this feature returns.
 *
 * It writes ONE row — the recipient setting — and puts back whatever was
 * there when it started, so running it against a configured deployment does
 * not clear the real number. It sends no WhatsApp message.
 */
import { query } from '../src/config/database';
import { config } from '../src/config/env';
import {
  parseWhatsAppRecipient,
  getRecipient,
  setRecipient,
  readiness,
  sendDailyReportNow,
} from '../src/services/dailyReportWhatsApp.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

const KEY = 'daily_report.whatsapp_recipient';

async function rawStored(): Promise<string | null> {
  const r = await query<any>('SELECT setting_value FROM app_settings WHERE setting_key = ?', [KEY]);
  return r.rows[0]?.setting_value ?? null;
}

/* ===================================================================
 * 1. VALIDATION
 * =================================================================== */
function validation() {
  console.log('\n1. THE NUMBER IS VALIDATED\n');

  const good: Array<[string, string]> = [
    ['+919876543210', '919876543210'],
    ['919876543210', '919876543210'],
    ['+91 98765 43210', '919876543210'],
    ['+91-98765-43210', '919876543210'],
    ['+1 (415) 555 0132', '14155550132'],
    ['+44 7700 900123', '447700900123'],
  ];
  for (const [input, want] of good) {
    const r = parseWhatsAppRecipient(input);
    check(`accepts ${JSON.stringify(input)}`,
      r.ok === true && (r as any).e164 === want,
      r.ok ? (r as any).e164 : (r as any).message);
  }

  /*
   * THE REFUSALS THAT MATTER. A bare 10-digit number is the commonest
   * mistake and must NOT be silently assumed Indian — that would send one
   * hotel's turnover to whoever holds that number in another country.
   */
  const bad: Array<[string, RegExp]> = [
    ['', /Enter the WhatsApp number/i],
    ['   ', /Enter the WhatsApp number/i],
    ['9876543210', /country code/i],
    ['09876543210', /country code|not 0/i],
    ['+91 9876 ABCD', /only digits/i],
    ['12345', /8 and 15 digits/i],
    ['9876543210987654321', /8 and 15 digits/i],
    ['not a number', /only digits/i],
  ];
  for (const [input, pattern] of bad) {
    const r = parseWhatsAppRecipient(input);
    const message = r.ok ? '' : (r as any).message;
    check(`refuses ${JSON.stringify(input)}`, r.ok === false && pattern.test(message), message);
  }

  // Every refusal has to be readable by a person, not a code.
  const messages = bad.map(([input]) => parseWhatsAppRecipient(input)).filter((r) => !r.ok);
  check('every refusal is a sentence',
    messages.every((r: any) => typeof r.message === 'string' && r.message.length > 15
      && /[.?]$/.test(r.message.trim())),
    `${messages.length} message(s)`);
}

/* ===================================================================
 * 2 & 3. STORAGE, STATUS, AND THE REFUSAL TO SEND
 * =================================================================== */
async function storage() {
  console.log('\n2. IT IS STORED, AND NOTHING SENDS WITHOUT IT\n');

  const before = await rawStored();
  console.log(`  --- recipient before this run: ${before ?? '(none)'}\n`);

  try {
    /* ---- Nothing saved ---- */
    await query('DELETE FROM app_settings WHERE setting_key = ?', [KEY]);
    check('with nothing saved, there is no recipient', (await getRecipient()) === null);

    let state = await readiness();
    check('and it is not ready', state.ready === false, state.status);
    check('the status names what is missing', /not configured|template|No WhatsApp number/i.test(state.status),
      state.status);

    /*
     * THE REQUIREMENT, DIRECTLY: no valid number, no report. Checked by
     * CALLING the send, not by reading the flag — the flag is only worth
     * anything if the sender honours it.
     */
    const refused = await sendDailyReportNow({ from: '2026-09-01', to: '2026-09-01', segment: 'B2B' });
    check('A SEND WITH NO NUMBER SAVED DOES NOT HAPPEN', refused.sent === false, refused.reason || '');
    check('and it says why, in words', Boolean(refused.reason && refused.reason.length > 15),
      refused.reason || '');

    /* ---- An invalid number is refused at the door ---- */
    let threw = '';
    await setRecipient('9876543210', 'smoke').catch((e: any) => { threw = e?.message || ''; });
    check('saving a number with no country code is refused', /country code/i.test(threw), threw);
    check('and nothing was written', (await rawStored()) === null);

    /* ---- A good number ---- */
    const saved = await setRecipient('+91 98765 43210', 'smoke');
    check('a valid number saves', saved === '919876543210', saved);
    check('and reads back in E.164', (await getRecipient()) === '919876543210');
    check('stored in E.164, not as typed', (await rawStored()) === '919876543210',
      String(await rawStored()));

    /* ---- Changing it ---- */
    await setRecipient('+14155550132', 'smoke');
    check('it can be updated', (await getRecipient()) === '14155550132');
    const rows = await query<any>('SELECT COUNT(*) AS n FROM app_settings WHERE setting_key = ?', [KEY]);
    check('and updating replaces rather than adds a row', Number(rows.rows[0].n) === 1);

    /* ---- The status reflects it ---- */
    state = await readiness();
    check('the saved number comes back for the screen', state.recipient === '14155550132');
    check('the status mentions the deployment-level gaps first, if any',
      state.whatsapp_configured === false || state.template_configured === false
        ? !/No WhatsApp number/i.test(state.status)
        : true,
      state.status);

    /* ---- 4. NO CREDENTIAL LEAKS ---- */
    console.log('\n3. NO CREDENTIAL IS EXPOSED\n');
    const serialised = JSON.stringify(state);
    const secrets = [
      config.WHATSAPP_ACCESS_TOKEN,
      config.WHATSAPP_PHONE_NUMBER_ID,
    ].filter((s) => s && String(s).length >= 6);

    check('the status carries no token or phone number id',
      secrets.every((secret) => !serialised.includes(String(secret))),
      secrets.length ? `${secrets.length} configured secret(s) checked` : 'none configured to check');
    check('and no field is named like a credential',
      !/token|secret|password|access/i.test(Object.keys(state).join(' ')),
      Object.keys(state).join(', '));
    check('credentials are reported only as booleans',
      typeof state.whatsapp_configured === 'boolean' && typeof state.template_configured === 'boolean');
  } finally {
    // Put back exactly what was there, including "nothing".
    if (before === null) {
      await query('DELETE FROM app_settings WHERE setting_key = ?', [KEY]);
    } else {
      await query(
        `INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
        [KEY, before]
      );
    }
    console.log(`\n  --- recipient restored to: ${(await rawStored()) ?? '(none)'}`);
  }
}

async function main() {
  console.log('\nDAILY REPORT — WHATSAPP RECIPIENT');
  validation();
  await storage();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
