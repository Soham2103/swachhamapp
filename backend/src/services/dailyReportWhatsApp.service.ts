import { query } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import {
  isWhatsAppConfigured,
  uploadMediaBuffer,
  sendDocumentTemplate,
} from './whatsapp.service';
import {
  buildDailyReport,
  dailyReportFileName,
  DailySegment,
} from './dailyReport.service';
import { buildDailyReportPdf } from './dailyReportPdf.service';
import { dMonY } from './pdfTheme';

/**
 * THE DAILY REPORT, SENT TO ONE WHATSAPP NUMBER.
 *
 * Two halves that are deliberately kept apart:
 *
 *   THE RECIPIENT is operational. A Super Admin sets it in the app, it
 *   lives in `app_settings`, and changing it needs no redeploy.
 *
 *   THE CREDENTIALS are secrets. The phone number id and the access token
 *   stay in the server environment and are read only by `whatsapp.service`.
 *   Nothing here returns them, no route exposes them, and the app never
 *   holds one. The app can say WHO the report goes to; only the deployment
 *   can say WHAT account it is sent from.
 *
 * NOTHING IS SENT WITHOUT A VALID RECIPIENT. `readiness()` is the single
 * statement of what is and is not configured, the screen shows it, and the
 * scheduled send asks it first and declines rather than attempting a message
 * Meta would reject.
 *
 * THE REPORT ITSELF IS NOT TOUCHED. This builds the existing report through
 * `buildDailyReport` and renders it through `buildDailyReportPdf` — the same
 * two calls the screen's own PDF actions make — so the document that arrives
 * on WhatsApp is byte-for-byte the document the Super Admin can already
 * generate by hand.
 */

/** The one key this service owns in `app_settings`. */
const RECIPIENT_KEY = 'daily_report.whatsapp_recipient';

/* ===================================================================
 * THE NUMBER
 * =================================================================== */

/**
 * A recipient as Meta needs it, or the reason it cannot be used.
 *
 * E.164 WITHOUT THE '+', which is the form the Cloud API takes. The country
 * code is REQUIRED and is never assumed: `toWhatsAppNumber` in
 * `whatsapp.service` defaults a bare 10-digit Indian mobile to +91 because
 * it is converting numbers the app already holds, but this one is typed by
 * a person into a box, and silently deciding that a 10-digit number is
 * Indian would send a report to a stranger in another country the first time
 * someone pastes a local number.
 *
 * THE RULES, stated once and used by both the API and the screen's own
 * message, so a number the app accepts is a number the server accepts:
 *
 *   - digits, optionally led by '+', with spaces, dashes and brackets
 *     ignored (people paste "+91 98765 43210")
 *   - 8 to 15 digits in total, which is E.164's own limit
 *   - a leading '0' is a national trunk prefix, not a country code, so it
 *     is refused rather than quietly stripped
 *   - 10 digits with no country code is refused by name, because it is the
 *     commonest mistake and "invalid number" would not explain it
 */
export function parseWhatsAppRecipient(
  input: unknown
): { ok: true; e164: string } | { ok: false; message: string } {
  const raw = String(input ?? '').trim();
  if (!raw) {
    return { ok: false, message: 'Enter the WhatsApp number the Daily Report should go to.' };
  }

  // Everything a person might type around the digits. Anything else — a
  // letter, a stray symbol — is a typo worth naming rather than ignoring.
  if (!/^\+?[\d\s\-().]+$/.test(raw)) {
    return {
      ok: false,
      message: 'The WhatsApp number may contain only digits, and may start with +.',
    };
  }

  const digits = raw.replace(/\D/g, '');

  if (digits.startsWith('0')) {
    return {
      ok: false,
      message:
        'Start with the country code, not 0 — for example +91 98765 43210 rather than 098765 43210.',
    };
  }
  if (digits.length === 10) {
    return {
      ok: false,
      message:
        'Include the country code — for example +91 98765 43210 for an Indian number.',
    };
  }
  if (digits.length < 8 || digits.length > 15) {
    return {
      ok: false,
      message: 'A WhatsApp number with its country code is between 8 and 15 digits.',
    };
  }

  return { ok: true, e164: digits };
}

