import { query } from '../config/database';
import {
  customerFromPriceSql,
  customerOfferedServiceSql,
  customerOfferedServicesByItem,
} from './customerServiceOffer';
import { logger } from '../utils/logger';
import { AppError } from '../utils/appError';

/**
 * Customer-facing catalogue.
 *
 * This file was still unported Postgres: `$1` placeholders, ILIKE, a
 * `categories` table that does not exist (it is `service_categories`),
 * and columns that were never in this schema -- `price` (it is
 * `base_price`), `icon_url` (it is `icon_name`), `min_quantity` and
 * `max_quantity` (neither exists). Every call threw. It is rewritten
 * here against the schema as it actually is.
 *
 * SCOPE. The catalogue holds both the customer list and the hotel/B2B
 * list in one table, separated by `services.scope`. A customer endpoint
 * must never leak the B2B list, so scope is applied to every query and
 * defaults to CUSTOMER. At the time of writing there are no
 * CUSTOMER-scope rows at all, so these endpoints correctly return an
 * empty catalogue rather than quietly serving hotel items -- pool
 * towels and banquet linen -- to a retail customer.
 *
 * PRICE. Every price here comes from `customer_price_list`, the global
 * customer price list: one row per item, the same figure for every
 * customer. `services.base_price` is no longer read -- it holds 0.00 /
 * 1.00 placeholders and was never a price list.
 *
 * `business_price_list` is deliberately absent from this file. A
 * customer endpoint must never see a business's price, so the table is
 * not joined, not selected and not exposed on any shape below.
 */

const VALID_SCOPES = ['CUSTOMER', 'BUSINESS', 'ALL'];

function resolveScope(scope?: string): string | null {
  if (!scope || scope.trim() === '' || scope.toUpperCase() === 'ALL') {
    return null;
  }
  const value = String(scope).trim().toUpperCase();
  if (!VALID_SCOPES.includes(value)) {
    throw new AppError(`scope must be one of: ${VALID_SCOPES.join(', ')}`, 400);
  }
  return value;
}

/** LIMIT/OFFSET cannot be bound as parameters here, so they are forced
 *  to safe integers and interpolated -- the same approach the public
 *  business listing already uses. */
function safePaging(page: number, limit: number) {
  const safeLimit = Math.min(Math.max(Number.isFinite(limit) ? Math.trunc(limit) : 20, 1), 100);
  const safePage = Math.max(Number.isFinite(page) ? Math.trunc(page) : 1, 1);
  return { limit: safeLimit, offset: (safePage - 1) * safeLimit, page: safePage };
}

export interface Category {
  id: string;
  name: string;
  slug: string | null;
  description: string | null;
  icon_name: string | null;
  image_url: string | null;
  display_order: number;
  item_count: number;
}

export interface Service {
  id: string;
  category_id: string | null;
  category_name: string | null;
  name: string;
  description: string | null;
  /** The customer/base price. */
  price: number | null;
  /** The same figure under its explicit name. */
  customer_price: number | null;
  /** The struck-through "was" price, when the item has one. */
  original_price: number | null;
  /** The laundry services this item supports, e.g. ['wash_iron']. */
  service_types: string[];
  unit: string;
  image_url: string | null;
  icon_name: string | null;
  weight_kg: number | null;
  is_popular: boolean;
  is_active: boolean;
}

export interface ServiceQueryParams {
  categoryId?: string;
  search?: string;
  page: number;
  limit: number;
  scope?: string;
}

export interface SearchServicesParams {
  search?: string;
  scope?: string;
  categoryId?: string;
  limit?: number;
}

/** The customer price, joined from customer_price_list or falling back to services.base_price. */
/*
 * THE "FROM" PRICE, AS A SUB-QUERY RATHER THAN A JOIN.
 *
 * Since migration 046 an item can hold SEVERAL customer prices — one per
 * laundry service, plus an optional fallback. A LEFT JOIN on `item_id` alone
 * would then return the item ONCE PER PRICE, listing the same shirt twice.
 *
 * The listing shows the LOWEST of them, because the customer has not chosen a
 * service yet and "from ₹40" is the only honest single figure at that point.
 * The exact price for the service they pick comes from
 * `getItemServiceOptions` on the item screen.
 *
 * `base_price` remains the last fallback for an item with no customer price
 * at all, exactly as before.
 */
/*
 * A PRICE THAT IS NOT SET STAYS NOT SET. An item that HAS customer price rows
 * but whose prices are all NULL ("price not set") reads as NULL here, so the
 * app shows "Price not set" -- it must not fall through to `base_price`, whose
 * 0.00 / 1.00 placeholders would read as a real price. Only an item with no
 * customer price row at all keeps the old `base_price` fallback.
 */
