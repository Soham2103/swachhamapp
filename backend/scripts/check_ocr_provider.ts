/**
 * READ ONE IMAGE WITH THE CONFIGURED ENGINE, AND PRINT WHAT IT SAW.
 *
 *   npx ts-node scripts/check_ocr_provider.ts "C:\\path\\to\\photo.jpg"
 *
 * This is the shortest path between "I have a key" and "I know whether it
 * reads my handwriting". It talks to the real provider with the real
 * configuration and shows the raw text, so a key, a model name or a quota
 * problem is named here rather than surfacing as a disappointing screen in
 * the app two deploys later.
 *
 * It calls no database and writes nothing. It does not match anything to a
 * catalogue either: this answers "can the engine read the page", which is
 * the question that decides whether the feature works at all.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  configuredProvider, decodeImage, recogniseText, geminiModel,
} from '../src/services/ocr.service';

function mimeFor(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.heic') return 'image/heic';
  return 'image/jpeg';
}

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.log('\nUsage: npx ts-node scripts/check_ocr_provider.ts <path-to-photo>\n');
    process.exit(1);
  }
  if (!fs.existsSync(file)) {
    console.log(`\nNo such file: ${file}\n`);
    process.exit(1);
  }

  const provider = configuredProvider();
  console.log('\n──────────────────────────────────────────────');
  console.log(`  provider : ${provider}`);
  if (provider === 'gemini') {
    // Asked for, not restated: a diagnostic that prints a different model
    // from the one the request uses is worse than printing none.
    const model = geminiModel();
    console.log(`  model    : ${model}${process.env.GEMINI_MODEL ? '' : '  (default)'}`);
    console.log(`  key set  : ${process.env.GEMINI_API_KEY ? 'yes' : 'NO — set GEMINI_API_KEY'}`);
  }
  if (provider === 'google') {
    console.log(`  key set  : ${process.env.GOOGLE_VISION_API_KEY ? 'yes' : 'NO — set GOOGLE_VISION_API_KEY'}`);
  }
  console.log(`  image    : ${file}`);

  const buffer = decodeImage(fs.readFileSync(file).toString('base64'), mimeFor(file));
  console.log(`  size     : ${(buffer.length / 1024).toFixed(0)} KB`);
  console.log('──────────────────────────────────────────────\n');

  const started = Date.now();
  try {
    const text = await recogniseText(buffer, mimeFor(file));
    const seconds = ((Date.now() - started) / 1000).toFixed(1);

    console.log(`  read in ${seconds}s, ${text.length} character(s)\n`);
    console.log('  ─── WHAT IT SAW ───');
    if (!text.trim()) {
      console.log('  (nothing)');
    } else {
      text.split(/\r?\n/).forEach((line, i) => console.log(`  ${String(i + 1).padStart(2)} | ${line}`));
    }
    console.log('\n  Each line above becomes one candidate order line.');
    console.log('  If your items and quantities are legible here, the scan will work.');
    console.log('  If they are not, the engine cannot read the page and no amount of');
    console.log('  parsing downstream will recover them — try another provider.\n');
  } catch (error: any) {
    console.log(`  FAILED after ${((Date.now() - started) / 1000).toFixed(1)}s`);
    console.log(`  ${error?.message ?? error}\n`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
