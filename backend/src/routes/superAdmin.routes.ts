import { Router, Request, Response, NextFunction } from 'express';
import {
  getSalesSummary,
  getSalesTimeseries,
  listBusinessApprovals,
  listRiderApprovals,
  decideBusiness,
  decideRider,
  getBusinessDetail,
  listBusinessCompleteness,
  updateBusinessDetail,
} from '../services/superAdmin.service';
import { sendSuccess } from '../utils/response';
import { authenticate, authorize, AuthenticatedRequest } from '../middleware/auth';
import gstReportRoutes from './gstReport.routes';
import { logger } from '../utils/logger';
import { AppError } from '../utils/appError';
import { verifyGstin, verifyGSTIN } from '../services/gstVerification.service';
import { buildInvoice, parseLaundryType } from '../services/gstInvoice.service';
import { buildItemQuantityReport } from '../services/itemQuantityReport.service';
import {
  renderItemQuantityReportPdf,
  itemQuantityReportFileName,
} from '../services/itemQuantityReportPdf.service';
import { recentPeriodsForBusiness } from '../services/billingCycle.service';
import { panFromGstin } from '../services/creationRequest.service';
import { renderInvoicePdf, invoiceFileName } from '../services/invoicePdf.service';
import { recordInvoice } from '../services/invoiceHistory.service';
import { createCatalogueItem } from '../services/priceList.service';
import { transactionSummary, saleDetail } from '../services/transactionSummary.service';
import priceRoutes from './superAdminPrice.routes';
import storeRoutes from './superAdminStores.routes';
import requestRoutes from './superAdminRequest.routes';
import accountRoutes from './superAdminAccounts.routes';
import businessAccountRoutes from './superAdminBusinessAccount.routes';
import purchaseRoutes from './superAdminPurchase.routes';
import reportRoutes from './superAdminReport.routes';
import vehicleRoutes from './superAdminVehicle.routes';
import riderLicenseRoutes from './superAdminRiderLicense.routes';

const router = Router();

// Every route here is SUPER_ADMIN only. A plain ADMIN is deliberately
// not enough: this is where approvals and account creation live.
router.use(authenticate);
router.use(authorize('SUPER_ADMIN'));

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

/* ---- Price List ----
 *
 * Mounted here rather than on its own top-level path so it inherits the
 * two lines above: one authentication system, one authorization rule.
 * Everything under /api/super-admin/prices is SUPER_ADMIN only.
 */
router.use('/prices', priceRoutes);
/* Vehicle Information: the register, its private document images and the
   expiry notifications. Super Admin only, by the pair above. */
router.use('/vehicles', vehicleRoutes);
/* A rider's license number, license photo and assigned vehicle. */
router.use('/rider-licenses', riderLicenseRoutes);

/**
 * POST /api/super-admin/items
 *
 * The catalogue-item creation endpoint named in the API contract. It is the
 * SAME handler as POST /api/super-admin/prices/items -- one implementation,
 * two paths -- so "+ Create New Item" behaves identically wherever it is
 * reached from. SUPER_ADMIN only, like everything on this router.
 */
router.post('/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await createCatalogueItem(req.body ?? {});
    sendSuccess(res, item, 'Item created successfully', 201);
  } catch (error) {
    next(error);
  }
});

/* ---- Creation requests + manager accounts ----
 *
 * Mounted here for the same reason as the price list: it inherits the
 * `authenticate` + `authorize('SUPER_ADMIN')` pair above, so approving a
 * request and creating a manager are Super Admin only by construction.
 */
router.use('/', requestRoutes);

/* ---- Full account management: businesses, managers, riders, sorters ----
 *
 * Same reasoning as above: mounted here so it inherits the
 * `authenticate` + `authorize('SUPER_ADMIN')` pair, which is what makes
 * disabling a user or editing a business master record Super Admin only.
 */
router.use('/', accountRoutes);

/* ---- Store management: the Swachham locations the Store Locator lists ----
 *
 * Mounted here for the same reason as the others: it inherits the
 * `authenticate` + `authorize('SUPER_ADMIN')` pair, which is what makes
 * adding, editing, deactivating and deleting a store Super Admin only —
 * enforced on the server, so the screen being hidden in the app is
 * presentation rather than protection.
 *
 * The public locator reads the same table through `store.service.ts` and
 * filters on `is_active` and `deleted_at`, so a store saved here shows up
 * there on the next fetch. There is no cache to clear and no second copy. */