/**
 * The saved number, or null when none is set.
 *
 * Returns the stored string only if it still parses. A value that somehow
 * became invalid — hand-edited in the database, or saved by an older rule —
 * reads as "nothing saved" rather than being handed to Meta.
 */
export async function getRecipient(): Promise<string | null> {
  const result = await query<any>(
    'SELECT setting_value FROM app_settings WHERE setting_key = ?',
    [RECIPIENT_KEY]
  );
  const stored = result.rows[0]?.setting_value;
  if (!stored) return null;

  const parsed = parseWhatsAppRecipient(stored);
  if (!parsed.ok) {
    logger.warn(`[DailyReportWA] stored recipient ${stored} is not valid: ${parsed.message}`);
    return null;
  }
  return parsed.e164;
}

/**
 * Saves the number, after validating it.
 *
 * VALIDATED HERE AND NOT ONLY IN THE SCREEN. The screen validates so the
 * Super Admin is told immediately; this validates because the screen is not
 * the only thing that can reach the endpoint. The same function does both,
 * so the two can never disagree about what a valid number is.
 *
 * Stored in E.164, never as typed: what goes to Meta is what is in the
 * column, so the column holds the form Meta takes rather than one that has
 * to be re-interpreted on the way out.
 */
export async function setRecipient(input: unknown, actorId: string | null): Promise<string> {
  const parsed = parseWhatsAppRecipient(input);
  if (!parsed.ok) throw new AppError(parsed.message, 400);

  /*
   * THE AUDIT NOTE MUST NOT BLOCK THE WRITE.
   *
   * `updated_by` is a BIGINT. Anything that is not a plain numeric id — a
   * caller that passed a name, a label from a script — is recorded as NULL
   * rather than handed to MySQL, which would reject the whole statement
   * with "Incorrect integer value" and lose the setting over a note about
   * who set it. The migration says the column carries no foreign key for
   * the same reason; this is that intent in code.
   */
  const actor = /^\d+$/.test(String(actorId ?? '')) ? String(actorId) : null;

  await query(
    `INSERT INTO app_settings (setting_key, setting_value, updated_by)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value),
                             updated_by = VALUES(updated_by)`,
    [RECIPIENT_KEY, parsed.e164, actor]
  );

  logger.info(`[DailyReportWA] recipient set to ${parsed.e164} by ${actorId ?? 'unknown'}`);
  return parsed.e164;
}

/* ===================================================================
 * WHETHER IT CAN SEND AT ALL
 * =================================================================== */

export interface DailyReportWhatsAppStatus {
  /** The saved recipient in E.164, or null. */
  recipient: string | null;
  /** True when the server has Cloud API credentials. */
  whatsapp_configured: boolean;
  /** True when an approved template has been named. */
  template_configured: boolean;
  /** True when the scheduled send is switched on for this deployment. */
  schedule_enabled: boolean;
  /** HH:MM in business time. */
  send_at: string;
  /** Which reports go out, in order. One message per segment. */
  segments: DailySegment[];
  /** True only when a scheduled send would actually go out. */
  ready: boolean;
  /** One sentence a Super Admin can act on. Always set. */
  status: string;
}

/**
 * Which reports the schedule sends, from `DAILY_REPORT_WHATSAPP_SEGMENT`.
 *
 * ONE OR BOTH. "B2B", "B2C", or "B2B,B2C" for both — sent as two separate
 * messages, because they are two reports and one PDF cannot be both. The
 * order in the variable is the order they go out in.
 *
 * FORGIVING ABOUT FORM, STRICT ABOUT CONTENT. Spacing and case are the
 * operator's business ("b2b, b2c" is fine); an unrecognised word is not
 * silently treated as B2B, because that is how a deployment ends up quietly
 * sending the wrong report. Anything unrecognised is dropped and named in
 * the log, and if NOTHING survives, B2B is used so the schedule still does
 * something rather than going silent on a typo.
 *
 * Duplicates are collapsed: "B2B,B2B" is one report, not the same report
 * twice.
 */
