import { query, getClient } from '../config/database';
import { config } from '../config/env';
import { AppError } from '../utils/appError';
import { logger } from '../utils/logger';
import { sendToUser } from './push.service';

/**
 * VEHICLE INFORMATION — the Super Admin's vehicle register.
 *
 * One row per vehicle (`vehicles`): its registration number, the rider it is
 * assigned to, and the validity date of each document — PUC, fitness and
 * tax. The four document images (RC book, PUC, fitness and tax) are JPGs
 * kept in `vehicle_documents`.
 *
 * THE IMAGES ARE PRIVATE. They are stored in the database — not under the
 * public /uploads folder, which anyone with the URL can open — and are only
 * ever served through the Super Admin API, which requires a signed-in Super
 * Admin. Storing them in the database also means they survive a redeploy,
 * which files on the server's own disk do not.
 *
 * EXPIRY NOTIFICATIONS. Once an hour the register is checked; a document
 * that expires within the next 10 days produces ONE notification per
 * recipient for that expiry date (a unique key makes a second one
 * impossible): every Super Admin for PUC, fitness and tax, and — for PUC
 * only — the rider assigned to that vehicle. Renewing a document gives it a
 * new expiry date, which is then notified afresh when its turn comes.
 */

export type DocKey = 'rc' | 'puc' | 'fitness' | 'tax';
export type ExpiringDoc = 'PUC' | 'FITNESS' | 'TAX';

const DOC_TYPE: Record<DocKey, string> = { rc: 'RC', puc: 'PUC', fitness: 'FITNESS', tax: 'TAX' };
const DOC_COLUMN: Record<DocKey, string> = {
  rc: 'rc_document_id',
  puc: 'puc_document_id',
  fitness: 'fitness_document_id',
  tax: 'tax_document_id',
};
/** The PDF beside each document's photo. */
const PDF_COLUMN: Record<DocKey, string> = {
  rc: 'rc_pdf_id',
  puc: 'puc_pdf_id',
  fitness: 'fitness_pdf_id',
  tax: 'tax_pdf_id',
};
const DOC_KEYS: DocKey[] = ['rc', 'puc', 'fitness', 'tax'];
export type FileKind = 'photo' | 'pdf';
const MIME: Record<FileKind, string> = { photo: 'image/jpeg', pdf: 'application/pdf' };
const DOC_LABEL: Record<ExpiringDoc, string> = {
  PUC: 'PUC certificate',
  FITNESS: 'Vehicle fitness certificate',
  TAX: 'Vehicle tax',
};
const DATE_COLUMN: Record<ExpiringDoc, string> = {
  PUC: 'puc_valid_until',
  FITNESS: 'fitness_valid_until',
  TAX: 'tax_valid_until',
};

/** Days before expiry that the notification goes out. */
export const EXPIRY_NOTICE_DAYS = 10;
/** Largest document image accepted, after decoding. */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Largest PDF accepted, after decoding. */
const MAX_PDF_BYTES = 10 * 1024 * 1024;

/* ===================================================================
 * SCHEMA — created at start-up if missing, so no manual migration is needed
 * (the same arrangement as the partial-dispatch columns). Mirrored in
 * database/migrations/084_vehicle_information.sql for the record.
 * =================================================================== */

let schemaReady: Promise<void> | null = null;

