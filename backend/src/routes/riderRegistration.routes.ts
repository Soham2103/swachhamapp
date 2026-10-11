import express, { Router, Response, NextFunction } from 'express';
import { sendSuccess } from '../utils/response';
import { authenticate, authorize, AuthenticatedRequest } from '../middleware/auth';
import { AppError } from '../utils/appError';
import {
  saveLicensePhoto, getLicensePhoto, getRiderLicense, saveRiderLicense, vehicleOptions,
  assertCanViewRider, assertCanViewPhoto, Actor,
} from '../services/riderLicense.service';
import { updateRiderRequest } from '../services/creationRequest.service';

/**
 * RIDER REGISTRATION — /api/rider-registration
 *
 * ONE API FOR THE SUPER ADMIN AND THE MANAGER, so both register and edit a
 * rider with the same form, the same checks and the same files.
 *
 *   GET  /vehicles            registered vehicle numbers, for the dropdown     both
 *   POST /photo               upload a license photo (JPG) -> { document_id }  both
 *   GET  /photo/:id           one license photo — PRIVATE                      both*
 *   PUT  /requests/:id        edit a PENDING rider request (all fields)        both*
 *   GET  /riders/:userId      a rider's profile: details, license, vehicle     both*
 *   PUT  /riders/:userId      edit an approved rider's license / vehicle / photo  SUPER_ADMIN
 *
 *   * A Manager only for their OWN: requests they raised, riders those
 *     requests created, photos they uploaded. See riderLicense.service.
 *
 * Registering itself (the request) is the existing POST /api/manager/requests/rider,
 * open to both roles; approving stays with the Super Admin.
 */

const router = Router();
router.use(authenticate);
router.use(authorize('MANAGER', 'SUPER_ADMIN'));

const actor = (req: AuthenticatedRequest): Actor => ({
  id: String(req.user?.id ?? ''),
  role: String(req.user?.role ?? ''),
});

/* A photo is beyond the app-wide 100kb JSON limit; server.ts skips its parser
   for this path and this one takes over. */
const photoParser = express.json({ limit: '10mb' });

router.get('/vehicles', async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    sendSuccess(res, { vehicles: await vehicleOptions() }, 'Vehicles fetched');
  } catch (error) { next(error); }
});

router.post('/photo', photoParser, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = await saveLicensePhoto(req.body?.image_base64, actor(req).id);
    sendSuccess(res, { document_id: id }, 'License photo saved', 201);
  } catch (error) { next(error); }
});

router.get('/photo/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    await assertCanViewPhoto(actor(req), req.params.id);
    const photo = await getLicensePhoto(req.params.id);
    res.setHeader('Content-Type', photo.mime);
    res.setHeader('Content-Length', String(photo.content.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(photo.content);
  } catch (error) { next(error); }
});

router.put('/requests/:id', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const request = await updateRiderRequest(actor(req), String(req.params.id), req.body || {});
    sendSuccess(res, request, 'Rider request updated');
  } catch (error) { next(error); }
});

router.get('/riders/:userId', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    await assertCanViewRider(actor(req), String(req.params.userId));
    const rider = await getRiderLicense(req.params.userId);
    sendSuccess(res, { ...rider, can_edit: actor(req).role === 'SUPER_ADMIN' }, 'Rider fetched');
  } catch (error) { next(error); }
});

router.put('/riders/:userId', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    if (actor(req).role !== 'SUPER_ADMIN') {
      throw new AppError('Only a Super Admin can edit an approved rider.', 403);
    }
    sendSuccess(res, await saveRiderLicense(req.params.userId, req.body || {}, actor(req).id), 'Rider updated');
  } catch (error) { next(error); }
});

export default router;