export function configuredSegments(): DailySegment[] {
  const raw = String(config.DAILY_REPORT_WHATSAPP_SEGMENT ?? '');
  const out: DailySegment[] = [];
  const unknown: string[] = [];

  for (const piece of raw.split(',')) {
    const word = piece.trim().toUpperCase();
    if (!word) continue;
    if (word === 'B2B' || word === 'B2C') {
      if (!out.includes(word as DailySegment)) out.push(word as DailySegment);
    } else {
      unknown.push(piece.trim());
    }
  }

  if (unknown.length > 0) {
    logger.warn(
      `[DailyReportWA] DAILY_REPORT_WHATSAPP_SEGMENT has unrecognised value(s): `
        + `${unknown.join(', ')}. Use B2B, B2C, or B2B,B2C.`
    );
  }
  return out.length > 0 ? out : ['B2B'];
}

/**
 * What is set up and what is missing, in the order it has to be fixed.
 *
 * ONE SENTENCE, NAMING THE NEXT THING TO DO. "Not configured" sends an
 * operator hunting; "No WhatsApp number saved" tells them where to type.
 * The deployment-level problems are reported first because a Super Admin
 * cannot fix those from the app and should not be asked to re-enter a
 * perfectly good number while the server has no token.
 *
 * CREDENTIALS ARE REPORTED AS A BOOLEAN AND NEVER QUOTED. The screen learns
 * that the server is or is not configured; it never learns the token, the
 * phone number id, or any part of either.
 */
export async function readiness(): Promise<DailyReportWhatsAppStatus> {
  const recipient = await getRecipient();
  const whatsappConfigured = isWhatsAppConfigured();
  const templateConfigured = Boolean(config.WHATSAPP_DAILY_REPORT_TEMPLATE);
  const scheduleEnabled = Boolean(config.DAILY_REPORT_WHATSAPP_ENABLED);
  const segments = configuredSegments();
  // "B2B", or "B2B and B2C" — read aloud in the sentence below.
  const named = segments.length === 1 ? segments[0] : segments.join(' and ');

  let status: string;
  if (!whatsappConfigured) {
    status = 'WhatsApp is not configured on the server. Ask your administrator to set it up.';
  } else if (!templateConfigured) {
    status =
      'The Daily Report WhatsApp template has not been approved and configured on the server yet.';
  } else if (!recipient) {
    status = 'No WhatsApp number is saved, so the Daily Report is not being sent.';
  } else if (!scheduleEnabled) {
    status = `Saved. The scheduled send is switched off on the server, so the report is not sent automatically.`;
  } else {
    status = `The ${named} Daily Report${segments.length > 1 ? 's are' : ' is'} sent to `
      + `+${recipient} every day at ${config.DAILY_REPORT_WHATSAPP_SEND_AT}.`;
  }

  return {
    recipient,
    whatsapp_configured: whatsappConfigured,
    template_configured: templateConfigured,
    schedule_enabled: scheduleEnabled,
    send_at: config.DAILY_REPORT_WHATSAPP_SEND_AT,
    segments,
    ready: Boolean(recipient) && whatsappConfigured && templateConfigured,
    status,
  };
}

/* ===================================================================
 * THE SEND
 * =================================================================== */

export interface DailyReportSendOutcome {
  sent: boolean;
  /** Why not, when `sent` is false. Safe to show a Super Admin. */
  reason: string | null;
  recipient: string | null;
  message_id: string | null;
}

