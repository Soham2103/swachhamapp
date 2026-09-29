import nodemailer, { Transporter } from 'nodemailer';
import { config } from '../config/env';
import { logger } from '../utils/logger';

/**
 * Outbound email.
 *
 * The project had NO email infrastructure before this — no nodemailer, no
 * SMTP settings, no mail service of any kind (SMS and WhatsApp existed, mail
 * did not). This is that infrastructure, added once and used by everything
 * that needs to send mail rather than each caller building its own transport.
 *
 * CONFIGURATION. Read from the environment, alongside the other provider
 * settings. When SMTP is not configured the service does not throw at import
 * time and does not pretend to succeed: `send` returns a failure the caller
 * can record, which is what lets an account still be created when the mail
 * server is unreachable.
 *
 * NOTHING SECRET IS LOGGED. A generated password passes through `sendMail`
 * and is never written to a log line, an error message, or a stored field.
 */

export interface SendResult {
  sent: boolean;
  /** Populated when `sent` is false. Safe to store and show to an operator. */
  error?: string;
  messageId?: string;
}

let cached: Transporter | null = null;

/**
 * HOW LONG A SEND MAY TAKE, AND WHY THERE IS A LIMIT AT ALL.
 *
 * There was none, and that is what turned a mail problem into a broken
 * screen. Railway blocks outbound SMTP, so the TCP connect to port 465 never
 * completed and never refused either -- nodemailer waited, the HTTP handler
 * waited with it, and the app's own timeout fired first. The Super Admin saw
 * "network error" on a password that HAD been changed, because the update
 * commits before the mail is attempted.
 *
 * Ten seconds bounds every provider below, so the request always returns and
 * says whether the mail went out, whatever the mail server does.
 */
const SEND_TIMEOUT_MS = 10_000;

/*
 * THREE PROVIDERS, TRIED IN THIS ORDER: Resend, then the HTTPS relay, then
 * SMTP.
 *
 * The first two are ordinary HTTPS on port 443 and work on Railway, which
 * blocks outbound SMTP. Resend leads because it is a real transactional mail
 * provider with a verified domain behind it -- SPF and DKIM on
 * swachham.co.in -- so its mail is far less likely to be filtered than a
 * Gmail relay's. The relay stays as the fallback it was written to be, and
 * SMTP stays for anywhere that allows it.
 */

/** True when Resend is configured; it is preferred over everything else. */
export function isResendConfigured(): boolean {
  return Boolean(config.RESEND_API_KEY);
}

/** True when the HTTPS relay is set up; it takes precedence over SMTP. */
function isRelayConfigured(): boolean {
  return Boolean(config.EMAIL_RELAY_URL && config.EMAIL_RELAY_SECRET);
}

/** True when enough settings exist, via any provider, to attempt a send. */
export function isEmailConfigured(): boolean {
  return (
    isResendConfigured() ||
    isRelayConfigured() ||
    Boolean(config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASSWORD)
  );
}

/**
 * Which settings are missing, for an operator-facing message.
 *
 * EMPTY WHENEVER A SEND IS POSSIBLE. Either provider alone is enough, so
 * naming the other one while mail is working would send an operator to fix
 * something that is not broken.
 */
export function missingEmailSettings(): string[] {
  if (isEmailConfigured()) return [];
  // A half-configured relay is a mistake worth naming on its own: the URL
  // without the secret, or the reverse, is not a choice anyone made.
  if (config.EMAIL_RELAY_URL && !config.EMAIL_RELAY_SECRET) return ['EMAIL_RELAY_SECRET'];
  if (config.EMAIL_RELAY_SECRET && !config.EMAIL_RELAY_URL) return ['EMAIL_RELAY_URL'];
  // Nothing at all is configured. Resend first, since it is the one that
  // works on a host with outbound SMTP blocked.
  const missing: string[] = ['RESEND_API_KEY'];
  if (!config.SMTP_HOST) missing.push('or SMTP_HOST');
  if (!config.SMTP_USER) missing.push('SMTP_USER');
  if (!config.SMTP_PASSWORD) missing.push('SMTP_PASSWORD');
  return missing;
}

/** The From header, whichever provider sends. */
function fromHeader(): string {
  return (
    config.RESEND_FROM ||
    config.SMTP_FROM ||
    `${config.COMPANY_LEGAL_NAME} <${config.COMPANY_EMAIL}>`
  );
}

