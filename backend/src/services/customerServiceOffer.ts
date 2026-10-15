import { query } from '../config/database';

/**
 * ===================================================================
 * WHICH SERVICES A CUSTOMER MAY ORDER AN ITEM FOR
 * ===================================================================
 *
 * The customer-side twin of businessServiceOffer.ts, over the one global
 * `customer_price_list`. THE SUPER ADMIN'S SAVED PRICES DECIDE IT:
 *
 *   Shirt   Wash & Fold   40.00   -> offered
 *   Shirt   Dry Clean     80.00   -> offered
 *   Shirt   Wash & Iron   (unset) -> NOT offered
 *
 * so the customer sees Shirt with TWO services, and cannot add it to the
 * cart or order it for Wash & Iron.
 *
 * THE RULE, per (item, service):
 *
 *   1. A row FOR THAT SERVICE exists
 *        -> offered when it is active and its price is set (and above zero
 *           for the catalogue and cart -- see PriceTest); otherwise NOT
 *           offered. A row with no price ("Price not set") or a disabled row
 *           withdraws the service.
 *
 *   2. No row for that service, but the item has an old "All services" row
 *      (service_id NULL -- prices saved before per-service pricing)
 *        -> offered at that price ONLY for the services the item is mapped
 *           to in `item_service_types`, which is what that row has always
 *           covered. Prices configured before this change keep working.
 *
 *   3. Neither -> NOT offered.
 *
 * `customerOfferedServiceSql` / `customerFromPriceSql` (SQL) and
 * `customerOfferedServicesByItem` (code) are the same rule, kept together so
 * they cannot drift.
 */

/** The three service codes, spelled as `services.code` spells them. */
const SERVICE_CODES = ['wash_fold', 'wash_iron', 'dry_clean'];

/**
 *   'positive'  price > 0 -- what the catalogue and cart offer (the app has
 *               always treated a 0.00 customer price as "not set").
 *   'any'       any set price, zero included -- what an order bills at, as it
 *               always has.
 */
export type CustomerPriceTest = 'positive' | 'any';

export interface CustomerOfferedService {
  service_id: string;
  code: string;
  name: string;
  price: number;
  original_price: number | null;
}

/* ===================================================================
 * THE RULE IN SQL
 * =================================================================== */

/**
 * The price SERVICE `stAlias` is offered at for ITEM `itemAlias`, or NULL
 * when it is not offered (price above zero required). One expression, used
 * both for "is it offered" and for the catalogue's "from" price.
 *
 * At most one row per (item, service) and one base row per item exist --
 * UNIQUE(item_id, service_key) since migration 046 -- so the scalar
 * sub-queries are safe.
 */
function offeredPriceSql(itemAlias: string, stAlias: string): string {
  return `(CASE
      WHEN EXISTS (SELECT 1 FROM customer_price_list cx
                    WHERE cx.item_id = ${itemAlias}.id AND cx.service_id = ${stAlias}.id)
      THEN (SELECT CASE WHEN ce.is_active = true AND ce.customer_price > 0
                        THEN ce.customer_price END
              FROM customer_price_list ce
             WHERE ce.item_id = ${itemAlias}.id AND ce.service_id = ${stAlias}.id
             LIMIT 1)
      WHEN EXISTS (SELECT 1 FROM item_service_types cm
                    WHERE cm.item_id = ${itemAlias}.id AND cm.service_id = ${stAlias}.id)
      THEN (SELECT CASE WHEN cb.is_active = true AND cb.customer_price > 0
                        THEN cb.customer_price END
              FROM customer_price_list cb
             WHERE cb.item_id = ${itemAlias}.id AND cb.service_id IS NULL
             LIMIT 1)
    END)`;
}

/**
 * "Item `itemAlias` is offered to customers for at least one service" -- or,
 * with a code, "for THAT service". No placeholders: the code is checked
 * against the three known codes before it is written into the SQL.
 */
export function customerOfferedServiceSql(
  itemAlias = 's',
  serviceCode: string | null = null
): string {
  if (serviceCode !== null && !SERVICE_CODES.includes(serviceCode)) return 'FALSE';
  return `EXISTS (
    SELECT 1 FROM services cst
     WHERE cst.kind = 'SERVICE_TYPE' AND cst.is_active = true
       ${serviceCode ? `AND cst.code = '${serviceCode}'` : ''}
       AND ${offeredPriceSql(itemAlias, 'cst')} IS NOT NULL)`;
}

