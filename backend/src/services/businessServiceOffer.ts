import { query } from '../config/database';
import { guestServiceCodes, isGuest } from './guestCatalogue';

/**
 * ===================================================================
 * WHICH SERVICES A BUSINESS MAY ORDER AN ITEM FOR
 * ===================================================================
 *
 * THE SUPER ADMIN'S SAVED PRICES DECIDE IT, AND NOTHING ELSE.
 *
 * Every item can be priced separately for each of the three services --
 * Wash & Fold, Wash & Iron and Dry Clean -- per business and per laundry type
 * (Hotel / Guest), in `business_price_list`. A business is offered an item
 * for exactly the services that have a saved price there, and for no other:
 *
 *   Bath Robe   Wash & Iron   30.00   -> offered
 *   Bath Robe   Dry Clean     (unset) -> NOT offered
 *   Bath Robe   Wash & Fold   (unset) -> NOT offered
 *
 * so the business sees Bath Robe with ONE service, not three, and cannot put
 * it in the cart or on an order for a service whose price is unset.
 *
 * THE RULE, per (business, laundry type, item, service):
 *
 *   1. A row FOR THAT SERVICE exists
 *        -> offered when it is active and its price is above zero, at that
 *           price; otherwise NOT offered. Disabling or removing a service's
 *           price withdraws the service.
 *
 *   2. No row for that service, but the item has an old "All services" row
 *      (service_id NULL -- every price saved before per-service pricing)
 *        -> offered at that price ONLY for the services the item was already
 *           offered for before this change: Hotel, the `item_service_types`
 *           mapping; Guest, the Guest rule (towels Wash & Fold, everything
 *           else Wash & Iron, plus Dry Clean where the item allows it). That
 *           keeps every price configured before this change working exactly
 *           as it did, and never stretches an old flat rate onto a service
 *           nobody priced. `scripts/convert_prices_to_service_type.ts` turns
 *           those rows into per-service rows so each can be managed on its
 *           own.
 *
 *   3. Neither -> NOT offered.
 *
 * ONE RULE, TWO SPELLINGS. The catalogue needs it inside SQL (category
 * counts, previews, item filters) and the cart and order need it in code.
 * `offeredServiceSql` and `offeredServicesByItem` are those two spellings,
 * kept next to each other here so they cannot drift.
 */

export type OfferLaundryType = 'hotel' | 'guest';

export interface OfferScope {
  businessId: string;
  laundryType: OfferLaundryType;
}

/** One service an item is offered for, at the price that will be billed. */
export interface OfferedService {
  service_id: string;
  code: string;
  name: string;
  price: number;
}

/** The three service codes, spelled as `services.code` spells them. */
const SERVICE_CODES = ['wash_fold', 'wash_iron', 'dry_clean'];

/**
 * How strict the price test is.
 *
 *   'positive'  price > 0 -- what the business catalogue and cart offer. A
 *               zero means "not on offer", not "free" (the catalogue has
 *               always treated it so).
 *   'any'       any active price, zero included -- what an order is billed
 *               at. Kept as it always was, so an order that was billable
 *               before this change is billable after it.
 */
export type PriceTest = 'positive' | 'any';

function passes(price: number, test: PriceTest): boolean {
  if (!Number.isFinite(price)) return false;
  return test === 'positive' ? price > 0 : price >= 0;
}

function normaliseLaundryType(value: unknown): OfferLaundryType {
  return value === 'guest' ? 'guest' : 'hotel';
}

/* ===================================================================
 * THE RULE IN SQL
 * =================================================================== */

/**
 * The legacy coverage test for an "All services" row: was SERVICE `stAlias`
 * already offered for ITEM `itemAlias` before per-service pricing?
 *
 * Exported for the Super Admin price list, which shows the inherited figure
 * only on the lines it really applies to.
 */