router.use('/', storeRoutes);

/* ---- Business Account: one business's orders, invoices and payments ----
 *
 * Mounted here for the same reason as the others: it inherits the
 * `authenticate` + `authorize('SUPER_ADMIN')` pair, so a business's ledger is
 * Super Admin only by construction.
 *
 * The invoice endpoints it drives are the EXISTING ones further down this
 * file -- /businesses/:id/invoice, .../invoice.pdf and .../billing-periods.
 * Generate Invoice was not reimplemented; only the button moved.
 */
router.use('/', businessAccountRoutes);

/* ---- GST Report ----
 *
 * Mounted here for the same reason as everything above: it inherits the
 * `authenticate` + `authorize('SUPER_ADMIN')` pair, so the return data for
 * every business is Super Admin only by construction.
 *
 * A READ over invoices that already exist. It issues nothing and
 * regenerates nothing -- the existing invoice endpoints are untouched.
 */
router.use('/', gstReportRoutes);

/* ---- Purchase, Supplier and Expense ----
 *
 * Mounted here for the same reason as everything above: it inherits the
 * `authenticate` + `authorize('SUPER_ADMIN')` pair, so creating a purchase,
 * paying a supplier and recording an expense are Super Admin only by
 * construction rather than by a check each route remembers to make.
 */
router.use('/', purchaseRoutes);

/* ---- Reports ----
 *
 * Mounted here for the same reason as everything above: it inherits the
 * `authenticate` + `authorize('SUPER_ADMIN')` pair, so the KG reports are
 * Super Admin only by construction.
 */
router.use('/', reportRoutes);

/* ---- Transaction Summary ----
 *
 * The home page's headline grid: Sale, Collection, Product Count and Expense
 * across today, this month, this year and all time. Every figure is a SUM or
 * COUNT over the rows that justify it — see `transactionSummary.service`.
 */
router.get('/transaction-summary', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await transactionSummary(), 'Transaction summary fetched');
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/super-admin/transaction-summary/sale?period=today|month
 *
 * The ORDERS BEHIND a Sale card: who each one is for, and what it came to.
 * Opened by tapping Today Sale or Current Month Sale on the home page.
 *
 * Nothing new is computed here. It is the same `orders` rows the Sale card
 * already sums, under the same `status <> 'CANCELLED'` filter and the same
 * business-timezone day, so the list adds up to the card that opened it --
 * see `saleDetail`.
 *
 * Only the two periods that are clickable are accepted. `year` and `total`
 * are refused rather than quietly answered, so a mistyped link cannot return
 * a list nothing on screen claims to be about.
 */
router.get(
  '/transaction-summary/sale',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const period = String(req.query.period ?? '').trim().toLowerCase();
      if (period !== 'today' && period !== 'month') {
        throw new AppError('Period must be either today or month.', 400);
      }
      sendSuccess(res, await saleDetail(period), 'Sale detail fetched');
    } catch (error) {
      next(error);
    }
  }
);

/* ---- Sales ---- */

// GET /api/super-admin/sales/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
router.get('/sales/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const summary = await getSalesSummary(asString(req.query.from), asString(req.query.to));
    sendSuccess(res, summary, 'Sales summary fetched successfully');
  } catch (error) {
    next(error);
  }
});

// GET /api/super-admin/sales/timeseries?from=&to=&granularity=day|month
router.get('/sales/timeseries', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const series = await getSalesTimeseries(
      asString(req.query.from),
      asString(req.query.to),
      asString(req.query.granularity) || 'day'
    );
    sendSuccess(res, series, 'Sales timeseries fetched successfully');
  } catch (error) {
    next(error);
  }
});

/* ---- Approval queue ---- */

// GET /api/super-admin/approvals/businesses?status=PENDING
router.get('/approvals/businesses', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await listBusinessApprovals(asString(req.query.status) || 'PENDING');
    sendSuccess(res, rows, 'Business approval requests fetched successfully');
  } catch (error) {
    next(error);
  }
});

