import { query } from '../config/database';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import { ensureVehicleSchema } from './vehicle.service';

/**
 * RIDER LICENSE AND VEHICLE — the license number, the license photo and the
 * vehicle a rider rides.
 *
 *   rider_licenses    one row per rider account: license number, the vehicle
 *                     it is assigned (vehicles.id) and the license photo.
 *                     VEHICLE ASSIGNMENT IS NOT EXCLUSIVE: there is no unique
 *                     key on vehicle_id, so any number of riders can share
 *                     one vehicle.
 *   rider_documents   the license photos, as JPGs, in the database — never
 *                     under the public /uploads folder. Served only through
 *                     the Super Admin API (signed-in Super Admin), and they
 *                     survive a redeploy.
 *
 * A photo is uploaded on its own first (it is too large for the request JSON)
 * and its id is then carried by the rider request; at approval the license
 * row is written for the new rider account. See creationRequest.service.
 */

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

let schemaReady: Promise<void> | null = null;

export function ensureRiderLicenseSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await ensureVehicleSchema(); // rider_licenses references vehicles
      await query(`CREATE TABLE IF NOT EXISTS rider_documents (
        id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
        user_id BIGINT UNSIGNED NULL,
        doc_type ENUM('LICENSE') NOT NULL DEFAULT 'LICENSE',
        mime_type VARCHAR(32) NOT NULL DEFAULT 'image/jpeg',
        byte_size INT UNSIGNED NOT NULL,
        content MEDIUMBLOB NOT NULL,
        uploaded_by BIGINT UNSIGNED NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_rider_doc_user (user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
      await query(`CREATE TABLE IF NOT EXISTS rider_licenses (
        user_id BIGINT UNSIGNED PRIMARY KEY,
        license_number VARCHAR(20) NOT NULL,
        vehicle_id BIGINT UNSIGNED NULL,
        license_document_id BIGINT UNSIGNED NULL,
        updated_by BIGINT UNSIGNED NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_rider_license_number (license_number),
        INDEX idx_rider_license_vehicle (vehicle_id),
        CONSTRAINT fk_rider_license_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT fk_rider_license_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    })().catch((error) => {
      schemaReady = null;
      logger.error(`[RiderLicense] could not prepare the tables: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    });
  }
  return schemaReady;
}

/* ---- Validation ---- */

/** 'mh12 2011-0012345' -> 'MH1220110012345'. The stored form. */
export function normaliseLicense(raw: unknown): string {
  return String(raw ?? '').toUpperCase().replace(/[\s\-./]/g, '');
}

/**
 * The Indian driving licence number: state code (2 letters), RTO code
 * (2 digits), year of issue (4 digits), then a 7-digit serial —
 * e.g. MH12 20110012345. 15 characters once spaces and dashes are removed.
 */
export function validateLicenseNumber(raw: unknown): string {
  const value = normaliseLicense(raw);
  if (!value) throw new AppError('License number is required.', 400);
  if (!/^[A-Z]{2}[0-9]{2}(19|20)[0-9]{2}[0-9]{7}$/.test(value)) {
    throw new AppError('Enter a valid driving license number, e.g. MH12 20110012345.', 400);
  }
  return value;
}

/** A vehicle id from Vehicle Information, or null for "not assigned". */
export async function validateVehicleId(raw: unknown): Promise<{ id: string; registration_number: string } | null> {
  const value = String(raw ?? '').trim();
  if (!value || value === 'null') return null;
  if (!/^\d+$/.test(value)) throw new AppError('Choose a vehicle from the list.', 400);
  await ensureVehicleSchema();
  const found = await query<any>(`SELECT id, registration_number FROM vehicles WHERE id = ?`, [value]);
  if (found.rows.length === 0) throw new AppError('That vehicle was not found. Choose another.', 400);
  return { id: String(found.rows[0].id), registration_number: String(found.rows[0].registration_number) };
}

/** A license number may belong to one rider only. */
export async function assertLicenseNotTaken(license: string, exceptUserId?: string | null): Promise<void> {
  await ensureRiderLicenseSchema();
  const taken = await query<any>(
    `SELECT user_id FROM rider_licenses WHERE license_number = ? ${exceptUserId ? 'AND user_id <> ?' : ''}`,
    exceptUserId ? [license, exceptUserId] : [license]
  );
  if (taken.rows.length > 0) {
    throw new AppError(`License number ${license} is already registered to another rider.`, 409);
  }
}

/** A just-uploaded license photo that is not yet attached to any rider. */
export async function assertUnattachedPhoto(raw: unknown): Promise<string> {
  const id = String(raw ?? '').trim();
  if (!/^\d+$/.test(id)) throw new AppError('License photo is required.', 400);
  await ensureRiderLicenseSchema();
  const found = await query<any>(`SELECT id, user_id FROM rider_documents WHERE id = ?`, [id]);
  if (found.rows.length === 0) throw new AppError('The license photo was not found. Please add it again.', 400);
  if (found.rows[0].user_id !== null) throw new AppError('That license photo already belongs to a rider.', 400);
  return id;
}

/* ---- Photos ---- */

/** Stores a license photo (base64 JPG) and returns its id. Checked to be a JPG. */
export async function saveLicensePhoto(base64: unknown, uploadedBy: string): Promise<string> {
  await ensureRiderLicenseSchema();
  const text = String(base64 ?? '');
  const payload = text.includes(',') ? text.slice(text.indexOf(',') + 1) : text;
  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) throw new AppError('License photo is required.', 400);
  if (buffer.length > MAX_IMAGE_BYTES) throw new AppError('The license photo is too large (5 MB at most).', 400);
  if (!(buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)) {
    throw new AppError('The license photo must be a JPG.', 400);
  }
  const res = await query(
    `INSERT INTO rider_documents (doc_type, mime_type, byte_size, content, uploaded_by)
     VALUES ('LICENSE', 'image/jpeg', ?, ?, ?)`,
    [buffer.length, buffer, uploadedBy]
  );
  return String(res.insertId);
}

/** One license photo's bytes — only reached through the Super Admin API. */
export async function getLicensePhoto(idInput: unknown): Promise<{ mime: string; content: Buffer }> {
  await ensureRiderLicenseSchema();
  const id = String(idInput ?? '').trim();
  if (!/^\d+$/.test(id)) throw new AppError('Photo not found.', 404);
  const result = await query<any>(`SELECT mime_type, content FROM rider_documents WHERE id = ?`, [id]);
  if (!result.rows[0]) throw new AppError('Photo not found.', 404);
  return { mime: String(result.rows[0].mime_type || 'image/jpeg'), content: result.rows[0].content as Buffer };
}

/* ---- The rider's license record ---- */

export interface RiderLicense {
  user_id: string;
  name: string | null;
  email: string | null;
  mobile_number: string | null;
  license_number: string | null;
  vehicle: { id: string; registration_number: string } | null;
  license_document_id: string | null;
}

export async function getRiderLicense(userIdInput: unknown): Promise<RiderLicense> {
  await ensureRiderLicenseSchema();
  const userId = String(userIdInput ?? '').trim();
  if (!/^\d+$/.test(userId)) throw new AppError('Rider not found.', 404);
  const result = await query<any>(
    `SELECT u.id, u.name, u.email, u.mobile_number,
            l.license_number, l.vehicle_id, l.license_document_id, v.registration_number
       FROM users u
       LEFT JOIN rider_licenses l ON l.user_id = u.id
       LEFT JOIN vehicles v ON v.id = l.vehicle_id
      WHERE u.id = ? AND u.role = 'RIDER'`,
    [userId]
  );
  const r = result.rows[0];
  if (!r) throw new AppError('Rider not found.', 404);
  return {
    user_id: String(r.id),
    name: r.name ?? null,
    email: r.email ?? null,
    mobile_number: r.mobile_number ?? null,
    license_number: r.license_number ?? null,
    vehicle: r.vehicle_id ? { id: String(r.vehicle_id), registration_number: String(r.registration_number) } : null,
    license_document_id: r.license_document_id ? String(r.license_document_id) : null,
  };
}

/**
 * Saves a rider's license number, vehicle and (optionally) a replacement
 * photo. The license number is required; a rider without a photo yet must be
 * given one. The previous photo is removed once replaced.
 */
export async function saveRiderLicense(
  userIdInput: unknown,
  input: { license_number?: unknown; vehicle_id?: unknown; license_document_id?: unknown },
  editorId: string
): Promise<RiderLicense> {
  const current = await getRiderLicense(userIdInput);
  const license = validateLicenseNumber(input.license_number);
  await assertLicenseNotTaken(license, current.user_id);
  const vehicle = await validateVehicleId(input.vehicle_id);

  let photoId = current.license_document_id;
  const newPhoto = String(input.license_document_id ?? '').trim();
  if (newPhoto && newPhoto !== current.license_document_id) {
    photoId = await assertUnattachedPhoto(newPhoto);
  }
  if (!photoId) throw new AppError('License photo is required.', 400);

  try {
    await query(
      `INSERT INTO rider_licenses (user_id, license_number, vehicle_id, license_document_id, updated_by)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE license_number = VALUES(license_number), vehicle_id = VALUES(vehicle_id),
         license_document_id = VALUES(license_document_id), updated_by = VALUES(updated_by)`,
      [current.user_id, license, vehicle?.id ?? null, photoId, editorId]
    );
  } catch (error: any) {
    if (error?.code === 'ER_DUP_ENTRY') {
      throw new AppError(`License number ${license} is already registered to another rider.`, 409);
    }
    throw error;
  }
  await query(`UPDATE rider_documents SET user_id = ? WHERE id = ?`, [current.user_id, photoId]);
  if (current.license_document_id && current.license_document_id !== photoId) {
    await query(`DELETE FROM rider_documents WHERE id = ?`, [current.license_document_id]);
  }
  return getRiderLicense(current.user_id);
}

/**
 * Called inside the approval transaction: the request's license details
 * become the new rider account's license record.
 */
export async function attachLicenseOnApproval(
  connection: any,
  userId: string,
  payload: { license_number?: string; vehicle_id?: string | null; license_document_id?: string | null },
  reviewerId: string
): Promise<void> {
  if (!payload?.license_number) return;
  await ensureRiderLicenseSchema();
  // The vehicle may have been removed since the request was raised.
  let vehicleId: string | null = payload.vehicle_id ?? null;
  if (vehicleId) {
    const [rows]: any = await connection.execute(`SELECT id FROM vehicles WHERE id = ?`, [vehicleId]);
    if (!rows.length) vehicleId = null;
  }
  await connection.execute(
    `INSERT INTO rider_licenses (user_id, license_number, vehicle_id, license_document_id, updated_by)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, payload.license_number, vehicleId, payload.license_document_id ?? null, reviewerId]
  );
  if (payload.license_document_id) {
    await connection.execute(`UPDATE rider_documents SET user_id = ? WHERE id = ?`, [userId, payload.license_document_id]);
  }
}