export function legacyCoverageSql(
  laundryType: unknown,
  itemAlias: string,
  stAlias: string
): string {
  if (normaliseLaundryType(laundryType) === 'guest') {
    // guestServiceCodes, in SQL.
    return `(CASE WHEN UPPER(COALESCE(${itemAlias}.washing_group, '')) = 'TOWEL'
                  THEN ${stAlias}.code = 'wash_fold'
                  ELSE (${stAlias}.code = 'wash_iron'
                        OR (${stAlias}.code = 'dry_clean'
                            AND EXISTS (SELECT 1 FROM item_service_types lgm
                                          JOIN services lgs ON lgs.id = lgm.service_id
                                         WHERE lgm.item_id = ${itemAlias}.id
                                           AND lgs.code = 'dry_clean'
                                           AND lgs.kind = 'SERVICE_TYPE'
                                           AND lgs.is_active = true)))
             END)`;
  }
  return `EXISTS (SELECT 1 FROM item_service_types lhm
                   WHERE lhm.item_id = ${itemAlias}.id AND lhm.service_id = ${stAlias}.id)`;
}

/**
 * "Item `itemAlias` is offered for at least one service" -- or, with a code,
 * "for THAT service" -- for this business and laundry type, with a price
 * above zero.
 *
 * INTERPOLATED, NOT BOUND, and safely so: the business id is checked to be
 * digits, the laundry type is one of two literals and the code one of three.
 * Binding them would add up to eight placeholders to statements whose
 * parameter order is already load-bearing.
 */
export function offeredServiceSql(
  scope: OfferScope,
  itemAlias = 'i',
  serviceCode: string | null = null
): string {
  const businessId = String(scope.businessId);
  if (!/^\d+$/.test(businessId)) {
    // Never reached with a real scope; a predicate that matches nothing is
    // the safe answer to an id that is not one.
    return 'FALSE';
  }
  const laundryType = normaliseLaundryType(scope.laundryType);
  if (serviceCode !== null && !SERVICE_CODES.includes(serviceCode)) return 'FALSE';

  const rowFor = (alias: string) =>
    `${alias}.item_id = ${itemAlias}.id AND ${alias}.business_id = ${businessId}
                    AND ${alias}.laundry_type = '${laundryType}'`;

  return `EXISTS (
    SELECT 1 FROM services ost
     WHERE ost.kind = 'SERVICE_TYPE' AND ost.is_active = true
       ${serviceCode ? `AND ost.code = '${serviceCode}'` : ''}
       AND (
         EXISTS (SELECT 1 FROM business_price_list ope
                  WHERE ${rowFor('ope')}
                    AND ope.service_id = ost.id
                    AND ope.is_active = true AND ope.price > 0)
         OR (
           NOT EXISTS (SELECT 1 FROM business_price_list opx
                        WHERE ${rowFor('opx')}
                          AND opx.service_id = ost.id)
           AND EXISTS (SELECT 1 FROM business_price_list opb
                        WHERE ${rowFor('opb')}
                          AND opb.service_id IS NULL
                          AND opb.is_active = true AND opb.price > 0)
           AND ${legacyCoverageSql(laundryType, itemAlias, 'ost')}
         )
       ))`;
}

/* ===================================================================
 * THE RULE IN CODE
 * =================================================================== */

interface ServiceTypeRow {
  id: string;
  code: string;
  name: string;
}

/** The live service types, in display order. */
async function activeServiceTypes(): Promise<ServiceTypeRow[]> {
  const result = await query<ServiceTypeRow>(
    `SELECT id, code, name FROM services
      WHERE kind = 'SERVICE_TYPE' AND is_active = true
      ORDER BY display_order ASC, name ASC`
  );
  return result.rows
    .map((row) => ({ id: String(row.id), code: String(row.code), name: String(row.name) }))
    .filter((row) => SERVICE_CODES.includes(row.code));
}

interface PriceCell {
  price: number;
  isActive: boolean;
}