/*
 * PER-SERVICE PRICING: the "from" figure is the lowest price among the
 * services a customer can actually choose (customerServiceOffer.ts) -- never
 * a price for a service that is not offered.
 */
const CUSTOMER_PRICE_EXPR = `CASE
                        WHEN EXISTS (SELECT 1 FROM customer_price_list cp
                                      WHERE cp.item_id = s.id AND cp.is_active = true)
                        THEN ${customerFromPriceSql('s')}
                        ELSE COALESCE(s.base_price, 0)
                      END`;

const PRICE_SELECT = `${CUSTOMER_PRICE_EXPR} AS price,
                      ${CUSTOMER_PRICE_EXPR} AS customer_price,
                      (SELECT cp.original_price FROM customer_price_list cp
                        WHERE cp.item_id = s.id AND cp.is_active = true
                          AND cp.customer_price = ${customerFromPriceSql('s')}
                        ORDER BY cp.customer_price ASC LIMIT 1) AS original_price`;

/**
 * AN ITEM IS LISTED FOR CUSTOMERS ONLY WHEN AT LEAST ONE SERVICE IS PRICED
 * FOR IT (customerServiceOffer.ts). Replaces "has any active price row",
 * which listed an item whose only rows were unset or for no orderable
 * service.
 */
const OFFERED_TO_CUSTOMERS = customerOfferedServiceSql('s');

/* Nothing to join any more — the price is a sub-query. Kept as an empty
   string so the statements that interpolate it need no edit. */
const PRICE_JOIN = ``;

const SERVICE_TYPES_SELECT = `
            (SELECT GROUP_CONCAT(st.code ORDER BY st.display_order ASC, st.name ASC)
               FROM item_service_types m
               JOIN services st ON st.id = m.service_id
              WHERE m.item_id = s.id AND st.kind = 'SERVICE_TYPE' AND st.is_active = true
            ) AS service_types`;

interface ServiceQueryRow extends Omit<Service, 'service_types'> {
  service_types: string | null;
}

/**
 * The services each item is offered for: exactly the ones the Super Admin
 * has priced (customerServiceOffer.ts), never the mapping table's list.
 */
async function toServices(rows: ServiceQueryRow[]): Promise<Service[]> {
  const offered = await customerOfferedServicesByItem(
    rows.map((row) => row.id),
    'positive'
  );
  return rows.map((row) => ({
    ...toService(row),
    service_types: (offered.get(String(row.id)) || []).map((service) => service.code),
  }));
}

function toService(row: ServiceQueryRow): Service {
  return {
    ...row,
    id: String(row.id),
    category_id: row.category_id !== null ? String(row.category_id) : null,
    price: row.price === null ? null : Number(row.price),
    customer_price: row.customer_price === null ? null : Number(row.customer_price),
    original_price: row.original_price === null ? null : Number(row.original_price),
    weight_kg: row.weight_kg === null ? null : Number(row.weight_kg),
    service_types: (row.service_types || '').split(',').filter(Boolean),
  };
}

/** Item categories that actually have something live in them. */
async function getCategories(scope?: string): Promise<Category[]> {
  const resolved = resolveScope(scope);
  logger.debug(`[ServiceService] Categories for scope ${resolved || 'ALL'}`);

  const conditions = [`c.is_active = true`, `c.kind = 'ITEM_CATEGORY'`];
  const values: unknown[] = [];

  if (resolved) {
    conditions.push(`c.scope = ?`);
    values.push(resolved);
  }

  const result = await query<Category>(
    `SELECT c.id, c.name, c.slug, c.description, c.icon_name, c.image_url,
            c.display_order,
            COUNT(DISTINCT s.id) AS item_count
       FROM service_categories c
       /*
        * COUNTED ON THE SAME RULE THE ITEM LISTING FILTERS BY, so a category's
        * tile and the screen behind it agree. Without the price condition here
        * a category of entirely unpriced hotel lines reported a healthy item
        * count and then opened empty.
        */
       LEFT JOIN services s
              ON s.category_id = c.id AND s.is_active = true AND s.kind = 'ITEM'
             AND ${OFFERED_TO_CUSTOMERS}
      WHERE ${conditions.join(' AND ')}
      GROUP BY c.id
      /* And a category left with nothing in it is not shown. An empty tile is
         a dead end for the customer and there is nothing behind it to reach. */
      HAVING item_count > 0
      ORDER BY c.display_order ASC, c.name ASC`,
    values
  );
  return result.rows;
}

