import dotenv from 'dotenv';
import path from 'path';

/*
 * Loaded from the backend package root, not the working directory.
 *
 * `process.cwd()` alone is fragile: started from a parent folder, or by a
 * process manager whose cwd is elsewhere, the .env silently fails to load and
 * every optional variable falls back to its default — which is exactly how an
 * integration ends up reporting itself as "not configured" while the file sits
 * there correctly filled in. __dirname is stable (src/config -> backend), and
 * the cwd is kept as a fallback for anyone who relies on it.
 */
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });

interface AppConfig {
  DATABASE_HOST: string;
  DATABASE_PORT: number;
  DATABASE_USER: string;
  DATABASE_PASSWORD: string;
  DATABASE_NAME: string;
  DATABASE_SSL: boolean;
  /*
   * The session time zone every pooled connection is put into.
   *
   * MySQL stamps CURRENT_TIMESTAMP in the SERVER's zone, and this application
   * reads those columns back as business (IST) wall-clock time. Aiven runs at
   * +05:30; a stock MySQL container runs at UTC. Pinning the session here
   * means the application behaves identically on either, and a move between
   * providers cannot silently shift every date-keyed query by 5.5 hours.
   */
  DATABASE_TIMEZONE: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  JWT_REFRESH_SECRET: string;
  JWT_REFRESH_EXPIRES_IN: string;
  PORT: number;
  NODE_ENV: string;
  /**
   * The browser origin(s) allowed to call this API, comma-separated.
   *
   * A LIST, NOT ONE VALUE. There is more than one legitimate browser client:
   * a developer on localhost, and the hosted legal pages that Google Play
   * requires at a public HTTPS URL — `web/delete-account` calls
   * `/api/account-deletion/*` straight from the page. With a single origin
   * here, whichever one is not configured fails its CORS preflight, and a
   * blocked preflight surfaces in the page as nothing at all: no error, no
   * response, a button that appears to do nothing.
   *
   * Whitespace around entries is ignored, so the value can be written
   * readably in the Railway dashboard.
   */
  CLIENT_URL: string;
  OTP_PROVIDER: string;
  OTP_API_KEY: string;
  OTP_SENDER_ID: string;
  BUSINESS_TZ_OFFSET: string;
  /**
   * How many reverse proxies sit in front of this server.
   *
   * '' or '0' means none, and Express reads the socket address as the client
   * IP. Behind nginx, a load balancer or a PaaS router it MUST be the number
   * of hops, or every request appears to come from the proxy and the rate
   * limiter buckets the entire userbase together.
   */
  TRUST_PROXY: string;

  // --- GSTIN verification (server-side only) ---
  // The app never sees any of these; it calls our own endpoint instead.
  // The provider is swappable: see gstVerification.service.ts.
  GST_PROVIDER: string;
  GST_API_KEY: string;
  /** Only the `generic` provider uses a second credential. */
  GST_API_SECRET: string;
  /** The provider endpoint. Overrides the adapter's documented default. */
  GST_API_URL: string;
  /** When true, a business cannot be created without a verified GSTIN. */
  GST_VERIFICATION_REQUIRED: boolean;

  // --- Tax invoice ---
  // The project had no GST rate or supplier details anywhere, so both are
  // configuration rather than constants baked into the invoice code.
  GST_RATE_PERCENT: number;
  COMPANY_LEGAL_NAME: string;
  COMPANY_GSTIN: string;
  COMPANY_STATE: string;
  COMPANY_ADDRESS: string;
  COMPANY_EMAIL: string;
  COMPANY_PHONE: string;
  // Shown in the invoice's "Pay To" block, exactly as the reference does.
  COMPANY_BANK_NAME: string;
  COMPANY_BANK_ACCOUNT: string;
  COMPANY_BANK_IFSC: string;
  COMPANY_BANK_HOLDER: string;
  /**
   * The VPA the invoice's UPI QR pays, as `name@handle`.
   *
   * Part of the SAME supplier payment details as the `COMPANY_BANK_*` values
   * above, so the QR and the printed "Pay To" block name one account rather
   * than two. Empty means UPI is not configured: the invoice then prints
   * "UPI payment unavailable" instead of a QR, which is why there is no
   * default — a placeholder VPA baked in here would render a scannable code
   * that paid the wrong person.
   */
  COMPANY_UPI_ID: string;
  /** Payee name the UPI app shows. Falls back to the bank account holder. */
  COMPANY_UPI_NAME: string;
  COMPANY_INVOICE_TERMS: string;

