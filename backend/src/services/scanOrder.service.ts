import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import { searchItems, BusinessItem } from './businessCatalog.service';
import {
  parseOrderMessage,
  matchItems,
  businessIdFor,
  serviceNames,
  optionsFor,
  ChatDraftLine,
  ChatOrderDraft,
  LaundryType,
  OrderType,
} from './chatOrder.service';
import { decodeImage, recogniseText } from './ocr.service';

/**
 * ===================================================================
 * SCAN ORDER — a photographed laundry list, read into a draft
 * ===================================================================
 *
 * NO SECOND ORDER SYSTEM, AND NO SECOND MATCHER. This file turns an image
 * into a DRAFT and stops. The draft is the same `ChatOrderDraft` the
 * assistant builds, the items are matched by the same `matchItems` against
 * the same `searchItems` catalogue, and confirming it calls the same
 * `confirmChatOrder` — which re-resolves every line against the business's
 * own catalogue before it fills the real cart and calls the real
 * `createOrder`.
 *
 * So a scanned order and a typed one become the same order row, by the same
 * code, and there is nothing here that could let them diverge. The only new
 * ideas are "read the image" and "say how sure each line is".
 *
 * ============================================================
 * NOTHING IS ORDERED FROM WHAT THE CAMERA SAW
 * ============================================================
 *
 * This endpoint WRITES NOTHING. No order, no cart, no row of any kind — it
 * reads the catalogue and answers with a draft. The business reviews that
 * draft, corrects it, and confirms, and the confirmation is a separate call.
 * That is not politeness: OCR misreads handwriting, especially digits, so a
 * flow that placed the order it thought it saw would place wrong orders.
 *
 * ============================================================
 * CONFIDENCE, AND WHY IT IS A FLAG AND NOT A FILTER
 * ============================================================
 *
 * Every line comes back with how it was resolved. A line the matcher is
 * unsure of is INCLUDED and flagged, never dropped: a missing line is
 * invisible on a review screen, and the one thing worse than a wrong
 * quantity is a garment nobody notices was left out.
 */

/** How sure the matcher is about one line, for the review screen. */
export type LineConfidence =
  /** An unambiguous catalogue match with a quantity. Nothing to decide. */
  | 'matched'
  /** Matched, but the quantity could not be read. Defaults to 1. */
  | 'quantity_unclear'
  /** Matched, but the item offers several services and none was named. */
  | 'service_unclear'
  /** Several catalogue items fit the words. The alternatives travel with it. */
  | 'ambiguous'
  /** Nothing in this catalogue fits. Kept so the reviewer can see it. */
  | 'unmatched';

export interface ScannedLine extends ChatDraftLine {
  /** Exactly what the reader saw, so a reviewer can check against the page. */
  source_text: string;
  confidence: LineConfidence;
  /** Which photo this line came from, 1-based. */
  page: number;
  /** Why it is flagged, worded for the person correcting it. */
  note: string | null;
  /** Other catalogue items that fitted, for an ambiguous line. */
  alternatives: Array<{ item_id: string; item_name: string }>;
}

export interface ScanOrderResult {
  draft: ChatOrderDraft;
  lines: ScannedLine[];
  /** The raw text, shown under the review list so a reader can check it. */
  recognised_text: string;
  /** How many photos were read. */
  pages: number;
  /** How many lines need a human decision before this can be confirmed. */
  needs_review: number;
  notices: string[];
}

/** A line with no quantity on the page is one of the thing. */
const ASSUMED_QUANTITY = 1;

/**
 * How far below the best match a second one may score and still count as a
 * genuine alternative.
 *
 * Close scores mean the words fit two catalogue rows nearly as well — "towel"
 * against Bath Towel and Face Towel — and that is a choice for the reviewer,
 * not for the matcher. A clearly worse match is not an alternative, it is
 * noise, and listing it would make every line look uncertain.
 */
const AMBIGUITY_MARGIN = 0.15;

/**
 * The score below which a match is not trusted on its own.
 *
 * `matchItems` scores 100 for an exact name and roughly 25 for a word merely
 * contained in one. The assistant treats 60 as confident; the same figure is
 * used here so a scanned line and a typed one are believed to the same
 * degree.
 */
const CONFIDENT_SCORE = 60;

