import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import { query } from '../config/database';
import { searchItems, getServiceTypes, BusinessItem } from './businessCatalog.service';
import { addItem, setCartContext, clearCart, getCart } from './businessCart.service';
import { createOrder } from './businessOrder.service';
import { resolveSchedule } from './pickupSlot.service';

/**
 * TAKING AN ORDER BY TALKING, ON TOP OF THE ORDER SYSTEM THAT ALREADY EXISTS.
 *
 * This module turns a sentence into the SAME five things the manual order
 * screen collects -- item, quantity, service, laundry type, order type -- and
 * nothing else. It has no order table, no order status and no pricing of its
 * own: `confirmChatOrder` at the foot of this file fills the business's own
 * cart and calls `businessOrder.createOrder`, which is the function the
 * checkout screen calls. An order raised through the chat is therefore the
 * same row, with the same number, the same PENDING_APPROVAL status and the
 * same prices, as one raised by hand.
 *
 * NOTHING IS WRITTEN UNTIL CONFIRM. The draft lives in the request and the
 * reply -- the app holds it between turns -- so parsing, matching and picking
 * services touch no table at all. That is what makes "the order is created
 * only when Confirm Order is pressed" true by construction rather than by
 * remembering not to write.
 *
 * THE CATALOGUE IS THIS BUSINESS'S OWN. Every item and every service offered
 * comes from `searchItems` under the authenticated business's price scope, so
 * a word can only ever resolve to something this business is actually priced
 * for. Nothing is matched against a global item list.
 *
 * WHAT IT NEVER SAYS. The customer is told "this item is not available", not
 * why -- no mention of price lists, business ids, catalogues or the fact that
 * availability differs between businesses. See `UNAVAILABLE_ITEM`.
 */

/* ===================================================================
 * THE DRAFT
 * =================================================================== */

export type LaundryType = 'hotel' | 'guest';
export type OrderType = 'standard' | 'quick';

export interface ChatDraftLine {
  /** The catalogue item, resolved against this business. */
  item_id: string;
  item_name: string;
  quantity: number;
  /** Null until the customer has chosen, when there is a choice to make. */
  service_code: string | null;
  service_name: string | null;
  /** What to offer. One entry means it was settled without asking. */
  service_options: Array<{ code: string; name: string }>;
}

export interface ChatOrderDraft {
  laundry_type: LaundryType | null;
  order_type: OrderType | null;
  /** A guest order says which room, or that it is staff laundry. */
  guest_for: 'ROOM' | 'STAFF' | null;
  guest_room_number: string | null;
  guest_staff_details: string | null;
  lines: ChatDraftLine[];
}

/** What the app has to do next, so it knows which control to show. */
export type ChatOrderStep =
  | 'laundry_type'
  | 'items'
  | 'service'
  | 'guest_detail'
  | 'order_type'
  | 'summary';

export interface ChatOrderReply {
  draft: ChatOrderDraft;
  /** What Swachham says, as one bubble. */
  reply: string;
  /** Which question is outstanding. */
  step: ChatOrderStep;
  /** Lines still waiting on a service choice, in the order to ask. */
  pending_service: ChatDraftLine[];
  /** Anything that could not be honoured, worded for a customer. */
  notices: string[];
  /**
   * False when the message was not about an order at all and no order is
   * being built. The app then hands it to the ordinary assistant instead,
   * so "how do I book a pickup?" is still answered as it always was.
   */
  understood: boolean;
}

export const EMPTY_DRAFT: ChatOrderDraft = {
  laundry_type: null,
  order_type: null,
  guest_for: null,
  guest_room_number: null,
  guest_staff_details: null,
  lines: [],
};

/* ===================================================================
 * WORDING
 *
 * Every customer-facing string is here, so the one rule that matters --
 * never describe the internals -- can be checked by reading one list.
 * =================================================================== */