  // --- Outbound email (SMTP) ---
  // The project had no mail configuration at all before the credential
  // emails needed one. Server-side only: none of these may reach the app.
  SMTP_HOST: string;
  SMTP_PORT: number;
  SMTP_USER: string;
  SMTP_PASSWORD: string;
  /** Overrides the From header; falls back to the company name and address. */
  SMTP_FROM: string;
  /**
   * HTTPS mail relay (a Google Apps Script web app). When set it is used
   * instead of SMTP, because hosts like Railway block outbound SMTP ports.
   */
  EMAIL_RELAY_URL: string;
  EMAIL_RELAY_SECRET: string;

  // --- Resend (transactional email over HTTPS) ---
  //
  // PREFERRED OVER SMTP, and the reason is the host rather than the protocol.
  // Railway blocks outbound SMTP, so a send to port 465 or 587 does not fail
  // -- it hangs on the TCP connect until something upstream gives up. Resend
  // is an ordinary HTTPS call to port 443, which is never blocked.
  //
  // Unset, the service falls back to SMTP exactly as before.
  RESEND_API_KEY: string;
  /**
   * The From header Resend sends as, e.g. `Swachham <noreply@swachham.co.in>`.
   *
   * MUST BE ON A DOMAIN VERIFIED IN THE RESEND DASHBOARD. Resend rejects
   * anything else outright, which is the one setup step that cannot be done
   * from here. Falls back to SMTP_FROM, then to the company address.
   */
  RESEND_FROM: string;

  // --- Firebase Cloud Messaging (push notifications) ---
  //
  // Server-side only, and a genuine credential: the private key below signs
  // for the whole Firebase project. None of these may ever reach the app —
  // the app needs only its own google-services.json, which is not secret.
  //
  // Empty means "push is not configured", which the push service reports
  // rather than throwing: a notification that cannot be pushed is still
  // written to `notifications` / `business_messages` as it always was.
  FIREBASE_PROJECT_ID: string;
  FIREBASE_CLIENT_EMAIL: string;
  /**
   * The service account's private key.
   *
   * A .env cannot hold real newlines, so the key is stored with literal `\n`
   * sequences and they are turned back into newlines when the credential is
   * built. Getting this wrong is the usual cause of "Failed to parse private
   * key" on first run.
   */
  FIREBASE_PRIVATE_KEY: string;

