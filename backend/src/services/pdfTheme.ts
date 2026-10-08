import fs from 'fs';
import path from 'path';

/**
 * THE ONE PLACE THE BUSINESS ACCOUNT'S PDFs ARE THEMED.
 *
 * The Tax Invoice and the Order Summary are two different documents with two
 * different structures, and they should stay that way — but they are one
 * company's pair, so the palette, the mark's size and the way money, dates
 * and file names are formatted are defined HERE and imported by both. A
 * colour changed in one file and missed in the other is exactly the drift
 * this module exists to prevent.
 */

/**
 * The primary theme colour.
 *
 * White text on this reaches roughly 5.2:1, comfortably past the 4.5:1 needed
 * for body text — which is what lets it carry the banded headers and the
 * table heads with the type reversed out of it.
 */
const PRIMARY = '#3D6F73';

export const THEME = {
  /** Bands, rules, table heads, section headings. */
  PRIMARY,
  /** Body text. Near-black rather than pure, so large areas do not glare. */
  TEXT: '#1B1B1B',
  /** Secondary text: captions, notes, labels that are not the point. */
  MUTED: '#5F6B6C',
  /** Hairline rules inside a table. A desaturated tint of the primary. */
  RULE: '#CFE0E1',
  /** Alternate row fill. Barely there on screen, and prints clean. */
  ZEBRA: '#F1F6F6',
  /** The tinted band behind a totals or section strip. */
  BAND: '#E1EDEE',
} as const;

/**
 * How large the Swachham mark is drawn, in points, on both documents.
 *
 * The source art is SQUARE, and this is used as a square `fit` box, so
 * PDFKit scales the image inside it without ever stretching it — the aspect
 * ratio is preserved by construction rather than by choosing matching
 * numbers. Both documents lay the mark out BESIDE their company block, so
 * this size widens the header rather than pushing the table down the page.
 */
export const LOGO_SIZE = 76;

/** The Swachham mark, when the asset is present. */
export function logoPath(): string | null {
  return firstExisting(['swachham-logo.png']);
}

/**
 * How dark the page watermark is allowed to get.
 *
 * CHOSEN FOR A BLACK-AND-WHITE LASER PRINTER, not for the screen. The mark's
 * own orange sits at about 67% luminance, so at this alpha the darkest pixel
 * the watermark can produce is roughly 97% white — a tint a greyscale printer
 * renders as the faintest dither it has, and often as nothing at all. On a
 * colour screen it reads as a barely-there wash.
 *
 * Raising this is the one change here that can spoil a printed invoice, which
 * is why the number lives beside the palette rather than inline at the draw
 * site, and why `smoke_invoice_watermark` asserts the resulting greyscale
 * value rather than trusting the constant.
 */
export const WATERMARK_OPACITY = 0.1;

/**
 * The image drawn faintly behind every page.
 *
 * PREFERS A DEDICATED WATERMARK ASSET, FALLS BACK TO THE LOGO. The full logo
 * is a badge — mark, wordmark and a solid teal bar — and the bar is far too
 * heavy to sit behind body text even at a low alpha. `swachham-watermark.png`
 * is the mark alone, cropped from that same logo, so this is the existing
 * brand asset rather than a second, unrelated one. If the file is ever
 * removed the logo is still used, so a deployment missing it degrades to a
 * heavier watermark rather than to none.
 */
export function watermarkPath(): string | null {
  return firstExisting(['swachham-watermark.png', 'swachham-logo.png']);
}

/**
 * How much of the page's short side the mark is drawn across.
 *
 * Large enough to read as the brand from arm's length, and short of the
 * margins on both documents so it never tucks under a header band or a
 * tear-off strip. Applied to the SHORT side, so one number works for the
 * portrait invoice and the landscape Order Summary alike.
 */
export const WATERMARK_SCALE = 0.55;

/**
 * Draws the faint brand mark behind everything else on the current page.
 *
 * CALL IT FROM `pageAdded`, WHICH IS WHY IT ENDS UP BEHIND THE CONTENT.
 * PDFKit paints in call order and PDF has no z-index, so "behind" means
 * "first" — and a page PDFKit creates on its own, when a table overflows,
 * fires the same event and so gets the same watermark. There is no page in a
 * document wired this way that this can miss.
 *
 * The caller must construct its document with `autoFirstPage: false` and add
 * page one by hand, or the constructor fires `pageAdded` before any listener
 * exists and page one is the single page with no mark.
 *
 * It is drawn INSIDE `save`/`restore` and puts `doc.x`/`doc.y` back where it
 * found them, because those two are not part of the graphics state: leaving
 * them moved would shift the first thing written on the new page.
 *
 * SHARED BY THE TAX INVOICE AND THE ORDER SUMMARY. It lives here for the same
 * reason the palette does — the two are one company's pair, and a watermark
 * tuned in one file and missed in the other is exactly the drift this module
 * exists to prevent.
 */
export function drawPageWatermark(doc: PDFKit.PDFDocument): void {
  const mark = watermarkPath();
  if (!mark) return;

  const { width: pw, height: ph } = doc.page;
  const box = Math.min(pw, ph) * WATERMARK_SCALE;
  const x = doc.x;
  const y = doc.y;

  try {
    doc.save();
    doc.opacity(WATERMARK_OPACITY);
    /*
     * `fit` scales INSIDE the box and never stretches, so the mark keeps its
     * own proportions whatever box it is given; `align`/`valign` then centre
     * what that produced. Passing a width and a height instead is what would
     * distort it.
     */
    doc.image(mark, (pw - box) / 2, (ph - box) / 2, {
      fit: [box, box],
      align: 'center',
      valign: 'center',
    });
    doc.opacity(1);
    doc.restore();
  } catch {
    // A missing or unreadable mark must never cost the document its page.
    try {
      doc.restore();
    } catch {
      /* nothing to unwind */
    }
  }

  doc.x = x;
  doc.y = y;
}

