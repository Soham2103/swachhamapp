import express, { Router, Request, Response, NextFunction } from 'express';
import {
  listCustomerPrices,
  getCustomerPriceById,
  createCustomerPrice,
  updateCustomerPrice,
  deleteCustomerPrice,
  listBusinessPrices,
  getBusinessPriceById,
  createBusinessPrice,
  updateBusinessPrice,
  deleteBusinessPrice,
  listPriceableItems,
  listItemCategories,
  listServiceTypes,
  listLaundryTypes,
  createCatalogueItem,
  setCatalogueItemUnit,
  createItemWithCustomerPrice,
} from '../services/priceList.service';
import {
  buildCustomerPriceListDocument,
  buildBusinessPriceListDocument,
  renderPriceListPdf,
  PriceListDocument,
} from '../services/priceListPdf.service';
import {
  buildBusinessPriceTemplate,
  previewBusinessPriceUpload,
  applyBusinessPriceUpload,
} from '../services/businessPriceImport.service';
import { parseLaundryType, parseOptionalLaundryType } from '../services/priceList.service';
import { sendSuccess } from '../utils/response';
import { AppError } from '../utils/appError';
import { AuthenticatedRequest } from '../middleware/auth';
import { logger } from '../utils/logger';

/**
 * Price List, under the super admin router.
 *
 * This router is mounted INSIDE superAdmin.routes.ts, which already runs
 * `authenticate` then `authorize('SUPER_ADMIN')` on everything below it.
 * That is deliberate: there is one authentication system in this app and
 * this section does not add a second one. Every route here is therefore
 * SUPER_ADMIN only, and no customer or business token can reach it.
 *
 *   /prices/customers            the global customer price list
 *   /prices/businesses/:id       one business's own price list
 *   /prices/items                catalogue items, for the pickers
 */

const router = Router();

const asString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;

const asBool = (value: unknown): boolean => String(value ?? '').toLowerCase() === 'true';

/**
 * The parser for the two bulk price-update uploads.
 *
 * A base64 spreadsheet does not fit the app-wide 100kb JSON limit, so
 * `server.ts` skips these paths and they are parsed here instead -- the same
 * arrangement the defect photo and the walking-order import already use. 12mb
 * is far more than a few thousand rows of names and prices needs, and it
 * applies to these two routes alone.
 */
const priceUploadBody = express.json({ limit: '12mb' });

/** The base64 .xlsx off the request, or the reason it is not usable. */
function requireUploadedFile(body: any): string {
  const file = asString(body?.file_base64);
  if (!file) {
    throw new AppError('An Excel file is required.', 400);
  }
  return file;
}

/**
 * Writes a finished price-list document out as a PDF download.
 *
 * One helper for both lists, so the two downloads cannot drift apart in how
 * they are named, typed or measured.
 */
function sendPriceListPdf(res: Response, document: PriceListDocument, pdf: Buffer): void {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${document.fileName}"`);
  res.setHeader('Content-Length', String(pdf.length));
  res.end(pdf);
}

/* ===================================================================
 * CATALOGUE  — what can be priced
 * =================================================================== */

// GET /api/super-admin/prices/items
//       ?search=&unpriced=true&category_id=&subcategory_id=&laundry_type=
//
// `laundry_type` narrows the picker to the catalogue THAT price list prices:
// the business one for Hotel Laundry, the three customer garment categories
// for Guest. Omitted -- which is what the Customer Price List sends -- it
// offers every catalogue item, exactly as before.
router.get('/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const items = await listPriceableItems({
      search: asString(req.query.search),
      unpricedOnly: asBool(req.query.unpriced),
      // The dependent pickers: a top-level category matches everything
      // beneath it; a sub-category narrows to exactly its own items.
      categoryId: asString(req.query.category_id),
      subcategoryId: asString(req.query.subcategory_id),
      laundryType: parseOptionalLaundryType(req.query.laundry_type),
    });
    sendSuccess(res, items, 'Items fetched successfully');
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/super-admin/prices/items
 *   { item_name, category_id, subcategory_id?, unit?, service_types?, is_active? }
 *
 * "+ Create New Item", from EITHER price list. It creates the catalogue row
 * and nothing else: no price is implied, because the Customer Price List and
 * the Business Price List price the same item differently and neither may be
 * guessed from the other.
 *
 * The item is filed under the sub-category, by id, through the existing
 * `service_categories` tree. A duplicate name inside one sub-category is
 * refused here with 409 -- the rule lives in the service, not in the form.
 *
 * The same handler is also mounted as POST /api/super-admin/items.
 */