/**
 * How much of what was READ the matched name has to account for.
 *
 * THIS IS THE ONE THAT CATCHES A SILENT WRONG MATCH. A one-word catalogue
 * name matches any phrase containing that word and scores highly for it:
 * "unicorn saddle blanket" resolves to "Blanket" at 79, which is well above
 * any score threshold, with nothing to suggest two of the three words were
 * ignored. Ordering a Blanket because the page said something else is
 * exactly the failure a review screen exists to prevent, and it cannot be
 * prevented by a reviewer who was never told.
 *
 * So the line is also judged on COVERAGE: of the meaningful words read,
 * how many does the matched name explain? Two thirds leaves room for the
 * words people add round a garment — "white", "large", "no. 4" — while
 * still flagging a phrase that is mostly something else.
 */
const MIN_COVERAGE = 0.6;

/** Words that carry no meaning for matching, so they are not counted against it. */
const FILLER = new Set([
  'a', 'an', 'the', 'of', 'for', 'and', 'with', 'pcs', 'pc', 'pieces', 'piece',
  'no', 'nos', 'qty', 'item', 'items', 'x',
]);

/**
 * The share of the phrase's words that appear in the item's name.
 *
 * Deliberately simple — lowercase word overlap with a crude plural trim. It
 * is a confidence HINT that decides whether to ask a human, not a matcher;
 * `matchItems` remains the one place items are actually resolved.
 */
function coverage(phrase: string, itemName: string): number {
  const trim = (w: string) => w.replace(/[^a-z0-9]/g, '').replace(/s$/, '');
  const words = phrase.toLowerCase().split(/\s+/).map(trim)
    .filter((w) => w.length > 1 && !FILLER.has(w) && !/^\d+$/.test(w));
  if (words.length === 0) return 1;

  const nameWords = new Set(itemName.toLowerCase().split(/\s+/).map(trim));
  const explained = words.filter((w) => nameWords.has(w)).length;
  return explained / words.length;
}

/** The laundry type, as the request may word it. */
export function resolveLaundryType(value: unknown): LaundryType {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'hotel' || raw === 'guest') return raw;
  throw new AppError('Please choose Hotel Laundry or Guest Laundry.', 400);
}

/**
 * The order type.
 *
 * 'regular' and 'express' are what the scan screen shows; 'standard' and
 * 'quick' are what the order tables have always stored. Both spellings are
 * accepted and the stored one is returned, so the screen can say what the
 * operation says without renaming a column every reader depends on.
 */
export function resolveOrderType(value: unknown): OrderType {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'standard' || raw === 'regular') return 'standard';
  if (raw === 'quick' || raw === 'express') return 'quick';
  throw new AppError('Please choose a Regular or an Express order.', 400);
}


/* ===================================================================
 * READING ONE LINE OF A LAUNDRY LIST
 *
 * A written list is not a sentence, and the assistant's parser was built
 * for sentences. These two helpers cover the shapes a LIST uses that a
 * spoken request never does.
 * =================================================================== */

/**
 * A leading serial number, as a numbered list has.
 *
 * "3. Bath Towel 5" means five bath towels on row three, and reading the
 * leading 3 as the quantity is a WRONG ORDER rather than a missing one --
 * the worst kind of fault here, because it looks perfectly confident. Only
 * a short number followed by a dot or bracket is stripped, so "2 Bath
 * Towel" keeps its two.
 */
const LEADING_SERIAL = /^\s*\d{1,3}\s*[.)]\s+/;

/**
 * The quantity on a list line, which the sentence parser misses.
 *
 * WHY THIS EXISTS. `readNumber` walks tokens and stops at the first one
 * that is neither a digit nor a number word, so a separator defeats it:
 * "F&B Table Cloth - 5" reads as no quantity at all, and the line arrives
 * saying one. Lists are written with separators constantly -- a dash, a
 * colon, "x", "nos".
 *
 * A TRAILING AMOUNT IS NOT A QUANTITY. A list that carries rates reads
 * "Bath Towel 5 250" and the 250 is money. When more than one number
 * trails the item, the first is taken and the line is marked unsure,
 * because guessing silently between a count and a price is how a scan
 * orders two hundred and fifty towels.
 */
function readListQuantity(line: string): { quantity: number | null; unsure: boolean } {
  const body = line.replace(LEADING_SERIAL, '').trim();

  // "5 Bath Towel" -- a number at the front is unambiguous.
  const leading = body.match(/^(\d{1,4})\s+\D/);
  if (leading) return { quantity: Number(leading[1]), unsure: false };

  /*
   * Otherwise look at what trails the words. Separators and unit words are
   * dropped first so "- 5", ": 5", "x 5" and "5 nos" all read alike.
   */
  const tail = body
    .replace(/[‒-―]/g, '-')
    .replace(/(nos?|pcs?|pieces?|qty|quantity|x)/gi, ' ')
    .replace(/[-:=|,]+/g, ' ')
    .trim();

  const numbers = tail.match(/\d{1,4}(?:\.\d+)?/g);
  if (!numbers || numbers.length === 0) return { quantity: null, unsure: false };

  // Only numbers that come AFTER some letters are candidates; a bare row of
  // figures is a total line, not an item.
  if (!/[a-z]/i.test(tail)) return { quantity: null, unsure: false };

  const first = Math.round(Number(numbers[0]));
  if (!Number.isFinite(first) || first < 1) return { quantity: null, unsure: false };

  return { quantity: first, unsure: numbers.length > 1 };
}