/** Riders assigned to a vehicle — for its profile and its PUC notice. */
export async function ridersForVehicle(vehicleId: string): Promise<Array<{ id: string; name: string | null; mobile_number: string | null }>> {
  await ensureRiderLicenseSchema();
  const result = await query<any>(
    `SELECT u.id, u.name, u.mobile_number
       FROM rider_licenses l JOIN users u ON u.id = l.user_id
      WHERE l.vehicle_id = ?
      ORDER BY u.name`,
    [vehicleId]
  );
  return result.rows.map((r: any) => ({ id: String(r.id), name: r.name ?? null, mobile_number: r.mobile_number ?? null }));
}

/* ===================================================================
 * WHO MAY SEE WHAT — Super Admin and Manager
 *
 *   SUPER_ADMIN  every rider, every license photo; edits everything.
 *   MANAGER      registers riders (a request) and edits their OWN requests
 *                while still pending. Sees the riders their own requests
 *                created, and the license photos they uploaded or that
 *                belong to those riders. Cannot edit an approved rider.
 * =================================================================== */

export interface Actor { id: string; role: string }

const isSuperAdmin = (actor: Actor) => actor.role === 'SUPER_ADMIN';

/** Whether a Manager raised the request that created this rider. */
export async function managerCreatedRider(managerId: string, riderUserId: string): Promise<boolean> {
  const r = await query<any>(
    `SELECT id FROM creation_requests
      WHERE request_type = 'RIDER' AND requested_by = ? AND created_entity_id = ? LIMIT 1`,
    [managerId, riderUserId]
  );
  return r.rows.length > 0;
}