/**
 * The lowest price the item is offered at -- the catalogue's "from" figure,
 * taken only over the services a customer can actually choose. NULL when
 * none is offered.
 */
export function customerFromPriceSql(itemAlias = 's'): string {
  return `(SELECT MIN(${offeredPriceSql(itemAlias, 'fst')})
             FROM services fst
            WHERE fst.kind = 'SERVICE_TYPE' AND fst.is_active = true)`;
}

/* ===================================================================
 * THE RULE IN CODE
 * =================================================================== */

function passes(price: number, test: CustomerPriceTest): boolean {
  if (!Number.isFinite(price)) return false;
  return test === 'positive' ? price > 0 : price >= 0;
}

interface Cell {
  price: number | null;
  originalPrice: number | null;
  isActive: boolean;
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * The services each item is offered to customers for, with the price each
 * will bill, in service display order. Items with none map to [].
 */
export async function customerOfferedServicesByItem(
  itemIdsInput: Array<string | number>,
  test: CustomerPriceTest = 'positive'
): Promise<Map<string, CustomerOfferedService[]>> {
  const out = new Map<string, CustomerOfferedService[]>();
  const itemIds = Array.from(
    new Set(itemIdsInput.map((id) => String(id)).filter((id) => /^\d+$/.test(id)))
  );
  for (const id of itemIds) out.set(id, []);
  if (itemIds.length === 0) return out;

  const placeholders = itemIds.map(() => '?').join(', ');
  const [serviceTypes, priceRows, mappedRows] = await Promise.all([
    query<{ id: string; code: string; name: string }>(
      `SELECT id, code, name FROM services
        WHERE kind = 'SERVICE_TYPE' AND is_active = true
        ORDER BY display_order ASC, name ASC`
    ),
    query<{
      item_id: string;
      service_id: string | null;
      customer_price: string | null;
      original_price: string | null;
      is_active: unknown;
    }>(
      `SELECT item_id, service_id, customer_price, original_price, is_active
         FROM customer_price_list
        WHERE item_id IN (${placeholders})`,
      itemIds
    ),
    query<{ item_id: string; service_id: string }>(
      `SELECT item_id, service_id FROM item_service_types WHERE item_id IN (${placeholders})`,
      itemIds
    ),
  ]);

  const explicit = new Map<string, Cell>(); // `${item}:${service}`
  const base = new Map<string, Cell>(); // item
  for (const row of priceRows.rows) {
    const cell: Cell = {
      price: toNumberOrNull(row.customer_price),
      originalPrice: toNumberOrNull(row.original_price),
      isActive: Boolean(Number(row.is_active)),
    };
    if (row.service_id === null || row.service_id === undefined) {
      base.set(String(row.item_id), cell);
    } else {
      explicit.set(`${row.item_id}:${row.service_id}`, cell);
    }
  }
  const mapped = new Set(mappedRows.rows.map((row) => `${row.item_id}:${row.service_id}`));

  const types = serviceTypes.rows
    .map((row) => ({ id: String(row.id), code: String(row.code), name: String(row.name) }))
    .filter((row) => SERVICE_CODES.includes(row.code));

  const usable = (cell: Cell | undefined): cell is Cell & { price: number } =>
    Boolean(cell && cell.isActive && cell.price !== null && passes(cell.price, test));

  for (const itemId of itemIds) {
    const offered: CustomerOfferedService[] = [];
    for (const st of types) {
      const key = `${itemId}:${st.id}`;
      const own = explicit.get(key);
      // Rule 1: the service's own row decides, and only it.
      // Rule 2: otherwise the old base row, for the services it covered.
      const cell = own ?? (mapped.has(key) ? base.get(itemId) : undefined);
      if (usable(cell)) {
        offered.push({
          service_id: st.id,
          code: st.code,
          name: st.name,
          price: cell.price,
          original_price: cell.originalPrice,
        });
      }
    }
    out.set(itemId, offered);
  }
  return out;
}