/**
 * The directories a brand asset may live in, most authoritative first.
 *
 * ANCHORED ON `__dirname`, NOT ON `process.cwd()`. This module compiles to
 * `dist/services/`, and runs from `src/services/` under ts-node-dev, so the
 * backend root is two levels up either way — whereas the working directory is
 * whatever the process was started from. Railway starts it from the service
 * root, a `systemd` unit or a `docker run -w` could start it from anywhere,
 * and a cwd-relative lookup silently produced a logo-less PDF in each case
 * rather than an error anyone could see.
 *
 * `backend/assets/` is the one that matters in production: RAILWAY DEPLOYS
 * THIS DIRECTORY ALONE, so the sibling mobile app is not on disk there. That
 * path is kept second only because a checkout has both, and the mobile app's
 * copy is the artwork's source of truth.
 */
const ASSET_DIRS = [
  path.resolve(__dirname, '../../assets'),
  path.resolve(__dirname, '../../../mobile/assets'),
  path.resolve(process.cwd(), 'assets'),
  path.resolve(process.cwd(), '../mobile/assets'),
];

/**
 * The first of these asset names that exists, in the first directory that
 * has it. Names are tried in order across ALL directories before the next
 * name, so a deployment carrying only the fallback art still gets the
 * fallback rather than nothing.
 */
function firstExisting(names: string[]): string | null {
  for (const name of names) {
    for (const dir of ASSET_DIRS) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** 1234.5 -> "1,234.50" with Indian digit grouping. */
export function inr(value: number): string {
  const fixed = Math.abs(value).toFixed(2);
  const [whole, paise] = fixed.split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${value < 0 ? '-' : ''}${grouped}.${paise}`;
}

/**
 * The TOTAL, as a whole number of rupees: 1800.68 -> "1,801".
 *
 * ONLY FOR THE FINAL PAYABLE FIGURE. Every other amount on a document --
 * line amounts, the sub total, the deduction, the GST rows -- keeps its
 * paise through `inr`, because they are the parts the total is made of and
 * rounding them would leave a column that does not add up to what it says.
 *
 * NOTHING IS RECOMPUTED FROM THIS. It is a way of printing the total, not a
 * new total: the stored amount, the amount a payment is recorded against and
 * every figure in the API are untouched, so the rounding cannot drift into a
 * balance.
 */
export function inrWhole(value: number): string {
  const whole = String(Math.abs(wholeRupees(value)));
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${value < 0 ? '-' : ''}${grouped}`;
}

/**
 * The SAME rounding as `inrWhole`, as a NUMBER rather than a string.
 *
 * It exists so a document that prints the rounded total can also state the
 * rounding it applied, without a second expression deciding what "rounded"
 * means. `inrWhole` is this function plus digit grouping, so the figure a
 * reader sees and the figure the Rounding line is derived from are the same
 * arithmetic — not two implementations that agree until one is edited.
 *
 * ≥ .50 goes UP, including on an even rupee: 10.50 -> 11, 11.50 -> 12,
 * 10.49 -> 10. (`Math.round` is already half-up for positives; the absolute
 * value keeps a negative behaving symmetrically rather than half-up toward
 * zero.)
 */
export function wholeRupees(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

/** "2026-08-21" -> "21-08-2026", the format the documents print. */
export function dmy(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** "2026-08-01" -> "01-Aug-2026", the readable form used in file names. */
export function dMonY(iso: string): string {
  const [y, m, d] = String(iso ?? '').split('-');
  const month = MONTHS[Number(m) - 1];
  return month ? `${d}-${month}-${y}` : String(iso ?? '');
}

/**
 * Everything a filesystem rejects, plus the control characters.
 *
 * `/ \ : * ? " < > |` are the reserved set on Windows; the rest are illegal
 * or invisible. Spaces become underscores separately, so the result is one
 * unbroken token that survives a shell, a URL and an email attachment.
 */
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*]/g;

/**
 * One component of a file name: readable, and safe on every platform.
 *
 * "The Taj, Mumbai" -> "The_Taj_Mumbai"
 */
export function safeFileNamePart(value: string | null | undefined): string {
  return (
    Array.from(String(value ?? ''))
      // Control characters, dropped by codepoint rather than by a regex
      // escape — an escape for these is easy to mangle into the literal byte
      // it stands for, which is a thing a source file must never contain.
      .filter((ch) => (ch.codePointAt(0) ?? 0) > 31)
      .join('')
  )
    .replace(INVALID_FILENAME_CHARS, '')
    // Commas and dots read as separators in a file name and a trailing dot is
    // rejected outright by Windows, so they go before the spaces are joined.
    .replace(/[.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/ /g, '_')
    // Long establishment names would otherwise push the period off the end of
    // what some mail clients show.
    .slice(0, 60)
    .replace(/_+$/, '');
}

/** "01-Aug-2026_to_15-Aug-2026" — the period, as a file-name component. */
export function periodFileNamePart(from: string, to: string): string {
  return `${dMonY(from)}_to_${dMonY(to)}`;
}