const UNAVAILABLE_ITEM = (name: string) => `Sorry, ${name} is not available.`;
const UNAVAILABLE_SERVICE = 'Sorry, this service is not available for this item.';
const NO_QUANTITY = (name: string) => `How many ${name} would you like?`;
const BAD_QUANTITY = 'Please provide a valid quantity.';
const NOT_UNDERSTOOD =
  "Sorry, I couldn't understand the order. Please tell me the item and how many.";
const UNKNOWN_ITEM = "Sorry, I couldn't identify the item. Please say the item name again.";
const ASK_LAUNDRY = 'Is this Guest Laundry or Hotel Laundry?';
const ASK_ROOM = 'Which room is it for? You can also say Staff Laundry.';
const ASK_ORDER_TYPE = 'Regular Order or Quick Order?';

/* ===================================================================
 * NUMBERS
 * =================================================================== */

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  // What speech-to-text tends to produce for the same words.
  to: 2, too: 2, for: 4, free: 3, tree: 3, ate: 8, won: 1,
};

/**
 * "twenty five" -> 25, "3" -> 3, "a" -> 1.
 *
 * Spoken numbers arrive as words and as digits in the same sentence, and a
 * transcriber writes "twenty five" rather than "twentyfive", so the pair has
 * to be added. Anything else is null -- NOT a guess, because a quantity
 * guessed wrong is an order placed wrong.
 */
function readNumber(tokens: string[]): number | null {
  let total = 0;
  let seen = false;
  for (const token of tokens) {
    if (/^\d+$/.test(token)) {
      total += Number(token);
      seen = true;
      continue;
    }
    const word = NUMBER_WORDS[token];
    if (word === undefined) return seen ? total : null;
    total = word === 100 ? Math.max(total, 1) * 100 : total + word;
    seen = true;
  }
  return seen ? total : null;
}

/* ===================================================================
 * TEXT
 * =================================================================== */