/**
 * How many single-character edits separate two strings, capped.
 *
 * Standard Levenshtein, stopped once it exceeds `limit` so a long
 * catalogue is not walked to the end for names that cannot possibly match.
 */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
      if (row[j] < best) best = row[j];
    }
    if (best > limit) return limit + 1;
    prev = row;
  }
  return prev[b.length];
}

/**
 * The closest catalogue name to a phrase the matcher could not place.
 *
 * WHY A SECOND PASS. `matchItems` compares whole words, so one wrong
 * character defeats it entirely: Tesseract reads "Towel" as "Towe1" or
 * "Tovvel" often enough on a photographed page, and the line then comes
 * back as nothing at all rather than as the towel it plainly is.
 *
 * It runs ONLY where the word matcher found nothing, so it cannot override
 * a real match, and whatever it finds is returned FLAGGED -- a guess built
 * on a misreading is exactly the kind of line a person must confirm.
 *
 * The tolerance scales with the name's length, about one edit per five
 * characters, so short names stay strict: "Cap" and "Cup" are not the same
 * garment and must not be allowed to become one.
 */
function closestByShape(phrase: string, catalogue: BusinessItem[]): BusinessItem | null {
  const want = phrase.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (want.length < 4) return null;

  let best: { item: BusinessItem; distance: number } | null = null;
  for (const item of catalogue) {
    const have = item.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!have) continue;
    const limit = Math.max(1, Math.floor(Math.max(want.length, have.length) / 5));
    const distance = editDistance(want, have, limit);
    if (distance <= limit && (!best || distance < best.distance)) {
      best = { item, distance };
    }
  }
  return best ? best.item : null;
}

/**
 * One recognised line of the page, turned into a draft line.
 *
 * Returns null only for a piece of text that is not an order line at all —
 * a heading, a date, a signature. Everything that looks like it names a
 * garment comes back, matched or not.
 */