router.post('/items', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await createCatalogueItem(req.body ?? {});
    sendSuccess(res, item, 'Item created successfully', 201);
  } catch (error) {
    next(error);
  }
});

/**
 * PATCH /api/super-admin/prices/items/:id/unit   { unit: 'Nos' | 'Kg' }
 *
 * Sets how an item is counted. The unit is the ITEM's, held on the
 * catalogue row, so it applies wherever that item is priced -- a bath towel
 * is counted in Nos for every hotel. Orders already placed are unaffected:
 * `order_items.unit` is snapshot when the order is taken.
 */
router.patch('/items/:id/unit', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const item = await setCatalogueItemUnit(req.params.id, req.body?.unit);
    sendSuccess(res, item, `Unit set to ${item.unit}.`);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/super-admin/prices/categories?laundry_type=hotel|guest
 *
 * The whole two-level tree in one call: rows with `parent_id: null` are
 * Categories, the rest are Sub-categories pointing at them. Categories with
 * no items are omitted.
 *
 * `laundry_type` narrows it to one price list's catalogue, and renames the
 * Guest three to Men's / Women's / Kids so the dropdown reads the same as the
 * list below it. Omitted, every category comes back as it always did.
 */
router.get('/categories', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const categories = await listItemCategories(parseOptionalLaundryType(req.query.laundry_type));
    sendSuccess(res, categories, 'Categories fetched successfully');
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/super-admin/prices/laundry-types
 *
 * Hotel Laundry / Guest Laundry, for the Business Price List selector. Fixed
 * by the schema's ENUM, so the UI cannot offer a type the backend would
 * refuse and a client cannot invent one.
 */
router.get('/laundry-types', (_req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, listLaundryTypes(), 'Laundry types fetched successfully');
  } catch (error) {
    next(error);
  }
});

// GET /api/super-admin/prices/service-types
router.get('/service-types', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await listServiceTypes(), 'Services fetched successfully');
  } catch (error) {
    next(error);
  }
});

/* ===================================================================
 * CUSTOMER PRICE LIST  — one global price per item
 * =================================================================== */

// GET /api/super-admin/prices/customers?search=&active_only=true
router.get('/customers', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await listCustomerPrices({
      search: asString(req.query.search),
      // Disabled rows are listed by default so they can be re-enabled.
      includeInactive: !asBool(req.query.active_only),
    });
    sendSuccess(res, rows, 'Customer price list fetched successfully');
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/super-admin/prices/customers.pdf?include_inactive=true
 *
 * The customer price list as a printable sheet — the WHOLE list, grouped
 * Category -> Sub-category -> Item in the catalogue's own order.
 *
 * Not the screen's current selection: that screen requires a Category and a
 * Sub-category before it shows anything, so printing what is on it could only
 * ever produce one sub-category.
 *
 * Declared ABOVE '/customers/:id' — Express matches in registration order and
 * would otherwise read "customers.pdf" as an id. (It does not here, since the
 * dot is in the same segment as "customers", but the ordering is kept so the
 * next path added cannot quietly break it.)
 */
router.get('/customers.pdf', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const document = await buildCustomerPriceListDocument({
      // Disabled rows are off a printed list by default: a switched-off price
      // is not a price anybody pays.
      includeInactive: asBool(req.query.include_inactive),
    });
    const pdf = await renderPriceListPdf(document);

    logger.info(
      `[PriceList] Customer price list PDF (${document.itemCount} items) downloaded by ` +
        `super admin ${(req as AuthenticatedRequest).user!.id}`
    );

    sendPriceListPdf(res, document, pdf);
  } catch (error) {
    next(error);
  }
});

// GET /api/super-admin/prices/customers/:id
router.get('/customers/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await getCustomerPriceById(req.params.id), 'Customer price fetched');
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/super-admin/prices/customers
 *
 * Two shapes, because the form has two jobs:
 *
 *   { item_id, customer_price, ... }        price an item that exists
 *   { item_name, category_id, ... }         add the item AND price it
 *
 * The second creates a normal `services` row, not a parallel item
 * record, so the catalogue keeps one identity per item.
 */
router.post('/customers', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body ?? {};
    const row = body.item_id
      ? await createCustomerPrice(body)
      : await createItemWithCustomerPrice(body);
    sendSuccess(res, row, 'Customer price added successfully', 201);
  } catch (error) {
    next(error);
  }
});