/** Lowercased, punctuation dropped, `&` spoken out. */
function normalise(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Crude but reliable singularisation for English item names. */
function singular(word: string): string {
  if (word.length > 3 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('ses')) return word.slice(0, -2);
  if (word.length > 2 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/**
 * Words that carry no meaning in an order and would otherwise score as a
 * match -- "piece of shirt" must not match an item called "Piece".
 */
const NOISE = new Set([
  'i', 'we', 'want', 'need', 'would', 'like', 'please', 'can', 'you', 'add',
  'give', 'me', 'take', 'put', 'get', 'send', 'make', 'it', 'the', 'a', 'an',
  'of', 'for', 'and', 'also', 'plus', 'with', 'my', 'some', 'piece', 'pieces',
  'pair', 'pairs', 'pc', 'pcs', 'no', 'nos', 'kg', 'order', 'laundry', 'under',
  'to', 'in', 'on', 'is', 'are', 'please', 'kindly', 'set', 'change', 'make',
]);

/**
 * Words customers use that are not what the catalogue calls the thing.
 *
 * DELIBERATELY SMALL AND ONE-WAY. This expands what a phrase may be compared
 * against; it never decides the answer. The expansion still has to match an
 * item this business is priced for, so a synonym for something the business
 * does not offer resolves to nothing, exactly as the raw word would.
 */
const SYNONYMS: Record<string, string[]> = {
  pant: ['trouser'], pants: ['trouser'], trouser: ['pant'], trousers: ['pant'],
  bedsheet: ['bed sheet', 'sheet'], bedsheets: ['bed sheet', 'sheet'],
  tshirt: ['t shirt'], tee: ['t shirt'],
  jeans: ['jean'], napkin: ['serviette'],
  cloth: ['clothes'], quilt: ['duvet'], blanket: ['blanket'],
  pillowcase: ['pillow cover'], pillowcases: ['pillow cover'],
};

/* ===================================================================
 * SERVICES
 * =================================================================== */

/**
 * How a customer says a service, mapped to the catalogue's code.
 *
 * NOT A LIST OF THE SERVICES THAT EXIST. It only recognises the words; which
 * services an item actually offers is read from the catalogue every time, so
 * adding a service to an item needs no change here, and a service recognised
 * below but not offered for the item is refused rather than applied.
 */
const SERVICE_PHRASES: Array<{ code: string; phrases: string[] }> = [
  { code: 'dry_clean', phrases: ['dry clean', 'dry cleaning', 'dry cleaned', 'drycleaning', 'dryclean', 'dc'] },
  { code: 'wash_iron', phrases: ['wash and iron', 'washing and ironing', 'wash iron', 'washed and ironed', 'iron'] },
  { code: 'wash_fold', phrases: ['wash and fold', 'washing and folding', 'wash fold', 'washed and folded', 'fold'] },
];

/**
 * Every service phrase, longest first.
 *
 * THE ORDER MATTERS WHEN STRIPPING. Taking "dry clean" out of "dry cleaning"
 * leaves "ing" behind, which then reads as part of the item's name. Removing
 * the longest form first means the whole phrase goes.
 */
const SERVICE_PHRASES_LONGEST_FIRST: Array<{ code: string; phrase: string }> = SERVICE_PHRASES
  .flatMap((entry) => entry.phrases.map((phrase) => ({ code: entry.code, phrase })))
  .sort((a, b) => b.phrase.length - a.phrase.length);

/** The service a phrase names, or null. Longest phrase wins. */
function serviceCodeIn(text: string): string | null {
  for (const { code, phrase } of SERVICE_PHRASES_LONGEST_FIRST) {
    if (text.includes(phrase)) return code;
  }
  return null;
}

/** The same phrases taken out, so what is left is the item. */
function stripServicePhrases(text: string): string {
  let rest = text;
  for (const { phrase } of SERVICE_PHRASES_LONGEST_FIRST) {
    rest = rest.split(phrase).join(' ');
  }
  return rest;
}

/* ===================================================================
 * ITEM MATCHING
 * =================================================================== */

export interface ItemMatch {
  item: BusinessItem;
  score: number;
}

/**
 * The best catalogue items for a spoken phrase, best first.
 *
 * SCORED, NOT GUESSED. An exact name wins outright; a singular/plural or
 * synonym form is next; a phrase that merely shares a word with an item scores
 * low and is only ever offered as a clarification, never chosen. A phrase that
 * matches nothing returns nothing -- the answer to an unknown word is "not
 * available", never the nearest thing on the list.
 */
/*
 * EXPORTED for the scan flow, which matches the same way against the same
 * catalogue. A photographed order and a typed one must resolve "2 bath
 * towels" to the same catalogue row, and a second matcher is how they would
 * come to disagree.
 */
export function matchItems(phrase: string, catalogue: BusinessItem[]): ItemMatch[] {
  const words = normalise(phrase).split(' ').filter((w) => w && !NOISE.has(w));
  if (words.length === 0) return [];

  const forms = new Set<string>();
  const add = (value: string) => {
    const clean = normalise(value);
    if (clean) forms.add(clean);
  };
  add(words.join(' '));
  add(words.map(singular).join(' '));
  for (const word of words) {
    add(word);
    add(singular(word));
    for (const synonym of SYNONYMS[word] ?? []) add(synonym);
    for (const synonym of SYNONYMS[singular(word)] ?? []) add(synonym);
  }

  const singularWords = words.map(singular);
  const out: ItemMatch[] = [];

  for (const item of catalogue) {
    const name = normalise(item.name);
    const nameWords = name.split(' ').filter(Boolean);
    const nameSingular = nameWords.map(singular).join(' ');

    let score = 0;
    if (forms.has(name) || forms.has(nameSingular)) {
      score = 100;
    } else {
      // Every word of the item's name was said, in any order: "bed sheet
      // double" finds "Double Bed Sheet".
      const allPresent = nameWords.every((w) => singularWords.includes(singular(w)));
      const shared = nameWords.filter((w) => singularWords.includes(singular(w))).length;
      if (allPresent) score = 80 - nameWords.length;
      else if (shared > 0) score = 30 + shared * 5 - nameWords.length;
      // A form that is contained in the item's name, e.g. "towel" in
      // "Bath Towel". Weak on purpose: several items may contain it.
      else if ([...forms].some((f) => f.length > 2 && nameSingular.includes(f))) score = 25;
    }
    if (score > 0) out.push({ item, score });
  }

  return out.sort((a, b) => (b.score === a.score ? a.item.name.localeCompare(b.item.name) : b.score - a.score));
}

/** Confident enough to act on without asking. */
const CONFIDENT = 60;

/* ===================================================================
 * PARSING A SENTENCE
 * =================================================================== */

export interface ParsedItem {
  itemText: string;
  quantity: number | null;
  requestedService: string | null;
}

export interface ParsedMessage {
  /** What the customer wants done. */
  intent: 'add' | 'remove' | 'set_quantity' | 'set_service' | 'unknown';
  items: ParsedItem[];
  /** For a bare answer -- "dry clean", "guest", "quick". */
  service: string | null;
  laundryType: LaundryType | null;
  orderType: OrderType | null;
}

const REMOVE_WORDS = /\b(remove|delete|cancel|drop|take off|without)\b/;
const CHANGE_WORDS = /\b(change|make it|make the|update|instead|actually|correct)\b/;

/**
 * A sentence, read.
 *
 * Splits on the words people join requests with -- "and", "plus", commas --
 * then reads each piece for a number, an item phrase and a service. The pieces
 * are independent, which is what lets "two shirts under dry clean and five
 * towels under wash and fold" carry a different service on each.
 */
export function parseOrderMessage(raw: string): ParsedMessage {
  const text = normalise(raw);
  const out: ParsedMessage = {
    intent: 'add', items: [], service: null, laundryType: null, orderType: null,
  };
  if (!text) {
    out.intent = 'unknown';
    return out;
  }

  // Bare answers to the questions the flow asks.
  if (/\bguest\b/.test(text)) out.laundryType = 'guest';
  else if (/\bhotel\b/.test(text)) out.laundryType = 'hotel';
  if (/\bquick\b/.test(text) || /\b2x\b/.test(text) || /\bexpress\b/.test(text)) out.orderType = 'quick';
  else if (/\bregular\b/.test(text) || /\bstandard\b/.test(text) || /\bnormal\b/.test(text)) out.orderType = 'standard';
  out.service = serviceCodeIn(text);

  if (REMOVE_WORDS.test(text)) out.intent = 'remove';
  else if (CHANGE_WORDS.test(text)) out.intent = 'set_quantity';

  /*
   * SPLIT ON THE JOINING WORDS, not on every "and": "wash and iron" and
   * "wash and fold" are service names with an "and" inside them, so they are
   * masked before the split and restored after. Splitting them apart turned
   * "five towels for wash and fold" into a request for "fold".
   */
  const masked = text
    .replace(/wash and iron/g, 'wash_iron_svc')
    .replace(/wash and fold/g, 'wash_fold_svc')
    .replace(/washing and ironing/g, 'wash_iron_svc')
    .replace(/washing and folding/g, 'wash_fold_svc');

  const pieces = masked
    .split(/\s*(?:,|\band\b|\bplus\b|\balso\b|\bthen\b)\s*/)
    .map((p) => p.replace(/wash_iron_svc/g, 'wash and iron').replace(/wash_fold_svc/g, 'wash and fold'))
    .map((p) => p.trim())
    .filter(Boolean);

  for (const piece of pieces) {
    /*
     * A PIECE THAT IS PURELY AN ANSWER IS NOT AN ITEM.
     *
     * "hotel laundry" and "regular order" leave the words "hotel" and
     * "regular" behind once the noise is stripped, and those were then
     * looked up as items and declined -- so answering a question produced
     * "Sorry, hotel is not available" beside the right answer. A piece that
     * names a laundry type or an order type and carries NO quantity is that
     * answer and nothing else. With a quantity it is still an item, so
     * "3 hotel towels" is unaffected.
     */
    const answersLaundry = /\b(hotel|guest)\b/.test(piece);
    const answersOrderType = /\b(regular|standard|normal|quick|express|2x)\b/.test(piece);
    const hasDigitOrNumberWord = piece
      .split(' ')
      .some((t) => /^\d+$/.test(t) || (NUMBER_WORDS[t] !== undefined && t !== 'a' && t !== 'an'));
    if ((answersLaundry || answersOrderType) && !hasDigitOrNumberWord) continue;

    const service = serviceCodeIn(piece);
    // The service words are taken out before the item is read, so "dry clean"
    // cannot be mistaken for part of the item's name.
    const rest = stripServicePhrases(piece);

    const tokens = rest.split(' ').filter(Boolean);
    // The number may be written or spoken, and may run over two words.
    let quantity: number | null = null;
    const itemTokens: string[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const run: string[] = [];
      let j = i;
      while (j < tokens.length && (/^\d+$/.test(tokens[j]) || NUMBER_WORDS[tokens[j]] !== undefined)) {
        run.push(tokens[j]);
        j += 1;
      }
      /*
       * A number is a quantity wherever it falls -- "make the shirts 5" puts
       * it last. The ONE exception is a bare "a"/"an", which is a quantity
       * only in front of the thing it counts ("add a shirt"), never trailing.
       */
      const bareArticle = run.length === 1 && (run[0] === 'a' || run[0] === 'an');
      if (run.length > 0 && quantity === null && (!bareArticle || j < tokens.length)) {
        quantity = readNumber(run);
        i = j - 1;
        continue;
      }
      itemTokens.push(tokens[i]);
    }

    const itemText = itemTokens.filter((t) => !NOISE.has(t)).join(' ').trim();
    if (itemText) {
      out.items.push({ itemText, quantity, requestedService: service });
    }
  }

  /*
   * IS THIS AN ORDER AT ALL?
   *
   * Any sentence leaves words behind once the numbers and the noise are
   * taken out, so "hello there" would otherwise be read as a request for an
   * item called "hello" and answered with "hello is not available". A piece
   * only counts as an order when something marks it as one: a quantity, a
   * service, or one of the words people actually order with. A bare service
   * or a bare Guest/Quick is an ANSWER to a question already asked, so it is
   * not unknown either.
   */
  const ORDER_VERBS = /\b(want|need|add|give|take|send|order|put|like|get|make|change|remove|delete)\b/;
  const looksLikeAnOrder =
    ORDER_VERBS.test(text) || out.items.some((item) => item.quantity !== null);
  if (out.intent === 'add' && !looksLikeAnOrder && !out.service && !out.laundryType && !out.orderType) {
    out.intent = 'unknown';
    out.items = [];
  }
  if (out.items.length === 0 && out.intent === 'add') {
    if (!out.service && !out.laundryType && !out.orderType) out.intent = 'unknown';
  }
  if (out.items.length > 0 && out.intent === 'set_quantity') {
    // "make the shirts 5" names an item and a number, which is a quantity
    // change; "change the towel service to dry clean" names a service.
    if (out.service && out.items.every((i) => i.quantity === null)) out.intent = 'set_service';
  }
  return out;
}

/* ===================================================================
 * RESOLVING AGAINST THIS BUSINESS
 * =================================================================== */

/** The business behind the signed-in user. Never taken from the request. */
export async function businessIdFor(businessUserId: string): Promise<string> {
  const owner = await query<{ business_id: string }>(
    `SELECT business_id FROM business_users WHERE id = ?`,
    [businessUserId]
  );
  if (!owner.rows[0]) throw new AppError('Business account not found', 404);
  return String(owner.rows[0].business_id);
}

/** code -> the name the catalogue gives it, e.g. wash_iron -> "Wash & Iron". */
export async function serviceNames(): Promise<Map<string, string>> {
  const rows = await getServiceTypes();
  return new Map(rows.map((row) => [row.code, row.name]));
}

export function optionsFor(item: BusinessItem, names: Map<string, string>) {
  return item.service_types.map((code) => ({ code, name: names.get(code) ?? code }));
}

/**
 * One turn of the conversation.
 *
 * Reads the message, applies it to the draft it was given, and says what is
 * still missing. Writes nothing: the draft goes back to the app and comes
 * again with the next message.
 */
export async function advanceChatOrder(
  businessUserId: string,
  message: string,
  incoming: ChatOrderDraft | null
): Promise<ChatOrderReply> {
  const draft: ChatOrderDraft = {
    ...EMPTY_DRAFT,
    ...(incoming ?? {}),
    lines: (incoming?.lines ?? []).map((line) => ({ ...line })),
  };
  const parsed = parseOrderMessage(message);
  const notices: string[] = [];

  if (parsed.laundryType && parsed.laundryType !== draft.laundry_type) {
    /*
     * THE CATALOGUE DEPENDS ON THE LAUNDRY TYPE, so changing it after items
     * were matched would leave lines resolved against the wrong one -- a
     * towel is Wash & Fold under Guest and Wash & Iron under Hotel. The
     * lines are re-resolved below rather than kept.
     */
    draft.laundry_type = parsed.laundryType;
    if (draft.guest_for && parsed.laundryType === 'hotel') {
      draft.guest_for = null;
      draft.guest_room_number = null;
      draft.guest_staff_details = null;
    }
  }
  if (parsed.orderType) draft.order_type = parsed.orderType;

  /*
   * THE LAUNDRY TYPE IS ASKED FIRST, which is not the order the brief lists
   * it in. It has to be: this business's items, and the services each item
   * offers, are both read per laundry type, so there is no catalogue to match
   * a word against until it is known.
   */
  if (!draft.laundry_type) {
    return reply(draft, ASK_LAUNDRY, 'laundry_type', notices);
  }

  const businessId = await businessIdFor(businessUserId);
  const catalogue = await searchItems({ scope: { businessId, laundryType: draft.laundry_type } });
  const names = await serviceNames();

  // Lines carried over from before a laundry-type change are re-resolved
  // against the catalogue that now applies.
  for (const line of draft.lines) {
    const live = catalogue.find((item) => String(item.id) === String(line.item_id));
    if (!live) {
      notices.push(UNAVAILABLE_ITEM(line.item_name));
      line.quantity = 0;
      continue;
    }
    line.service_options = optionsFor(live, names);
    if (line.service_code && !live.service_types.includes(line.service_code)) {
      line.service_code = null;
      line.service_name = null;
    }
  }
  draft.lines = draft.lines.filter((line) => line.quantity > 0);

  /* ---- Guest room / staff, when that is what was asked ---- */
  if (draft.laundry_type === 'guest' && !draft.guest_for && draft.lines.length > 0) {
    const text = normalise(message);
    if (/\bstaff\b/.test(text)) {
      draft.guest_for = 'STAFF';
      draft.guest_staff_details = message.trim().slice(0, 255);
    } else {
      const room = text.match(/\broom\s*(?:no\.?|number)?\s*([a-z0-9-]{1,10})\b/) || text.match(/^([0-9]{1,6})$/);
      if (room) {
        draft.guest_for = 'ROOM';
        draft.guest_room_number = room[1].toUpperCase();
      }
    }
  }

  /* ---- Apply the message to the draft ---- */
  if (parsed.intent === 'remove' && parsed.items.length > 0) {
    for (const wanted of parsed.items) {
      const matches = matchItems(wanted.itemText, catalogue);
      const target = matches[0];
      const before = draft.lines.length;
      if (target) {
        draft.lines = draft.lines.filter((l) => String(l.item_id) !== String(target.item.id));
      }
      if (draft.lines.length === before) notices.push(`${wanted.itemText} is not on the order.`);
    }
  } else if (parsed.items.length > 0) {
    for (const wanted of parsed.items) {
      const matches = matchItems(wanted.itemText, catalogue);
      if (matches.length === 0) {
        notices.push(UNAVAILABLE_ITEM(wanted.itemText));
        continue;
      }
      if (matches[0].score < CONFIDENT) {
        // Several things it could be, or nothing it clearly is. Asked, never
        // picked: an order for the wrong item is worse than one more question.
        const top = matches.slice(0, 3).map((m) => m.item.name);
        notices.push(
          top.length > 1
            ? `Did you mean ${top.slice(0, -1).join(', ')} or ${top[top.length - 1]}?`
            : `Did you mean ${top[0]}?`
        );
        continue;
      }
      const item = matches[0].item;
      const options = optionsFor(item, names);

      // The service the customer named, if the item offers it.
      let code: string | null = null;
      const asked = wanted.requestedService ?? (parsed.items.length === 1 ? parsed.service : null);
      if (asked) {
        if (item.service_types.includes(asked)) code = asked;
        else notices.push(UNAVAILABLE_SERVICE);
      }
      // One service is not a choice; it is settled without asking.
      if (!code && options.length === 1) code = options[0].code;

      const existing = draft.lines.find((l) => String(l.item_id) === String(item.id));
      if (wanted.quantity !== null && (!Number.isInteger(wanted.quantity) || wanted.quantity < 1)) {
        notices.push(BAD_QUANTITY);
        continue;
      }
      if (existing) {
        // "make the shirts 5" sets it; "add 2 shirts" adds to it.
        existing.quantity =
          parsed.intent === 'set_quantity' || wanted.quantity === null
            ? wanted.quantity ?? existing.quantity
            : existing.quantity + (wanted.quantity ?? 0);
        existing.service_options = options;
        if (code) {
          existing.service_code = code;
          existing.service_name = names.get(code) ?? code;
        }
        continue;
      }
      if (wanted.quantity === null) {
        notices.push(NO_QUANTITY(item.name));
        continue;
      }
      draft.lines.push({
        item_id: String(item.id),
        item_name: item.name,
        quantity: wanted.quantity,
        service_code: code,
        service_name: code ? names.get(code) ?? code : null,
        service_options: options,
      });
    }
  } else if (parsed.service) {
    /*
     * A BARE SERVICE ANSWERS THE QUESTION THAT WAS ASKED. "Dry clean" on its
     * own means the line the flow is currently asking about -- that is what
     * keeps the conversation from making the customer repeat the item.
     */
    const waiting = draft.lines.find((l) => !l.service_code);
    if (waiting) {
      if (waiting.service_options.some((o) => o.code === parsed.service)) {
        waiting.service_code = parsed.service;
        waiting.service_name = names.get(parsed.service) ?? parsed.service;
      } else {
        notices.push(UNAVAILABLE_SERVICE);
      }
    }
  } else if (parsed.intent === 'unknown' && draft.lines.length === 0) {
    /*
     * Not an order, and none is being built -- so this is an ordinary
     * question. `understood: false` sends it to the assistant that answers
     * those, which is what keeps the chat working as it always did.
     */
    return reply(draft, NOT_UNDERSTOOD, 'items', notices, false);
  }

  return reply(draft, '', nextStep(draft), notices);
}

/** Which question is outstanding, in the order the flow asks them. */
function nextStep(draft: ChatOrderDraft): ChatOrderStep {
  if (!draft.laundry_type) return 'laundry_type';
  if (draft.lines.length === 0) return 'items';
  if (draft.lines.some((l) => !l.service_code)) return 'service';
  if (draft.laundry_type === 'guest' && !draft.guest_for) return 'guest_detail';
  if (!draft.order_type) return 'order_type';
  return 'summary';
}

function reply(
  draft: ChatOrderDraft,
  text: string,
  step: ChatOrderStep,
  notices: string[],
  understood = true
): ChatOrderReply {
  const pending = draft.lines.filter((l) => !l.service_code);
  let say = text;
  if (!say) {
    if (step === 'items') say = 'What would you like to send?';
    else if (step === 'service') say = `Which service for ${pending[0].item_name}?`;
    else if (step === 'guest_detail') say = ASK_ROOM;
    else if (step === 'order_type') say = ASK_ORDER_TYPE;
    else say = 'Here is your order. Please check it and confirm.';
  }
  return { draft, reply: say, step, pending_service: pending, notices, understood };
}

/* ===================================================================
 * CONFIRM — THE EXISTING ORDER FLOW, NOTHING ELSE
 * =================================================================== */

/**
 * Places the drafted order.
 *
 * THROUGH THE SAME FUNCTIONS THE CHECKOUT SCREEN CALLS, in the same order:
 * the cart context is set, the lines are added to this business's own cart,
 * and `businessOrder.createOrder` turns that cart into the order. There is no
 * second insert, no second status and no pricing here -- `createOrder`
 * resolves every rate from `business_price_list` for this business and
 * laundry type and applies the Quick multiplier itself, exactly as it does
 * for an order placed by hand. The row that comes out is indistinguishable
 * from a manual one.
 *
 * REVALIDATED FROM SCRATCH. The draft arrives from the app and is therefore
 * untrusted: every item is looked up again in this business's catalogue and
 * every service checked against that item before anything is written. A draft
 * naming another business's item resolves to nothing and is refused.
 *
 * THE CART IS LEFT AS IT WAS FOUND when it already had something in it: the
 * chat refuses rather than quietly throwing away an order someone was part
 * way through building on the ordering screen.
 */
export async function confirmChatOrder(
  businessUserId: string,
  draft: ChatOrderDraft,
  placedByMobile?: string
): Promise<{ id: string; order_number: string; status: string }> {
  if (!draft || !Array.isArray(draft.lines) || draft.lines.length === 0) {
    throw new AppError('Please add at least one item before confirming.', 400);
  }
  if (draft.laundry_type !== 'hotel' && draft.laundry_type !== 'guest') {
    throw new AppError('Please choose Guest Laundry or Hotel Laundry.', 400);
  }
  if (draft.order_type !== 'standard' && draft.order_type !== 'quick') {
    throw new AppError('Please choose Regular Order or Quick Order.', 400);
  }

  const businessId = await businessIdFor(businessUserId);
  const catalogue = await searchItems({ scope: { businessId, laundryType: draft.laundry_type } });

  // Resolved again here, against this business, so nothing the app sent is
  // taken on trust -- not the item, not the service, not the quantity.
  const lines = draft.lines.map((line) => {
    const item = catalogue.find((candidate) => String(candidate.id) === String(line.item_id));
    if (!item) throw new AppError(UNAVAILABLE_ITEM(line.item_name || 'That item'), 400);
    const quantity = Number(line.quantity);
    if (!Number.isInteger(quantity) || quantity < 1) throw new AppError(BAD_QUANTITY, 400);
    const code = String(line.service_code ?? '');
    if (!code || !item.service_types.includes(code)) throw new AppError(UNAVAILABLE_SERVICE, 400);
    return { itemId: String(item.id), quantity, code };
  });

  const existing = await getCart(businessUserId);
  if (existing.items.length > 0) {
    throw new AppError(
      'You already have items in your cart. Please place or clear that order first.',
      409
    );
  }

  await setCartContext(businessUserId, draft.laundry_type, draft.order_type);
  for (const line of lines) {
    await addItem(businessUserId, line.itemId, line.quantity, line.code);
  }

  try {
    /*
     * No pickup or delivery is sent, which is what the checkout screens send
     * too -- neither offers a collection time any more and the Manager names
     * one on approval. `resolveSchedule` returns the same placeholder it
     * gives them.
     */
    const schedule = await resolveSchedule({});
    const order = await createOrder(businessUserId, schedule, placedByMobile, {
      guestLaundryFor: draft.guest_for,
      guestRoomNumber: draft.guest_room_number,
      guestStaffDetails: draft.guest_staff_details,
    });
    logger.info(
      `[ChatOrder] ${order.order_number} placed from the assistant by business user ${businessUserId}`
    );
    return { id: String(order.id), order_number: order.order_number, status: String(order.status) };
  } catch (error) {
    /*
     * The cart was filled by this call and the order did not happen, so it is
     * emptied again: leaving the lines behind would show the customer an
     * order on the ordering screen that they never placed.
     */
    await clearCart(businessUserId).catch(() => undefined);
    throw error;
  }
}
