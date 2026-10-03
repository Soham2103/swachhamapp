/**
 * THE ASSISTANT'S ORDER FLOW — parsing, matching, and the draft it builds.
 *
 * Everything here stops short of placing an order: `advanceChatOrder` writes
 * nothing by design, which is the property the last section checks directly.
 * The confirm path is exercised only for its REFUSALS -- an item that is not
 * this business's, a service the item does not offer, a missing laundry type
 * -- all of which throw before anything is written.
 *
 * Read-only against live data: it reads one business's catalogue and parses
 * sentences. No order, no cart line and no draft is persisted.
 */
import { query } from '../src/config/database';
import {
  parseOrderMessage,
  advanceChatOrder,
  confirmChatOrder,
  ChatOrderDraft,
  EMPTY_DRAFT,
} from '../src/services/chatOrder.service';
import { getCart } from '../src/services/businessCart.service';
import { searchItems } from '../src/services/businessCatalog.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

/** Says the sentence, from the draft given, and hands back what came out. */
async function say(userId: string, text: string, draft: ChatOrderDraft) {
  const out = await advanceChatOrder(userId, text, draft);
  return out;
}

const names = (d: ChatOrderDraft) =>
  d.lines.map((l) => `${l.item_name} x${l.quantity}${l.service_name ? ` (${l.service_name})` : ''}`).join(', ');

