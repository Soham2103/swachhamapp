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
 * SOMETHING THAT READS HANDWRITING IS A CONFIGURATION AWAY. Two are wired,
 * and neither changes anything else about the flow:
 *
 *   OCR_PROVIDER=gemini   GEMINI_API_KEY from aistudio.google.com. Free,
 *                         no card, and a vision model reads handwriting
 *                         far better than a character recogniser does.
 *                         Rate-limited per day on the free tier.
 *   OCR_PROVIDER=google   GOOGLE_VISION_API_KEY. The dense-document model,
 *                         1,000 images a month free, billing account
 *                         required even for the free tier.
 *
 * Whichever answers, it returns TEXT and nothing more. The catalogue
 * matching stays in `scanOrder.service` and the review screen still decides
 * what is ordered.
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

export type OcrProvider = 'tesseract' | 'google' | 'gemini' | 'none';

/** Which engine answers. Read once, here. */
export function configuredProvider(): OcrProvider {
  const raw = String(process.env.OCR_PROVIDER ?? '').trim().toLowerCase();
  if (raw === 'google' || raw === 'gemini' || raw === 'none' || raw === 'tesseract') return raw;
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
  if (provider === 'gemini') return geminiText(image, mimeType);
  return tesseractText(image);
}

/* ===================================================================
 * GEMINI — reads handwriting, and needs no card
 * =================================================================== */

/**
 * The model that reads the page.
 *
 * Overridable because Google renames and retires these faster than this
 * file will be edited: a model that is free today may not exist under that
 * name next year, and the fix should be an environment variable rather
 * than a deploy. A wrong name comes back as a 404 and the error below
 * names the model, so the cause is readable.
 */
export function geminiModel(): string {
  return String(process.env.GEMINI_MODEL ?? '').trim() || DEFAULT_GEMINI_MODEL;
}

/**
 * The default, chosen by asking the API rather than by reading a blog.
 *
 * `gemini-2.5-flash` was the obvious name and is WRONG: it is still listed
 * by ListModels but answers 404 to generateContent with "no longer
 * available to new users" — a model can be in the catalogue and closed to
 * new keys at the same time, so the listing is not proof that it works.
 *
 * This one was tried against the real key with a real page and answered in
 * about a second. The fuller `gemini-3.5-flash` reads the same page
 * equally well but took far longer under load; it is the one to switch to
 * if handwriting accuracy ever looks worse than it should, which is what
 * GEMINI_MODEL is for.
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

/**
 * WHAT IT IS ASKED TO DO, AND WHAT IT IS NOT.
 *
 * TRANSCRIBE ONLY. It is given no catalogue, no prices and no knowledge of
 * the business, and it is asked for the text on the page and nothing else.
 * Matching those words to catalogue items stays where it already is, in
 * `scanOrder.service`, against the business's own priced list — so a
 * scanned order and a typed one still resolve through one matcher, and the
 * review screen still decides what is ordered.
 *
 * Letting the model name catalogue items instead would be a second,
 * unverifiable matcher that could invent an item that does not exist, and
 * the only thing standing between that and a placed order would be the
 * reviewer's attention.
 *
 * ONE LINE PER ROW, because the reader downstream splits on newlines and
 * treats each line as one item: a quantity that wraps onto its neighbour's
 * row becomes the wrong order.
 */
const GEMINI_PROMPT = [
  'Transcribe the text in this image exactly as written.',
  'It is a laundry order list.',
  'Put each row of the list on its own line, in the order they appear.',
  'Keep each row as: the item name, then its quantity.',
  'Preserve the numbers exactly as written. Do not calculate or total anything.',
  'Do not add commentary, headings, markdown, or any item that is not on the page.',
  'If a row is illegible, write it as best you can read it.',
  'Output only the transcribed lines.',
].join(' ');

async function geminiText(image: Buffer, mimeType: string): Promise<string> {
  const key = String(process.env.GEMINI_API_KEY ?? '').trim();
  if (!key) {
    throw new AppError(
      'The text reader is configured for Gemini but no key is set on this server.',
      503
    );
  }

  const model = geminiModel();
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`
        + `:generateContent?key=${encodeURIComponent(key)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [
              { text: GEMINI_PROMPT },
              { inline_data: { mime_type: mimeType, data: image.toString('base64') } },
            ],
          }],
          // Temperature 0: this is a transcription, and there is nothing to
          // be creative about. A page read twice should read the same.
          generationConfig: { temperature: 0 },
        }),
      }
    );

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      logger.error(`[OCR] Gemini answered ${response.status} for model ${model}: ${detail.slice(0, 300)}`);
      if (response.status === 404) {
        throw new AppError(
          `The text reader's model (${model}) was not found. `
            + 'Set GEMINI_MODEL to a model your key can use.',
          503
        );
      }
      if (response.status === 503) {
        /*
         * The model is busy, not broken, and the difference matters: a
         * person told "that image could not be read" will reach for a
         * better photo, which fixes nothing.
         */
        throw new AppError(
          'The text reader is busy just now. Please try again in a moment.',
          503
        );
      }
      if (response.status === 429) {
        throw new AppError(
          'The text reader has hit its free daily limit. Please try again later, '
            + 'or enter the order by hand.',
          429
        );
      }
      throw new AppError('That image could not be read just now. Please try again.', 502);
    }

    const body: any = await response.json();
    const parts: any[] = body?.candidates?.[0]?.content?.parts ?? [];
    const raw = parts.map((part) => String(part?.text ?? '')).join('\n');

    /*
     * A FENCE IS STRIPPED RATHER THAN TRUSTED. The prompt forbids markdown,
     * but a model that wraps its answer in ``` anyway would otherwise have
     * the fence read as an order line.
     */
    const text = raw
      .replace(/^\s*```[a-z]*\s*/i, '')
      .replace(/\s*```\s*$/i, '')
      .trim();

    logger.info(`[OCR] gemini (${model}) read ${text.length} character(s)`);
    return text;
  } catch (error) {
    if (error instanceof AppError) throw error;
    logger.error('[OCR] Gemini request failed', error as Error);
    throw new AppError('That image could not be read just now. Please try again.', 502);
  }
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
