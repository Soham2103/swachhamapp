import express, { Router, Response, NextFunction } from 'express';
import { sendSuccess } from '../utils/response';
import { AuthenticatedRequest } from '../middleware/auth';
import {
  listVehicles, getVehicle, getDocument, createVehicle, updateVehicle,
  listNotifications, markNotificationsRead, saveVehicleFile,
} from '../services/vehicle.service';

/**
 * VEHICLE INFORMATION — /api/super-admin/vehicles
 *
 *   GET    /                       the register (?search=)
 *   POST   /files                  upload ONE file (a document's JPG photo or PDF)
 *   POST   /                       register a vehicle (fields + its file ids)
 *   GET    /notifications          this Super Admin's expiry notifications
 *   POST   /notifications/read     mark some ({ ids }) or all as read
 *   GET    /documents/:id          one document file (JPG or PDF) — private
 *   GET    /:id                    one vehicle's profile
 *   PUT    /:id                    edit details / dates / replace images
 *
 * SUPER ADMIN ONLY: mounted under the Super Admin router, whose
 * `authenticate` + `authorize('SUPER_ADMIN')` cover every route here,
 * including the document images.
 */

const router = Router();

/*
 * The create and edit bodies carry document photos as base64, far beyond the
 * app-wide 100kb JSON limit. server.ts skips its own parser for exactly these
 * two paths; this one takes over with room for four photos.
 */
const photoParser = express.json({ limit: '30mb' });

const userId = (req: AuthenticatedRequest) => String(req.user?.id ?? '');

router.get('/', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const vehicles = await listVehicles(req.query.search);
    sendSuccess(res, { vehicles }, `${vehicles.length} vehicle(s)`);
  } catch (error) { next(error); }
});

router.post('/', photoParser, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const vehicle = await createVehicle(req.body || {}, userId(req));
    sendSuccess(res, vehicle, `Vehicle ${vehicle.registration_number} registered`, 201);
  } catch (error) { next(error); }
});

/**
 * ONE FILE: { doc_type: rc|puc|fitness|tax, kind: photo|pdf, base64, file_name }.
 * Uploaded on its own so a large PDF never rides inside the vehicle form.
 * Checked by content (a JPG is a JPG, a PDF is a PDF) and by size.
 */
const fileParser = express.json({ limit: '16mb' });
router.post('/files', fileParser, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const saved = await saveVehicleFile(
      req.body?.doc_type, req.body?.kind, req.body?.base64, req.body?.file_name, userId(req)
    );
    sendSuccess(res, saved, 'File saved', 201);
  } catch (error) { next(error); }
});

router.get('/notifications', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await listNotifications(userId(req)), 'Notifications fetched');
  } catch (error) { next(error); }
});

router.post('/notifications/read', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    await markNotificationsRead(userId(req), req.body?.ids);
    sendSuccess(res, { ok: true }, 'Marked as read');
  } catch (error) { next(error); }
});

/** A document image. Never cached by a shared cache; never served without sign-in. */
router.get('/documents/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const doc = await getDocument(req.params.id);
    res.setHeader('Content-Type', doc.mime);
    if (doc.mime === 'application/pdf') {
      const name = (doc.fileName || `document-${req.params.id}.pdf`).replace(/[^A-Za-z0-9._-]+/g, '_');
      res.setHeader('Content-Disposition', `inline; filename="${name}"`);
    }
    res.setHeader('Content-Length', String(doc.content.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(doc.content);
  } catch (error) { next(error); }
});

router.get('/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await getVehicle(req.params.id), 'Vehicle fetched');
  } catch (error) { next(error); }
});

router.put('/:id', photoParser, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const vehicle = await updateVehicle(req.params.id, req.body || {}, userId(req));
    sendSuccess(res, vehicle, `Vehicle ${vehicle.registration_number} updated`);
  } catch (error) { next(error); }
});

export default router;
