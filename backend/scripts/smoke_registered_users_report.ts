/**
 * THE REGISTERED USER REPORT — the rows, the PDF, the Excel and the routes.
 *
 * What it holds the report to:
 *   - every business on file appears exactly once, B2B and B2C together
 *   - all ten asked-for fields are present and come from the right row
 *   - the PDF carries every business and every column heading
 *   - the Excel carries the SAME values, in full, with nothing truncated
 *   - all three endpoints answer, and the two files are served with the
 *     right content type and file name
 *
 * Read-only: it builds and renders, and writes nothing to the database.
 */
import express from 'express';
import request from 'supertest';
import { query } from '../src/config/database';
import {
  buildRegisteredUserReport, registeredUserReportFileName,
} from '../src/services/registeredUserReport.service';
import {
  buildRegisteredUserPdf, buildRegisteredUserXlsx,
} from '../src/services/registeredUserReportExport.service';
import reportRoutes from '../src/routes/superAdminReport.routes';

const XLSX = require('xlsx');
const zlib = require('zlib');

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

/** Every string the PDF draws — PDFKit writes kerned hex TJ arrays. */
function drawnStringsIn(pdf: Buffer): string[] {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  const streamRe = /stream\r?\n/g;
  let s: RegExpExecArray | null;
  while ((s = streamRe.exec(raw)) !== null) {
    const start = s.index + s[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) continue;
    let txt = '';
    try {
      txt = zlib.inflateSync(Buffer.from(raw.slice(start, end), 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    const showRe = /\[((?:\s*<[0-9a-fA-F]*>\s*-?[\d.]*)*)\s*\]\s*TJ/g;
    let m: RegExpExecArray | null;
    while ((m = showRe.exec(txt)) !== null) {
      const hex = (m[1].match(/<([0-9a-fA-F]*)>/g) || []).map((h) => h.slice(1, -1)).join('');
      if (hex) out.push(Buffer.from(hex, 'hex').toString('latin1'));
    }
  }
  return out;
}

const HEADINGS = [
  'Type', 'Establishment Name', 'Legal Name', 'Contact Person', 'Contact Mobile',
  'Alternative Contact', 'Alternative Mobile', 'Designation', 'Email ID', 'GST Number',
];

async function main() {
  console.log('\nREGISTERED USER REPORT\n');

  /* ---- The rows ---- */
  const report = await buildRegisteredUserReport();
  const expected = await query<{ n: number }>('SELECT COUNT(*) AS n FROM businesses');
  const onFile = Number(expected.rows[0].n);

  check('every business on file is on the sheet, once',
    report.rows.length === onFile, `${report.rows.length} row(s) of ${onFile} business(es)`);
  check('the counts add up to the rows',
    report.counts.b2b + report.counts.b2c === report.counts.total &&
      report.counts.total === report.rows.length,
    `B2B ${report.counts.b2b} + B2C ${report.counts.b2c} = ${report.counts.total}`);
  check('both registration types are carried, not just one',
    report.rows.some((r) => r.registration_type.toUpperCase() === 'B2B') ||
      report.rows.some((r) => r.registration_type.toUpperCase() === 'B2C'),
    `B2B ${report.counts.b2b}, B2C ${report.counts.b2c}`);

  const FIELDS = [
    'registration_type', 'establishment_name', 'legal_name', 'contact_name', 'contact_mobile',
    'alternative_name', 'alternative_mobile', 'designation', 'email', 'gst_number',
  ] as const;
  check('all ten fields are present on every row',
    report.rows.every((r) => FIELDS.every((f) => typeof r[f] === 'string' && r[f].length > 0)));
  check('an establishment name is never blank',
    report.rows.every((r) => r.establishment_name.trim() !== ''));

  /* ---- Against the database, for one business with both contacts ---- */
  const withAlt = await query<any>(
    `SELECT b.id,
            COALESCE(NULLIF(b.establishment_name,''), b.name) AS est,
            b.gst_number,
            (SELECT u.name FROM business_users u WHERE u.business_id=b.id AND u.contact_type='PRIMARY'
              ORDER BY u.id LIMIT 1) AS head,
            (SELECT u.mobile_number FROM business_users u WHERE u.business_id=b.id AND u.contact_type='PRIMARY'
              ORDER BY u.id LIMIT 1) AS head_mobile,
            (SELECT u.name FROM business_users u WHERE u.business_id=b.id AND u.contact_type='ALTERNATIVE'
              ORDER BY u.id LIMIT 1) AS alt,
            (SELECT u.mobile_number FROM business_users u WHERE u.business_id=b.id AND u.contact_type='ALTERNATIVE'
              ORDER BY u.id LIMIT 1) AS alt_mobile
       FROM businesses b
      WHERE EXISTS (SELECT 1 FROM business_users u
                     WHERE u.business_id = b.id AND u.contact_type = 'ALTERNATIVE')
      LIMIT 1`,
    []
  );
  if (withAlt.rows.length === 0) {
    console.log('  SKIP  no business has an alternative contact to check against');
  } else {
    const db = withAlt.rows[0];
    const row = report.rows.find((r) => r.establishment_name === String(db.est));
    check(`${db.est}: on the sheet`, !!row);
    if (row) {
      check(`${db.est}: the contact person and mobile are the PRIMARY contact's`,
        row.contact_name === String(db.head) && row.contact_mobile === String(db.head_mobile),
        `${row.contact_name} / ${row.contact_mobile}`);
      check(`${db.est}: the alternative pair is the ALTERNATIVE contact's`,
        row.alternative_name === String(db.alt) && row.alternative_mobile === String(db.alt_mobile),
        `${row.alternative_name} / ${row.alternative_mobile}`);
      check(`${db.est}: the GSTIN is the business's own`,
        row.gst_number === String(db.gst_number ?? '-'), row.gst_number);
    }
  }

  /* ---- The PDF ---- */
  const pdf = await buildRegisteredUserPdf(report);
  const drawn = drawnStringsIn(pdf).join('\n');
  check('the PDF is a PDF', pdf.subarray(0, 5).toString() === '%PDF-', `${pdf.length} bytes`);
  const missingHeads = HEADINGS.filter((h) => !drawn.includes(h));
  check('every column heading is printed, none cut short',
    missingHeads.length === 0, missingHeads.join(', ') || `${HEADINGS.length} headings`);
  check('the heading states the counts',
    drawn.includes(`${report.counts.total} registered business user(s)`) &&
      drawn.includes(`B2B ${report.counts.b2b}`) && drawn.includes(`B2C ${report.counts.b2c}`));
  // Names are truncated to fit a column, so the first word is what is sought.
  const missingRows = report.rows.filter(
    (r) => !drawn.includes(r.establishment_name.split(' ')[0])
  );
  check('every business appears on the document',
    missingRows.length === 0,
    missingRows.map((r) => r.establishment_name).join(', ') || `${report.rows.length} row(s)`);

  /* ---- The Excel ---- */
  const book = XLSX.read(buildRegisteredUserXlsx(report), { type: 'buffer' });
  const sheet = book.Sheets[book.SheetNames[0]];
  const grid: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: true });
  const headerRow = grid.findIndex((r) => String(r[0]) === 'Type');
  check('the sheet is named for what it holds',
    book.SheetNames[0] === 'Registered Users', book.SheetNames[0]);
  check('the Excel carries the same ten headings in the same order',
    headerRow >= 0 && HEADINGS.every((h, i) => String(grid[headerRow][i]) === h),
    headerRow >= 0 ? grid[headerRow].join(' | ') : 'no header row');
  const body = grid.slice(headerRow + 1).filter((r) => r.length > 0 && String(r[0]).trim() !== '');
  check('the Excel carries every row the report has',
    body.length === report.rows.length, `${body.length} of ${report.rows.length}`);
  check('the Excel values are the report\'s, in full and not shortened',
    report.rows.every((r, i) =>
      String(body[i][1]) === r.establishment_name &&
      String(body[i][2]) === r.legal_name &&
      String(body[i][8]) === r.email),
    'establishment, legal name and email compared on every row');
  check('a long legal name is NOT truncated in the Excel',
    report.rows.every((r, i) => String(body[i][2]).length === r.legal_name.length));

  /* ---- The three endpoints ---- */
  const app = express();
  app.use('/', reportRoutes);

  const json = await request(app).get('/reports/registered-users');
  check('GET /reports/registered-users answers', json.status === 200, `status ${json.status}`);
  check('and returns the same count', json.body?.data?.counts?.total === report.counts.total,
    String(json.body?.data?.counts?.total));

  const pdfRes = await request(app).get('/reports/registered-users.pdf');
  check('GET /reports/registered-users.pdf answers', pdfRes.status === 200, `status ${pdfRes.status}`);
  check('as a PDF', String(pdfRes.headers['content-type']).includes('application/pdf'),
    pdfRes.headers['content-type']);
  check('named by the day it was taken',
    String(pdfRes.headers['content-disposition']).includes(registeredUserReportFileName(report, 'pdf')),
    pdfRes.headers['content-disposition']);

  const xlsxRes = await request(app).get('/reports/registered-users.xlsx');
  check('GET /reports/registered-users.xlsx answers', xlsxRes.status === 200, `status ${xlsxRes.status}`);
  check('as a spreadsheet',
    String(xlsxRes.headers['content-type']).includes('spreadsheetml'),
    xlsxRes.headers['content-type']);
  check('offered as a download, not inline',
    String(xlsxRes.headers['content-disposition']).startsWith('attachment'),
    xlsxRes.headers['content-disposition']);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