/**
 * Resend's HTTPS API, called directly rather than through their SDK.
 *
 * One POST with a bearer token is the whole integration, so a dependency
 * would buy nothing and Railway deploys only `backend/`.
 *
 * ABORTED RATHER THAN LEFT OPEN. The bug this replaces was an unbounded
 * wait, and swapping the protocol without bounding the new one would leave
 * the same failure available on a slow network.
 */
async function sendViaResend(mail: MailInput): Promise<SendResult> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SEND_TIMEOUT_MS);
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromHeader(),
        to: [mail.to],
        subject: mail.subject,
        text: mail.text,
        ...(mail.html ? { html: mail.html } : {}),
      }),
      signal: abort.signal,
    });

    const body: any = await response.json().catch(() => ({}));

    if (!response.ok) {
      // Resend puts the reason in `message`; it names the domain when the
      // From address is not verified, which is the likeliest setup mistake.
      const reason = String(
        body?.message || body?.error || `HTTP ${response.status}`
      ).slice(0, 400);
      logger.error(`[Email/Resend] failed to send "${mail.subject}" to ${mail.to}: ${reason}`);
      return { sent: false, error: reason };
    }

    logger.info(`[Email/Resend] sent "${mail.subject}" to ${mail.to}`);
    return { sent: true, messageId: body?.id ? String(body.id) : undefined };
  } catch (error: any) {
    const reason =
      error?.name === 'AbortError'
        ? `Resend did not respond within ${SEND_TIMEOUT_MS / 1000}s.`
        : String(error?.message || 'Unknown Resend error').slice(0, 400);
    logger.error(`[Email/Resend] failed to send "${mail.subject}" to ${mail.to}: ${reason}`);
    return { sent: false, error: reason };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The shared transport, built once.
 *
 * `pool: true` keeps a small number of connections open, because approvals
 * arrive in bursts and a fresh TLS handshake per credential email is wasteful.
 */
function transport(): Transporter {
  if (cached) return cached;
  cached = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    // 465 is implicit TLS; anything else starts plain and upgrades.
    secure: config.SMTP_PORT === 465,
    auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD },
    pool: true,
    maxConnections: 3,
    /*
     * ALL THREE, because they fail at different points and only the first
     * was ever reached here. Nodemailer's defaults wait up to two minutes on
     * a blocked port (Railway drops outbound SMTP below the Pro plan), which
     * outlives the app's request timeout and surfaces as "Network Error"
     * even though the account change already succeeded.
     *
     * A blocked port hangs the CONNECT, so connectionTimeout is the one that
     * ends the bug; the other two stop the same wait happening a step later,
     * at the greeting or mid-conversation. The socket gets longer than the
     * connect because a real server that has already answered is worth
     * waiting a little longer for.
     */
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS + 5_000,
  });
  return cached;
}

export interface MailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Sends one message.
 *
 * NEVER THROWS. A caller sending credentials has already created the account
 * by the time it gets here, and an exception at that point would either lose
 * the account or roll back work that genuinely succeeded. The failure is
 * returned instead, so it can be recorded against the request and acted on.
 */