export function ensureVehicleSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await query(`CREATE TABLE IF NOT EXISTS vehicle_documents (
        id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
        doc_type ENUM('RC','PUC','FITNESS','TAX') NOT NULL,
        mime_type VARCHAR(32) NOT NULL DEFAULT 'image/jpeg',
        byte_size INT UNSIGNED NOT NULL,
        content MEDIUMBLOB NOT NULL,
        uploaded_by BIGINT UNSIGNED NULL,
        vehicle_id BIGINT UNSIGNED NULL,
        file_name VARCHAR(255) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_vehicle_doc_vehicle (vehicle_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS vehicles (
        id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
        registration_number VARCHAR(20) NOT NULL,
        assigned_rider_id BIGINT UNSIGNED NULL,
        puc_valid_until DATE NOT NULL,
        fitness_valid_until DATE NOT NULL,
        tax_valid_until DATE NOT NULL,
        rc_document_id BIGINT UNSIGNED NULL,
        puc_document_id BIGINT UNSIGNED NULL,
        fitness_document_id BIGINT UNSIGNED NULL,
        tax_document_id BIGINT UNSIGNED NULL,
        rc_pdf_id BIGINT UNSIGNED NULL,
        puc_pdf_id BIGINT UNSIGNED NULL,
        fitness_pdf_id BIGINT UNSIGNED NULL,
        tax_pdf_id BIGINT UNSIGNED NULL,
        created_by BIGINT UNSIGNED NULL,
        updated_by BIGINT UNSIGNED NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_vehicle_registration (registration_number),
        INDEX idx_vehicle_rider (assigned_rider_id),
        CONSTRAINT fk_vehicle_rider FOREIGN KEY (assigned_rider_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      await query(`CREATE TABLE IF NOT EXISTS vehicle_notifications (
        id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
        recipient_user_id BIGINT UNSIGNED NOT NULL,
        recipient_role VARCHAR(20) NOT NULL,
        vehicle_id BIGINT UNSIGNED NOT NULL,
        doc_type ENUM('PUC','FITNESS','TAX') NOT NULL,
        expiry_date DATE NOT NULL,
        title VARCHAR(255) NOT NULL,
        body TEXT NOT NULL,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_vehicle_notice (recipient_user_id, vehicle_id, doc_type, expiry_date),
        INDEX idx_vehicle_notice_user (recipient_user_id, is_read),
        CONSTRAINT fk_vnotice_user FOREIGN KEY (recipient_user_id) REFERENCES users(id) ON DELETE CASCADE,
        CONSTRAINT fk_vnotice_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

      /*
       * PDF ATTACHMENTS (added after the first release): a PDF beside each
       * document's photo, and each file's own vehicle and original name.
       * Added to tables that already exist, once.
       */
      const addColumn = async (table: string, column: string, ddl: string) => {
        const r = await query<any>(
          `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
          [table, column]
        );
        if (Number(r.rows[0]?.n || 0) === 0) await query(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      };
      for (const key of DOC_KEYS) {
        await addColumn('vehicles', PDF_COLUMN[key], `${PDF_COLUMN[key]} BIGINT UNSIGNED NULL`);
      }
      await addColumn('vehicle_documents', 'vehicle_id', 'vehicle_id BIGINT UNSIGNED NULL');
      await addColumn('vehicle_documents', 'file_name', 'file_name VARCHAR(255) NULL');
      // Files saved before vehicle_id existed: claimed by their vehicle.
      await query(
        `UPDATE vehicle_documents d
           JOIN vehicles v ON d.id IN (v.rc_document_id, v.puc_document_id, v.fitness_document_id, v.tax_document_id)
            SET d.vehicle_id = v.id
          WHERE d.vehicle_id IS NULL`
      );
    })().catch((error) => {
      schemaReady = null; // try again next time rather than staying broken
      logger.error(`[Vehicle] could not prepare the vehicle tables: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    });
  }
  return schemaReady;
}

/* ===================================================================
 * VALIDATION
 * =================================================================== */

/** 'mh 12-ab 1234' -> 'MH12AB1234'. The stored and compared form. */
export function normaliseRegistration(raw: unknown): string {
  return String(raw ?? '').toUpperCase().replace(/[\s\-.]/g, '');
}

/** Indian registration numbers: MH12AB1234 style, and the BH series (22BH1234AA). */
function isValidRegistration(reg: string): boolean {
  return /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}$/.test(reg)
    || /^[0-9]{2}BH[0-9]{4}[A-Z]{1,2}$/.test(reg);
}

function validDate(raw: unknown, label: string): string {
  const value = String(raw ?? '').trim();
  if (!value) throw new AppError(`${label} is required.`, 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new AppError(`${label} must be a date (YYYY-MM-DD).`, 400);
  }
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw new AppError(`${label} is not a real date.`, 400);
  }
  if (y < 2000 || y > 2100) throw new AppError(`${label} is out of range.`, 400);
  return value;
}

/**
 * A document file, decoded and checked by its CONTENT, not its name: a photo
 * must be a JPG (the app converts every photo to JPG; JPEG files start
 * FF D8 FF) and a PDF must be a PDF (it starts "%PDF"). Size-limited too.
 */
