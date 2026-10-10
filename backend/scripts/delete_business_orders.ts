/**
 * DELETE ONE HOTEL'S ORDERS AND BILLING — so the hotel itself can be deleted.
 *
 *   Preview (changes nothing):
 *     npx ts-node --transpile-only scripts/delete_business_orders.ts --name "acceptance test"
 *
 *   Delete, after checking the preview:
 *     npx ts-node --transpile-only scripts/delete_business_orders.ts --name "acceptance test" --confirm
 *
 *   If more than one hotel matches the name, add --id <business id> (the
 *   preview lists them).
 *
 * WHAT GOES. Every order placed by that hotel, and everything that belongs to
 * those orders — items, status history, pickups, deliveries, rider jobs and
 * offers, garment scans, defects, pending-item counts, batches, notifications,
 * door tickets — plus the hotel's invoices, receipts and payments, and any
 * other record that would stop the hotel from being deleted. The order and
 * invoice PDFs are produced from these rows when opened (none are stored as
 * files), so they go with them.
 *
 * WHAT STAYS. The hotel itself and its logins/contacts: delete the hotel from
 * the app afterwards (Super Admin → Manage businesses). Nothing belonging to
 * any other hotel or customer is touched.
 *
 * HOW. The related records are found from the database's own foreign keys
 * (information_schema), so nothing has to be listed by hand. A reference that
 * is ON DELETE SET NULL elsewhere is set to NULL rather than deleting that
 * other row. Everything runs in ONE transaction: it all happens, or nothing
 * does.
 *
 * THIS CANNOT BE UNDONE. Run the preview first and read it.
 */

import { getClient, pool, query } from '../src/config/database';

type Fk = {
  table: string;
  column: string;
  refTable: string;
  refColumn: string;
  rule: string;
};

const args = process.argv.slice(2);
const argValue = (flag: string): string | undefined => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const NAME = (argValue('--name') || '').trim().toLowerCase();
const BUSINESS_ID = argValue('--id');
const CONFIRM = args.includes('--confirm');

const CHUNK = 500;
const chunks = <T,>(list: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += CHUNK) out.push(list.slice(i, i + CHUNK));
  return out;
};
const marks = (n: number) => Array(n).fill('?').join(',');