// PUT /api/super-admin/prices/customers/:id   { customer_price?, original_price?, is_active? }
router.put('/customers/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const row = await updateCustomerPrice(req.params.id, req.body ?? {});
    sendSuccess(res, row, 'Customer price updated successfully');
  } catch (error) {
    next(error);
  }
});

/**
 * DELETE /api/super-admin/prices/customers/:id?hard=true
 *
 * Soft by default: the row is disabled, not removed, because historical
 * order lines reference the item and their invoices must stay readable.
 * `hard=true` is refused as soon as any order names the item.
 */
router.delete('/customers/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await deleteCustomerPrice(req.params.id, asBool(req.query.hard));
    sendSuccess(
      res,
      result,
      result.deleted ? 'Customer price deleted' : 'Customer price disabled'
    );
  } catch (error) {
    next(error);
  }
});

/* ===================================================================
 * BUSINESS PRICE LIST  — a separate price per business
 * =================================================================== */

/**
 * GET /api/super-admin/prices/businesses/:businessId?laundry_type=HOTEL_LAUNDRY
 *
 * Every catalogue item for this business AT ONE LAUNDRY TYPE, including the
 * ones that have no price configured yet (`price: null`) — that list is what
 * the UI needs to show "not set" rows rather than pretending they do not
 * exist.
 *
 * `configured=true` narrows it to the rows that do have a price.
 */
router.get('/businesses/:businessId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await listBusinessPrices(req.params.businessId, {
      // One laundry type per listing — Hotel and Guest are priced
      // separately, so a single table mixing them would be ambiguous.
      // Defaults to Hotel Laundry when not specified.
      laundryType: asString(req.query.laundry_type),
      search: asString(req.query.search),
      onlyConfigured: asBool(req.query.configured),
      includeInactiveItems: asBool(req.query.include_inactive_items),
    });
    sendSuccess(res, rows, 'Business price list fetched successfully');
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/super-admin/prices/businesses/:businessId
 *   { item_id, laundry_type, price, is_active? }
 *
 * `laundry_type` is HOTEL_LAUNDRY or GUEST_LAUNDRY. The same item at the
 * other type is a separate entry and is allowed; the same item at the SAME
 * type twice is refused with 409.
 */
router.post('/businesses/:businessId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const row = await createBusinessPrice(req.params.businessId, req.body ?? {});
    sendSuccess(res, row, 'Business price added successfully', 201);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/super-admin/prices/businesses/:businessId/price-list.pdf
 *        ?laundry_type=hotel|guest&include_unset=true
 *
 * ONE business's rate card, at ONE laundry type, as a printable sheet.
 *
 * ORDER MATTERS. This is declared ABOVE '/businesses/:businessId/:priceId',
 * because Express matches in registration order and that route would
 * otherwise take "price-list.pdf" for a price id and answer 404.
 *
 * The laundry type is part of what the sheet IS, not a filter on it — Hotel
 * and Guest are separately priced, so each gets its own sheet rather than one
 * sheet with two rates per item.
 */
router.get(
  '/businesses/:businessId/price-list.pdf',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const document = await buildBusinessPriceListDocument(req.params.businessId, {
        laundryType: asString(req.query.laundry_type),
        // Items with no rate are off a rate card by default; the super admin
        // can ask for them when the gaps are what they want on paper.
        includeUnset: asBool(req.query.include_unset),
      });
      const pdf = await renderPriceListPdf(document);

      logger.info(
        `[PriceList] Business price list PDF for ${req.params.businessId} ` +
          `(${document.itemCount} items) downloaded by super admin ` +
          `${(req as AuthenticatedRequest).user!.id}`
      );

      sendPriceListPdf(res, document, pdf);
    } catch (error) {
      next(error);
    }
  }
);

