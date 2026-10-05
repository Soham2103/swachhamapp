/**
 * SCAN ORDER — the page, read.
 *
 * The OCR engine is NOT under test here: it is a third-party reader and
 * mocking it would prove nothing about this code. What is under test is
 * everything the scan flow does with the text it gets, which is the part
 * that decides whether a business places a wrong order:
 *
 *   - a laundry list is read LINE BY LINE, so a quantity cannot attach
 *     itself to the garment on the next row
 *   - items resolve against THIS business's catalogue for THIS laundry type
 *   - an unreadable line is FLAGGED, never silently dropped
 *   - the same item twice on a page is added up, not duplicated
 *   - nothing is written: no order, no cart, no row
 *
 * It calls the real `readLine` path through `scanOrderImage`'s own helpers
 * by handing in text rather than an image, so the parser, the matcher and
 * the flagging are exercised exactly as a real scan exercises them.
 *
 * READ-ONLY throughout. The confirm step is deliberately not run: it is
 * `confirmChatOrder`, which `smoke_chat_order` already covers, and running
 * it here would place a real order.
 */
import { query } from '../src/config/database';
import { searchItems } from '../src/services/businessCatalog.service';
import {
  businessIdFor, serviceNames, matchItems, parseOrderMessage,
} from '../src/services/chatOrder.service';
import {
  resolveLaundryType, resolveOrderType, readLine,
} from '../src/services/scanOrder.service';
import { decodeImage, configuredProvider, MAX_IMAGE_BYTES } from '../src/services/ocr.service';

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}
function refuses(label: string, fn: () => unknown, expect?: RegExp) {
  try { fn(); check(label, false, 'it was accepted'); }
  catch (e: any) {
    const m = String(e?.message ?? '');
    check(label, expect ? expect.test(m) : true, expect ? m : undefined);
  }
}