function decodeFile(raw: unknown, kind: FileKind, label: string): Buffer {
  const text = String(raw ?? '');
  const payload = text.includes(',') ? text.slice(text.indexOf(',') + 1) : text;
  const buffer = Buffer.from(payload, 'base64');
  if (buffer.length === 0) throw new AppError(`${label}: the file is empty.`, 400);
  if (kind === 'photo') {
    if (buffer.length > MAX_IMAGE_BYTES) throw new AppError(`${label}: the photo is too large (5 MB at most).`, 400);
    if (!(buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)) {
      throw new AppError(`${label}: the photo must be a JPG.`, 400);
    }
  } else {
    if (buffer.length > MAX_PDF_BYTES) throw new AppError(`${label}: the PDF is too large (10 MB at most).`, 400);
    if (buffer.subarray(0, 4).toString('latin1') !== '%PDF') {
      throw new AppError(`${label}: that file is not a PDF.`, 400);
    }
  }
  return buffer;
}

async function assertRider(riderId: unknown): Promise<string | null> {
  const raw = String(riderId ?? '').trim();
  if (!raw) return null;
  if (!/^\d+$/.test(raw)) throw new AppError('Choose a valid rider.', 400);
  const found = await query<any>(`SELECT id FROM users WHERE id = ? AND role = 'RIDER'`, [raw]);
  if (found.rows.length === 0) throw new AppError('That rider was not found.', 400);
  return raw;
}

const DOC_LABELS: Record<DocKey, string> = {
  rc: 'RC book',
  puc: 'PUC certificate',
  fitness: 'Vehicle fitness certificate',
  tax: 'Vehicle tax receipt',
};

export interface VehicleInput {
  registration_number?: unknown;
  assigned_rider_id?: unknown;
  puc_valid_until?: unknown;
  fitness_valid_until?: unknown;
  tax_valid_until?: unknown;
  /**
   * Per document, the ids of its uploaded files (see `saveVehicleFile`):
   * { photo_id, pdf_id }. On edit, undefined keeps a file, null removes it,
   * a new id replaces it. Every document must have a photo or a PDF.
   */
  files?: FileRefs;
  /** Older app versions: base64 JPGs, keyed rc / puc / fitness / tax. */
  documents?: Partial<Record<DocKey, unknown>>;
}

/* ===================================================================
 * READ
 * =================================================================== */

export interface VehicleProfile {
  id: string;
  registration_number: string;
  assigned_rider: { id: string; name: string | null; mobile_number: string | null } | null;
  /**
   * Every rider assigned to this vehicle (from each rider's own record —
   * assignment is not exclusive, so there can be several).
   */
  riders: Array<{ id: string; name: string | null; mobile_number: string | null }>;
  puc_valid_until: string;
  fitness_valid_until: string;
  tax_valid_until: string;
  /** Each document's PHOTO (JPG) id; the file is GET /vehicles/documents/:id. */
  documents: Record<DocKey, string | null>;
  /** Each document's PDF id, when one is attached; same endpoint. */
  pdfs: Record<DocKey, string | null>;
  created_at: string;
  updated_at: string;
}

const VEHICLE_SELECT = `
  SELECT v.id, v.registration_number, v.assigned_rider_id,
         u.name AS rider_name, u.mobile_number AS rider_mobile,
         DATE_FORMAT(v.puc_valid_until, '%Y-%m-%d') AS puc_valid_until,
         DATE_FORMAT(v.fitness_valid_until, '%Y-%m-%d') AS fitness_valid_until,
         DATE_FORMAT(v.tax_valid_until, '%Y-%m-%d') AS tax_valid_until,
         v.rc_document_id, v.puc_document_id, v.fitness_document_id, v.tax_document_id,
         v.rc_pdf_id, v.puc_pdf_id, v.fitness_pdf_id, v.tax_pdf_id,
         v.created_at, v.updated_at
    FROM vehicles v
    LEFT JOIN users u ON u.id = v.assigned_rider_id`;