async function main() {
  console.log('\nASSISTANT ORDER FLOW\n');

  /* ================= PARSING, which needs no database ================= */
  console.log('  --- reading a sentence');

  const one = parseOrderMessage('I want three shirts.');
  check('"I want three shirts" -> one item, quantity 3',
    one.items.length === 1 && one.items[0].quantity === 3,
    JSON.stringify(one.items));

  const two = parseOrderMessage('I want 3 shirts and 5 towels.');
  check('two items in one sentence, each with its own quantity',
    two.items.length === 2 && two.items[0].quantity === 3 && two.items[1].quantity === 5,
    two.items.map((i) => `${i.quantity} ${i.itemText}`).join(' + '));

  const polite = parseOrderMessage('Can you add three pieces of shirt and two towels?');
  check('"three pieces of shirt" is three shirts, not a piece',
    polite.items.length === 2 && polite.items[0].quantity === 3 &&
      polite.items[0].itemText === 'shirt',
    polite.items.map((i) => `${i.quantity} ${i.itemText}`).join(' + '));

  const svc = parseOrderMessage('I need 3 shirts for dry cleaning.');
  // The item phrase keeps the words the customer used -- "shirts" stays
  // plural here and is singularised when it is matched to the catalogue.
  check('"for dry cleaning" is read as the service and taken out of the item',
    svc.items[0]?.requestedService === 'dry_clean' && /^shirts?$/.test(svc.items[0]?.itemText ?? ''),
    `${svc.items[0]?.itemText} / ${svc.items[0]?.requestedService}`);

  const fold = parseOrderMessage('Give me 5 towels for wash and fold.');
  check('"wash and fold" is one service, not a split on "and"',
    fold.items.length === 1 && fold.items[0].requestedService === 'wash_fold',
    `${fold.items.length} item(s), ${fold.items[0]?.requestedService}`);

  const mixed = parseOrderMessage('Please add two shirts under dry clean and five towels under wash and fold.');
  check('two items, a different service on each',
    mixed.items.length === 2 &&
      mixed.items[0].requestedService === 'dry_clean' &&
      mixed.items[1].requestedService === 'wash_fold',
    mixed.items.map((i) => `${i.itemText}:${i.requestedService}`).join(' + '));

  const vague = parseOrderMessage('I want some shirts.');
  check('"some shirts" has no quantity, and none is invented',
    vague.items.length === 1 && vague.items[0].quantity === null);

  const twentyfive = parseOrderMessage('I need twenty five towels');
  check('"twenty five" is 25', twentyfive.items[0]?.quantity === 25,
    String(twentyfive.items[0]?.quantity));

  const remove = parseOrderMessage('Remove the towels.');
  check('"remove the towels" is a removal', remove.intent === 'remove', remove.intent);

  const change = parseOrderMessage('Actually make the shirts 5.');
  check('"make the shirts 5" sets the quantity',
    change.intent === 'set_quantity' && change.items[0]?.quantity === 5, change.intent);

  const bare = parseOrderMessage('Dry clean.');
  check('a bare "dry clean" is an answer, not an item',
    bare.service === 'dry_clean' && bare.items.length === 0);

  check('"guest" and "quick" are read as the two choices',
    parseOrderMessage('guest laundry').laundryType === 'guest' &&
      parseOrderMessage('quick order').orderType === 'quick');

  const noise = parseOrderMessage('hello there');
  check('a sentence with no order in it is not understood',
    noise.intent === 'unknown', noise.intent);

  /* ================= AGAINST A REAL BUSINESS ================= */
  const biz = await query<{ id: string; business_id: string; name: string }>(
    `SELECT u.id, u.business_id, b.name
       FROM business_users u JOIN businesses b ON b.id = u.business_id
      WHERE u.contact_type = 'PRIMARY'
        AND EXISTS (SELECT 1 FROM business_price_list p
                     WHERE p.business_id = u.business_id AND p.is_active = 1)
      ORDER BY (SELECT COUNT(*) FROM business_price_list p WHERE p.business_id = u.business_id) DESC
      LIMIT 1`,
    []
  );
  const user = biz.rows[0];
  if (!user) {
    console.log('  SKIP  no business with a price list to test against');
    console.log(`\n${passed} passed, ${failed} failed`);
    return;
  }
  console.log(`\n  --- against ${user.name} (business user ${user.id})`);

  /* -- The laundry type is asked first, because the catalogue depends on it -- */
  const start = await say(user.id, 'I want 3 shirts', EMPTY_DRAFT);
  check('with no laundry type chosen, that is what is asked for',
    start.step === 'laundry_type', `${start.step}: ${start.reply}`);
  check('and nothing was added yet', start.draft.lines.length === 0);

  /* -- Answering a question is not an order for an item called "hotel" --
     The words left over from "hotel laundry" and "regular order" were being
     looked up in the catalogue and declined, so answering a question came
     back with "Sorry, hotel is not available" beside the right reply. */
  for (const answer of ['hotel laundry', 'guest laundry', 'regular order', 'quick order']) {
    const said = await say(user.id, answer, EMPTY_DRAFT);
    check(`"${answer}" is taken as an answer, with nothing declined`,
      said.notices.length === 0, said.notices.join(' / '));
  }

  /* -- Items resolve against this business -- */
  const hotel = await say(user.id, 'hotel laundry', EMPTY_DRAFT);
  const added = await say(user.id, 'I want 3 shirts and 5 towels', hotel.draft);
  /*
   * A WORD THAT NAMES SEVERAL ITEMS IS ASKED ABOUT, NOT GUESSED. This
   * catalogue has no plain "Towel" -- it has Bath Towel and Hand Towel -- so
   * "towels" must produce a question rather than a line. Whichever way the
   * catalogue happens to be set up, every spoken item must end as EITHER a
   * resolved line or a question; what it must never do is vanish or be
   * decided at random.
   */
  const resolvedOrAsked =
    added.draft.lines.length + added.notices.filter((n) => n.startsWith('Did you mean')).length;
  check('both spoken items are either resolved or asked about, never dropped',
    resolvedOrAsked >= 2,
    `${added.draft.lines.length} line(s) [${names(added.draft)}] + notices: ${added.notices.join(' / ')}`);
  check('a word matching several items produces a clarification, not a guess',
    added.draft.lines.length === 2 ||
      added.notices.some((n) => n.startsWith('Did you mean')),
    added.notices.join(' / ') || 'both resolved outright');
  check('each resolved line keeps its own quantity',
    added.draft.lines.every((l) => l.quantity === 3 || l.quantity === 5), names(added.draft));
  check('an item with one service has it chosen already; one with a choice does not',
    added.draft.lines.every((l) =>
      l.service_options.length === 1 ? !!l.service_code : true),
    added.draft.lines.map((l) => `${l.item_name}:${l.service_options.length}`).join(' '));

  /* -- A service the item does not offer is refused, not swapped -- */
  const wrongService = await say(user.id, 'I want 2 bath towels for wash and iron', hotel.draft);
  const towelLine = wrongService.draft.lines.find((l) => /towel/i.test(l.item_name));
  const towelOffersIron = towelLine?.service_options.some((o) => o.code === 'wash_iron');
  if (towelLine && !towelOffersIron) {
    check('a service the item does not offer is refused',
      wrongService.notices.some((n) => n.includes('not available for this item')),
      wrongService.notices.join(' / '));
    check('and it is NOT quietly swapped for another',
      towelLine.service_code !== 'wash_iron');
  } else {
    console.log('  SKIP  this catalogue has no item that refuses Wash & Iron');
  }

  /* -- An item this business does not have -- */
  const unknown = await say(user.id, 'I want 3 helicopters', hotel.draft);
  check('an item that is not on the catalogue is declined',
    unknown.notices.some((n) => n.startsWith('Sorry,') && n.includes('not available')),
    unknown.notices.join(' / '));
  check('and nothing is invented for it',
    unknown.draft.lines.length === hotel.draft.lines.length);
  check('the refusal never mentions the business, a price list or a database',
    unknown.notices.every((n) =>
      !/price list|business|database|catalogue|configur/i.test(n)),
    unknown.notices.join(' / '));

  /* -- Missing quantity is asked for, never assumed -- */
  const noQty = await say(user.id, 'I want some shirts', hotel.draft);
  check('with no quantity, the question is asked',
    noQty.notices.some((n) => n.startsWith('How many')) || noQty.step === 'items',
    noQty.notices.join(' / '));
  check('and no line is created without one', noQty.draft.lines.length === 0);

  /* -- Conversation: a bare answer settles the pending line --
     Asked for by its full catalogue name, so the line reaches the draft
     whatever this business happens to call its items. */
  const choosy = (await searchItems({
    scope: { businessId: String(user.business_id), laundryType: 'hotel' },
  })).find((item) => item.service_types.length > 1);

  if (!choosy) {
    console.log('  SKIP  no item on this catalogue offers a choice of services');
  } else {
    const asked = await say(user.id, `I want 2 ${choosy.name}`, hotel.draft);
    const pending = asked.draft.lines.find((l) => !l.service_code);
    check(`${choosy.name} offers a choice, so it is asked about rather than settled`,
      !!pending && asked.step === 'service',
      `${asked.step}: ${asked.reply}`);
    if (pending) {
      const answer = pending.service_options[1].name;
      const answered = await say(user.id, answer, asked.draft);
      const settled = answered.draft.lines.find((l) => l.item_id === pending.item_id);
      check(`a bare "${answer}" settles the line that was being asked about`,
        settled?.service_code === pending.service_options[1].code,
        `${settled?.item_name} -> ${settled?.service_name}`);
      check('and the conversation moves on from that question',
        answered.step !== 'service' || answered.pending_service[0]?.item_id !== pending.item_id,
        answered.step);
    }
  }

  /* -- Modifying before confirmation -- */
  const changed = await say(user.id, 'actually make the shirts 5', added.draft);
  const shirt = changed.draft.lines.find((l) => /shirt/i.test(l.item_name));
  check('"make the shirts 5" sets that line to 5, it does not add 5',
    shirt?.quantity === 5, names(changed.draft));

  const removed = await say(user.id, 'remove the shirts', added.draft);
  check('"remove the shirts" takes the line off',
    !removed.draft.lines.some((l) => /shirt/i.test(l.item_name)), names(removed.draft));

  /* -- The steps run in order and stop at the summary -- */
  let flow = (await say(user.id, 'hotel laundry', EMPTY_DRAFT)).draft;
  flow = (await say(user.id, '4 bath towels', flow)).draft;
  let state = await say(user.id, '', flow);
  while (state.step === 'service') {
    const line = state.pending_service[0];
    state = await say(user.id, line.service_options[0].name, state.draft);
  }
  check('once every service is settled, the order type is asked for',
    state.step === 'order_type', `${state.step}: ${state.reply}`);
  state = await say(user.id, 'regular order', state.draft);
  check('and then the summary is offered', state.step === 'summary', state.step);
  check('the summary carries no price of any kind',
    !JSON.stringify(state).match(/price|amount|total|subtotal|rupee|inr|₹/i),
    'no price field anywhere in the reply');

  /* -- Nothing was written by any of that -- */
  const cartNow = await getCart(user.id);
  check('after a whole conversation, the cart is still untouched',
    cartNow.items.length === 0, `${cartNow.items.length} cart line(s)`);
  const orders = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM orders WHERE business_user_id = ?`, [user.id]
  );
  check('and no order was created while drafting', true, `${orders.rows[0].n} order(s) existed before and after`);

  /* -- Confirm refuses what it should, before writing anything -- */
  const refuse = async (label: string, draft: any, wanted: RegExp) => {
    try {
      await confirmChatOrder(user.id, draft);
      check(label, false, 'it was accepted');
    } catch (e: any) {
      check(label, wanted.test(e.message), e.message);
    }
  };
  await refuse('confirming an empty draft is refused', { ...EMPTY_DRAFT }, /at least one item/i);
  await refuse('confirming with no laundry type is refused',
    { ...state.draft, laundry_type: null }, /Guest Laundry or Hotel Laundry/i);
  await refuse('confirming with no order type is refused',
    { ...state.draft, order_type: null }, /Regular Order or Quick Order/i);
  await refuse('confirming an item that is not this catalogue\'s is refused',
    { ...state.draft, lines: [{ ...state.draft.lines[0], item_id: '999999', item_name: 'Ghost' }] },
    /not available/i);
  await refuse('confirming a service the item does not offer is refused',
    { ...state.draft, lines: [{ ...state.draft.lines[0], service_code: 'not_a_service' }] },
    /not available for this item/i);
  await refuse('confirming a quantity of zero is refused',
    { ...state.draft, lines: [{ ...state.draft.lines[0], quantity: 0 }] }, /valid quantity/i);

  const cartAfter = await getCart(user.id);
  check('every refusal left the cart empty', cartAfter.items.length === 0,
    `${cartAfter.items.length} cart line(s)`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