// GET /api/super-admin/approvals/riders?status=PENDING
router.get('/approvals/riders', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await listRiderApprovals(asString(req.query.status) || 'PENDING');
    sendSuccess(res, rows, 'Rider approval requests fetched successfully');
  } catch (error) {
    next(error);
  }
});

// PATCH /api/super-admin/approvals/businesses/:id   { action: 'approve' | 'reject', note? }
router.patch(
  '/approvals/businesses/:id',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const result = await decideBusiness(
        authReq.user!.id,
        req.params.id,
        req.body?.action,
        req.body?.note
      );
      sendSuccess(res, result, `Business ${result.status.toLowerCase()}`);
    } catch (error) {
      next(error);
    }
  }
);

// PATCH /api/super-admin/approvals/riders/:id   { action: 'approve' | 'reject', note? }
router.patch('/approvals/riders/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const result = await decideRider(
      authReq.user!.id,
      req.params.id,
      req.body?.action,
      req.body?.note
    );
    sendSuccess(res, result, `Rider ${result.approval_status.toLowerCase()}`);
  } catch (error) {
    next(error);
  }
});

/* ---- Company / Establishment Details ---- */

// GET /api/super-admin/businesses?incomplete=true
// Every business with its completeness, so gaps are visible at a glance.
router.get('/businesses', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const onlyIncomplete = String(req.query.incomplete || '').toLowerCase() === 'true';
    const rows = await listBusinessCompleteness(onlyIncomplete);
    sendSuccess(res, rows, 'Businesses fetched successfully');
  } catch (error) {
    next(error);
  }
});

// GET /api/super-admin/businesses/:id
router.get('/businesses/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const detail = await getBusinessDetail(req.params.id);
    sendSuccess(res, detail, 'Establishment details fetched successfully');
  } catch (error) {
    next(error);
  }
});

// PUT /api/super-admin/businesses/:id
// Fills in whatever was missed during onboarding.
router.put('/businesses/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const detail = await updateBusinessDetail(req.params.id, req.body);
    sendSuccess(res, detail, 'Establishment details updated successfully');
  } catch (error) {
    next(error);
  }
});


/* ---- Direct entry creation: REMOVED ----
 *
 * POST /api/super-admin/businesses and POST /api/super-admin/riders are
 * gone, along with the service functions behind them. A Super Admin does not
 * create a business or a rider; a MANAGER raises a creation request and the
 * Super Admin APPROVES it, which is the /requests routes mounted above.
 *
 * The endpoints are removed rather than merely hidden in the app, so the
 * capability is actually absent: a client calling either path gets a 404
 * from the router, not a business.
 *
 * Nothing else moved. Listing, viewing, editing, approving, disabling and
 * deleting businesses and riders are all still here, and rider login,
 * assignment and every rider API are untouched.
 */

/* ===================================================================
 * GST VERIFICATION  (used by the business registration form)
 * =================================================================== */

/**
 * Verifies one GSTIN with the configured provider and returns the taxpayer
 * details.
 *
 * The whole point of this endpoint is that the credentials stay here: the
 * form sends a number and gets back what the provider said. Nothing about the
 * upstream call — which provider, its URL, its key — is exposed, so the
 * provider can be swapped without the app changing.
 *
 * SUPER_ADMIN only, like every route on this router.
 */
router.post('/gst/verify', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Format and check digit are validated inside, so an obviously wrong
    // number is refused with a 400 before the provider is ever called.
    const details = await verifyGstin(req.body?.gstin ?? req.body?.gst_number);

    sendSuccess(
      res,
      details,
      details.active
        ? 'GST verified.'
        : `This GST registration is ${details.status || 'not active'}.`
    );
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/super-admin/gst/lookup   { gstin }
 *
 * The SAME response shape as POST /api/manager/gst/verify, on purpose: the
 * Business form is one component shared by registration and editing, so it
 * must get one answer shape whichever role is using it. The PAN is derived
 * here from characters 3-12 of the GSTIN so the form can show it read-only;
 * it is derived AGAIN on save and that copy is the one stored.
 *
 * The provider, its URL and its key never leave the server.
 */
router.post('/gst/lookup', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const submitted = req.body?.gstin ?? req.body?.gst_number;
    if (typeof submitted !== 'string' || !submitted.trim()) {
      throw new AppError('Please enter a GST number.', 400);
    }

    // The richer of the two lookups: it carries the registered ADDRESS,
    // which is what fills the Legal Address field.
    const details = await verifyGstin(submitted);

    return sendSuccess(
      res,
      {
        verified: details.active,
        data: {
          gstin: details.gstin,
          pan_number: panFromGstin(details.gstin),
          legalName: details.legalName,
          tradeName: details.tradeName,
          registrationStatus: details.status,
          state: details.address.state,
          address: details.address.full,
          city: details.address.city,
          pincode: details.address.pincode,
        },
      },
      details.active
        ? 'GST verified.'
        : `This GST registration is ${details.status || 'not active'}.`
    );
  } catch (error) {
    return next(error);
  }
});