export function readLine(
  text: string,
  catalogue: BusinessItem[],
  names: Map<string, string>,
  /** Which photo this line came off, so a reviewer can find it again. */
  page: number = 1
): ScannedLine | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  /*
   * THE SAME PARSER THE ASSISTANT USES, on one line at a time. It already
   * knows how to find an item phrase and a service in a sentence, and how
   * to ignore the words people pad them with. The SERIAL is stripped first:
   * on a numbered list "3." is the row, and the parser would read it as a
   * quantity of three.
   */
  const body = trimmed.replace(LEADING_SERIAL, '').trim();
  const parsed = parseOrderMessage(body);
  const first = parsed.items[0];

  // Nothing that reads as an item: a heading, a total, a page number.
  if (!first || !first.itemText.trim()) return null;

  /*
   * THE QUANTITY, READ THE WAY A LIST WRITES IT. `readListQuantity` handles
   * the separators the sentence parser stops at; its answer wins, and the
   * parser's own reading is the fallback for the shapes it does know.
   */
  const fromList = readListQuantity(trimmed);
  const quantityRead = fromList.quantity !== null ? fromList.quantity : first.quantity;
  const quantity = quantityRead === null || quantityRead < 1 ? ASSUMED_QUANTITY : quantityRead;

  let matches = matchItems(first.itemText, catalogue);

  /*
   * NOTHING MATCHED ON WORDS — try on SHAPE before giving up.
   *
   * One misread character defeats word matching completely, and a
   * photographed page produces them steadily. A near-miss is returned
   * flagged rather than accepted, so the reviewer confirms what the reader
   * guessed.
   */
  let fuzzy: BusinessItem | null = null;
  if (matches.length === 0) {
    fuzzy = closestByShape(first.itemText, catalogue);
    if (fuzzy) matches = [{ item: fuzzy, score: 0 }];
  }

  /* ---- Nothing fits, on words or on shape ---- */
  if (matches.length === 0) {
    return {
      item_id: '',
      item_name: first.itemText.trim(),
      quantity,
      service_code: null,
      service_name: null,
      service_options: [],
      source_text: trimmed,
      page,
      confidence: 'unmatched',
      note: 'No item in your catalogue matches this. Choose one, or remove the line.',
      alternatives: [],
    };
  }

  const best = matches[0];
  const item = best.item;
  const options = optionsFor(item, names);

  /*
   * THE SERVICE. A service named on the page wins, but only if the item
   * actually offers it — a page asking for dry cleaning on an item that is
   * wash-and-fold only is a correction to make, not a service to invent.
   */
  const asked = first.requestedService ?? parsed.service;
  let serviceCode: string | null = null;
  if (asked && item.service_types.includes(asked)) {
    serviceCode = asked;
  } else if (options.length === 1) {
    // Only one thing it can be, so there is nothing to ask.
    serviceCode = options[0].code;
  }

  /* ---- Which flag, in the order a reviewer cares about ---- */
  const rivals = matches
    .slice(1)
    .filter((candidate) => candidate.score >= best.score - AMBIGUITY_MARGIN);

  let confidence: LineConfidence = 'matched';
  let note: string | null = null;

  const explained = coverage(first.itemText, item.name);

  if (fuzzy) {
    /*
     * MATCHED ON SHAPE, NOT ON WORDS. The reader saw something close to a
     * catalogue name and nothing exactly like one, which is what a misread
     * character looks like. Named both ways round so the reviewer can see
     * the guess and the evidence for it together.
     */
    confidence = 'ambiguous';
    note = `The page reads "${first.itemText.trim()}", which did not match anything exactly. `
      + `The closest item is ${item.name}. Please confirm or change it.`;
  } else if (fromList.unsure) {
    /*
     * MORE THAN ONE NUMBER TRAILED THE ITEM, so one of them is probably a
     * rate or an amount. The first was taken; a person decides.
     */
    confidence = 'quantity_unclear';
    note = `More than one number was read on this line, so the quantity is set to ${quantity}. `
      + 'Please check it.';
  } else if (best.score < CONFIDENT_SCORE || explained < MIN_COVERAGE) {
    /*
     * A WEAK MATCH IS FLAGGED EVEN WHEN IT IS THE ONLY ONE. Checked before
     * the ambiguity test below, because "the only thing that fitted barely
     * fitted" is a worse problem than "two things fitted" and must not be
     * hidden behind it.
     */
    confidence = 'ambiguous';
    note = `This line reads "${first.itemText.trim()}". `
      + `The closest item in your catalogue is ${item.name}. Please confirm or change it.`;
  } else if (rivals.length > 0) {
    confidence = 'ambiguous';
    note = `This could be ${[item.name, ...rivals.map((r) => r.item.name)].join(' or ')}. Please pick one.`;
  } else if (!serviceCode) {
    confidence = 'service_unclear';
    note = 'Choose a service for this item.';
  } else if (quantityRead === null) {
    confidence = 'quantity_unclear';
    note = `No quantity was read for this line, so it is set to ${ASSUMED_QUANTITY}. Please check it.`;
  } else if (asked && !item.service_types.includes(asked)) {
    confidence = 'service_unclear';
    note = 'The service written on the page is not available for this item. Please choose one.';
  }

  return {
    item_id: String(item.id),
    item_name: item.name,
    quantity,
    service_code: serviceCode,
    service_name: serviceCode ? (names.get(serviceCode) ?? serviceCode) : null,
    service_options: options,
    source_text: trimmed,
    page,
    confidence,
    note,
    alternatives: rivals.map((r) => ({ item_id: String(r.item.id), item_name: r.item.name })),
  };
}

/**
 * A photographed order, read into a draft for review.
 *
 * READS ONLY. See the note at the top: no order, no cart, nothing written.
 */
/** One photograph of the order, as the app sends it. */
export interface ScanImage {
  imageBase64: string;
  mimeType: string;
}

/**
 * How many photographs one order may be spread over.
 *
 * A written laundry list runs onto a second and third sheet often enough
 * that one photo is a limitation rather than a simplification. Six is past
 * any real list, and small enough that a mistaken multi-select cannot
 * occupy the reader for minutes.
 */
export const MAX_PAGES = 6;

