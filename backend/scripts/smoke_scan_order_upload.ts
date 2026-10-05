/**
 * THE SCAN REQUEST SURVIVES A REAL PHOTO.
 *
 * "I take a photo and nothing happens" had a cause with no error attached to
 * it: `express.json()` keeps its 100kb default app-wide, and the scan path
 * was not on the skip-list beside the three other base64 uploads. A phone
 * photo is one to four MEGABYTES of base64, so the parser answered 413
 * before the route was reached — the OCR never ran, the handler never ran,
 * and the screen was left exactly as it was.
 *
 * This boots the real Express app and posts a real body through it. The
 * assertion that matters is simply this: A MULTI-MEGABYTE BODY GETS PAST THE
 * PARSER. What the route then answers depends on authentication and on the
 * image being readable, and neither is what broke.
 *
 * Nothing is written and no order is placed: these requests carry no token,
 * so they stop at the auth layer — which is far enough to prove the point,
 * because 413 is returned BEFORE auth and 401 can only be reached after the
 * body was accepted.
 */
/*
 * THE REAL APP, not a reconstruction of its middleware.
 *
 * `server.ts` exports nothing and calls listen() as it loads, so it is
 * driven as it actually runs: PORT is pointed at a free port first, the
 * module is imported, and the requests go to that port. Testing a
 * hand-built copy of the skip-list would have passed whether or not the
 * real one was right, which is the whole thing being checked.
 */
import http from 'http';

const PORT = 54071;
process.env.PORT = String(PORT);
// eslint-disable-next-line @typescript-eslint/no-var-requires
require('../src/server');

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { passed++; console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`); }
  else { failed++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

function post(path: string, body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/** A body the size of a real phone photo's base64. */
function photoBody(megabytes: number): string {
  return JSON.stringify({
    laundry_type: 'hotel',
    order_type: 'regular',
    mime_type: 'image/jpeg',
    image_base64: 'A'.repeat(megabytes * 1024 * 1024),
  });
}

async function main() {
  console.log('\nTHE SCAN UPLOAD GETS THROUGH THE BODY PARSER\n');

  // Give the imported server a moment to bind before anything is sent.
  await new Promise((r) => setTimeout(r, 1500));

  {
    const SCAN = '/api/businesses/scan-order/read';

    /*
     * THE REGRESSION. 3 MB is an ordinary photo at the quality the screen
     * captures. Before the fix this was 413 — the request died in the
     * parser, which is why the app had nothing to report.
     */
    const big = await post(SCAN, photoBody(3));
    check('a 3 MB photo body is NOT rejected as too large',
      big !== 413, `HTTP ${big}`);
    check('it reaches the authentication layer, which is past the parser',
      big === 401 || big === 403, `HTTP ${big}`);

    /*
     * THE ROUTE'S OWN 15mb CEILING IS NOT OBSERVABLE FROM HERE, and saying
     * so is better than a test that looks like it checks it.
     *
     * Authentication is mounted on the router, so it answers 401 before the
     * route-level parser reads anything — a 20 MB body unauthenticated is
     * 401, not 413, and asserting 413 here failed for that reason rather
     * than because the ceiling was missing.
     *
     * What this does assert is that an absurd body does not take the
     * process down. The real size guard on the image is
     * `decodeImage`/MAX_IMAGE_BYTES, which smoke_scan_order covers directly.
     */
    const huge = await post(SCAN, photoBody(20));
    check('a 20 MB body is handled without the server falling over',
      huge === 401 || huge === 403 || huge === 413, `HTTP ${huge}`);

    /*
     * EVERY OTHER ROUTE KEEPS THE 100kb DEFAULT. The skip-list is a list,
     * not a switch, and widening it for one path must not widen it for all.
     */
    const other = await post('/api/businesses/chat-order/confirm', photoBody(1));
    check('another route still refuses a 1 MB body',
      other === 413, `HTTP ${other}`);

    // A small body on the scan path behaves normally too.
    const small = await post(SCAN, JSON.stringify({ laundry_type: 'hotel' }));
    check('a small body on the scan path is parsed as usual',
      small !== 413, `HTTP ${small}`);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