function toProfile(r: any): VehicleProfile {
  const id = (v: any) => (v === null || v === undefined ? null : String(v));
  return {
    id: String(r.id),
    registration_number: String(r.registration_number),
    assigned_rider: r.assigned_rider_id
      ? { id: String(r.assigned_rider_id), name: r.rider_name ?? null, mobile_number: r.rider_mobile ?? null }
      : null,
    riders: [],
    puc_valid_until: String(r.puc_valid_until),
    fitness_valid_until: String(r.fitness_valid_until),
    tax_valid_until: String(r.tax_valid_until),
    documents: {
      rc: id(r.rc_document_id),
      puc: id(r.puc_document_id),
      fitness: id(r.fitness_document_id),
      tax: id(r.tax_document_id),
    },
    pdfs: {
      rc: id(r.rc_pdf_id),
      puc: id(r.puc_pdf_id),
      fitness: id(r.fitness_pdf_id),
      tax: id(r.tax_pdf_id),
    },
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/**
 * The riders assigned to these vehicles, from `rider_licenses` (one row per
 * rider; several riders may share a vehicle), plus a rider set on the vehicle
 * itself by an earlier version of the form. Tolerates the rider table not
 * existing yet.
 */
async function attachRiders(vehicles: VehicleProfile[]): Promise<VehicleProfile[]> {
  if (vehicles.length === 0) return vehicles;
  const byId = new Map(vehicles.map((v) => [v.id, v]));
  for (const v of vehicles) {
    v.riders = v.assigned_rider ? [{ ...v.assigned_rider }] : [];
  }
  try {
    const ids = vehicles.map((v) => v.id);
    const rows = await query<any>(
      `SELECT l.vehicle_id, u.id, u.name, u.mobile_number
         FROM rider_licenses l JOIN users u ON u.id = l.user_id
        WHERE l.vehicle_id IN (${ids.map(() => '?').join(',')})
        ORDER BY u.name`,
      ids
    );
    for (const r of rows.rows) {
      const v = byId.get(String(r.vehicle_id));
      if (!v || v.riders.some((x) => x.id === String(r.id))) continue;
      v.riders.push({ id: String(r.id), name: r.name ?? null, mobile_number: r.mobile_number ?? null });
    }
  } catch {
    // rider_licenses not created yet: only the vehicle's own rider, if any.
  }
  return vehicles;
}

export async function listVehicles(search?: unknown): Promise<VehicleProfile[]> {
  await ensureVehicleSchema();
  const q = normaliseRegistration(search);
  const result = await query<any>(
    `${VEHICLE_SELECT}
      ${q ? 'WHERE v.registration_number LIKE ? OR u.name LIKE ?' : ''}
      ORDER BY v.registration_number ASC
      LIMIT 500`,
    q ? [`%${q}%`, `%${String(search ?? '').trim()}%`] : []
  );
  return attachRiders(result.rows.map(toProfile));
}

export async function getVehicle(idInput: unknown): Promise<VehicleProfile> {
  await ensureVehicleSchema();
  const id = String(idInput ?? '').trim();
  if (!/^\d+$/.test(id)) throw new AppError('Vehicle not found.', 404);
  const result = await query<any>(`${VEHICLE_SELECT} WHERE v.id = ?`, [id]);
  if (result.rows.length === 0) throw new AppError('Vehicle not found.', 404);
  return (await attachRiders([toProfile(result.rows[0])]))[0];
}

/** One document image's bytes — only ever reached through the Super Admin API. */
export async function getDocument(idInput: unknown): Promise<{ mime: string; content: Buffer; fileName: string | null }> {
  await ensureVehicleSchema();
  const id = String(idInput ?? '').trim();
  if (!/^\d+$/.test(id)) throw new AppError('Document not found.', 404);
  const result = await query<any>(
    `SELECT mime_type, content, file_name FROM vehicle_documents WHERE id = ?`,
    [id]
  );
  const row = result.rows[0];
  if (!row) throw new AppError('Document not found.', 404);
  return {
    mime: String(row.mime_type || 'image/jpeg'),
    content: row.content as Buffer,
    fileName: row.file_name ? String(row.file_name) : null,
  };
}

/* ===================================================================
 * WRITE
 *
 * FILES FIRST, ONE AT A TIME. Each document can have a photo (JPG) and/or a
 * PDF. Every file is uploaded on its own (`saveVehicleFile`) — so a large PDF
 * never has to travel inside the vehicle form — and the vehicle is then saved
 * with the ids of its files. A file is attached to one vehicle only; a
 * replaced or removed file is deleted.
 * =================================================================== */

/** Per document: the photo and the PDF. undefined = unchanged, null = remove. */
export type FileRefs = Partial<Record<DocKey, { photo_id?: string | null; pdf_id?: string | null }>>;

/** Uploads one file for one document; returns its id (attached on save). */
export async function saveVehicleFile(
  docKeyInput: unknown,
  kindInput: unknown,
  base64: unknown,
  fileName: unknown,
  userId: string
): Promise<{ id: string; kind: FileKind; byte_size: number }> {
  await ensureVehicleSchema();
  const key = String(docKeyInput ?? '') as DocKey;
  if (!(key in DOC_TYPE)) throw new AppError('Unknown document.', 400);
  const kind = String(kindInput ?? '') as FileKind;
  if (kind !== 'photo' && kind !== 'pdf') throw new AppError('A file must be a photo or a PDF.', 400);
  const content = decodeFile(base64, kind, DOC_LABELS[key]);
  const name = String(fileName ?? '').trim().slice(0, 200) || null;
  const res = await query(
    `INSERT INTO vehicle_documents (doc_type, mime_type, byte_size, content, uploaded_by, file_name)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [DOC_TYPE[key], MIME[kind], content.length, content, userId, name]
  );
  return { id: String(res.insertId), kind, byte_size: content.length };
}

/**
 * A file id offered for one document: it must exist, be that document's file
 * of that kind, and be either new (attached to no vehicle) or already this
 * vehicle's.
 */
async function assertFile(id: string, key: DocKey, kind: FileKind, vehicleId: string | null): Promise<string> {
  if (!/^\d+$/.test(id)) throw new AppError(`${DOC_LABELS[key]}: the file was not found. Please add it again.`, 400);
  const r = await query<any>(`SELECT doc_type, mime_type, vehicle_id FROM vehicle_documents WHERE id = ?`, [id]);
  const row = r.rows[0];
  if (!row) throw new AppError(`${DOC_LABELS[key]}: the file was not found. Please add it again.`, 400);
  if (row.doc_type !== DOC_TYPE[key] || row.mime_type !== MIME[kind]) {
    throw new AppError(`${DOC_LABELS[key]}: that file belongs to a different document.`, 400);
  }
  if (row.vehicle_id !== null && String(row.vehicle_id) !== String(vehicleId)) {
    throw new AppError(`${DOC_LABELS[key]}: that file belongs to another vehicle.`, 400);
  }
  return id;
}

/** Old-style base64 photos (an earlier app version) become uploaded files. */
async function legacyPhotos(input: VehicleInput, userId: string): Promise<FileRefs> {
  const refs: FileRefs = { ...(input.files || {}) };
  for (const key of DOC_KEYS) {
    const raw = input.documents?.[key];
    if (raw === undefined || raw === null || String(raw) === '') continue;
    const saved = await saveVehicleFile(key, 'photo', raw, null, userId);
    refs[key] = { ...(refs[key] || {}), photo_id: saved.id };
  }
  return refs;
}

async function assertUniqueRegistration(reg: string, exceptId?: string): Promise<void> {
  const found = await query<any>(
    `SELECT id FROM vehicles WHERE registration_number = ? ${exceptId ? 'AND id <> ?' : ''}`,
    exceptId ? [reg, exceptId] : [reg]
  );
  if (found.rows.length > 0) {
    throw new AppError(`A vehicle with registration number ${reg} is already registered.`, 409);
  }
}

function validRegistrationOrThrow(raw: unknown): string {
  const reg = normaliseRegistration(raw);
  if (!reg) throw new AppError('Vehicle registration number is required.', 400);
  if (!isValidRegistration(reg)) {
    throw new AppError('Enter a valid vehicle registration number, e.g. MH12AB1234.', 400);
  }
  return reg;
}

export async function createVehicle(input: VehicleInput, userId: string): Promise<VehicleProfile> {
  await ensureVehicleSchema();

  const reg = validRegistrationOrThrow(input.registration_number);
  const puc = validDate(input.puc_valid_until, 'PUC validity date');
  const fitness = validDate(input.fitness_valid_until, 'Vehicle fitness validity date');
  const tax = validDate(input.tax_valid_until, 'Vehicle tax validity date');
  const riderId = await assertRider(input.assigned_rider_id);
  await assertUniqueRegistration(reg);

  // Every document needs a photo, a PDF, or both.
  const refs = await legacyPhotos(input, userId);
  const chosen = {} as Record<DocKey, { photo: string | null; pdf: string | null }>;
  for (const key of DOC_KEYS) {
    const photo = refs[key]?.photo_id ? await assertFile(String(refs[key]!.photo_id), key, 'photo', null) : null;
    const pdf = refs[key]?.pdf_id ? await assertFile(String(refs[key]!.pdf_id), key, 'pdf', null) : null;
    if (!photo && !pdf) throw new AppError(`${DOC_LABELS[key]}: add a photo or a PDF.`, 400);
    chosen[key] = { photo, pdf };
  }

  const conn = await getClient();
  let vehicleId = '';
  try {
    await conn.beginTransaction();
    const [res]: any = await conn.execute(
      `INSERT INTO vehicles
         (registration_number, assigned_rider_id, puc_valid_until, fitness_valid_until, tax_valid_until,
          rc_document_id, puc_document_id, fitness_document_id, tax_document_id,
          rc_pdf_id, puc_pdf_id, fitness_pdf_id, tax_pdf_id, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        reg, riderId, puc, fitness, tax,
        chosen.rc.photo, chosen.puc.photo, chosen.fitness.photo, chosen.tax.photo,
        chosen.rc.pdf, chosen.puc.pdf, chosen.fitness.pdf, chosen.tax.pdf,
        userId, userId,
      ]
    );
    vehicleId = String(res.insertId);
    const ids = DOC_KEYS.flatMap((k) => [chosen[k].photo, chosen[k].pdf]).filter(Boolean) as string[];
    if (ids.length) {
      await conn.execute(
        `UPDATE vehicle_documents SET vehicle_id = ? WHERE id IN (${ids.map(() => '?').join(',')})`,
        [vehicleId, ...ids]
      );
    }
    await conn.commit();
  } catch (error: any) {
    await conn.rollback();
    if (error?.code === 'ER_DUP_ENTRY') {
      throw new AppError(`A vehicle with registration number ${reg} is already registered.`, 409);
    }
    throw error;
  } finally {
    conn.release();
  }

  void runVehicleExpiryCheck().catch(() => undefined);
  return getVehicle(vehicleId);
}

export async function updateVehicle(idInput: unknown, input: VehicleInput, userId: string): Promise<VehicleProfile> {
  const current = await getVehicle(idInput);

  const fields: string[] = [];
  const values: any[] = [];

  if (input.registration_number !== undefined) {
    const reg = validRegistrationOrThrow(input.registration_number);
    if (reg !== current.registration_number) {
      await assertUniqueRegistration(reg, current.id);
      fields.push('registration_number = ?');
      values.push(reg);
    }
  }
  if (input.assigned_rider_id !== undefined) {
    fields.push('assigned_rider_id = ?');
    values.push(await assertRider(input.assigned_rider_id));
  }
  const dates: Array<[keyof VehicleInput, string, string]> = [
    ['puc_valid_until', 'puc_valid_until', 'PUC validity date'],
    ['fitness_valid_until', 'fitness_valid_until', 'Vehicle fitness validity date'],
    ['tax_valid_until', 'tax_valid_until', 'Vehicle tax validity date'],
  ];
  for (const [key, column, label] of dates) {
    if (input[key] !== undefined) {
      fields.push(`${column} = ?`);
      values.push(validDate(input[key], label));
    }
  }

  // Files: replaced, removed or kept; each document must keep at least one.
  const refs = await legacyPhotos(input, userId);
  const attach: string[] = [];
  const remove: string[] = [];
  for (const key of DOC_KEYS) {
    let photo = current.documents[key];
    let pdf = current.pdfs[key];
    const ref = refs[key];
    for (const kind of ['photo', 'pdf'] as FileKind[]) {
      const offered = kind === 'photo' ? ref?.photo_id : ref?.pdf_id;
      if (offered === undefined) continue;
      const before = kind === 'photo' ? photo : pdf;
      let after: string | null = null;
      if (offered !== null && String(offered) !== '') {
        after = String(offered) === before ? before : await assertFile(String(offered), key, kind, current.id);
      }
      if (after === before) continue;
      if (before) remove.push(before);
      if (after) attach.push(after);
      if (kind === 'photo') photo = after; else pdf = after;
      fields.push(`${kind === 'photo' ? DOC_COLUMN[key] : PDF_COLUMN[key]} = ?`);
      values.push(after);
    }
    if (!photo && !pdf) {
      throw new AppError(`${DOC_LABELS[key]}: keep a photo or a PDF — a document cannot be left empty.`, 400);
    }
  }

  if (fields.length === 0) return current;

  const conn = await getClient();
  try {
    await conn.beginTransaction();
    fields.push('updated_by = ?');
    values.push(userId);
    await conn.execute(`UPDATE vehicles SET ${fields.join(', ')} WHERE id = ?`, [...values, current.id]);
    if (attach.length) {
      await conn.execute(
        `UPDATE vehicle_documents SET vehicle_id = ? WHERE id IN (${attach.map(() => '?').join(',')})`,
        [current.id, ...attach]
      );
    }
    // Replaced and removed files are no longer referenced by anything.
    if (remove.length) {
      await conn.execute(
        `DELETE FROM vehicle_documents WHERE id IN (${remove.map(() => '?').join(',')})`,
        remove
      );
    }
    await conn.commit();
  } catch (error: any) {
    await conn.rollback();
    if (error?.code === 'ER_DUP_ENTRY') {
      throw new AppError('A vehicle with that registration number is already registered.', 409);
    }
    throw error;
  } finally {
    conn.release();
  }

  void runVehicleExpiryCheck().catch(() => undefined);
  return getVehicle(current.id);
}

/* ===================================================================
 * EXPIRY NOTIFICATIONS
 * =================================================================== */

async function businessToday(): Promise<string> {
  const r = await query<any>(
    `SELECT DATE_FORMAT(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', ?), '%Y-%m-%d') AS d`,
    [config.BUSINESS_TZ_OFFSET]
  );
  return String(r.rows[0].d);
}

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

const dmy = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
};