/* -------------------------------------------------------------------
 * BULK PRICE UPDATE — download the rate card, edit Price, upload it back
 *
 * ORDER MATTERS, for the same reason as `price-list.pdf` above: all three
 * paths below sit under '/businesses/:businessId/...' and Express matches in
 * registration order, so '/businesses/:businessId/:priceId' would otherwise
 * read "price-template.xlsx" as a price id and answer 404.
 *
 * The BUSINESS and the LAUNDRY TYPE are in the URL and the body, never in the
 * spreadsheet: both are chosen on the screen and are what the whole upload
 * belongs to. A column for either would let one file re-price the wrong
 * establishment. See businessPriceImport.service.ts.
 * ------------------------------------------------------------------- */

/**
 * GET /api/super-admin/prices/businesses/:businessId/price-template.xlsx
 *        ?laundry_type=hotel|guest&include_unset=true
 *
 * This business's price list at this laundry type, as the editable sheet:
 * Main Category | Subcategory | Service Type | Item Name | Price, with the
 * current price already filled in. Its four identifying columns therefore
 * hold values that already exist and will match on the way back.
 *
 * `include_unset` adds the lines this business has no rate for, with a blank
 * Price to be filled in -- the same flag, and the same default, as the printed
 * rate card above. Off by default because a blank Price is a rejected row on
 * the way back in; see buildBusinessPriceTemplate.
 */
router.get(
  '/businesses/:businessId/price-template.xlsx',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Required rather than defaulted: the sheet IS one laundry type's rate
      // card, and a Super Admin who meant Guest must not be handed Hotel.
      const laundryType = parseLaundryType(req.query.laundry_type);
      const { file, fileName } = await buildBusinessPriceTemplate(
        req.params.businessId,
        laundryType,
        { includeUnset: asBool(req.query.include_unset) }
      );

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(file.length));
      res.end(file);
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/super-admin/prices/businesses/:businessId/price-upload/preview
 *   { laundry_type, file_base64 }
 *
 * Validates the whole sheet and reports exactly what WOULD change. Writes
 * nothing. Row-level problems come back as a list rather than as one failure,
 * so every one of them can be fixed in a single pass.
 */
router.post(
  '/businesses/:businessId/price-upload/preview',
  priceUploadBody,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const laundryType = parseLaundryType(req.body?.laundry_type);
      const result = await previewBusinessPriceUpload(
        req.params.businessId,
        laundryType,
        requireUploadedFile(req.body)
      );
      sendSuccess(res, result, 'Price list validated');
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/super-admin/prices/businesses/:businessId/price-upload
 *   { laundry_type, file_base64 }
 *
 * Applies the prices. The sheet is re-validated here rather than trusting the
 * preview, and the accepted rows are written in one transaction.
 */
router.post(
  '/businesses/:businessId/price-upload',
  priceUploadBody,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const laundryType = parseLaundryType(req.body?.laundry_type);
      const result = await applyBusinessPriceUpload(
        req.params.businessId,
        laundryType,
        requireUploadedFile(req.body),
        // Who did it. The service writes the audit line, with the counts —
        // logging it here as well would only double every entry.
        (req as AuthenticatedRequest).user!.id
      );
      sendSuccess(res, result, 'Price List Upload Completed');
    } catch (error) {
      next(error);
    }
  }
);

// GET /api/super-admin/prices/businesses/:businessId/:priceId
router.get(
  '/businesses/:businessId/:priceId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const row = await getBusinessPriceById(req.params.businessId, req.params.priceId);
      sendSuccess(res, row, 'Business price fetched');
    } catch (error) {
      next(error);
    }
  }
);

// PUT /api/super-admin/prices/businesses/:businessId/:priceId   { price?, is_active? }
router.put(
  '/businesses/:businessId/:priceId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const row = await updateBusinessPrice(
        req.params.businessId,
        req.params.priceId,
        req.body ?? {}
      );
      sendSuccess(res, row, 'Business price updated successfully');
    } catch (error) {
      next(error);
    }
  }
);

// DELETE /api/super-admin/prices/businesses/:businessId/:priceId?hard=true
router.delete(
  '/businesses/:businessId/:priceId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await deleteBusinessPrice(
        req.params.businessId,
        req.params.priceId,
        asBool(req.query.hard)
      );
      sendSuccess(
        res,
        result,
        result.deleted ? 'Business price deleted' : 'Business price disabled'
      );
    } catch (error) {
      next(error);
    }
  }
);

export default router;
