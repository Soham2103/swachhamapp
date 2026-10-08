import fs from 'fs';
import path from 'path';
import { config } from '../config/env';
import { logger } from '../utils/logger';

/**
 * Meta WhatsApp Cloud API.
 *
 * Everything Meta needs — the phone number id, the access token — lives in
 * server environment variables and is used only here. None of it is ever
 * returned to a client, so the mobile app never holds a WhatsApp credential.
 *
 * Sending a template with an image header is two calls:
 *
 *   1. POST /{PHONE_NUMBER_ID}/media   -> upload the photo, get a media id
 *   2. POST /{PHONE_NUMBER_ID}/messages -> send the template, referencing it
 *
 * The media id is used rather than a public `link` on purpose: a link would
 * have to be reachable from Meta's servers, which rules out any deployment
 * that is not already publicly addressable. Uploading works everywhere.
 *
 * Upload and send are separate functions so one photo can be uploaded once
 * and sent to several recipients — the customer and the reporting Sorter get
 * the identical message without the image crossing the wire twice.
 */

export interface WhatsAppSendResult {
  ok: boolean;
  messageId: string | null;
  error: string | null;
}

/** True when enough is configured to attempt a send. */
export function isWhatsAppConfigured(): boolean {
  return Boolean(config.WHATSAPP_PHONE_NUMBER_ID && config.WHATSAPP_ACCESS_TOKEN);
}

/**
 * Normalises a stored mobile number to the digits-only E.164 form Meta wants
 * (no '+', no spaces). Numbers are stored as 10 digits, so the configured
 * country code is prepended unless one is already present.
 */
export function toWhatsAppNumber(mobile: string | null | undefined): string | null {
  if (!mobile) return null;
  const digits = String(mobile).replace(/\D/g, '');
  if (digits.length === 10) return `${config.WHATSAPP_DEFAULT_COUNTRY_CODE}${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) {
    return `${config.WHATSAPP_DEFAULT_COUNTRY_CODE}${digits.slice(1)}`;
  }
  // Already carries a country code.
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return null;
}

function graphUrl(pathSuffix: string): string {
  return `https://graph.facebook.com/${config.WHATSAPP_API_VERSION}/${config.WHATSAPP_PHONE_NUMBER_ID}/${pathSuffix}`;
}

/** Pulls the most useful line out of a Graph API error body. */
function describeGraphError(status: number, body: any): string {
  const err = body?.error;
  if (err) {
    const parts = [err.message, err.error_user_msg, err.error_data?.details].filter(Boolean);
    if (parts.length) return `${parts.join(' — ')} (HTTP ${status})`;
    if (err.type || err.code) return `${err.type || 'Error'} ${err.code ?? ''} (HTTP ${status})`.trim();
  }
  return `WhatsApp API returned HTTP ${status}`;
}

/**
 * Uploads one image and returns its media id.
 *
 * Uses the runtime's own fetch/FormData/Blob, so no HTTP or multipart
 * dependency is added to the project.
 */
export async function uploadMedia(absolutePath: string, mimeType: string): Promise<string> {
  const bytes = await fs.promises.readFile(absolutePath);
  return uploadMediaBuffer(bytes, mimeType, path.basename(absolutePath));
}

/**
 * The same upload, for bytes that were never a file.
 *
 * The Daily Report PDF is produced in memory and sent straight on. Writing
 * it to a temporary file purely so `uploadMedia` could read it back would
 * put a document containing every hotel's turnover onto the server's disk,
 * where it would survive a crash between write and cleanup. Uploading the
 * buffer keeps it in memory for the life of the request.
 *
 * `uploadMedia` is now a thin wrapper over this, so both paths send the
 * identical multipart body to Meta.
 */
