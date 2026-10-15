import { query } from '../config/database';
import { AppError } from '../utils/appError';
import {
  catalogueScope,
  categoryLabel,
  guestCategoryFilter,
  isGuest,
} from './guestCatalogue';
import { codesOf, offeredServiceSql, offeredServicesByItem } from './businessServiceOffer';

/**
 * WHICH CATALOGUE, AND WHY IT DEPENDS ON THE LAUNDRY TYPE.
 *
 * Hotel Laundry browses the BUSINESS catalogue -- the establishment's own
 * linen. Guest Laundry browses the CUSTOMER one, restricted to its three
 * garment categories, because what a guest hands in is clothes. The rule and
 * the reasoning live in `guestCatalogue.ts`; every statement below asks it
 * rather than naming a scope itself, so the two can never drift apart.
 *
 * `catalogueScope('hotel')` is the literal 'BUSINESS' these queries held
 * before, so Hotel Laundry is untouched.
 */

/**
 * PRICE-GATED CATALOGUE -- PER SERVICE.
 *
 * A business is shown only the items it can actually order, and each item
 * only with the SERVICES it can actually be ordered for: those the Super
 * Admin has saved an ACTIVE, POSITIVE price for, for that business AND the
 * laundry type being browsed. A zero means "not on offer", not "free", and a
 * missing row means the same. The full rule -- including how prices saved
 * before per-service pricing are honoured -- is in businessServiceOffer.ts.
 *
 * The gate lives in the SQL, so an unpriced item never reaches the app —
 * filtering it in the UI would still ship the row and still leave it
 * orderable through a direct call. `businessOrder.createOrder` applies the
 * same rule independently, so the catalogue and the order path cannot
 * disagree about what is buyable.
 *
 * NO PRICE IS EVER SELECTED HERE. The gate tests for existence only; the
 * business app still receives no amounts.
 */

/** Which business and which rate the catalogue is being browsed for. */
export interface PriceScope {
  businessId: string;
  laundryType: 'hotel' | 'guest';
}

/**
 * EXISTS(...) rather than a JOIN: it answers "is this orderable" without
 * putting the price on the row, so no amount can leak into a response by
 * someone later adding the column to a SELECT.
 *
 * With a service code, "orderable FOR THAT SERVICE" -- which is what the
 * service filter on the category and item lists means now.
 */
const pricedForBusiness = (scope: PriceScope, serviceCode: string | null = null) =>
  offeredServiceSql(scope, 'i', serviceCode);

/**
 * THE THREE BUSINESS LAUNDRY SERVICES.
 *
 *   wash_fold   Wash & Fold   TOWELS ONLY
 *   wash_iron   Wash & Iron   everything that is not a towel
 *   dry_clean   Dry Clean     everything that is not a towel
 *
 * Which of them an ITEM may be ordered for is NOT decided here — it is
 * `item_service_types` in the database, and a towel is a row with
 * `services.washing_group = 'TOWEL'`. This list only says which codes exist
 * at all, so a request naming something else is refused rather than stored.
 *
 * A towel therefore never offers Dry Clean, because no such mapping row
 * exists — not because this list forbids it.
 */
export type BusinessServiceType = 'wash_fold' | 'wash_iron' | 'dry_clean';

const SERVICE_TYPES: BusinessServiceType[] = ['wash_fold', 'wash_iron', 'dry_clean'];

export interface BusinessCategory {
  id: string;
  name: string;
  slug: string;
  parent_id: string | null;
  image_url?: string | null;
  icon_name?: string | null;
  display_order: number;
  /** True when the category has sub-categories; false means items come next. */
  has_subcategories: boolean;
  item_count: number;
  /** A few item names shown as preview text on the category card. */
  preview_items: string[];
}

export interface BusinessItem {
  id: string;
  category_id: string;
  category_name: string;
  parent_category_id: string | null;
  parent_category_name: string | null;
  name: string;
  unit: string;
  standard_size: string | null;
  weight_kg: number | null;
  weight_unit: string;
  /** Service codes this item supports, e.g. ['wash_iron','dry_clean']. */
  service_types: string[];
  /** How many times this business has ordered the item. 0 = never. */
  order_count: number;
  image_url?: string | null;
  icon_name?: string | null;
  is_active: boolean;
}

interface ItemRow extends Omit<BusinessItem, 'service_types'> {
  service_types: string | null;
  /** 'TOWEL' for a towel. Used only by the Guest service rule. */
  washing_group: string | null;
  /**
   * The item's category slug and its parent's, selected only so the Guest
   * label can be applied. Neither reaches the API: both are destructured away
   * below, so the item shape the app reads is unchanged.
   */
  category_slug: string | null;
  parent_category_slug: string | null;
}