/**
 * The services each item is offered for, with the price each will bill.
 *
 * Items with no offered service map to an empty list. Order follows the
 * service types' display order, so chips always read the same way.
 */
export async function offeredServicesByItem(
  scopeInput: { businessId: string; laundryType: unknown },
  itemIdsInput: Array<string | number>,
  test: PriceTest = 'positive'
): Promise<Map<string, OfferedService[]>> {
  const out = new Map<string, OfferedService[]>();
  const itemIds = Array.from(
    new Set(itemIdsInput.map((id) => String(id)).filter((id) => /^\d+$/.test(id)))
  );
  for (const id of itemIds) out.set(id, []);
  const businessId = String(scopeInput.businessId ?? '');
  if (itemIds.length === 0 || !/^\d+$/.test(businessId)) return out;
  const laundryType = normaliseLaundryType(scopeInput.laundryType);

  const placeholders = itemIds.map(() => '?').join(', ');
  const [serviceTypes, priceRows, mappedRows, groupRows] = await Promise.all([
    activeServiceTypes(),
    query<{ item_id: string; service_id: string | null; price: string; is_active: unknown }>(
      `SELECT item_id, service_id, price, is_active
         FROM business_price_list
        WHERE business_id = ? AND laundry_type = ? AND item_id IN (${placeholders})`,
      [businessId, laundryType, ...itemIds]
    ),
    query<{ item_id: string; code: string }>(
      `SELECT m.item_id, st.code
         FROM item_service_types m
         JOIN services st ON st.id = m.service_id
        WHERE m.item_id IN (${placeholders})
          AND st.kind = 'SERVICE_TYPE' AND st.is_active = true`,
      itemIds
    ),
    query<{ id: string; washing_group: string | null }>(
      `SELECT id, washing_group FROM services WHERE id IN (${placeholders})`,
      itemIds
    ),
  ]);

  const explicit = new Map<string, PriceCell>(); // `${item}:${service}`
  const base = new Map<string, PriceCell>(); // item
  for (const row of priceRows.rows) {
    const cell: PriceCell = { price: Number(row.price), isActive: Boolean(Number(row.is_active)) };
    if (row.service_id === null || row.service_id === undefined) {
      base.set(String(row.item_id), cell);
    } else {
      explicit.set(`${row.item_id}:${row.service_id}`, cell);
    }
  }
  const mapped = new Map<string, string[]>();
  for (const row of mappedRows.rows) {
    const list = mapped.get(String(row.item_id)) || [];
    list.push(String(row.code));
    mapped.set(String(row.item_id), list);
  }
  const washingGroup = new Map<string, string | null>();
  for (const row of groupRows.rows) washingGroup.set(String(row.id), row.washing_group ?? null);

  for (const itemId of itemIds) {
    const mappedCodes = mapped.get(itemId) || [];
    const legacyCodes = isGuest(laundryType)
      ? guestServiceCodes(washingGroup.get(itemId) ?? null, mappedCodes)
      : mappedCodes;
    const offered: OfferedService[] = [];
    for (const st of serviceTypes) {
      const own = explicit.get(`${itemId}:${st.id}`);
      if (own) {
        // Rule 1: the service's own row decides, and only it.
        if (own.isActive && passes(own.price, test)) {
          offered.push({ service_id: st.id, code: st.code, name: st.name, price: own.price });
        }
        continue;
      }
      // Rule 2: an old "All services" row, for the services it always covered.
      const fallback = base.get(itemId);
      if (fallback && fallback.isActive && passes(fallback.price, test) && legacyCodes.includes(st.code)) {
        offered.push({ service_id: st.id, code: st.code, name: st.name, price: fallback.price });
      }
    }
    out.set(itemId, offered);
  }
  return out;
}

/** The offered service codes for one item -- what an item's chips show. */
export function codesOf(offered: OfferedService[] | undefined): string[] {
  return (offered || []).map((service) => service.code);
}