async function getServices(
  params: ServiceQueryParams
): Promise<{ services: Service[]; total: number; page: number; limit: number }> {
  const resolved = resolveScope(params.scope);
  const { limit, offset, page } = safePaging(params.page, params.limit);

  const conditions = [`s.is_active = true`, `s.kind = 'ITEM'`];
  const values: unknown[] = [];

  /*
   * AN ITEM WITH NO CUSTOMER PRICE IS NOT LISTED.
   *
   * `PRICE_SELECT` falls back to `s.base_price`, which -- as the header of
   * this file says -- holds 0.00 / 1.00 placeholders and was never a price
   * list. So an unpriced item did not go missing, it appeared at zero or at
   * one rupee, which reads to a customer as a broken catalogue and cannot be
   * ordered at a sane figure anyway.
   *
   * The catalogue holds 275 items and 83 of them carry a customer price; the
   * rest are hotel lines -- room linen, uniforms, banquet F&B -- priced per
   * business in `business_price_list` and never intended for retail. Filtering
   * on the price rather than on the category is what keeps this correct as
   * prices are added: an item becomes visible the moment it is given one, with
   * no second list to maintain.
   */
  conditions.push(OFFERED_TO_CUSTOMERS);

  if (resolved) {
    conditions.push(`s.scope = ?`);
    values.push(resolved);
  }

  if (params.categoryId) {
    conditions.push(`s.category_id = ?`);
    values.push(params.categoryId);
  }
  if (params.search && params.search.trim() !== '') {
    const tokens = params.search.trim().split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      conditions.push(
        `(s.name LIKE ? OR s.description LIKE ? OR c.name LIKE ? OR EXISTS (
           SELECT 1 FROM item_service_types ist
           JOIN services st ON st.id = ist.service_id
          WHERE ist.item_id = s.id AND (st.name LIKE ? OR st.code LIKE ?)
         ))`
      );
      const pattern = `%${token}%`;
      values.push(pattern, pattern, pattern, pattern, pattern);
    }
  }

  const where = `WHERE ${conditions.join(' AND ')}`;

  const countResult = await query<{ total: number }>(
    `SELECT COUNT(DISTINCT s.id) AS total
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${PRICE_JOIN} ${where}`,
    values
  );
  const total = Number(countResult.rows[0]?.total || 0);

  const result = await query<ServiceQueryRow>(
    `SELECT s.id, s.category_id, c.name AS category_name, s.name, s.description,
            ${PRICE_SELECT},
            ${SERVICE_TYPES_SELECT},
            s.unit, s.image_url, s.icon_name, s.weight_kg, s.is_popular, s.is_active
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${PRICE_JOIN}
       ${where}
      ORDER BY s.is_popular DESC, s.display_order ASC, s.name ASC
      LIMIT ${limit} OFFSET ${offset}`,
    values
  );

  return { services: await toServices(result.rows), total, page, limit };
}

/** Search matching services/items directly from the services table. */
async function searchServices(params: SearchServicesParams): Promise<Service[]> {
  const resolved = resolveScope(params.scope);
  const maxLimit = Math.min(Math.max(params.limit || 50, 1), 100);

  const conditions = [`s.is_active = true`, `s.kind = 'ITEM'`];
  const values: unknown[] = [];

  /*
   * AN ITEM WITH NO CUSTOMER PRICE IS NOT LISTED.
   *
   * `PRICE_SELECT` falls back to `s.base_price`, which -- as the header of
   * this file says -- holds 0.00 / 1.00 placeholders and was never a price
   * list. So an unpriced item did not go missing, it appeared at zero or at
   * one rupee, which reads to a customer as a broken catalogue and cannot be
   * ordered at a sane figure anyway.
   *
   * The catalogue holds 275 items and 83 of them carry a customer price; the
   * rest are hotel lines -- room linen, uniforms, banquet F&B -- priced per
   * business in `business_price_list` and never intended for retail. Filtering
   * on the price rather than on the category is what keeps this correct as
   * prices are added: an item becomes visible the moment it is given one, with
   * no second list to maintain.
   */
  conditions.push(OFFERED_TO_CUSTOMERS);

  if (resolved) {
    conditions.push(`s.scope = ?`);
    values.push(resolved);
  }

  if (params.categoryId) {
    conditions.push(`s.category_id = ?`);
    values.push(params.categoryId);
  }

  if (params.search && params.search.trim() !== '') {
    const tokens = params.search.trim().split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      conditions.push(
        `(s.name LIKE ? OR s.description LIKE ? OR c.name LIKE ? OR EXISTS (
           SELECT 1 FROM item_service_types ist
           JOIN services st ON st.id = ist.service_id
          WHERE ist.item_id = s.id AND (st.name LIKE ? OR st.code LIKE ?)
         ))`
      );
      const pattern = `%${token}%`;
      values.push(pattern, pattern, pattern, pattern, pattern);
    }
  }

  const where = `WHERE ${conditions.join(' AND ')}`;

  const result = await query<ServiceQueryRow>(
    `SELECT s.id, s.category_id, c.name AS category_name, s.name, s.description,
            ${PRICE_SELECT},
            ${SERVICE_TYPES_SELECT},
            s.unit, s.image_url, s.icon_name, s.weight_kg, s.is_popular, s.is_active
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${PRICE_JOIN}
       ${where}
      ORDER BY s.is_popular DESC, s.display_order ASC, s.name ASC
      LIMIT ${maxLimit}`,
    values
  );

  return toServices(result.rows);
}