async function main() {
  if (!NAME && !BUSINESS_ID) {
    console.log('Give the hotel: --name "acceptance test"  (or --id <business id>)');
    return;
  }

  /* ---- 1. The hotel ---- */
  const candidates = await query<any>(
    `SELECT b.id, COALESCE(NULLIF(TRIM(b.establishment_name), ''), b.name) AS name, b.name AS legal
       FROM businesses b
      WHERE ${BUSINESS_ID ? 'b.id = ?' : `(LOWER(COALESCE(b.establishment_name, '')) LIKE ? OR LOWER(COALESCE(b.name, '')) LIKE ?)`}`,
    BUSINESS_ID ? [BUSINESS_ID] : [`%${NAME}%`, `%${NAME}%`]
  );
  if (candidates.rows.length === 0) {
    console.log('No hotel matches that. Nothing to do.');
    return;
  }
  if (candidates.rows.length > 1) {
    console.log('More than one hotel matches. Run again with --id <id> for the right one:');
    for (const b of candidates.rows) console.log(`  --id ${b.id}   ${b.name}  (${b.legal})`);
    return;
  }
  const business = candidates.rows[0];
  const businessId = String(business.id);
  console.log(`\nHotel: ${business.name}  (business id ${businessId}, legal name "${business.legal}")\n`);

  /* ---- 2. The schema: foreign keys, primary keys, order_id columns ---- */
  const fkRows = await query<any>(
    `SELECT kcu.TABLE_NAME AS t, kcu.COLUMN_NAME AS c,
            kcu.REFERENCED_TABLE_NAME AS rt, kcu.REFERENCED_COLUMN_NAME AS rc,
            rc.DELETE_RULE AS rule, kcu.CONSTRAINT_NAME AS name,
            (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE k2
              WHERE k2.TABLE_SCHEMA = kcu.TABLE_SCHEMA AND k2.TABLE_NAME = kcu.TABLE_NAME
                AND k2.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME) AS cols
       FROM information_schema.KEY_COLUMN_USAGE kcu
       JOIN information_schema.REFERENTIAL_CONSTRAINTS rc
         ON rc.CONSTRAINT_SCHEMA = kcu.TABLE_SCHEMA
        AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
        AND rc.TABLE_NAME = kcu.TABLE_NAME
      WHERE kcu.TABLE_SCHEMA = DATABASE() AND kcu.REFERENCED_TABLE_NAME IS NOT NULL`
  );
  const fks: Fk[] = [];
  for (const r of fkRows.rows) {
    if (Number(r.cols) !== 1) {
      console.log(`  (skipping multi-column key ${r.name} on ${r.t}; not expected here)`);
      continue;
    }
    fks.push({ table: r.t, column: r.c, refTable: r.rt, refColumn: r.rc, rule: String(r.rule).toUpperCase() });
  }

  const pkRows = await query<any>(
    `SELECT TABLE_NAME AS t, GROUP_CONCAT(COLUMN_NAME) AS cols, COUNT(*) AS n
       FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'PRIMARY'
      GROUP BY TABLE_NAME`
  );
  const pkOf = new Map<string, string>();
  for (const r of pkRows.rows) if (Number(r.n) === 1) pkOf.set(r.t, r.cols);

  // Tables with an `order_id` column but no foreign key on it (e.g. dispatch
  // batches): treated as belonging to the order all the same.
  const orderIdCols = await query<any>(
    `SELECT TABLE_NAME AS t FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'order_id'
        AND TABLE_NAME <> 'orders'`
  );
  for (const r of orderIdCols.rows) {
    const covered = fks.some((f) => f.table === r.t && f.column === 'order_id');
    if (!covered) fks.push({ table: r.t, column: 'order_id', refTable: 'orders', refColumn: 'id', rule: 'CASCADE' });
  }

  /* ---- 3. What to delete: the orders, the hotel's billing, and their dependants ---- */
  const toDelete = new Map<string, Set<string>>(); // table -> primary key values
  const leafDeletes: Array<{ table: string; column: string; values: string[] }> = [];
  const nullify: Array<{ table: string; column: string; values: string[] }> = [];
  const queue: Array<{ table: string; ids: string[] }> = [];

  const add = (table: string, ids: string[]) => {
    const set = toDelete.get(table) || new Set<string>();
    const fresh = ids.filter((id) => !set.has(id));
    fresh.forEach((id) => set.add(id));
    toDelete.set(table, set);
    if (fresh.length) queue.push({ table, ids: fresh });
  };

  const valuesOf = async (table: string, column: string, ids: string[]): Promise<string[]> => {
    const pk = pkOf.get(table)!;
    if (column === pk) return ids;
    const out: string[] = [];
    for (const part of chunks(ids)) {
      const r = await query<any>(
        `SELECT DISTINCT \`${column}\` AS v FROM \`${table}\` WHERE \`${pk}\` IN (${marks(part.length)}) AND \`${column}\` IS NOT NULL`,
        part
      );
      r.rows.forEach((row) => out.push(String(row.v)));
    }
    return out;
  };

  const childrenOf = async (fk: Fk, parentValues: string[]) => {
    if (parentValues.length === 0) return;
    const childPk = pkOf.get(fk.table);
    if (fk.rule === 'SET NULL') {
      nullify.push({ table: fk.table, column: fk.column, values: parentValues });
      return;
    }
    if (!childPk) {
      leafDeletes.push({ table: fk.table, column: fk.column, values: parentValues });
      return;
    }
    const ids: string[] = [];
    for (const part of chunks(parentValues)) {
      const r = await query<any>(
        `SELECT \`${childPk}\` AS id FROM \`${fk.table}\` WHERE \`${fk.column}\` IN (${marks(part.length)})`,
        part
      );
      r.rows.forEach((row) => ids.push(String(row.id)));
    }
    if (ids.length) add(fk.table, ids);
  };

  // Seed 1: the hotel's orders.
  const orders = await query<any>(
    `SELECT o.id, o.order_number, o.status FROM orders o
       JOIN business_users bu ON bu.id = o.business_user_id
      WHERE bu.business_id = ?
      ORDER BY o.id`,
    [businessId]
  );
  add('orders', orders.rows.map((o) => String(o.id)));

  // Seed 2: the hotel's own billing and anything that would block deleting
  // it — records pointing at the hotel or its logins with ON DELETE
  // RESTRICT / NO ACTION, plus invoice / payment / receipt records however
  // they are linked. (Records that already cascade with the hotel, such as
  // its logins and price list, are left for the hotel's own delete.)
  const businessUsers = await query<any>(`SELECT id FROM business_users WHERE business_id = ?`, [businessId]);
  const parentValues: Record<string, string[]> = {
    businesses: [businessId],
    business_users: businessUsers.rows.map((r) => String(r.id)),
  };
  for (const fk of fks) {
    if (!(fk.refTable in parentValues) || fk.table === 'orders') continue;
    if (fk.refTable === 'businesses' && fk.table === 'business_users') continue;
    const billing = /invoice|payment|receipt/i.test(fk.table);
    const blocking = fk.rule === 'RESTRICT' || fk.rule === 'NO ACTION';
    if (!billing && !blocking) continue;
    await childrenOf({ ...fk, rule: fk.rule === 'SET NULL' ? 'SET NULL' : 'CASCADE' }, parentValues[fk.refTable]);
  }

  // Walk down from everything found so far.
  while (queue.length) {
    const { table, ids } = queue.shift()!;
    if (!pkOf.has(table)) continue;
    for (const fk of fks.filter((f) => f.refTable === table)) {
      await childrenOf(fk, await valuesOf(table, fk.refColumn, ids));
    }
  }

  /* ---- 4. The preview ---- */
  console.log(`Orders of this hotel: ${orders.rows.length}`);
  orders.rows.slice(0, 30).forEach((o) => console.log(`  ${o.order_number}  ${o.status}`));
  if (orders.rows.length > 30) console.log(`  … and ${orders.rows.length - 30} more`);

  console.log('\nRows that will be DELETED:');
  const plan: Array<[string, number]> = [];
  for (const [table, set] of toDelete) if (set.size) plan.push([table, set.size]);
  const leafCounts = new Map<string, number>();
  for (const leaf of leafDeletes) {
    let n = 0;
    for (const part of chunks(leaf.values)) {
      const r = await query<any>(
        `SELECT COUNT(*) AS n FROM \`${leaf.table}\` WHERE \`${leaf.column}\` IN (${marks(part.length)})`,
        part
      );
      n += Number(r.rows[0]?.n || 0);
    }
    if (n) leafCounts.set(leaf.table, (leafCounts.get(leaf.table) || 0) + n);
  }
  for (const [t, n] of leafCounts) plan.push([t, n]);
  plan.sort((a, b) => a[0].localeCompare(b[0]));
  if (plan.length === 0) console.log('  (nothing)');
  plan.forEach(([t, n]) => console.log(`  ${t.padEnd(36)} ${n}`));

  const nullSummary = new Map<string, number>();
  for (const nu of nullify) {
    const own = toDelete.get(nu.table);
    let n = 0;
    for (const part of chunks(nu.values)) {
      const r = await query<any>(
        `SELECT ${pkOf.get(nu.table) ? `\`${pkOf.get(nu.table)}\`` : '1'} AS id FROM \`${nu.table}\` WHERE \`${nu.column}\` IN (${marks(part.length)})`,
        part
      );
      n += r.rows.filter((row) => !own || !own.has(String(row.id))).length;
    }
    if (n) nullSummary.set(`${nu.table}.${nu.column}`, (nullSummary.get(`${nu.table}.${nu.column}`) || 0) + n);
  }
  if (nullSummary.size) {
    console.log('\nLinks on OTHER records that will be cleared (set to empty), not deleted:');
    for (const [k, n] of nullSummary) console.log(`  ${k.padEnd(36)} ${n}`);
  }

  if (!CONFIRM) {
    console.log('\nPREVIEW ONLY — nothing was changed.');
    console.log('If this is right, run the same command again with --confirm at the end.\n');
    return;
  }

  /* ---- 5. Delete, all in one transaction ---- */
  const conn = await getClient();
  try {
    await conn.beginTransaction();
    // Every dependant was found above, so the deletes can run in any order.
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const nu of nullify) {
      for (const part of chunks(nu.values)) {
        await conn.execute(
          `UPDATE \`${nu.table}\` SET \`${nu.column}\` = NULL WHERE \`${nu.column}\` IN (${marks(part.length)})`,
          part
        );
      }
    }
    for (const leaf of leafDeletes) {
      for (const part of chunks(leaf.values)) {
        await conn.execute(
          `DELETE FROM \`${leaf.table}\` WHERE \`${leaf.column}\` IN (${marks(part.length)})`,
          part
        );
      }
    }
    for (const [table, set] of toDelete) {
      const pk = pkOf.get(table)!;
      for (const part of chunks([...set])) {
        await conn.execute(`DELETE FROM \`${table}\` WHERE \`${pk}\` IN (${marks(part.length)})`, part);
      }
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    await conn.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => undefined);
    console.error('\nFAILED — nothing was deleted (rolled back):', error instanceof Error ? error.message : error);
    process.exitCode = 1;
    return;
  } finally {
    conn.release();
  }

  const left = await query<any>(
    `SELECT COUNT(*) AS n FROM orders o JOIN business_users bu ON bu.id = o.business_user_id WHERE bu.business_id = ?`,
    [businessId]
  );
  console.log(`\nDONE. Orders left for ${business.name}: ${Number(left.rows[0]?.n || 0)}.`);
  console.log('You can now delete the hotel from the app (Super Admin → Manage businesses → Delete).\n');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