/**
 * Builds the report for one day and sends it, once.
 *
 * REFUSES RATHER THAN HALF-SENDS. Readiness is checked before anything is
 * built, so a deployment with no recipient does no work and leaves no
 * uploaded media behind on Meta's servers.
 *
 * NEVER THROWS at the caller. The scheduled run must not die because Meta
 * returned a 400, and the manual "send now" wants the reason on screen
 * rather than a 500. Both get the same outcome object.
 */
export async function sendDailyReportNow(params: {
  from: string;
  to: string;
  segment: DailySegment;
}): Promise<DailyReportSendOutcome> {
  const state = await readiness();
  if (!state.ready) {
    return { sent: false, reason: state.status, recipient: state.recipient, message_id: null };
  }
  const recipient = state.recipient as string;

  try {
    // The SAME two calls the screen's own PDF actions make, so the file that
    // arrives is the file a Super Admin can generate by hand.
    const report = await buildDailyReport(params.segment, params.from, params.to);
    const pdf = await buildDailyReportPdf(report);
    const filename = dailyReportFileName(report, 'pdf');

    const mediaId = await uploadMediaBuffer(pdf, 'application/pdf', filename);

    /*
     * THE BODY PARAMETER IS THE TEMPLATE'S CONTRACT.
     *
     * ONE parameter, because the approved template is
     *
     *     Daily report for {{1}} is attached.
     *
     * and Meta refuses the whole message on a parameter-count mismatch
     * (#132000) — sending four to a one-variable template delivers nothing
     * at all rather than delivering something imperfect.
     *
     * SO THE ONE SLOT CARRIES WHAT A READER NEEDS TO TELL TWO REPORTS
     * APART: the period and the segment, as "07-Oct-2026 (B2B)". The chat
     * list shows only this line, and "Daily report is attached" on three
     * messages in a week is three identical messages. The order count and
     * the total are not lost — they are on the first page of the PDF, and
     * this sheet is read by opening it.
     *
     * Meta rejects an EMPTY text parameter, so the period falls back to the
     * requested dates if the report somehow carries no label.
     */
    const period = report.date
      ? (params.from === params.to
          ? dMonY(params.from)
          : `${dMonY(params.from)} to ${dMonY(params.to)}`)
      : `${params.from} to ${params.to}`;

    const result = await sendDocumentTemplate({
      to: recipient,
      templateName: config.WHATSAPP_DAILY_REPORT_TEMPLATE,
      mediaId,
      filename,
      bodyParams: [`${period} (${report.segment})`],
      label: `daily report ${report.segment} ${report.date}`,
    });

    if (!result.ok) {
      return { sent: false, reason: result.error, recipient, message_id: null };
    }
    return { sent: true, reason: null, recipient, message_id: result.messageId };
  } catch (error: any) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`[DailyReportWA] send failed: ${message}`);
    return { sent: false, reason: message.slice(0, 500), recipient, message_id: null };
  }
}

/* ===================================================================
 * THE SCHEDULE
 * =================================================================== */

let timer: NodeJS.Timeout | null = null;
/** The business-time date whose report has already gone out. */
let lastSentFor: string | null = null;

/** Checked every minute; the minute match is what makes the time meaningful. */
const TICK_MS = 60 * 1000;

/**
 * "Yesterday" and "now", both in BUSINESS time.
 *
 * Read off the DATABASE clock through the same `CONVERT_TZ` every report in
 * this application uses. Computing them in Node with `new Date()` would
 * introduce a second clock that can disagree with the one the rows are
 * stamped with — the server runs in UTC and the business does not — and the
 * report would then cover the wrong day for the hours around midnight.
 */
async function businessNow(): Promise<{ hhmm: string; yesterday: string }> {
  const result = await query<any>(
    `SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', ?), '%H:%i') AS hhmm,
            DATE_FORMAT(DATE_SUB(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', ?), INTERVAL 1 DAY), '%Y-%m-%d')
              AS yesterday`,
    [config.BUSINESS_TZ_OFFSET, config.BUSINESS_TZ_OFFSET]
  );
  return {
    hhmm: String(result.rows[0]?.hhmm ?? ''),
    yesterday: String(result.rows[0]?.yesterday ?? ''),
  };
}