/** MySQL returns a SET as a comma string; the API exposes it as an array. */
function toItem(
  row: ItemRow,
  laundryType: 'hotel' | 'guest',
  /** The services the Super Admin has priced for this item. */
  offeredCodes: string[]
): BusinessItem {
  const { category_slug, parent_category_slug, washing_group, ...item } = row;
  return {
    ...item,
    // Same relabelling the category list applies, so an item's stated category
    // matches the card it was opened from. A no-op for Hotel Laundry.
    category_name: categoryLabel(laundryType, category_slug, row.category_name) ?? row.category_name,
    parent_category_name: categoryLabel(
      laundryType,
      parent_category_slug,
      row.parent_category_name
    ),
    weight_kg: row.weight_kg === null ? null : Number(row.weight_kg),
    order_count: Number(row.order_count ?? 0),
    /*
     * WHICH SERVICES THIS ITEM OFFERS: exactly the ones the Super Admin has
     * saved a price for, for this business and laundry type -- never all
     * three by default. See businessServiceOffer.ts.
     */
    service_types: offeredCodes,
  };
}

/**
 * Maps rows to items with their offered services, dropping any item left
 * with none -- the SQL gate already excludes them, this keeps the two from
 * ever disagreeing.
 */
async function toItems(rows: ItemRow[], scope: PriceScope): Promise<BusinessItem[]> {
  const offered = await offeredServicesByItem(
    scope,
    rows.map((row) => row.id),
    'positive'
  );
  return rows
    .map((row) => toItem(row, scope.laundryType, codesOf(offered.get(String(row.id)))))
    .filter((item) => item.service_types.length > 0);
}

export interface LaundryService {
  id: string;
  name: string;
  code: string;
  category_id: string;
  category_name: string;
}

function assertServiceType(value?: string): BusinessServiceType | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (!SERVICE_TYPES.includes(value as BusinessServiceType)) {
    throw new AppError('Invalid service type', 400);
  }
  return value as BusinessServiceType;
}

/**
 * Counts items beneath a category, following one level of sub-categories.
 * Used to hide categories that would render as an empty card — legacy flat
 * categories are kept in the table for historical orders but must not appear
 * in the picker.
 */
const itemCountSql = (scope: PriceScope, serviceCode: string | null) => `
  (SELECT COUNT(*)
     FROM services i
     JOIN service_categories ic ON ic.id = i.category_id
    WHERE i.kind = 'ITEM' AND i.is_active = true
      AND (i.category_id = c.id OR ic.parent_id = c.id)
      AND ${pricedForBusiness(scope, serviceCode)})`;

async function attachPreviews(
  categories: BusinessCategory[],
  scope: PriceScope,
  serviceType?: BusinessServiceType
): Promise<BusinessCategory[]> {
  if (categories.length === 0) return categories;

  const ids = categories.map((category) => category.id);
  const placeholders = ids.map(() => '?').join(',');
  const st = serviceType ?? null;

  // Item names for the card preview text, resolved to the top-most category
  // in the request set so a Main card can preview items from its children.
  const result = await query<{ root_id: string; name: string }>(
    `SELECT CASE WHEN ic.parent_id IN (${placeholders}) THEN ic.parent_id ELSE ic.id END AS root_id,
            i.name
       FROM services i
       JOIN service_categories ic ON ic.id = i.category_id
      WHERE i.kind = 'ITEM' AND i.is_active = true
        AND (ic.id IN (${placeholders}) OR ic.parent_id IN (${placeholders}))
        AND ${pricedForBusiness(scope, st)}
      ORDER BY i.display_order ASC, i.name ASC`,
    [...ids, ...ids, ...ids]
  );

  const byRoot = new Map<string, string[]>();
  for (const row of result.rows) {
    const key = String(row.root_id);
    const list = byRoot.get(key) || [];
    if (list.length < 4) list.push(row.name);
    byRoot.set(key, list);
  }

  return categories.map((category) => ({
    ...category,
    preview_items: byRoot.get(String(category.id)) || [],
  }));
}