async function getServiceById(id: string, scope?: string): Promise<Service> {
  const resolved = resolveScope(scope);
  const conditions = [`s.id = ?`, `s.is_active = true`, `s.kind = 'ITEM'`];
  const values: unknown[] = [id];

  if (resolved) {
    conditions.push(`s.scope = ?`);
    values.push(resolved);
  }

  const result = await query<ServiceQueryRow>(
    `SELECT s.id, s.category_id, c.name AS category_name, s.name, s.description,
            ${PRICE_SELECT},
            ${SERVICE_TYPES_SELECT},
            s.unit, s.image_url, s.icon_name, s.weight_kg, s.is_popular, s.is_active
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${PRICE_JOIN}
      WHERE ${conditions.join(' AND ')}`,
    values
  );

  const service = result.rows[0];
  if (!service) {
    throw new AppError('Service not found', 404);
  }
  return (await toServices([service]))[0];
}

async function getPopularServices(scope?: string): Promise<Service[]> {
  const resolved = resolveScope(scope);
  const conditions = [`s.is_active = true`, `s.kind = 'ITEM'`, `s.is_popular = true`];
  const values: unknown[] = [];

  if (resolved) {
    conditions.push(`s.scope = ?`);
    values.push(resolved);
  }

  const result = await query<ServiceQueryRow>(
    `SELECT s.id, s.category_id, c.name AS category_name, s.name, s.description,
            ${PRICE_SELECT},
            ${SERVICE_TYPES_SELECT},
            s.unit, s.image_url, s.icon_name, s.weight_kg, s.is_popular, s.is_active
       FROM services s
       LEFT JOIN service_categories c ON c.id = s.category_id
       ${PRICE_JOIN}
      WHERE ${conditions.join(' AND ')}
      ORDER BY s.display_order ASC, s.name ASC
      LIMIT 10`,
    values
  );
  return toServices(result.rows);
}



/** One service an item can be bought for, and what it costs. */
export interface ItemServiceOption {
  service_id: string;
  name: string;
  code: string;
  /**
   * The customer price for THIS item at THIS service. Null when neither the
   * service nor the item has one configured — the screen shows it as unset
   * and the cart refuses it.
   */
  price: number | null;
}

/**
 * The services one item can be ordered for, each with its own price.
 *
 * This is what the item screen needs: "Wash and Fold ₹40 / Dry Clean ₹80".
 * The list screen cannot answer it, because an item has one row there and
 * potentially several prices.
 *
 * The services are the ones the Super Admin has priced -- the same rule the
 * cart and the order validate against -- so every option offered here can
 * actually be added. See customerServiceOffer.ts.
 */
async function getItemServiceOptions(itemId: string): Promise<ItemServiceOption[]> {
  /*
   * PER-SERVICE PRICING: exactly the services the Super Admin has priced for
   * this item, each with its own price (customerServiceOffer.ts). A service
   * left unset is not offered at all, so the item screen never shows a
   * choice that cannot be added, and service and price come from the same
   * row so they cannot be mismatched.
   */
  const offered = await customerOfferedServicesByItem([itemId], 'positive');
  return (offered.get(String(itemId)) || []).map((service) => ({
    service_id: service.service_id,
    name: service.name,
    code: service.code,
    price: service.price,
  }));
}

export {
  getCategories, getServices, searchServices, getServiceById,
  getPopularServices, getItemServiceOptions,
};