export async function assertCanViewRider(actor: Actor, riderUserId: string): Promise<void> {
  if (isSuperAdmin(actor)) return;
  if (actor.role === 'MANAGER' && (await managerCreatedRider(actor.id, riderUserId))) return;
  throw new AppError('Rider not found.', 404); // not 403: does not confirm the rider exists
}

export async function assertCanViewPhoto(actor: Actor, photoId: unknown): Promise<void> {
  if (isSuperAdmin(actor)) return;
  await ensureRiderLicenseSchema();
  const id = String(photoId ?? '').trim();
  const r = await query<any>(`SELECT uploaded_by, user_id FROM rider_documents WHERE id = ?`, [id]);
  const row = r.rows[0];
  if (row && actor.role === 'MANAGER') {
    if (String(row.uploaded_by) === actor.id) return;
    if (row.user_id && (await managerCreatedRider(actor.id, String(row.user_id)))) return;
  }
  throw new AppError('Photo not found.', 404);
}

/** The vehicle dropdown: registration numbers only — no documents, no dates. */
export async function vehicleOptions(): Promise<Array<{ id: string; registration_number: string; riders: number }>> {
  await ensureRiderLicenseSchema();
  const r = await query<any>(
    `SELECT v.id, v.registration_number,
            (SELECT COUNT(*) FROM rider_licenses l WHERE l.vehicle_id = v.id) AS riders
       FROM vehicles v
      ORDER BY v.registration_number ASC`
  );
  return r.rows.map((x: any) => ({
    id: String(x.id), registration_number: String(x.registration_number), riders: Number(x.riders || 0),
  }));
}