/**
 * One tick. Sends only on the configured minute, and only once per day.
 *
 * `lastSentFor` HOLDS THE DATE, NOT A FLAG. A flag would have to be cleared
 * by something, and whatever cleared it would be a second thing that could
 * go wrong; a date compares equal exactly once per day and needs no reset.
 * It is in memory, so a restart during the send minute could repeat the
 * message — accepted deliberately rather than adding a table for it, since
 * the cost is one duplicate report and the alternative is a schema change
 * for a timer.
 *
 * IT REPORTS ON YESTERDAY. The send runs in the morning, and a report for
 * "today" at 07:00 would cover seven hours of a day that has not happened.
 */
async function tick(): Promise<void> {
  if (!config.DAILY_REPORT_WHATSAPP_ENABLED) return;

  const { hhmm, yesterday } = await businessNow();
  if (hhmm !== config.DAILY_REPORT_WHATSAPP_SEND_AT) return;
  if (lastSentFor === yesterday) return;

  const state = await readiness();
  if (!state.ready) {
    // Said once a day rather than once a minute: the time check above has
    // already limited this to the send minute.
    lastSentFor = yesterday;
    logger.warn(`[DailyReportWA] scheduled send skipped — ${state.status}`);
    return;
  }

  lastSentFor = yesterday;

  /*
   * ONE MESSAGE PER SEGMENT, IN ORDER.
   *
   * B2B and B2C are two different reports and a single PDF cannot be both,
   * so "B2B,B2C" is two sends rather than one combined document.
   *
   * SEQUENTIAL, AND ONE FAILURE DOES NOT STOP THE OTHERS. Each send is
   * independent — a B2C day with no orders, or a Meta hiccup on the first
   * message, must not cost the second report. Each outcome is logged on its
   * own line so the morning's log says exactly which went and which did not.
   */
  for (const segment of state.segments) {
    const outcome = await sendDailyReportNow({ from: yesterday, to: yesterday, segment });
    if (outcome.sent) {
      logger.info(`[DailyReportWA] ${segment} report for ${yesterday} sent to +${outcome.recipient}`);
    } else {
      logger.error(`[DailyReportWA] ${segment} report for ${yesterday} not sent: ${outcome.reason}`);
    }
  }
}

/**
 * Starts the schedule.
 *
 * The same shape as `startAutoApprovalSweeper`: a guard against two timers,
 * a `running` latch so a slow send cannot have a second start on top of it,
 * and `unref` so the timer never holds the process open at shutdown.
 */
export function startDailyReportWhatsAppSchedule(): void {
  if (timer) return;
  let running = false;

  timer = setInterval(() => {
    if (running) return;
    running = true;
    void tick()
      .catch((error) => {
        logger.error(
          '[DailyReportWA] tick failed: '
            + (error instanceof Error ? error.message : String(error))
        );
      })
      .finally(() => {
        running = false;
      });
  }, TICK_MS);

  timer.unref?.();

  if (config.DAILY_REPORT_WHATSAPP_ENABLED) {
    logger.info(
      `[DailyReportWA] ${config.DAILY_REPORT_WHATSAPP_SEGMENT} daily report scheduled for `
        + `${config.DAILY_REPORT_WHATSAPP_SEND_AT} business time`
    );
  } else {
    logger.info('[DailyReportWA] scheduled send is switched off (DAILY_REPORT_WHATSAPP_ENABLED)');
  }
}

/** Stops the schedule. For tests and for a clean shutdown. */
export function stopDailyReportWhatsAppSchedule(): void {
  if (!timer) return;
  clearInterval(timer);
  timer = null;
}