/** Main categories (top level of the tree). */
async function getMainCategories(
  scope: PriceScope,
  serviceTypeInput?: string
): Promise<BusinessCategory[]> {
  const serviceType = assertServiceType(serviceTypeInput);
  const st = serviceType ?? null;

  const result = await query<BusinessCategory>(
    `SELECT c.id, c.name, c.slug, c.parent_id, c.image_url, c.icon_name, c.display_order,
            EXISTS(SELECT 1 FROM service_categories s
                    WHERE s.parent_id = c.id AND s.is_active = true) AS has_subcategories,
            ${itemCountSql(scope, st)} AS item_count
       FROM service_categories c
      WHERE c.scope = ? AND c.kind = 'ITEM_CATEGORY'
        AND c.parent_id IS NULL AND c.is_active = true
        ${isGuest(scope.laundryType) ? `AND ${guestCategoryFilter('c')}` : ''}
     HAVING item_count > 0
      ORDER BY c.display_order ASC, c.name ASC`,
    // The item count's business, rate and service are written into the SQL
    // by itemCountSql (validated values), so the only placeholder left is
    // the WHERE clause's catalogue scope.
    [catalogueScope(scope.laundryType)]
  );

  return attachPreviews(
    result.rows.map((row) => ({
      ...row,
      // "Others" reads as "Kids" at the Guest rate, and only there. The stored
      // name is untouched -- see guestCatalogue.ts.
      name: categoryLabel(scope.laundryType, row.slug, row.name) ?? row.name,
      has_subcategories: Boolean(row.has_subcategories),
      item_count: Number(row.item_count),
      preview_items: [],
    })),
    scope,
    serviceType
  );
}

/** Sub-categories of a main category. Empty array means items come next. */
async function getSubCategories(
  parentId: string,
  scope: PriceScope,
  serviceTypeInput?: string
): Promise<BusinessCategory[]> {
  const serviceType = assertServiceType(serviceTypeInput);
  const st = serviceType ?? null;

  const result = await query<BusinessCategory>(
    `SELECT c.id, c.name, c.slug, c.parent_id, c.image_url, c.icon_name, c.display_order,
            FALSE AS has_subcategories,
            ${itemCountSql(scope, st)} AS item_count
       FROM service_categories c
      WHERE c.scope = ? AND c.kind = 'ITEM_CATEGORY'
        AND c.parent_id = ? AND c.is_active = true
     HAVING item_count > 0
      ORDER BY c.display_order ASC, c.name ASC`,
    // The Guest three are top-level, so the restriction is already applied by
    // `parentId` -- a sub-category can only be reached through the parent the
    // caller was shown.
    [catalogueScope(scope.laundryType), parentId]
  );

  return attachPreviews(
    result.rows.map((row) => ({
      ...row,
      name: categoryLabel(scope.laundryType, row.slug, row.name) ?? row.name,
      has_subcategories: false,
      item_count: Number(row.item_count),
      preview_items: [],
    })),
    scope,
    serviceType
  );
}

/**
 * How many times THIS business has ordered this item, all time.
 *
 * The catalogue is long and every business orders the same handful of things
 * over and over, so the list is led by what this business actually orders.
 * Scoped through `business_users` to the business, not the signed-in user, so
 * the ranking reflects the establishment's habit rather than whichever member
 * of staff happens to be holding the phone.
 *
 * COUNT of order lines, not SUM of quantity: "how often is this ordered" is
 * the question, and summing quantity would let one 500-napkin order outrank
 * an item ordered in every single delivery.
 *
 * A correlated subquery rather than a JOIN + GROUP BY, so the row shape and
 * the existing filters are untouched — an item nobody has ordered simply
 * scores 0 and keeps its normal place below the ranked ones.
 */
const ORDER_FREQUENCY = `(
  SELECT COUNT(*)
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    JOIN business_users obu ON obu.id = o.business_user_id
   WHERE oi.service_id = i.id
     AND obu.business_id = ?)`;

const ITEM_SELECT = `
  SELECT i.id, i.category_id, c.name AS category_name, c.slug AS category_slug,
         c.parent_id AS parent_category_id, p.name AS parent_category_name,
         p.slug AS parent_category_slug,
         i.name, i.unit, i.standard_size, i.weight_kg, i.weight_unit,
         (SELECT GROUP_CONCAT(st.code ORDER BY st.display_order)
            FROM item_service_types m
            JOIN services st ON st.id = m.service_id
           WHERE m.item_id = i.id AND st.is_active = true) AS service_types,
         -- Read only so the Guest rule can tell a towel from everything else;
         -- destructured away in toItem, so the item shape the app sees is
         -- unchanged. (No backticks in here: this is a TS template literal.)
         i.washing_group,
         ${ORDER_FREQUENCY} AS order_count,
         i.image_url, i.icon_name, i.is_active
    FROM services i
    JOIN service_categories c ON c.id = i.category_id
    LEFT JOIN service_categories p ON p.id = c.parent_id`;

/**
 * Frequently ordered first, then the catalogue's own order.
 *
 * `order_count DESC` puts what this business orders at the top; everything
 * below it keeps exactly the order it had before, so the rest of the list is
 * still the catalogue the super admin arranged rather than an arbitrary one.
 */
const FREQUENT_FIRST = `order_count DESC`;

/**
 * Items for a category. Passing a Main category id also returns the items of
 * its sub-categories, so a category without sub-categories needs no special
 * handling on the client.
 */