  // --- Meta WhatsApp Cloud API ---
  // Server-side only. None of these may ever reach the mobile app.
  WHATSAPP_PHONE_NUMBER_ID: string;
  WHATSAPP_ACCESS_TOKEN: string;
  WHATSAPP_API_VERSION: string;
  WHATSAPP_DEFECT_TEMPLATE: string;
  /**
   * An APPROVED template for the defective-piece ADJUSTMENT message.
   *
   * Empty by default and deliberately so: the account's defect template
   * cannot carry quantities or an amount, and naming a template that has not
   * been approved would fail at Meta for every send. Set it once such a
   * template exists — see .env.example for the parameter order it must use.
   */
  WHATSAPP_ADJUSTMENT_TEMPLATE: string;
  /**
   * An APPROVED IMAGE-HEADER template for the FULL defective-piece report —
   * item, service, quantities, date and reason behind the photo.
   *
   * Empty by default and deliberately so, exactly like the adjustment
   * template above: the account's defect template has room for a name and an
   * order number only. While this is empty the report is delivered as a
   * captioned photo, which carries the same detail inside the 24-hour
   * customer-service window, and falls back to the approved defect template
   * when Meta refuses that. See .env.example for the parameter order.
   */
  WHATSAPP_DEFECT_DETAIL_TEMPLATE: string;
  /**
   * The APPROVED template for the FULL defective-piece report — the photo as
   * an IMAGE header and every field the Sorter entered in the body.
   *
   * Unlike the two above this DOES carry a default, for the same reason
   * `WHATSAPP_DEFECT_TEMPLATE` does: `defective_piece_report` is approved on
   * the account. Its ten body parameters are listed in .env.example and are
   * built by `reportTemplateParams` in defect.service.ts — the order is the
   * contract, and the template must be built to match it.
   */
  WHATSAPP_DEFECT_REPORT_TEMPLATE: string;
  /**
   * An APPROVED template for the ACCOUNT-READY notice — the message sent to a
   * business when a Super Admin creates its account or changes its password.
   *
   * Empty by default, like the two above: naming a template that Meta has not
   * approved fails for every send. It must take NO body parameters; the copy
   * is fixed and substitutes nothing. While this is empty the same wording is
   * attempted as a free-form message, which Meta delivers only inside the
   * 24-hour customer-service window.
   */
  WHATSAPP_ACCOUNT_READY_TEMPLATE: string;
  /**
   * The APPROVED Meta template that carries the LOGIN OTP, in the
   * AUTHENTICATION category. One body parameter: {{1}} is the code.
   *
   * Empty by default, like the templates above, and for the same reason: a
   * name guessed here would fail for every send. While it is empty the OTP
   * falls back to the existing sms service exactly as it did before — the
   * login flow itself is unaffected either way.
   */
  WHATSAPP_OTP_TEMPLATE: string;
  /**
   * Whether that template carries a "Copy code" / autofill button.
   *
   * TRUE by default because Meta requires authentication templates to have
   * one, and the code must be repeated as the button's own parameter. It is
   * configurable rather than assumed because sending the button component to
   * a template without one — or omitting it for a template that has one —
   * fails the whole message on a parameter-count error.
   */
  WHATSAPP_OTP_TEMPLATE_HAS_BUTTON: boolean;
  WHATSAPP_TEMPLATE_LANG: string;
  WHATSAPP_DEFAULT_COUNTRY_CODE: string;
  /** Fallback for the Sorter copy when the sorter account has no mobile. */
  WHATSAPP_SORTER_NUMBER: string;
  /**
   * Fallbacks for the Manager and Super Admin copies of a defect report,
   * used ONLY when no such account has a mobile number on file. The account's
   * own number is always preferred, so neither of these is a hardcoded
   * recipient — they are a last resort for a deployment that has not filled
   * one in yet.
   */
  WHATSAPP_MANAGER_NUMBER: string;
  WHATSAPP_SUPER_ADMIN_NUMBER: string;

  /**
   * The approved template the scheduled Daily Report PDF is sent with.
   *
   * NAMED, NEVER DEFAULTED TO A GUESS — the same rule the defect templates
   * follow. Its header format must be DOCUMENT (the report is a PDF, not a
   * photograph), and its body takes EXACTLY ONE parameter:
   *
   *   {{1}} the period and the segment — "07-Oct-2026 (B2B)"
   *
   * ONE, because that is what the approved `daily_report_by_admin` has:
   *
   *     Daily report for {{1}} is attached.
   *
   * THE COUNT IS NOT NEGOTIABLE. Meta refuses the whole message when the
   * parameters sent do not match the template's own count (#132000), so a
   * template with a different number of variables needs the body built in
   * `dailyReportWhatsApp.service` changed to match it — not merely this
   * name repointed.
   *
   * Empty means no template has been approved yet, and the scheduled send
   * reports itself as not ready rather than attempting a message Meta would
   * reject.
   */
  WHATSAPP_DAILY_REPORT_TEMPLATE: string;
  /**
   * When the scheduled Daily Report goes out, as HH:MM in business time.
   *
   * It reports on the day that has just finished, so it runs after midnight
   * rather than at the end of the working day.
   */
  DAILY_REPORT_WHATSAPP_SEND_AT: string;
  /**
   * Which reports go out on the schedule: `B2B`, `B2C`, or `B2B,B2C`.
   *
   * A COMMA-SEPARATED LIST, sent as ONE MESSAGE EACH. B2B and B2C are two
   * different reports and one PDF cannot be both, so asking for both
   * produces two messages rather than a combined document.
   *
   * Parsed by `configuredSegments()` in `dailyReportWhatsApp.service`,
   * which is forgiving about spacing and case and strict about the words:
   * an unrecognised value is dropped and logged rather than quietly
   * becoming B2B. The manual PDF actions on the screen are unchanged and
   * still produce either report on demand.
   */
  DAILY_REPORT_WHATSAPP_SEGMENT: string;
  /**
   * Whether the scheduled send runs at all.
   *
   * OFF BY DEFAULT. A deployment that has not approved the template and
   * saved a recipient should do nothing on a timer; switching this on is the
   * deliberate act that starts it.
   */
  DAILY_REPORT_WHATSAPP_ENABLED: boolean;