/**
 * Finds every document expiring within EXPIRY_NOTICE_DAYS and notifies.
 * Idempotent: the unique key on (recipient, vehicle, document, expiry date)
 * means a notice is created — and pushed — once, however often this runs.
 */
export async function runVehicleExpiryCheck(): Promise<number> {
  await ensureVehicleSchema();
  const today = await businessToday();

  const vehicles = await query<any>(
    `SELECT id, registration_number, assigned_rider_id,
            DATE_FORMAT(puc_valid_until, '%Y-%m-%d') AS puc_valid_until,
            DATE_FORMAT(fitness_valid_until, '%Y-%m-%d') AS fitness_valid_until,
            DATE_FORMAT(tax_valid_until, '%Y-%m-%d') AS tax_valid_until
       FROM vehicles`
  );
  if (vehicles.rows.length === 0) return 0;

  const admins = await query<any>(`SELECT id FROM users WHERE role = 'SUPER_ADMIN' AND is_active = 1`);
  const adminIds: string[] = admins.rows.map((r: any) => String(r.id));

  let created = 0;
  for (const v of vehicles.rows) {
    for (const doc of ['PUC', 'FITNESS', 'TAX'] as ExpiringDoc[]) {
      const expiry = String(v[DATE_COLUMN[doc]]);
      const left = daysBetween(today, expiry);
      if (left < 0 || left > EXPIRY_NOTICE_DAYS) continue;

      const when = left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days`;
      const title = `${DOC_LABEL[doc]} expiring — ${v.registration_number}`;
      const body = `${DOC_LABEL[doc]} for vehicle ${v.registration_number} expires ${when} (${dmy(expiry)}). Please renew it.`;

      const recipients: Array<{ id: string; role: string }> = adminIds.map((id) => ({ id, role: 'SUPER_ADMIN' }));
      // PUC also goes to EVERY rider assigned to this vehicle.
      if (doc === 'PUC') {
        for (const riderId of await riderIdsFor(String(v.id), v.assigned_rider_id)) {
          recipients.push({ id: riderId, role: 'RIDER' });
        }
      }

      for (const r of recipients) {
        const res: any = await query(
          `INSERT IGNORE INTO vehicle_notifications
             (recipient_user_id, recipient_role, vehicle_id, doc_type, expiry_date, title, body)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [r.id, r.role, v.id, doc, expiry, title, body]
        );
        if (Number(res.rowCount || 0) === 0) continue; // already notified for this expiry
        created += 1;
        void sendToUser(r.id, {
          title,
          body,
          data: {
            type: 'VEHICLE_DOC_EXPIRY',
            vehicle_id: String(v.id),
            registration_number: String(v.registration_number),
            doc_type: doc,
            expiry_date: expiry,
          },
        }).catch(() => undefined);
      }
    }
  }
  if (created > 0) logger.info(`[Vehicle] ${created} document-expiry notification(s) created`);
  return created;
}