export async function send(mail: MailInput): Promise<SendResult> {
  if (!isEmailConfigured()) {
    const error = `Email is not configured (missing ${missingEmailSettings().join(', ')}).`;
    logger.warn(`[Email] not sent to ${mail.to}: ${error}`);
    return { sent: false, error };
  }

  // Both of these are HTTPS on port 443, so they work where SMTP is blocked.
  // Resend leads: a verified sending domain beats a Gmail relay for
  // deliverability, and the relay remains the fallback it was written to be.
  if (isResendConfigured()) return sendViaResend(mail);
  if (isRelayConfigured()) return sendViaRelay(mail);

  try {
    const info = await transport().sendMail({
      from: fromHeader(),
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
    // The recipient and the subject, never the body — the body is where the
    // password is.
    logger.info(`[Email] sent "${mail.subject}" to ${mail.to}`);
    return { sent: true, messageId: info.messageId };
  } catch (error: any) {
    const message = String(error?.message || 'Unknown mail error').slice(0, 400);
    logger.error(`[Email] failed to send "${mail.subject}" to ${mail.to}: ${message}`);
    return { sent: false, error: message };
  }
}

/**
 * Sends through the Google Apps Script relay (see scripts/email-relay.gs).
 *
 * Plain HTTPS, so it works where outbound SMTP is blocked. The script sends
 * from the Gmail account that deployed it. Same contract as `send`: never
 * throws, and never logs the body.
 */
async function sendViaRelay(mail: MailInput): Promise<SendResult> {
  try {
    const response = await fetch(config.EMAIL_RELAY_URL, {
      method: 'POST',
      // text/plain keeps Apps Script from rejecting the request; the script
      // parses the JSON itself.
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        secret: config.EMAIL_RELAY_SECRET,
        to: mail.to,
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        name: config.COMPANY_LEGAL_NAME,
      }),
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
    const raw = await response.text();
    let result: { ok?: boolean; error?: string } = {};
    try {
      result = JSON.parse(raw);
    } catch {
      result = { ok: false, error: `Relay returned HTTP ${response.status} (not JSON).` };
    }
    if (!response.ok || !result.ok) {
      const message = String(result.error || `Relay returned HTTP ${response.status}`).slice(0, 400);
      logger.error(`[Email] relay failed to send "${mail.subject}" to ${mail.to}: ${message}`);
      return { sent: false, error: message };
    }
    logger.info(`[Email] sent "${mail.subject}" to ${mail.to} via relay`);
    return { sent: true };
  } catch (error: any) {
    const message = String(error?.message || 'Unknown relay error').slice(0, 400);
    logger.error(`[Email] relay failed to send "${mail.subject}" to ${mail.to}: ${message}`);
    return { sent: false, error: message };
  }
}

/** The account kinds that get a credentials email. */
export type CredentialAccountKind = 'BUSINESS' | 'RIDER' | 'SORTER' | 'MANAGER';

const KIND_LABEL: Record<CredentialAccountKind, string> = {
  BUSINESS: 'Business',
  RIDER: 'Rider',
  SORTER: 'Sorter',
  MANAGER: 'Manager',
};

/**
 * The credentials email.
 *
 * The ONLY place a generated password is ever rendered. It is passed in, used
 * here, and dropped — the caller does not store it and neither does this.
 */
export async function sendCredentialsEmail(input: {
  kind: CredentialAccountKind;
  to: string;
  accountName: string;
  username: string;
  password: string;
}): Promise<SendResult> {
  const label = KIND_LABEL[input.kind];
  const brand = config.COMPANY_LEGAL_NAME;

  const subject =
    input.kind === 'BUSINESS'
      ? 'Swachcham Business Account Created'
      : `Swachcham ${label} Account Created`;

  const text = [
    `Welcome to ${brand}.`,
    '',
    input.kind === 'BUSINESS'
      ? 'Your business account has been approved.'
      : `Your ${label.toLowerCase()} account has been approved.`,
    '',
    `${input.kind === 'BUSINESS' ? 'Establishment Name' : 'Name'}: ${input.accountName}`,
    '',
    `Username: ${input.username}`,
    '',
    `Password: ${input.password}`,
    '',
    `Your account is ready. Use the password provided by us to begin your journey with ${brand}.`,
    '',
    `— ${brand}`,
  ].join('\n');

  const html = `
    <div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1B1B1B;line-height:1.6">
      <p>Welcome to <strong>${escapeHtml(brand)}</strong>.</p>
      <p>${
        input.kind === 'BUSINESS'
          ? 'Your business account has been approved.'
          : `Your ${escapeHtml(label.toLowerCase())} account has been approved.`
      }</p>
      <table style="border-collapse:collapse;margin:16px 0">
        <tr><td style="padding:4px 12px 4px 0;color:#6B7280">${
          input.kind === 'BUSINESS' ? 'Establishment Name' : 'Name'
        }</td><td style="padding:4px 0"><strong>${escapeHtml(input.accountName)}</strong></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#6B7280">Username</td><td style="padding:4px 0"><strong>${escapeHtml(
          input.username
        )}</strong></td></tr>
        <tr><td style="padding:4px 12px 4px 0;color:#6B7280">Password</td><td style="padding:4px 0"><code style="font-size:15px">${escapeHtml(
          input.password
        )}</code></td></tr>
      </table>
      <p>Your account is ready. Use the password provided by us to begin your journey with ${escapeHtml(
        brand
      )}.</p>
      <p style="color:#6B7280">— ${escapeHtml(brand)}</p>
    </div>`;

  return send({ to: input.to, subject, text, html });
}

function escapeHtml(value: string): string {
  return String(value).replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string
  );
}