  // --- Google Play reviewer access ---
  //
  // A SCOPED, DELIBERATE EXEMPTION, AND THE ONLY ONE. Every role in this app
  // signs in with an OTP sent to an Indian mobile; a Play reviewer cannot
  // receive that message, and "we could not access the app" is a rejection.
  // See PLAY_RELEASE.md section 3.
  //
  // WHAT IT DOES: for ONE nominated number, the code that would have been
  // random is the fixed one below instead. Nothing else changes — the code is
  // still bcrypt-hashed into `otp_verifications`, still expires, still counts
  // failed attempts, still obeys the resend cooldown. There is no branch in
  // the verification path at all, so there is no path that skips the hash
  // comparison.
  //
  // OFF UNLESS BOTH ARE SET. Empty is the default and the shipped state; with
  // either one blank the exemption does not exist. Set them in the Railway
  // dashboard only; never commit a value.
  //
  // KEEP THEM SET FOR AS LONG AS THE APP IS PUBLISHED. Google re-reviews every
  // update and reuses the credentials filed under App access, so switching
  // these off between releases breaks the next review. Rotate the values if
  // they are ever exposed rather than disabling them.
  //
  // MOBILE IS A COMMA-SEPARATED LIST. Sign-in resolves a number registered
  // against a business to the business flow and any other number to a
  // customer, so ONE number can only ever demonstrate ONE side of the app.
  // Reviewing both takes two: one that is a business contact, one that is not.
  PLAY_REVIEWER_MOBILE: string;
  PLAY_REVIEWER_OTP: string;
  /**
   * Lets a reviewer past the Ratnagiri service-area screen.
   *
   * WHY IT IS NEEDED. The location check runs when the app opens, BEFORE any
   * sign-in, so it stops a Google reviewer before they can reach the accounts
   * above. Without this the reviewer credentials are unreachable and the
   * submission is rejected for "we could not access the app".
   *
   * WHAT IT DOES NOT DO. It does not turn the service area off, for the
   * reviewer or for anyone. It admits the holder of this one secret and
   * nobody else, and it only permits BROWSING: placing an order still runs
   * `requireServiceArea`, which computes from coordinates the client cannot
   * forge. So the worst a leak can do is let a stranger look at the
   * catalogue.
   *
   * KEEP IT SET while the app is published, for the same reason as the OTP
   * above: Google re-reviews updates. Rotate it if exposed; do not disable it.
   *
   * Blank by default, which is the shipped state and means the mechanism does
   * not exist.
   */
  PLAY_REVIEWER_ACCESS_CODE: string;

  // --- The processing facility ---
  //
  // Where finished laundry is collected from for delivery. A DELIVERY job is
  // matched to the rider nearest HERE, not nearest the customer: the rider
  // has to load before they can deliver, so the facility is the first stop
  // and the only one that says anything about who is well placed to take it.
  FACILITY_NAME: string;
  FACILITY_ADDRESS: string;
  FACILITY_LATITUDE: number;
  FACILITY_LONGITUDE: number;
  FACILITY_CONTACT: string;
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value || value.trim() === '') {
    throw new Error(`[Config] Missing required environment variable: ${key}`);
  }
  return value.trim();
}

function optionalEnv(key: string, defaultValue: string): string {
  const value = process.env[key];
  return value && value.trim() !== '' ? value.trim() : defaultValue;
}

/**
 * Strict boolean parse for security-relevant switches.
 *
 * The previous form was `optionalEnv('DATABASE_SSL', 'false') === 'true'`, which
 * quietly turned ANY unrecognised value into `false`. A .env carrying the
 * perfectly reasonable-looking `DATABASE_SSL=REQUIRED` therefore disabled TLS
 * and the pool connected to a remote managed database in plaintext, with no
 * warning anywhere. A typo must never be the thing that downgrades transport
 * security, so an unrecognised value is a startup error instead.
 */