/**
 * Verifies a GSTIN and answers in the normalised shape.
 *
 * `verified` is the verdict: true when the provider confirmed an active
 * registration, false when it was reached and said otherwise. Both are a 200,
 * because the request itself succeeded — only our own faults (no key, quota
 * gone, provider down) become 5xx, so the UI can tell "this GSTIN is no good"
 * apart from "we could not check".
 *
 * SUPER_ADMIN only, like every route on this router. The provider, its URL and
 * its key are never part of the response.
 */
router.post('/verify-gstin', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const submitted = req.body?.gstin ?? req.body?.gst_number;

    // Nothing to verify is an incomplete request, not a verdict about a
    // GSTIN, so it answers 400 rather than "verified: false".
    if (typeof submitted !== 'string' || !submitted.trim()) {
      throw new AppError('Please enter a GST number.', 400);
    }

    const result = await verifyGSTIN(submitted);

    if (!result.valid) {
      return sendSuccess(
        res,
        { verified: false, gstin: result.gstin },
        result.message || 'GSTIN could not be verified'
      );
    }

    return sendSuccess(
      res,
      {
        verified: true,
        data: {
          gstin: result.gstin,
          legalName: result.legalName,
          tradeName: result.tradeName,
          registrationStatus: result.registrationStatus,
          businessType: result.businessType,
          state: result.state,
          registrationDate: result.registrationDate,
        },
      },
      'GSTIN verified'
    );
  } catch (error) {
    // Missing key, exhausted quota or a provider outage — never reported as
    // an invalid GSTIN.
    return next(error);
  }
});

/* ===================================================================
 * GST INVOICE  (business-wise, for a chosen period)
 * =================================================================== */

/**
 * The invoice as data — the same figures the PDF is drawn from.
 *
 * Useful for showing a preview before the download, and it keeps the two
 * from ever disagreeing: both come from buildInvoice.
 */
/**
 * GET /api/super-admin/businesses/:id/billing-periods?count=6
 *
 * The last few invoice windows for this business, computed from ITS OWN
 * billing cycle. Lets the operator choose "August 2026" or "1-14 Aug 2026"
 * rather than typing two dates and hoping they line up with a billing period.
 */
router.get(
  '/businesses/:id/billing-periods',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const count = Number(req.query.count) || 6;
      const periods = await recentPeriodsForBusiness(req.params.id, count);
      sendSuccess(res, periods, 'Billing periods fetched successfully');
    } catch (error) {
      next(error);
    }
  }
);

/*
 * `laundry_type=hotel|guest` narrows every endpoint below to ONE laundry
 * type, which is what makes the Hotel and Guest invoices two separate
 * documents that never share a line. Leaving it off bills both, exactly as
 * these endpoints always did — which is what keeps a historical invoice, and
 * the payment receipts recorded against it, opening unchanged.
 */
router.get('/businesses/:id/invoice', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const laundryType = parseLaundryType(req.query.laundry_type);
    // The deduction the operator typed, if any. Absent means none, which is
    // what every caller that predates the field sends.
    /*
     * `period_mode=custom` bills exactly the dates given -- Daily (one date
     * on both ends) and Date Range. Absent, the dates resolve to the
     * business's registered cycle exactly as they always have, so every
     * existing caller is unaffected.
     */
    const custom = String(req.query.period_mode ?? '').toLowerCase() === 'custom';
    const invoice = await buildInvoice(
      req.params.id, req.query.from, req.query.to, laundryType,
      req.query.discount_percent, false, false, custom
    );
    sendSuccess(res, invoice, 'Invoice generated');
  } catch (error) {
    next(error);
  }
});

