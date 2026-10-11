import express, { Router, Response, NextFunction } from 'express';
import { sendSuccess } from '../utils/response';
import { AuthenticatedRequest } from '../middleware/auth';
import {
  saveLicensePhoto, getLicensePhoto, getRiderLicense, saveRiderLicense,
} from '../services/riderLicense.service';

/**
 * RIDER LICENSE — /api/super-admin/rider-licenses
 *
 *   POST /photo              upload a license photo (base64 JPG) -> { document_id }
 *   GET  /photo/:id          one license photo (JPG) — private
 *   GET  /:userId            a rider's license number, vehicle and photo id
 *   PUT  /:userId            save them (license number, vehicle, new photo id)
 *
 * SUPER ADMIN ONLY: mounted under the Super Admin router, whose
 * `authenticate` + `authorize('SUPER_ADMIN')` cover every route here — the
 * photos and the rider data included.
 */

const router = Router();

/* A photo is far beyond the app-wide 100kb JSON limit; server.ts skips its
   own parser for this path and this one takes over. */
const photoParser = express.json({ limit: '10mb' });

const editor = (req: AuthenticatedRequest) => String(req.user?.id ?? '');

router.post('/photo', photoParser, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = await saveLicensePhoto(req.body?.image_base64, editor(req));
    sendSuccess(res, { document_id: id }, 'License photo saved', 201);
  } catch (error) { next(error); }
});

router.get('/photo/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const photo = await getLicensePhoto(req.params.id);
    res.setHeader('Content-Type', photo.mime);
    res.setHeader('Content-Length', String(photo.content.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(photo.content);
  } catch (error) { next(error); }
});

router.get('/:userId', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await getRiderLicense(req.params.userId), 'Rider license fetched');
  } catch (error) { next(error); }
});

router.put('/:userId', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, await saveRiderLicense(req.params.userId, req.body || {}, editor(req)), 'Rider license saved');
  } catch (error) { next(error); }
});

export default router;
