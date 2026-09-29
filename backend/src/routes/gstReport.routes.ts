import { Router, Request, Response, NextFunction } from 'express';
import {
  resolvePeriod,
  buildGstReport,
  gstReportFileName,
  ReportSegment,
} from '../services/gstReport.service';
import { buildGstReportPdf, buildGstReportXlsx } from '../services/gstReportExport.service';
import { sendSuccess } from '../utils/response';
import { AppError } from '../utils/appError';

/**
 * THE GST REPORT ENDPOINTS.
 *
 * SUPER ADMIN ONLY, and not by anything written here: this router is mounted
 * inside `superAdmin.routes`, which applies `authenticate` and
 * `authorize('SUPER_ADMIN')` to everything under it. Adding a second check
 * would be a second thing to keep in step with the first.
 *
 * THREE REPRESENTATIONS OF ONE REPORT. All three resolve the period and
 * build the rows through the same two functions, so the JSON a screen shows,
 * the PDF a reader prints and the Excel an accountant sums are the same
 * figures by construction.
 */

const router = Router();

/** The period and segment, read the same way for all three endpoints. */
function readRequest(req: Request) {
  const segmentRaw = String(req.query.segment ?? 'B2B').toUpperCase();
  if (segmentRaw !== 'B2B' && segmentRaw !== 'B2C') {
    throw new AppError('Segment must be B2B or B2C.', 400);
  }
  const segment = segmentRaw as ReportSegment;
  const period = resolvePeriod({
    type: req.query.period_type,
    year: req.query.year,
    month: req.query.month,
    quarter: req.query.quarter,
    half: req.query.half,
  });
  return { segment, period };
}

/**
 * GET /api/super-admin/gst-report
 *   ?segment=B2B&period_type=MONTHLY&year=2026&month=9
 *
 * The rows and totals, for the screen. The same shape the exports render.
 */
router.get('/gst-report', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { segment, period } = readRequest(req);
    const report = await buildGstReport(segment, period);
    sendSuccess(res, report, `GST report for ${period.label}.`);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/super-admin/gst-report.pdf  — same query, as a document.
 *
 * `inline` rather than `attachment`: the app offers View, Print, Download
 * and Share from one file, and a viewer that is handed an attachment tends
 * to jump straight to a save dialog. The file NAME is still carried, so a
 * download keeps `GSTReportSeptember_2026.pdf`.
 */
router.get('/gst-report.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { segment, period } = readRequest(req);
    const report = await buildGstReport(segment, period);
    const pdf = await buildGstReportPdf(report);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${gstReportFileName(period, 'pdf')}"`
    );
    res.setHeader('Content-Length', String(pdf.length));
    res.end(pdf);
  } catch (error) {
    next(error);
  }
});

/** GET /api/super-admin/gst-report.xlsx — same query, as a spreadsheet. */
router.get('/gst-report.xlsx', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { segment, period } = readRequest(req);
    const report = await buildGstReport(segment, period);
    const book = buildGstReportXlsx(report);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${gstReportFileName(period, 'xlsx')}"`
    );
    res.setHeader('Content-Length', String(book.length));
    res.end(book);
  } catch (error) {
    next(error);
  }
});

export default router;
