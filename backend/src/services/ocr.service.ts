import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';

/**
 * ===================================================================
 * READING A PHOTOGRAPHED ORDER — text out of an image
 * ===================================================================
 *
 * ONE DOOR, SO THE ENGINE CAN BE CHANGED WITHOUT TOUCHING THE FLOW.
 * `recogniseText` is all the scan flow knows about OCR. Which engine answers
 * is a configuration decision, and swapping it is a change to this file and
 * nowhere else — which matters, because the right engine for this job
 * depends on something the code cannot decide: how the orders are written.
 *
 * ============================================================
 * WHAT TO EXPECT OF THE DEFAULT, HONESTLY
 * ============================================================
 *
 * Tesseract reads PRINTED text well and HANDWRITING badly. A hotel laundry
 * list that is typed, or a pre-printed form, comes back close to right. One
 * filled in by hand — which is what "a photo of the written order" usually
 * means — will come back partly wrong, and the quantities are the most
 * likely characters to be misread.
 *
 * THIS IS WHY THE FLOW ENDS IN A REVIEW SCREEN, and why that screen is not
 * a formality. Nothing is ordered from what this function returns; it fills
 * in a draft that a person reads, corrects and confirms. A misread line is
 * a line to fix, not a wrong order — but it is still a line to fix, so an
 * establishment scanning handwritten lists should expect to correct some of
 * them.
 *
 * A VISION API WOULD READ HANDWRITING PROPERLY. `OCR_PROVIDER=google` is
 * wired for that: it needs a billing-enabled key, which is why it is not the
 * default. Nothing else about the flow changes.
 *
 * ============================================================
 * WHY IT IS LOADED LAZILY
 * ============================================================
 *
 * `tesseract.js` pulls in a WASM engine and downloads a language model on
 * first use. Requiring it at module load would pay that cost in every
 * process that imports anything from this file — including the ones that
 * never scan anything. The import happens inside the function, on the first
 * scan, and a failure there is reported as a scan failure rather than
 * taking the server down at boot.
 */

export type OcrProvider = 'tesseract' | 'google' | 'none';

/** Which engine answers. Read once, here. */
export function configuredProvider(): OcrProvider {
  const raw = String(process.env.OCR_PROVIDER ?? '').trim().toLowerCase();
  if (raw === 'google' || raw === 'none' || raw === 'tesseract') return raw;
  return 'tesseract';
}

/**
 * The biggest image that will be read.
 *
 * A phone photo is 2–5 MB; the mobile side already compresses before
 * sending. Ten is generous for a scanned A4 page and small enough that a
 * mistaken upload cannot occupy the process for minutes.
 */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const ALLOWED_TYPES = new Set([
  'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
]);

/** The decoded image, checked before any engine is handed it. */
export function decodeImage(base64: string, mimeType: string): Buffer {
  if (typeof base64 !== 'string' || base64.trim() === '') {
    throw new AppError('Please attach a photo or a scan of the order.', 400);
  }
  const type = String(mimeType ?? '').trim().toLowerCase();
  if (!ALLOWED_TYPES.has(type)) {
    throw new AppError(
      'That file type cannot be read. Please send a JPEG, PNG or WebP image.',
      400
    );
  }

  // A data URL prefix is stripped rather than refused: both the camera and
  // the gallery picker can produce one depending on the path taken.
  const payload = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const buffer = Buffer.from(payload, 'base64');

  if (buffer.length === 0) {
    throw new AppError('That image could not be read. Please try taking it again.', 400);
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new AppError(
      `That image is too large. Please send one under ${Math.floor(MAX_IMAGE_BYTES / (1024 * 1024))} MB.`,
      400
    );
  }
  return buffer;
}

/**
 * The text in an image, or a refusal explaining why there is none.
 *
 * Returns the raw recognised text — unparsed, uninterpreted. Turning it into
 * order lines is `scanOrder.service`'s job, and keeping the two apart is
 * what lets the parser be tested on text without an image and the engine be
 * replaced without touching the parser.
 */
export async function recogniseText(image: Buffer, mimeType: string): Promise<string> {
  const provider = configuredProvider();

  if (provider === 'none') {
    throw new AppError(
      'Reading scanned orders is not switched on for this server. '
        + 'The order can still be entered by hand.',
      503
    );
  }
  if (provider === 'google') return googleVisionText(image, mimeType);
  return tesseractText(image);
}

/* ===================================================================
 * TESSERACT — the default, no key, no billing
 * =================================================================== */

async function tesseractText(image: Buffer): Promise<string> {
  let recognize: any;
  try {
    // Lazily, for the reason at the top of this file.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    ({ recognize } = require('tesseract.js'));
  } catch (error) {
    logger.error('[OCR] tesseract.js could not be loaded', error as Error);
    throw new AppError(
      'The text reader is unavailable on this server. The order can still be entered by hand.',
      503
    );
  }

  try {
    const result = await recognize(image, 'eng');
    const text = String(result?.data?.text ?? '').trim();
    logger.info(`[OCR] tesseract read ${text.length} character(s)`);
    return text;
  } catch (error) {
    logger.error('[OCR] tesseract failed to read the image', error as Error);
    throw new AppError(
      'That image could not be read. Try a sharper photo, or enter the order by hand.',
      422
    );
  }
}

/* ===================================================================
 * GOOGLE VISION — opt-in, reads handwriting
 * =================================================================== */

/**
 * `OCR_PROVIDER=google` with `GOOGLE_VISION_API_KEY` set.
 *
 * DOCUMENT_TEXT_DETECTION rather than TEXT_DETECTION: the former is the
 * dense-document model and is the one that handles a form filled in by hand.
 * The key travels in the query string because that is the only auth this
 * REST endpoint takes without a service-account library; it is a server-side
 * key and must be restricted to this API in the Google console.
 */
async function googleVisionText(image: Buffer, mimeType: string): Promise<string> {
  const key = String(process.env.GOOGLE_VISION_API_KEY ?? '').trim();
  if (!key) {
    throw new AppError(
      'The text reader is configured for Google Vision but no key is set on this server.',
      503
    );
  }

  try {
    const response = await fetch(
      `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: [{
            image: { content: image.toString('base64') },
            features: [{ type: 'DOCUMENT_TEXT_DETECTION' }],
          }],
        }),
      }
    );
    if (!response.ok) {
      logger.error(`[OCR] Vision answered ${response.status}`);
      throw new AppError('That image could not be read just now. Please try again.', 502);
    }
    const body: any = await response.json();
    const text = String(body?.responses?.[0]?.fullTextAnnotation?.text ?? '').trim();
    logger.info(`[OCR] vision read ${text.length} character(s) from ${mimeType}`);
    return text;
  } catch (error) {
    if (error instanceof AppError) throw error;
    logger.error('[OCR] Vision request failed', error as Error);
    throw new AppError('That image could not be read just now. Please try again.', 502);
  }
}