export async function scanOrderImage(input: {
  businessUserId: string;
  laundryType: unknown;
  orderType: unknown;
  /** One or more photographs, read in the order they were taken. */
  images: ScanImage[];
}): Promise<ScanOrderResult> {
  const laundryType = resolveLaundryType(input.laundryType);
  const orderType = resolveOrderType(input.orderType);

  const photos = Array.isArray(input.images) ? input.images : [];
  if (photos.length === 0) {
    throw new AppError('Please attach a photo or a scan of the order.', 400);
  }
  if (photos.length > MAX_PAGES) {
    throw new AppError(`Please send at most ${MAX_PAGES} photos for one order.`, 400);
  }

  /*
   * EVERY PAGE IS DECODED BEFORE ANY IS READ, so an unusable fifth photo is
   * refused in a moment rather than after four slow OCR passes.
   */
  const decoded = photos.map((photo) => ({
    buffer: decodeImage(photo.imageBase64, photo.mimeType),
    mimeType: photo.mimeType,
  }));

  const notices: string[] = [];
  const texts: string[] = [];
  for (const page of decoded) {
    texts.push(await recogniseText(page.buffer, page.mimeType));
  }

  /*
   * A PAGE THAT READ AS NOTHING IS NAMED, not silently skipped: on a
   * three-sheet order the reviewer has to know WHICH sheet is missing from
   * the list below, or they will not know to photograph it again.
   */
  texts.forEach((pageText, index) => {
    if (!pageText.trim() && texts.length > 1) {
      notices.push(`No text could be read from photo ${index + 1}.`);
    }
  });

  const text = texts.join('\n');
  if (!text.trim()) {
    throw new AppError(
      'No text could be read from that image. Try a sharper, straighter photo in better light.',
      422
    );
  }

  /*
   * THE CATALOGUE THIS BUSINESS CAN ACTUALLY ORDER FROM, for the laundry
   * type they chose. Scoped exactly as the assistant and the ordering
   * screens scope it, so a scan cannot surface an item the business is not
   * priced for.
   */
  const businessId = await businessIdFor(input.businessUserId);
  const catalogue = await searchItems({ scope: { businessId, laundryType } });
  if (catalogue.length === 0) {
    throw new AppError(
      'No items are available for that laundry type on your account.',
      400
    );
  }
  const names = await serviceNames();

  /*
   * ONE LINE OF THE PAGE AT A TIME. A laundry list is a column of lines, and
   * reading it as one long sentence would let a quantity from one row attach
   * itself to the garment on the next.
   */
  const lines: ScannedLine[] = [];
  texts.forEach((pageText, index) => {
    for (const raw of pageText.split(/\r?\n/)) {
      const line = readLine(raw, catalogue, names, index + 1);
      if (line) lines.push(line);
    }
  });

  if (lines.length === 0) {
    throw new AppError(
      'Text was read from that image, but no laundry items were recognised in it. '
        + 'Check the photo shows the item list, or enter the order by hand.',
      422
    );
  }

  /*
   * THE SAME ITEM TWICE, ON ONE PAGE OR ACROSS TWO, is one line with the
   * quantities added:
   * a list that says "4 towels" near the top and "2 towels" near the bottom
   * is six towels, and two rows for one catalogue item would be rejected by
   * the cart anyway. Only confident, same-service matches are merged —
   * anything flagged stays separate so the reviewer sees both as written.
   */
  const merged: ScannedLine[] = [];
  for (const line of lines) {
    const twin = merged.find(
      (candidate) =>
        candidate.item_id
        && candidate.item_id === line.item_id
        && candidate.service_code === line.service_code
        && candidate.confidence === 'matched'
        && line.confidence === 'matched'
    );
    if (twin) {
      twin.quantity += line.quantity;
      twin.source_text = `${twin.source_text} / ${line.source_text}`;
    } else {
      merged.push(line);
    }
  }

  const needsReview = merged.filter((line) => line.confidence !== 'matched').length;
  if (needsReview > 0) {
    notices.push(
      `${needsReview} line${needsReview === 1 ? '' : 's'} need${needsReview === 1 ? 's' : ''} `
        + 'your attention before this order can be placed.'
    );
  }

  const draft: ChatOrderDraft = {
    laundry_type: laundryType,
    order_type: orderType,
    // A guest order still needs its room or staff detail. The review screen
    // asks for it; the scan has no way to know it and must not guess.
    guest_for: null,
    guest_room_number: null,
    guest_staff_details: null,
    lines: merged.map((line) => ({
      item_id: line.item_id,
      item_name: line.item_name,
      quantity: line.quantity,
      service_code: line.service_code,
      service_name: line.service_name,
      service_options: line.service_options,
    })),
  };

  logger.info(
    `[ScanOrder] business user ${input.businessUserId}: ${merged.length} line(s) read, `
      + `${needsReview} flagged`
  );

  return {
    draft,
    lines: merged,
    recognised_text: text,
    pages: decoded.length,
    needs_review: needsReview,
    notices,
  };
}