async function getItemsByCategory(
  categoryId: string,
  scope: PriceScope,
  serviceTypeInput?: string
): Promise<BusinessItem[]> {
  const serviceType = assertServiceType(serviceTypeInput);
  const st = serviceType ?? null;

  const result = await query<ItemRow>(
    `${ITEM_SELECT}
     WHERE i.scope = ? AND i.kind = 'ITEM' AND i.is_active = true
       AND (i.category_id = ? OR c.parent_id = ?)
       ${isGuest(scope.laundryType) ? `AND ${guestCategoryFilter('c', 'p')}` : ''}
       AND ${pricedForBusiness(scope, st)}
     ORDER BY ${FREQUENT_FIRST}, i.display_order ASC, i.name ASC`,
    // The leading businessId belongs to ORDER_FREQUENCY inside ITEM_SELECT,
    // which is why it comes before the WHERE clause's own parameters.
    [
      scope.businessId,
      catalogueScope(scope.laundryType),
      categoryId,
      categoryId,
    ]
  );
  return toItems(result.rows, scope);
}

async function searchItems(params: {
  search?: string;
  categoryId?: string;
  serviceType?: string;
  scope: PriceScope;
}): Promise<BusinessItem[]> {
  const serviceType = assertServiceType(params.serviceType);
  const conditions: string[] = [
    `i.scope = ?`,
    `i.kind = 'ITEM'`,
    `i.is_active = true`,
    // Orderable for at least one priced service -- or, when a service filter
    // was asked for, for THAT one.
    pricedForBusiness(params.scope, serviceType ?? null),
  ];
  // ORDER_FREQUENCY's businessId first, then the catalogue scope this
  // laundry type reads. The price gate carries its own (validated) values.
  const values: unknown[] = [
    params.scope.businessId,
    catalogueScope(params.scope.laundryType),
  ];

  // Guest Laundry offers three of the customer categories and nothing else,
  // so a search cannot reach a Household item through the search box either.
  if (isGuest(params.scope.laundryType)) {
    conditions.push(guestCategoryFilter('c', 'p'));
  }

  if (params.categoryId) {
    conditions.push('(i.category_id = ? OR c.parent_id = ?)');
    values.push(params.categoryId, params.categoryId);
  }
  if (params.search && params.search.trim() !== '') {
    const tokens = params.search.trim().split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      conditions.push(
        `(i.name LIKE ? OR c.name LIKE ? OR EXISTS (
           SELECT 1 FROM item_service_types m
           JOIN services st ON st.id = m.service_id
          WHERE m.item_id = i.id AND (st.name LIKE ? OR st.code LIKE ?) AND st.is_active = true
         ))`
      );
      const pattern = `%${token}%`;
      values.push(pattern, pattern, pattern, pattern);
    }
  }

  const result = await query<ItemRow>(
    `${ITEM_SELECT}
     WHERE ${conditions.join(' AND ')}
     ORDER BY ${FREQUENT_FIRST}, i.name ASC
     LIMIT 200`,
    values
  );
  return toItems(result.rows, params.scope);
}

/**
 * The single parent service category ("Laundry").
 *
 * DELIBERATELY NOT SCOPED BY LAUNDRY TYPE, unlike everything above. The two
 * functions below return the SERVICES -- Wash & Iron, Dry Clean, Wash & Fold --
 * not the item catalogue, and there is exactly one set of those. All three
 * rows are stored scope='BUSINESS' and the CUSTOMER items map to those same
 * ids through `item_service_types`, so a Guest order is offered the same three
 * services by the same rows. Switching these to 'CUSTOMER' for Guest would
 * return nothing at all.
 */
async function getServiceCategory(): Promise<{ id: string; name: string; slug: string } | null> {
  const result = await query<{ id: string; name: string; slug: string }>(
    `SELECT id, name, slug
     FROM service_categories
     WHERE scope = 'BUSINESS' AND kind = 'SERVICE_CATEGORY' AND is_active = true
     ORDER BY display_order ASC
     LIMIT 1`
  );
  return result.rows[0] || null;
}

/** Wash & Iron / Dry Clean, which live under the Laundry category. */
async function getServiceTypes(): Promise<LaundryService[]> {
  const result = await query<LaundryService>(
    `SELECT s.id, s.name, s.code, s.category_id, c.name AS category_name
     FROM services s
     JOIN service_categories c ON c.id = s.category_id
     WHERE s.scope = 'BUSINESS' AND s.kind = 'SERVICE_TYPE' AND s.is_active = true
       AND c.kind = 'SERVICE_CATEGORY'
     ORDER BY s.display_order ASC, s.name ASC`
  );
  return result.rows;
}

export {
  getMainCategories,
  getSubCategories,
  getItemsByCategory,
  searchItems,
  getServiceCategory,
  getServiceTypes,
};