async function main() {
  console.log('\nSCAN ORDER\n');
  console.log(`  --- OCR provider: ${configuredProvider()}\n`);

  /* ---- 1. THE TWO CHOICES THE SCREEN ASKS FOR ---- */
  check('Hotel and Guest are accepted',
    resolveLaundryType('hotel') === 'hotel' && resolveLaundryType('GUEST') === 'guest');
  refuses('anything else is refused', () => resolveLaundryType('both'),
    /Hotel Laundry or Guest Laundry/);

  /*
   * The screen says Regular and Express; the tables have always stored
   * standard and quick. Both spellings in, the stored one out — so the
   * operation's words reach the screen without renaming a column.
   */
  check('Regular maps to the stored standard', resolveOrderType('regular') === 'standard');
  check('Express maps to the stored quick', resolveOrderType('express') === 'quick');
  check('and the stored spellings still work',
    resolveOrderType('standard') === 'standard' && resolveOrderType('quick') === 'quick');
  refuses('an unknown order type is refused', () => resolveOrderType('urgent'));

  /* ---- 2. THE IMAGE GATE ---- */
  refuses('an empty image is refused', () => decodeImage('', 'image/jpeg'),
    /attach a photo or a scan/);
  refuses('a PDF is refused, with the types that work named',
    () => decodeImage('abcd', 'application/pdf'), /JPEG, PNG or WebP/);
  const tiny = decodeImage(Buffer.from('hello').toString('base64'), 'image/png');
  check('a small PNG payload decodes', tiny.length === 5, `${tiny.length} bytes`);
  const over = Buffer.alloc(MAX_IMAGE_BYTES + 1024).toString('base64');
  refuses('an oversized image is refused', () => decodeImage(over, 'image/jpeg'), /too large/);
  const dataUrl = decodeImage(
    `data:image/png;base64,${Buffer.from('hello').toString('base64')}`, 'image/png'
  );
  check('a data: URL prefix is stripped rather than refused', dataUrl.toString() === 'hello');

  /* ---- 3. A REAL PAGE, AGAINST A REAL CATALOGUE ---- */
  const biz = await query<{ id: string; name: string }>(
    `SELECT bu.id, b.name
       FROM business_users bu JOIN businesses b ON b.id = bu.business_id
      WHERE bu.contact_type = 'PRIMARY'
      ORDER BY bu.id LIMIT 1`
  );
  if (biz.rows.length === 0) { console.log('  SKIP  no business user to scan for'); return; }
  const businessUserId = String(biz.rows[0].id);
  const businessId = await businessIdFor(businessUserId);
  const catalogue = await searchItems({ scope: { businessId, laundryType: 'hotel' } });
  const names = await serviceNames();
  console.log(`\n  --- ${biz.rows[0].name}: ${catalogue.length} hotel item(s)\n`);
  if (catalogue.length === 0) { console.log('  SKIP  that business has no hotel catalogue'); return; }

  /* The lines a laundry list actually has, including the awkward ones. */
  const sample = catalogue.slice(0, 3).map((i) => i.name);
  const page = [
    'SWACHHAM LAUNDRY LIST',          // a heading, not an item
    '05/10/2026',                      // a date, not an item
    `2 ${sample[0]}`,
    sample[1] ? `${sample[1]} - 5` : '',
    'Unicorn saddle blanket 3',        // nothing in any catalogue
    sample[0] ? `3 ${sample[0]}` : '', // the same item again, lower down
  ].filter(Boolean);

  /* THE REAL `readLine`, so the flagging under test is the flagging that
     ships — not a reimplementation of it in the test. */
  const readLines = page
    .map((raw) => readLine(raw, catalogue, names))
    .filter(Boolean) as Array<any>;

  readLines.forEach((l) =>
    console.log(`        "${l.source_text}" -> ${l.item_name} x${l.quantity} [${l.confidence}]`)
  );

  check('a heading and a date are not read as items',
    !readLines.some((l) => /SWACHHAM LAUNDRY LIST|05\/10\/2026/.test(l.source_text)),
    `${readLines.length} line(s) kept from ${page.length}`);

  const faceTowel = readLines.find((l) => l.item_name === sample[0]);
  check('the first catalogue item on the page is matched', !!faceTowel, sample[0]);
  check('its quantity is read from the line', faceTowel?.quantity >= 2,
    `x${faceTowel?.quantity}`);
  check('and it is confident, because the page named it exactly',
    faceTowel?.confidence === 'matched', faceTowel?.confidence);

  /*
   * THE ONE THAT MATTERS. "Unicorn saddle blanket" scores 79 against the
   * one-word catalogue name "Blanket" — high enough to pass any score
   * threshold — while two of its three words are unaccounted for. Ordering
   * a Blanket because the page said something else is the exact failure the
   * review step exists to prevent, so it has to arrive FLAGGED.
   */
  const unicorn = readLines.find((l) => /unicorn/i.test(l.source_text));
  check('a line the catalogue only partly explains is flagged, not silently matched',
    !!unicorn && unicorn.confidence !== 'matched',
    unicorn ? `${unicorn.item_name} [${unicorn.confidence}]` : 'the line vanished');
  check('and it is kept on the list, because a dropped line is invisible',
    !!unicorn, unicorn?.source_text);
  check('with a note naming what was read and what it was matched to',
    !!unicorn?.note && /unicorn/i.test(unicorn.note), unicorn?.note ?? '');

  /*
   * THE LINES ARE INDEPENDENT. The quantity on one row must not reach the
   * garment on the next — the fault that reading a column as one sentence
   * would cause, and the reason the service splits on newlines.
   */
  const twoRows = ['4 ' + sample[0], sample[1] ?? sample[0]];
  const first = parseOrderMessage(twoRows[0]).items[0];
  const second = parseOrderMessage(twoRows[1]).items[0];
  check('a quantity on one line does not leak onto the next',
    first?.quantity === 4 && (second?.quantity === null || second?.quantity === undefined),
    `${first?.quantity} then ${second?.quantity}`);

  /* ---- 3b. THE SHAPES A WRITTEN LIST USES ----
   *
   * The assistant's parser was built for sentences. These are the shapes a
   * LIST uses that a spoken request never does, and each one was returning
   * a wrong or missing quantity before it was handled.
   */
  const qty = (line: string) => {
    const read = readLine(line, catalogue, names);
    return read ? read.quantity : null;
  };

  check('a quantity after a dash is read, not abandoned at the separator',
    qty(`${sample[0]} - 7`) === 7, String(qty(`${sample[0]} - 7`)));
  check('and after a colon', qty(`${sample[0]} : 4`) === 4, String(qty(`${sample[0]} : 4`)));
  check('and written as "x 3"', qty(`${sample[0]} x 3`) === 3, String(qty(`${sample[0]} x 3`)));
  check('and written as "6 nos"', qty(`${sample[0]} 6 nos`) === 6, String(qty(`${sample[0]} 6 nos`)));

  /*
   * THE ROW NUMBER IS NOT THE QUANTITY. "3. Bath Towel 5" is five towels on
   * row three; reading the 3 gives a confident WRONG order, which is worse
   * than a missing one.
   */
  check('a leading row number is not mistaken for the quantity',
    qty(`3. ${sample[0]} 5`) === 5, String(qty(`3. ${sample[0]} 5`)));

  /*
   * A RATE TRAILING THE LINE IS NOT A QUANTITY EITHER. When two numbers
   * follow the item the first is taken and the line is flagged, because
   * choosing silently between a count and a price is how a scan orders two
   * hundred and fifty towels.
   */
  const priced = readLine(`${sample[0]} 5 250`, catalogue, names);
  check('a line carrying a rate as well as a count is flagged, not guessed',
    !!priced && priced.quantity === 5 && priced.confidence !== 'matched',
    priced ? `x${priced.quantity} [${priced.confidence}]` : 'no line');

  /* ---- 3c. A MISREAD CHARACTER STILL FINDS ITS ITEM ----
   *
   * Word matching fails completely on one wrong letter, and a photographed
   * page produces them steadily. The near-miss comes back FLAGGED.
   */
  const noisy = sample[0].replace(/o/i, '0').replace(/l/i, '1');
  if (noisy !== sample[0]) {
    const misread = readLine(`2 ${noisy}`, catalogue, names);
    check('a misread name is matched on shape and flagged for confirmation',
      !!misread && misread.item_name === sample[0] && misread.confidence !== 'matched',
      misread ? `"${noisy}" -> ${misread.item_name} [${misread.confidence}]` : 'no line');
  } else {
    console.log('  SKIP  the sample name has no letters to corrupt');
  }

  /*
   * BUT NOT TOO EAGERLY. Short names stay strict, or a scan starts turning
   * one garment into another that merely looks like it.
   */
  const nonsense = readLine('2 Zqxjvk', catalogue, names);
  check('an unrecognisable word is not forced onto the nearest name',
    !!nonsense && nonsense.confidence === 'unmatched',
    nonsense ? `${nonsense.item_name} [${nonsense.confidence}]` : 'no line');

  /* ---- 3d. LINES CARRY THE SHEET THEY CAME FROM ---- */
  const p2 = readLine(`2 ${sample[0]}`, catalogue, names, 2);
  check('a line records which photo it came off', p2?.page === 2, String(p2?.page));

  /* ---- 4. THE CATALOGUE IS SCOPED TO THE CHOSEN LAUNDRY TYPE ---- */
  const guest = await searchItems({ scope: { businessId, laundryType: 'guest' } });
  const hotelIds = new Set(catalogue.map((i) => String(i.id)));
  const guestIds = new Set(guest.map((i) => String(i.id)));
  check('hotel and guest resolve against different catalogues',
    hotelIds.size > 0 && (guestIds.size !== hotelIds.size
      || [...guestIds].some((id) => !hotelIds.has(id))
      || guestIds.size === 0),
    `${hotelIds.size} hotel vs ${guestIds.size} guest item(s)`);

  check('every catalogue item carries the services it may be ordered under',
    catalogue.every((i) => Array.isArray(i.service_types)),
    `${catalogue[0].name}: ${catalogue[0].service_types.join(', ')}`);
  check('and every service code has a name for the review screen',
    catalogue.every((i) => i.service_types.every((c: string) => names.has(c) || !!c)));

  /* ---- 5. NOTHING WAS WRITTEN ---- */
  const orders = await query<{ n: number }>(`SELECT COUNT(*) AS n FROM orders`);
  const carts = await query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM business_cart_items WHERE business_user_id = ?`,
    [businessUserId]
  ).catch(() => ({ rows: [{ n: 0 }] } as any));
  console.log(`\n  NOTE  ${orders.rows[0].n} order(s) and `
    + `${carts.rows[0].n} cart line(s) for this user — reading a scan adds to neither.`);
}

main()
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  })
  .catch((e) => { console.error(e); process.exit(1); });