const TRUE_VALUES = new Set(['true', '1', 'yes', 'on', 'required', 'require']);
const FALSE_VALUES = new Set(['false', '0', 'no', 'off', 'disabled', 'disable']);

function booleanEnv(key: string, defaultValue: boolean): boolean {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return defaultValue;

  const normalized = raw.trim().toLowerCase();
  if (TRUE_VALUES.has(normalized)) return true;
  if (FALSE_VALUES.has(normalized)) return false;

  throw new Error(
    `[Config] Invalid boolean for ${key}: "${raw.trim()}". ` +
      `Use one of ${[...TRUE_VALUES].join(', ')} or ${[...FALSE_VALUES].join(', ')}.`
  );
}

const config: AppConfig = {
  DATABASE_HOST: requireEnv('DATABASE_HOST'),
  DATABASE_PORT: parseInt(optionalEnv('DATABASE_PORT', '3306'), 10),
  DATABASE_USER: requireEnv('DATABASE_USER'),
  DATABASE_PASSWORD: requireEnv('DATABASE_PASSWORD'),
  DATABASE_NAME: requireEnv('DATABASE_NAME'),
  DATABASE_SSL: booleanEnv('DATABASE_SSL', false),
  DATABASE_TIMEZONE: optionalEnv('DATABASE_TIMEZONE', '+05:30'),
  JWT_SECRET: requireEnv('JWT_SECRET'),
  JWT_EXPIRES_IN: optionalEnv('JWT_EXPIRES_IN', '7d'),
  JWT_REFRESH_SECRET: optionalEnv('JWT_REFRESH_SECRET', requireEnv('JWT_SECRET') + '_refresh'),
  JWT_REFRESH_EXPIRES_IN: optionalEnv('JWT_REFRESH_EXPIRES_IN', '30d'),
  PORT: parseInt(optionalEnv('PORT', '5000'), 10),
  NODE_ENV: optionalEnv('NODE_ENV', 'development'),
  CLIENT_URL: optionalEnv('CLIENT_URL', 'http://localhost:3000'),
  OTP_PROVIDER: optionalEnv('OTP_PROVIDER', 'development'),
  OTP_API_KEY: optionalEnv('OTP_API_KEY', ''),
  OTP_SENDER_ID: optionalEnv('OTP_SENDER_ID', ''),
  // Business calendar day used for daily order-number sequences. The DB
  // server runs in UTC, so this offset decides when the day rolls over.
  BUSINESS_TZ_OFFSET: optionalEnv('BUSINESS_TZ_OFFSET', '+05:30'),
  /*
   * OFF BY DEFAULT, and deliberately.
   *
   * Trusting `X-Forwarded-For` when nothing is actually in front of the
   * server lets any caller spoof its own IP -- and therefore its own rate
   * limit bucket. It is opt-in per deployment, set to the number of proxies.
   */
  TRUST_PROXY: optionalEnv('TRUST_PROXY', ''),

  GST_PROVIDER: optionalEnv('GST_PROVIDER', 'gstinapi'),
  GST_API_KEY: optionalEnv('GST_API_KEY', ''),
  GST_API_SECRET: optionalEnv('GST_API_SECRET', ''),
  // GST_API_BASE_URL is accepted as an older alias so an existing .env keeps
  // working; GST_API_URL is the documented name.
  GST_API_URL: optionalEnv('GST_API_URL', optionalEnv('GST_API_BASE_URL', '')),
  GST_VERIFICATION_REQUIRED: optionalEnv('GST_VERIFICATION_REQUIRED', 'true') === 'true',

  // 18% is the rate laundry and dry-cleaning services carry in India. It is
  // set here rather than hardcoded so it can be corrected without a deploy.
  GST_RATE_PERCENT: Number(optionalEnv('GST_RATE_PERCENT', '18')),
  // Defaults are the details printed on Swachham's own tax invoice, so a
  // deployment that sets nothing still produces a correct document.
  COMPANY_LEGAL_NAME: optionalEnv('COMPANY_LEGAL_NAME', 'SWACHHAM'),
  COMPANY_GSTIN: optionalEnv('COMPANY_GSTIN', '27ANNPP8398N2ZN'),
  COMPANY_STATE: optionalEnv('COMPANY_STATE', '27-Maharashtra'),
  COMPANY_ADDRESS: optionalEnv(
    'COMPANY_ADDRESS',
    'A-17, Walane MIDC, Post : Jalgaon, Tal: Dapoli, Dist: Ratnagiri, PIN: 415712, Maharashtra'
  ),
  COMPANY_EMAIL: optionalEnv('COMPANY_EMAIL', 'info@swachham.co.in'),

  // SMTP has no sensible default: an unconfigured deployment must not
  // silently appear to send mail. Empty means "not configured", which the
  // email service reports rather than throwing.
  SMTP_HOST: optionalEnv('SMTP_HOST', ''),
  SMTP_PORT: Number(optionalEnv('SMTP_PORT', '587')),
  SMTP_USER: optionalEnv('SMTP_USER', ''),
  SMTP_PASSWORD: optionalEnv('SMTP_PASSWORD', ''),
  SMTP_FROM: optionalEnv('SMTP_FROM', ''),
  RESEND_API_KEY: optionalEnv('RESEND_API_KEY', ''),
  RESEND_FROM: optionalEnv('RESEND_FROM', ''),
  EMAIL_RELAY_URL: optionalEnv('EMAIL_RELAY_URL', ''),
  EMAIL_RELAY_SECRET: optionalEnv('EMAIL_RELAY_SECRET', ''),
  COMPANY_PHONE: optionalEnv('COMPANY_PHONE', '9684029990'),
  COMPANY_BANK_NAME: optionalEnv(
    'COMPANY_BANK_NAME',
    'IDBI BANK, 118 BY 1, RATHOD SADAN, FAMILY MAL, DAPOLI'
  ),
  COMPANY_BANK_ACCOUNT: optionalEnv('COMPANY_BANK_ACCOUNT', '1330651100001861'),
  COMPANY_BANK_IFSC: optionalEnv('COMPANY_BANK_IFSC', 'IBKL0001330'),
  COMPANY_BANK_HOLDER: optionalEnv('COMPANY_BANK_HOLDER', 'SWACHHAM'),
  // NO DEFAULT, on purpose. Every other company value can fall back to the
  // real one printed on the reference invoice; a UPI id cannot, because a
  // guessed VPA is a QR that collects money into someone else's account.
  // Unset simply means the invoice shows "UPI payment unavailable".
  COMPANY_UPI_ID: optionalEnv('COMPANY_UPI_ID', ''),
  COMPANY_UPI_NAME: optionalEnv('COMPANY_UPI_NAME', ''),
  COMPANY_INVOICE_TERMS: optionalEnv(
    'COMPANY_INVOICE_TERMS',
    'Thank you for doing business with us.'
  ),

  // Optional, like every other provider: an unconfigured deployment logs that
  // push is off rather than failing to boot.
  FIREBASE_PROJECT_ID: optionalEnv('FIREBASE_PROJECT_ID', ''),
  FIREBASE_CLIENT_EMAIL: optionalEnv('FIREBASE_CLIENT_EMAIL', ''),
  FIREBASE_PRIVATE_KEY: optionalEnv('FIREBASE_PRIVATE_KEY', ''),

  // Optional so the app still boots without WhatsApp configured; the defect
  // service reports a clear "not configured" failure instead of crashing.
  WHATSAPP_PHONE_NUMBER_ID: optionalEnv('WHATSAPP_PHONE_NUMBER_ID', ''),
  WHATSAPP_ACCESS_TOKEN: optionalEnv('WHATSAPP_ACCESS_TOKEN', ''),
  WHATSAPP_API_VERSION: optionalEnv('WHATSAPP_API_VERSION', 'v21.0'),
  // Template name, not a template id — the name plus language is what the
  // Cloud API resolves, and it stays configurable.
  WHATSAPP_DEFECT_TEMPLATE: optionalEnv('WHATSAPP_DEFECT_TEMPLATE', 'defective_piece_notification'),
  WHATSAPP_ADJUSTMENT_TEMPLATE: optionalEnv('WHATSAPP_ADJUSTMENT_TEMPLATE', ''),
  WHATSAPP_DEFECT_DETAIL_TEMPLATE: optionalEnv('WHATSAPP_DEFECT_DETAIL_TEMPLATE', ''),
  // Approved on the account, so it is the default rather than empty. Set it
  // to '' to fall back to the captioned-photo path.
  WHATSAPP_DEFECT_REPORT_TEMPLATE: optionalEnv(
    'WHATSAPP_DEFECT_REPORT_TEMPLATE',
    'defective_piece_report'
  ),
  // Empty until the account-ready template is approved at Meta; the notice
  // then falls back to a free-form message. See .env.example.
  WHATSAPP_ACCOUNT_READY_TEMPLATE: optionalEnv('WHATSAPP_ACCOUNT_READY_TEMPLATE', ''),
  WHATSAPP_OTP_TEMPLATE: optionalEnv('WHATSAPP_OTP_TEMPLATE', ''),
  WHATSAPP_OTP_TEMPLATE_HAS_BUTTON: booleanEnv('WHATSAPP_OTP_TEMPLATE_HAS_BUTTON', true),
  WHATSAPP_TEMPLATE_LANG: optionalEnv('WHATSAPP_TEMPLATE_LANG', 'en'),
  // Indian numbers are stored as 10 digits; Meta needs them in E.164.
  WHATSAPP_DEFAULT_COUNTRY_CODE: optionalEnv('WHATSAPP_DEFAULT_COUNTRY_CODE', '91'),
  // Optional: used only when the reporting sorter has no number on file.
  WHATSAPP_SORTER_NUMBER: optionalEnv('WHATSAPP_SORTER_NUMBER', ''),
  // Optional: used only when no Manager / Super Admin account has one.
  WHATSAPP_MANAGER_NUMBER: optionalEnv('WHATSAPP_MANAGER_NUMBER', ''),
  WHATSAPP_SUPER_ADMIN_NUMBER: optionalEnv('WHATSAPP_SUPER_ADMIN_NUMBER', ''),

  // The scheduled Daily Report. Empty template and disabled by default: see
  // the interface above. The RECIPIENT is deliberately not here — a Super
  // Admin sets it in the app and it lives in `app_settings`.
  WHATSAPP_DAILY_REPORT_TEMPLATE: optionalEnv('WHATSAPP_DAILY_REPORT_TEMPLATE', ''),
  DAILY_REPORT_WHATSAPP_SEND_AT: optionalEnv('DAILY_REPORT_WHATSAPP_SEND_AT', '07:00'),
  DAILY_REPORT_WHATSAPP_SEGMENT: optionalEnv('DAILY_REPORT_WHATSAPP_SEGMENT', 'B2B'),
  DAILY_REPORT_WHATSAPP_ENABLED: booleanEnv('DAILY_REPORT_WHATSAPP_ENABLED', false),

  // Both empty by default: the exemption ships OFF and is switched on only by
  // setting these in the deployment environment. See the interface above.
  PLAY_REVIEWER_MOBILE: optionalEnv('PLAY_REVIEWER_MOBILE', ''),
  PLAY_REVIEWER_OTP: optionalEnv('PLAY_REVIEWER_OTP', ''),
  PLAY_REVIEWER_ACCESS_CODE: optionalEnv('PLAY_REVIEWER_ACCESS_CODE', ''),

  // The Swachham processing facility in Dapoli. Defaults are the real
  // coordinates, so a deployment that configures nothing still dispatches
  // deliveries correctly rather than silently matching on the wrong point.
  FACILITY_NAME: optionalEnv('FACILITY_NAME', 'Swachham Facility'),
  FACILITY_ADDRESS: optionalEnv(
    'FACILITY_ADDRESS',
    'Nityanandnilayam, Dapoli Dabhol Road, Jalgaon, Dapoli 415712'
  ),
  FACILITY_LATITUDE: Number(optionalEnv('FACILITY_LATITUDE', '17.724111270855886')),
  FACILITY_LONGITUDE: Number(optionalEnv('FACILITY_LONGITUDE', '73.19959128432343')),
  FACILITY_CONTACT: optionalEnv('FACILITY_CONTACT', optionalEnv('COMPANY_PHONE', '9684029990')),
};

export { config };
export type { AppConfig };