/**
 * The invoice as a PDF.
 *
 * Every amount is computed on the server from the orders in the window; the
 * client receives finished bytes, so there is nothing left for it to alter.
 */
router.get('/businesses/:id/invoice.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const authReq = req as AuthenticatedRequest;
    const laundryType = parseLaundryType(req.query.laundry_type);
    /*
     * `true` — this is the ISSUE. Downloading the document is what puts the
     * invoice on record, so it is also what takes a serial from the global
     * sequence. The preview endpoint above deliberately does not.
     */
    const custom = String(req.query.period_mode ?? '').toLowerCase() === 'custom';
    const invoice = await buildInvoice(
      req.params.id, req.query.from, req.query.to, laundryType,
      req.query.discount_percent, true, false, custom
    );
    const pdf = await renderInvoicePdf(invoice);

    /*
     * THE INVOICE IS NOW ON RECORD, BEFORE THE BYTES GO OUT.
     *
     * Recorded here, at the PDF, rather than at the JSON endpoint above:
     * `/invoice` is the preview the operator looks at before deciding, and a
     * preview is not an issued invoice. Downloading the document is the act
     * that issues it, so that is what puts it in the business's history.
     *
     * AWAITED, WHICH IT WAS NOT. The write was started and left to finish on
     * its own while the response was already being sent — so the app, which
     * reloads the Issued Invoice list the moment the download returns, raced
     * the INSERT and routinely refetched a list that did not yet contain the
     * invoice just generated. That is the "it only appears after a manual
     * refresh" the operator sees, and awaiting the write closes it: by the
     * time the client holds the PDF, the row it will ask for exists.
     *
     * ITS FAILURE STILL COSTS NOTHING. The PDF has been rendered and the
     * operator is entitled to it, so a history write that throws is logged
     * and swallowed here rather than turned into a failed download — exactly
     * as before. Idempotent, so a retried download does not duplicate.
     */
    try {
      await recordInvoice(invoice, { generatedBy: authReq.user!.id });
    } catch (e: any) {
      logger.error(
        `[Invoice] could not record ${invoice.invoice_number} in history: ${e?.message || e}`
      );
    }

    // Named by the establishment and the period — see `invoiceFileName`. The
    // full invoice number stays the identifier, in the log line below and on
    // the document itself.
    const fileName = invoiceFileName(invoice);
    logger.info(
      `[Invoice] ${invoice.invoice_number} downloaded by super admin ${authReq.user!.id}`
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', String(pdf.length));
    /*
     * NEVER CACHED, ANYWHERE ON THE WAY BACK.
     *
     * The document is re-rendered from the orders on every request, so its
     * bytes legitimately change between two identical URLs — a corrected
     * quantity, a regenerated invoice. Nothing here carries a validator, so a
     * client heuristically caching a 200 for a GET would hand the operator an
     * invoice that no longer exists in the database. Said explicitly rather
     * than left to the intermediaries to guess.
     */
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.end(pdf);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /businesses/:id/item-report.pdf?from=&to=&laundry_type=
 *
 * THE SECOND DOCUMENT: the day-wise item quantity sheet that accompanies the
 * invoice. Item names down the side, dates across the top, quantities in the
 * cells, totals along the foot.
 *
 * IT TAKES THE SAME THREE PARAMETERS AS THE INVOICE ABOVE, and the app sends
 * the very values it just generated the invoice with — so the two documents
 * cannot end up describing different windows or different laundry types.
 * `from` and `to` are REQUIRED here: there is no billing-cycle fallback to
 * guess a period with, because this sheet only exists to accompany an invoice
 * whose period is already decided.
 */
router.get(
  '/businesses/:id/item-report.pdf',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const authReq = req as AuthenticatedRequest;
      const laundryType = parseLaundryType(req.query.laundry_type);
      const report = await buildItemQuantityReport(
        req.params.id,
        req.query.from,
        req.query.to,
        laundryType
      );
      const pdf = await renderItemQuantityReportPdf(report);
      const fileName = itemQuantityReportFileName(report);

      logger.info(
        `[ItemReport] ${report.invoice_number} downloaded by super admin ${authReq.user!.id}`
      );

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(pdf.length));
      res.end(pdf);
    } catch (error) {
      next(error);
    }
  }
);

export default router;