export async function uploadMediaBuffer(
  bytes: Buffer,
  mimeType: string,
  filename: string
): Promise<string> {
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mimeType);
  form.append('file', new Blob([new Uint8Array(bytes)], { type: mimeType }), filename);

  const response = await fetch(graphUrl('media'), {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}` },
    body: form,
  });

  const body: any = await response.json().catch(() => null);
  if (!response.ok || !body?.id) {
    throw new Error(describeGraphError(response.status, body));
  }
  return String(body.id);
}

/**
 * Sends a DEFECTIVE-PIECE ADJUSTMENT template to one recipient.
 *
 * TEXT-ONLY, and the template name is supplied by the CALLER rather than
 * read from a constant here, because there is no approved template for this
 * message on the account by default: `defective_piece_notification` is
 * `Hello {{1}}, we found a defective or damaged piece in your laundry order
 * {{2}}` behind a required IMAGE header, and its body has nowhere to put a
 * quantity or an amount. Whoever configures WHATSAPP_ADJUSTMENT_TEMPLATE is
 * naming a template they have had approved.
 *
 * THE PARAMETER ORDER IS THE CONTRACT, and it is documented in .env.example
 * so the approved template is built to match:
 *
 *   {{1}} customer or establishment name
 *   {{2}} order number
 *   {{3}} item name
 *   {{4}} ordered quantity
 *   {{5}} defective quantity
 *   {{6}} final (billable) quantity
 *   {{7}} updated order amount
 *
 * Never throws. A failure comes back as `{ ok: false, error }` so the caller
 * records what actually happened — reporting a message as sent when Meta
 * rejected it is the one thing this must never do.
 */
export async function sendAdjustmentTemplate(params: {
  to: string;
  /** An APPROVED template name. Never defaulted — see above. */
  templateName: string;
  customerName: string;
  orderNumber: string;
  itemName: string;
  orderedQuantity: number;
  defectiveQuantity: number;
  finalQuantity: number;
  updatedAmount: number;
}): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      messageId: null,
      error:
        'WhatsApp is not configured on the server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).',
    };
  }

  const body = [
    params.customerName,
    params.orderNumber,
    params.itemName,
    String(params.orderedQuantity),
    String(params.defectiveQuantity),
    String(params.finalQuantity),
    params.updatedAmount.toFixed(2),
  ];

  try {
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to,
      type: 'template',
      template: {
        name: params.templateName,
        language: { code: config.WHATSAPP_TEMPLATE_LANG },
        components: [
          { type: 'body', parameters: body.map((text) => ({ type: 'text', text })) },
        ],
      },
    };

    const response = await fetch(graphUrl('messages'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const responseBody: any = await response.json().catch(() => null);
    if (!response.ok) {
      const error = describeGraphError(response.status, responseBody);
      logger.warn(`[WhatsApp] adjustment send failed for order ${params.orderNumber}: ${error}`);
      return { ok: false, messageId: null, error };
    }

    const messageId = responseBody?.messages?.[0]?.id
      ? String(responseBody.messages[0].id)
      : null;
    logger.info(
      `[WhatsApp] adjustment template sent for order ${params.orderNumber} (${messageId})`
    );
    return { ok: true, messageId, error: null };
  } catch (error: any) {
    const message = error?.message || 'Unknown WhatsApp error';
    logger.error(`[WhatsApp] adjustment send threw for order ${params.orderNumber}: ${message}`);
    return { ok: false, messageId: null, error: String(message).slice(0, 500) };
  }
}

/**
 * WhatsApp's own ceiling for a media caption. Meta rejects the whole message
 * when it is exceeded, so the text is cut here rather than at Meta.
 */
const MAX_CAPTION = 1024;

/**
 * Sends ONE image message carrying the photo AND its details in the caption.
 *
 * WHY THIS EXISTS ALONGSIDE THE TEMPLATE SENDERS. An approved template's body
 * parameters are fixed at approval time, and the account's defect template —
 * `defective_piece_notification` — has room for a name and an order number
 * and nothing else. A defect report has to carry the item, the service, both
 * quantities, the date and the reason, and there is no approved template on
 * the account with those fields.
 *
 * A media message with a caption carries all of it in ONE message, photo
 * included. Its limit is the 24-hour customer-service window: Meta delivers
 * free-form messages only to a number that has written to the business number
 * recently. Staff phones normally have; a customer's may not.
 *
 * So this is TRIED, and the caller falls back to the approved template when
 * Meta refuses — which is why this never throws and reports the real reason
 * instead. One message per recipient either way; the fallback is only ever
 * reached when this one was NOT delivered.
 */
/**
 * Sends a template whose header is a DOCUMENT — a PDF, not a photo.
 *
 * The Daily Report is a multi-page table. `sendDefectDetailTemplate` above
 * puts an IMAGE in the header, which is right for a photograph of a damaged
 * towel and useless for a report: WhatsApp would show one flattened picture
 * with no pages and nothing to save. A document header arrives as a file the
 * recipient can open, forward and keep.
 *
 * SO IT IS A SEPARATE FUNCTION rather than a flag on that one. The two send
 * different `header` parameter types to Meta and reference templates with
 * different header formats — a template approved for IMAGE cannot carry a
 * PDF — and collapsing them would hide that behind a boolean.
 *
 * `filename` IS WHAT THE RECIPIENT SEES and is worth passing deliberately:
 * Meta shows it verbatim in the chat, so a report arrives as
 * "daily-report-B2B-2026-10-08.pdf" rather than as the media id.
 *
 * Never throws — a failure comes back as `{ ok: false, error }`, the same
 * contract every other sender here keeps, so a caller records what actually
 * happened instead of assuming a send.
 */
export async function sendDocumentTemplate(params: {
  to: string;
  /** An APPROVED template name whose header format is DOCUMENT. */
  templateName: string;
  mediaId: string;
  /** Shown to the recipient as the file's name. */
  filename: string;
  /** The body parameters, already in the template's own order. */
  bodyParams: string[];
  /** For the log line only. */
  label: string;
}): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      messageId: null,
      error:
        'WhatsApp is not configured on the server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).',
    };
  }

  try {
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to,
      type: 'template',
      template: {
        name: params.templateName,
        language: { code: config.WHATSAPP_TEMPLATE_LANG },
        components: [
          {
            type: 'header',
            parameters: [
              { type: 'document', document: { id: params.mediaId, filename: params.filename } },
            ],
          },
          {
            type: 'body',
            parameters: params.bodyParams.map((text) => ({ type: 'text', text })),
          },
        ],
      },
    };

    const response = await fetch(graphUrl('messages'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const body: any = await response.json().catch(() => null);
    if (!response.ok) {
      const error = describeGraphError(response.status, body);
      logger.warn(`[WhatsApp] document template send failed for ${params.label}: ${error}`);
      return { ok: false, messageId: null, error };
    }

    const messageId = body?.messages?.[0]?.id ? String(body.messages[0].id) : null;
    logger.info(`[WhatsApp] document template sent for ${params.label} (${messageId})`);
    return { ok: true, messageId, error: null };
  } catch (error: any) {
    const message = error?.message || 'Unknown WhatsApp error';
    logger.error(`[WhatsApp] document template send threw for ${params.label}: ${message}`);
    return { ok: false, messageId: null, error: String(message).slice(0, 500) };
  }
}

export async function sendImageWithCaption(params: {
  to: string;
  mediaId: string;
  caption: string;
  /** For the log line only. */
  orderNumber: string;
}): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      messageId: null,
      error:
        'WhatsApp is not configured on the server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).',
    };
  }

  try {
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to,
      type: 'image',
      image: { id: params.mediaId, caption: params.caption.slice(0, MAX_CAPTION) },
    };

    const response = await fetch(graphUrl('messages'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const body: any = await response.json().catch(() => null);
    if (!response.ok) {
      const error = describeGraphError(response.status, body);
      logger.warn(`[WhatsApp] captioned photo failed for order ${params.orderNumber}: ${error}`);
      return { ok: false, messageId: null, error };
    }

    const messageId = body?.messages?.[0]?.id ? String(body.messages[0].id) : null;
    logger.info(
      `[WhatsApp] defect photo + details sent for order ${params.orderNumber} (${messageId})`
    );
    return { ok: true, messageId, error: null };
  } catch (error: any) {
    const message = error?.message || 'Unknown WhatsApp error';
    logger.error(`[WhatsApp] captioned photo threw for order ${params.orderNumber}: ${message}`);
    return { ok: false, messageId: null, error: String(message).slice(0, 500) };
  }
}

/**
 * Sends an IMAGE-HEADER template whose body parameters are supplied by the
 * caller, for the full defect report.
 *
 * The template name comes from the caller for the same reason
 * `sendAdjustmentTemplate`'s does: there is no such template on the account by
 * default, so whoever sets WHATSAPP_DEFECT_DETAIL_TEMPLATE is naming one they
 * have had approved. THE PARAMETER ORDER IS THE CONTRACT and is documented in
 * .env.example so the approved template can be built to match.
 *
 * Never throws — a rejection comes back as `{ ok: false, error }`.
 */
export async function sendDefectDetailTemplate(params: {
  to: string;
  /** An APPROVED template name. Never defaulted — see above. */
  templateName: string;
  mediaId: string;
  /** The body parameters, already in the template's own order. */
  bodyParams: string[];
  /** For the log line only. */
  orderNumber: string;
}): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      messageId: null,
      error:
        'WhatsApp is not configured on the server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).',
    };
  }

  try {
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to,
      type: 'template',
      template: {
        name: params.templateName,
        language: { code: config.WHATSAPP_TEMPLATE_LANG },
        components: [
          { type: 'header', parameters: [{ type: 'image', image: { id: params.mediaId } }] },
          {
            type: 'body',
            parameters: params.bodyParams.map((text) => ({ type: 'text', text })),
          },
        ],
      },
    };

    const response = await fetch(graphUrl('messages'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const body: any = await response.json().catch(() => null);
    if (!response.ok) {
      const error = describeGraphError(response.status, body);
      logger.warn(`[WhatsApp] defect detail send failed for order ${params.orderNumber}: ${error}`);
      return { ok: false, messageId: null, error };
    }

    const messageId = body?.messages?.[0]?.id ? String(body.messages[0].id) : null;
    logger.info(
      `[WhatsApp] defect detail template sent for order ${params.orderNumber} (${messageId})`
    );
    return { ok: true, messageId, error: null };
  } catch (error: any) {
    const message = error?.message || 'Unknown WhatsApp error';
    logger.error(`[WhatsApp] defect detail send threw for order ${params.orderNumber}: ${message}`);
    return { ok: false, messageId: null, error: String(message).slice(0, 500) };
  }
}

/**
 * The account-ready notice, exactly as it is worded.
 *
 * IT CARRIES NO CREDENTIALS, and that is the point. The username and the
 * password go by email and only by email; this message says an account now
 * exists and points the recipient at their inbox. WhatsApp is delivered to a
 * phone number rather than a mailbox, and a number can be reassigned or read
 * by whoever holds the handset, so a password must never travel this way.
 *
 * The `*asterisks*` are WhatsApp's own bold markers, used by the free-form
 * path below. When a template is configured this text is NOT sent — the copy
 * approved at Meta is, and it should be kept identical to this.
 */
export const ACCOUNT_READY_TEXT = [
  '🌿 *Welcome to Swachham!*',
  '',
  'Your Swachham account has been successfully created.',
  '',
  'Your login credentials have been sent to your registered email address. Please check your inbox for your login details and use them to access the Swachham app.',
  '',
  '✨ *We’re delighted to have you with us.*',
  '',
  '*Team Swachham*',
].join('\n');

/**
 * Sends one FREE-FORM text message.
 *
 * ITS LIMIT IS THE 24-HOUR WINDOW. Meta delivers a non-template message only
 * to a number that has written to the business number recently. That makes
 * this useful for testing and for a recipient already in conversation, and
 * unreliable for a business being onboarded who has never messaged us — which
 * is why the caller above prefers an approved template whenever one is named.
 *
 * Never throws.
 */
export async function sendTextMessage(params: {
  to: string;
  text: string;
  /** For the log line only. */
  label: string;
}): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      messageId: null,
      error:
        'WhatsApp is not configured on the server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).',
    };
  }

  try {
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to,
      type: 'text',
      // Link previews off: this copy has no link, and a preview would only
      // change how it renders between clients.
      text: { preview_url: false, body: params.text },
    };

    const response = await fetch(graphUrl('messages'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const body: any = await response.json().catch(() => null);
    if (!response.ok) {
      const error = describeGraphError(response.status, body);
      logger.warn(`[WhatsApp] text send failed for ${params.label}: ${error}`);
      return { ok: false, messageId: null, error };
    }

    const messageId = body?.messages?.[0]?.id ? String(body.messages[0].id) : null;
    logger.info(`[WhatsApp] text sent for ${params.label} (${messageId})`);
    return { ok: true, messageId, error: null };
  } catch (error: any) {
    const message = error?.message || 'Unknown WhatsApp error';
    logger.error(`[WhatsApp] text send threw for ${params.label}: ${message}`);
    return { ok: false, messageId: null, error: String(message).slice(0, 500) };
  }
}

/**
 * Sends the ACCOUNT-READY notice to one business number.
 *
 * TEMPLATE FIRST, free-form second, for the same reason the defect flow
 * chooses the other way round: here the recipient is a business that has just
 * been onboarded and has almost certainly never messaged the business number,
 * so the 24-hour window is usually shut and only an approved template will be
 * delivered. `WHATSAPP_ACCOUNT_READY_TEMPLATE` names that template; it is
 * empty by default because a template that has not been approved at Meta
 * fails for every send, and a name guessed here would fail silently for
 * everyone.
 *
 * While it is empty — and if a configured template is rejected — the same
 * copy is attempted as a free-form message, which reaches anyone already
 * inside the window. ONE message either way: the second path is only ever
 * tried because the first was NOT delivered.
 *
 * The template must take NO body parameters. The copy is fixed, it names no
 * establishment and no username, so there is nothing to substitute.
 *
 * Never throws.
 */
export async function sendAccountReadyMessage(params: {
  to: string;
  /** For the log line only — never the password, never the username. */
  label: string;
}): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      messageId: null,
      error:
        'WhatsApp is not configured on the server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).',
    };
  }

  const templateName = config.WHATSAPP_ACCOUNT_READY_TEMPLATE;

  if (templateName) {
    try {
      const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: params.to,
        type: 'template',
        template: {
          name: templateName,
          language: { code: config.WHATSAPP_TEMPLATE_LANG },
          // No components: the approved body takes no parameters.
        },
      };

      const response = await fetch(graphUrl('messages'), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      const body: any = await response.json().catch(() => null);
      if (response.ok) {
        const messageId = body?.messages?.[0]?.id ? String(body.messages[0].id) : null;
        logger.info(`[WhatsApp] account-ready template sent for ${params.label} (${messageId})`);
        return { ok: true, messageId, error: null };
      }

      // Rejected. Fall through to the free-form attempt rather than giving up,
      // and keep the real reason so it is reported when that fails too.
      const templateError = describeGraphError(response.status, body);
      logger.warn(
        `[WhatsApp] account-ready template "${templateName}" refused for ${params.label}: ${templateError}`
      );
      const fallback = await sendTextMessage({
        to: params.to,
        text: ACCOUNT_READY_TEXT,
        label: params.label,
      });
      return fallback.ok
        ? fallback
        : {
            ok: false,
            messageId: null,
            error: `Template "${templateName}" refused (${templateError}); free-form also failed (${fallback.error}).`,
          };
    } catch (error: any) {
      const message = error?.message || 'Unknown WhatsApp error';
      logger.error(`[WhatsApp] account-ready send threw for ${params.label}: ${message}`);
      return { ok: false, messageId: null, error: String(message).slice(0, 500) };
    }
  }

  // No template configured: the free-form path is all there is.
  return sendTextMessage({ to: params.to, text: ACCOUNT_READY_TEXT, label: params.label });
}

/**
 * Sends the LOGIN OTP to one number, as an approved AUTHENTICATION template.
 *
 * ============================================================
 * IT DOES NOT GENERATE, STORE OR CHECK ANYTHING
 * ============================================================
 *
 * The code is handed in. `auth.service.sendOtpInternal` generates it, hashes
 * it into `otp_verifications` and owns its expiry, its resend cooldown, its
 * attempt ceiling and its device binding — all of which are untouched. This
 * is delivery and nothing else, which is what keeps the code the user reads
 * on WhatsApp identical to the one the existing verification expects.
 *
 * ============================================================
 * WHY A TEMPLATE AND NOT A PLAIN MESSAGE
 * ============================================================
 *
 * A login OTP is BUSINESS-INITIATED by definition: the person is signing in,
 * not replying. Meta delivers free-form text only inside the 24-hour customer
 * service window — i.e. only to someone who has messaged the business number
 * recently — so a plain `sendTextMessage` here would be delivered for almost
 * nobody, and would fail in the one case that matters: a new user's first
 * sign-in.
 *
 * Meta also requires OTPs to go out under the AUTHENTICATION category
 * specifically. That is a policy rule, not just a technical one, so there is
 * deliberately NO free-form fallback on this path — unlike
 * `sendAccountReadyMessage`, whose copy is an ordinary notice. When the
 * template fails, the caller falls back to the EXISTING sms service instead,
 * which is exactly what it did before this change.
 *
 * ============================================================
 * THE BUTTON, AND WHY IT IS CONFIGURABLE
 * ============================================================
 *
 * Meta requires an authentication template to carry a button — "Copy code" or
 * one-tap autofill — and the code has to be repeated as that button's own
 * parameter as well as in the body. Sending the button component to a
 * template that has none fails the whole message on a parameter-count error,
 * and vice versa, so which shape to send cannot be guessed here: whoever had
 * the template approved knows, and says so with
 * WHATSAPP_OTP_TEMPLATE_HAS_BUTTON. It defaults to TRUE because that is the
 * shape Meta's own authentication templates are created in.
 *
 * THE TEMPLATE TAKES ONE BODY PARAMETER: {{1}} is the code. An authentication
 * template's copy is fixed by Meta ("<CODE> is your verification code."), so
 * there is nothing else to substitute.
 *
 * Never throws. Returns the real reason on failure so the caller can log it
 * and fall back.
 */
export async function sendOtpTemplate(params: {
  to: string;
  /** The code the existing flow just generated. Never produced here. */
  otp: string;
  /** For the log line only. THE CODE IS NEVER LOGGED. */
  label: string;
}): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      messageId: null,
      error:
        'WhatsApp is not configured on the server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).',
    };
  }

  const templateName = config.WHATSAPP_OTP_TEMPLATE;
  if (!templateName) {
    return {
      ok: false,
      messageId: null,
      error:
        'No WhatsApp OTP template is configured (WHATSAPP_OTP_TEMPLATE). It must name an '
        + 'APPROVED template in Meta\'s AUTHENTICATION category.',
    };
  }

  try {
    const components: any[] = [
      { type: 'body', parameters: [{ type: 'text', text: params.otp }] },
    ];

    /*
     * THE SAME CODE AGAIN, for the button. Meta's authentication templates
     * carry the value twice — once as the body text the person reads, once as
     * the button parameter the handset copies or autofills — and they must
     * match, or the button pastes a different code from the one shown.
     */
    if (config.WHATSAPP_OTP_TEMPLATE_HAS_BUTTON) {
      components.push({
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: params.otp }],
      });
    }

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to,
      type: 'template',
      template: {
        name: templateName,
        language: { code: config.WHATSAPP_TEMPLATE_LANG },
        components,
      },
    };

    const response = await fetch(graphUrl('messages'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const body: any = await response.json().catch(() => null);
    if (!response.ok) {
      const error = describeGraphError(response.status, body);
      logger.warn(
        `[WhatsApp] OTP template "${templateName}" refused for ${params.label}: ${error}`
      );
      return { ok: false, messageId: null, error };
    }

    const messageId = body?.messages?.[0]?.id ? String(body.messages[0].id) : null;
    // The NUMBER is logged, never the code. A log line carrying a live OTP
    // would defeat the point of hashing it in the database.
    logger.info(`[WhatsApp] OTP template sent to ${params.label} (${messageId})`);
    return { ok: true, messageId, error: null };
  } catch (error: any) {
    const message = error?.message || 'Unknown WhatsApp error';
    logger.error(`[WhatsApp] OTP send threw for ${params.label}: ${message}`);
    return { ok: false, messageId: null, error: String(message).slice(0, 500) };
  }
}

/**
 * Sends the defect template to one customer.
 *
 * Never throws: a failure is returned as `{ ok: false, error }` so the caller
 * can record the real outcome. Marking a message "sent" when Meta rejected it
 * is the one thing this must never do.
 */
export async function sendDefectTemplate(params: {
  to: string;
  customerName: string;
  orderNumber: string;
  /** Either an already-uploaded media id, or a file to upload first. */
  mediaId?: string;
  photoAbsolutePath?: string;
  mimeType?: string;
}): Promise<WhatsAppSendResult> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      messageId: null,
      error: 'WhatsApp is not configured on the server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).',
    };
  }

  try {
    const mediaId =
      params.mediaId ||
      (await uploadMedia(params.photoAbsolutePath as string, params.mimeType || 'image/jpeg'));

    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: params.to,
      type: 'template',
      template: {
        // Name + language, never a hardcoded template id.
        name: config.WHATSAPP_DEFECT_TEMPLATE,
        language: { code: config.WHATSAPP_TEMPLATE_LANG },
        components: [
          {
            type: 'header',
            parameters: [{ type: 'image', image: { id: mediaId } }],
          },
          {
            type: 'body',
            parameters: [
              // {{1}} customer name, {{2}} order id — in template order.
              { type: 'text', text: params.customerName },
              { type: 'text', text: params.orderNumber },
            ],
          },
        ],
      },
    };

    const response = await fetch(graphUrl('messages'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    const body: any = await response.json().catch(() => null);
    if (!response.ok) {
      const error = describeGraphError(response.status, body);
      logger.warn(`[WhatsApp] send failed for order ${params.orderNumber}: ${error}`);
      return { ok: false, messageId: null, error };
    }

    const messageId = body?.messages?.[0]?.id ? String(body.messages[0].id) : null;
    logger.info(`[WhatsApp] defect template sent for order ${params.orderNumber} (${messageId})`);
    return { ok: true, messageId, error: null };
  } catch (error: any) {
    const message = error?.message || 'Unknown WhatsApp error';
    logger.error(`[WhatsApp] send threw for order ${params.orderNumber}: ${message}`);
    return { ok: false, messageId: null, error: String(message).slice(0, 500) };
  }
}
