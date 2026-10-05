import { query } from '../config/database';
import { logger } from '../utils/logger';
import { requireCoordinates, optionalCoordinates } from '../utils/coordinates';

/**
 * A CUSTOMER ADDRESS NOW CARRIES A POINT.
 *
 * The rider is dispatched to coordinates — `dispatch` measures the distance
 * from a rider to the job and the job card offers a route from them — so an
 * address with only words in it is one a rider has to telephone about. Both
 * the writers below go through `utils/coordinates`, the one validator the
 * business registration paths also use, so every address in the system is
 * held to the same bounds and refused with the same sentence.
 *
 * ADDING REQUIRES A POINT. UPDATING REQUIRES ONE ONLY IF IT IS SENT: a
 * caller changing just the label must not have to resend the coordinates,
 * and an address saved before this rule keeps the point it has. What is
 * refused either way is HALF a pair, which names nowhere.
 */

export interface Address {
  id: string;
  user_id: string;
  address_label?: string;
  full_address: string;
  house_flat?: string;
  area?: string;
  city: string;
  state: string;
  pincode: string;
  latitude?: number;
  longitude?: number;
  is_default: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface AddressInput {
  address_label?: string;
  full_address: string;
  house_flat?: string;
  area?: string;
  city: string;
  state: string;
  pincode: string;
  latitude?: number;
  longitude?: number;
}

async function getAddresses(userId: string): Promise<Address[]> {
  const result = await query<Address>(
    `SELECT id, user_id, address_label, full_address, house_flat, area, city, state, pincode, latitude, longitude, is_default, created_at, updated_at
     FROM customer_addresses
     WHERE user_id = ?
     ORDER BY is_default DESC, created_at DESC`,
    [userId]
  );
  return result.rows;
}

async function addAddress(userId: string, data: AddressInput): Promise<Address> {
  const countResult = await query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM customer_addresses WHERE user_id = ?`,
    [userId]
  );
  const isFirst = parseInt(countResult.rows[0]?.count || '0', 10) === 0;

  /*
   * The point, before the row. `requireCoordinates` refuses a missing or
   * out-of-range pair with the sentence the form shows, so a request that
   * skipped the screen fails the same way the screen would have.
   *
   * It also fixes a latent bug in the old `data.latitude || null`: zero is a
   * valid coordinate and that expression turned it into null.
   */
  const point = requireCoordinates(data.latitude, data.longitude, 'delivery');

  const insertResult = await query(
    `INSERT INTO customer_addresses 
     (user_id, address_label, full_address, house_flat, area, city, state, pincode, latitude, longitude, is_default)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      data.address_label || null,
      data.full_address,
      data.house_flat || null,
      data.area || null,
      data.city,
      data.state,
      data.pincode,
      point.latitude,
      point.longitude,
      isFirst
    ]
  );

  const addressId = insertResult.insertId!;

  const selectResult = await query<Address>(
    `SELECT * FROM customer_addresses WHERE id = ?`,
    [addressId]
  );

  const address = selectResult.rows[0];
  logger.info(`[AddressService] Address added for user ${userId}: ${address.id}`);
  return address;
}

async function updateAddress(
  userId: string,
  addressId: string,
  data: Partial<AddressInput>
): Promise<Address> {
  const fields: string[] = [];
  const values: unknown[] = [];

  if (data.address_label !== undefined) { fields.push(`address_label = ?`); values.push(data.address_label); }
  if (data.full_address !== undefined) { fields.push(`full_address = ?`); values.push(data.full_address); }
  if (data.house_flat !== undefined) { fields.push(`house_flat = ?`); values.push(data.house_flat); }
  if (data.area !== undefined) { fields.push(`area = ?`); values.push(data.area); }
  if (data.city !== undefined) { fields.push(`city = ?`); values.push(data.city); }
  if (data.state !== undefined) { fields.push(`state = ?`); values.push(data.state); }
  if (data.pincode !== undefined) { fields.push(`pincode = ?`); values.push(data.pincode); }
  /*
   * BOTH HALVES OR NEITHER. `optionalCoordinates` returns null when neither
   * was sent, which leaves the stored point alone; sending one alone is
   * refused rather than quietly pairing a new latitude with an old
   * longitude, which would move the address somewhere nobody chose.
   */
  const point = optionalCoordinates(data.latitude, data.longitude, 'delivery');
  if (point) {
    fields.push(`latitude = ?`); values.push(point.latitude);
    fields.push(`longitude = ?`); values.push(point.longitude);
  }

  if (fields.length === 0) {
    const existing = await query<Address>(
      `SELECT * FROM customer_addresses WHERE id = ? AND user_id = ?`,
      [addressId, userId]
    );
    if (!existing.rows[0]) throw new Error('Address not found');
    return existing.rows[0];
  }

  fields.push(`updated_at = NOW()`);
  values.push(addressId, userId);

  await query(
    `UPDATE customer_addresses
     SET ${fields.join(', ')}
     WHERE id = ? AND user_id = ?`,
    values
  );

  const updatedResult = await query<Address>(
    `SELECT * FROM customer_addresses WHERE id = ?`,
    [addressId]
  );

  const address = updatedResult.rows[0];
  if (!address) throw new Error('Address not found or access denied');
  return address;
}

async function deleteAddress(userId: string, addressId: string): Promise<void> {
  const result = await query(
    `DELETE FROM customer_addresses WHERE id = ? AND user_id = ?`,
    [addressId, userId]
  );
  if (result.rowCount === 0) {
    throw new Error('Address not found or access denied');
  }
  logger.info(`[AddressService] Address ${addressId} deleted for user ${userId}`);
}

async function setDefault(userId: string, addressId: string): Promise<Address> {
  const ownerCheck = await query<{ id: string }>(
    `SELECT id FROM customer_addresses WHERE id = ? AND user_id = ?`,
    [addressId, userId]
  );
  if (ownerCheck.rows.length === 0) {
    throw new Error('Address not found or access denied');
  }

  await query(
    `UPDATE customer_addresses SET is_default = false WHERE user_id = ?`,
    [userId]
  );

  await query(
    `UPDATE customer_addresses SET is_default = true, updated_at = NOW()
     WHERE id = ?`,
    [addressId]
  );

  const result = await query<Address>(
    `SELECT * FROM customer_addresses WHERE id = ?`,
    [addressId]
  );

  logger.info(`[AddressService] Address ${addressId} set as default for user ${userId}`);
  return result.rows[0];
}

export { getAddresses, addAddress, updateAddress, deleteAddress, setDefault };