/** The riders assigned to a vehicle (rider records, plus the vehicle's own). */
async function riderIdsFor(vehicleId: string, ownRider: unknown): Promise<string[]> {
  const ids = new Set<string>();
  if (ownRider) ids.add(String(ownRider));
  try {
    const rows = await query<any>(`SELECT user_id FROM rider_licenses WHERE vehicle_id = ?`, [vehicleId]);
    for (const r of rows.rows) ids.add(String(r.user_id));
  } catch {
    // rider_licenses not created yet
  }
  return [...ids];
}

let timer: NodeJS.Timeout | null = null;

/** Hourly, plus once shortly after start-up. Never throws. */
export function startVehicleExpirySchedule(): void {
  if (timer) return;
  const tick = () => {
    void runVehicleExpiryCheck().catch((error) =>
      logger.error(`[Vehicle] expiry check failed: ${error instanceof Error ? error.message : String(error)}`));
  };
  setTimeout(tick, 30_000).unref?.();
  timer = setInterval(tick, 60 * 60 * 1000);
  timer.unref?.();
}

/* ---- The Super Admin's notification centre ---- */

export async function listNotifications(userId: string): Promise<{
  notifications: Array<{
    id: string; vehicle_id: string; registration_number: string; doc_type: ExpiringDoc;
    expiry_date: string; title: string; body: string; is_read: boolean; created_at: string;
  }>;
  unread: number;
}> {
  await ensureVehicleSchema();
  const rows = await query<any>(
    `SELECT n.id, n.vehicle_id, v.registration_number, n.doc_type,
            DATE_FORMAT(n.expiry_date, '%Y-%m-%d') AS expiry_date,
            n.title, n.body, n.is_read, n.created_at
       FROM vehicle_notifications n
       JOIN vehicles v ON v.id = n.vehicle_id
      WHERE n.recipient_user_id = ?
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT 200`,
    [userId]
  );
  const unread = await query<any>(
    `SELECT COUNT(*) AS n FROM vehicle_notifications WHERE recipient_user_id = ? AND is_read = false`,
    [userId]
  );
  return {
    notifications: rows.rows.map((r: any) => ({
      id: String(r.id),
      vehicle_id: String(r.vehicle_id),
      registration_number: String(r.registration_number),
      doc_type: r.doc_type,
      expiry_date: String(r.expiry_date),
      title: r.title,
      body: r.body,
      is_read: Boolean(r.is_read),
      created_at: r.created_at,
    })),
    unread: Number(unread.rows[0]?.n || 0),
  };
}

export async function markNotificationsRead(userId: string, ids?: unknown): Promise<void> {
  await ensureVehicleSchema();
  const list = Array.isArray(ids) ? ids.map(String).filter((id) => /^\d+$/.test(id)) : [];
  if (list.length > 0) {
    await query(
      `UPDATE vehicle_notifications SET is_read = true
        WHERE recipient_user_id = ? AND id IN (${list.map(() => '?').join(',')})`,
      [userId, ...list]
    );
  } else {
    await query(`UPDATE vehicle_notifications SET is_read = true WHERE recipient_user_id = ?`, [userId]);
  }
}
