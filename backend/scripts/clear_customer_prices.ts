/**
 * SET EVERY REGULAR-CUSTOMER PRICE TO NULL ("Price not set").
 *
 *   Preview (changes nothing):
 *     npx ts-node --transpile-only scripts/clear_customer_prices.ts
 *
 *   Apply, after checking the preview:
 *     npx ts-node --transpile-only scripts/clear_customer_prices.ts --confirm
 *
 *   Put the saved prices back (undo), from the backup file it writes:
 *     npx ts-node --transpile-only scripts/clear_customer_prices.ts --restore <backup-file.json>
 *
 * WHAT CHANGES. Only `customer_price_list.customer_price` — the regular
 * customers' price list — is set to NULL on every row. The column is made
 * nullable first if it is not already (it was created NOT NULL).
 *
 * WHAT DOES NOT. `business_price_list` (every business user's prices),
 * orders, order items, carts' recorded prices, invoices and receipts are not
 * touched. An item's original/strike-through price and active flag are kept.
 *
 * A BACKUP IS WRITTEN FIRST: every row's current price, to
 * `customer_prices_backup_<timestamp>.json` in this folder, so the prices can
 * be restored with --restore.
 */

import * as fs from 'fs';
import * as path from 'path';
import { pool, query } from '../src/config/database';

const args = process.argv.slice(2);
const CONFIRM = args.includes('--confirm');
const restoreAt = args.indexOf('--restore');
const RESTORE_FILE = restoreAt >= 0 ? args[restoreAt + 1] : undefined;

async function columnIsNullable(): Promise<boolean> {
  const r = await query<any>(
    `SELECT IS_NULLABLE AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'customer_price_list'
        AND COLUMN_NAME = 'customer_price'`
  );
  return String(r.rows[0]?.n || '').toUpperCase() === 'YES';
}

async function restore(file: string) {
  const full = path.resolve(file);
  const saved: Array<{ id: string; customer_price: string | null }> =
    JSON.parse(fs.readFileSync(full, 'utf8')).rows;
  console.log(`Restoring ${saved.length} customer price(s) from ${full} ...`);
  let n = 0;
  for (const row of saved) {
    if (row.customer_price === null) continue;
    await query(`UPDATE customer_price_list SET customer_price = ? WHERE id = ?`, [row.customer_price, row.id]);
    n += 1;
  }
  console.log(`DONE. ${n} price(s) restored.`);
}

async function main() {
  if (RESTORE_FILE) return restore(RESTORE_FILE);

  const rows = await query<any>(
    `SELECT cp.id, cp.item_id, cp.service_id, cp.customer_price, s.name AS item_name
       FROM customer_price_list cp
       LEFT JOIN services s ON s.id = cp.item_id
      ORDER BY s.name, cp.id`
  );
  const priced = rows.rows.filter((r: any) => r.customer_price !== null);
  const nullable = await columnIsNullable();

  console.log(`\nRegular-customer price list: ${rows.rows.length} row(s), ${priced.length} with a price set.`);
  console.log(`customer_price column nullable: ${nullable ? 'yes' : 'no (will be made nullable)'}`);
  for (const r of priced.slice(0, 30)) {
    console.log(`  ${r.item_name ?? `item ${r.item_id}`}${r.service_id ? ` (service ${r.service_id})` : ''}: ₹${r.customer_price} -> NULL`);
  }
  if (priced.length > 30) console.log(`  ... and ${priced.length - 30} more`);
  console.log('Business price lists, orders and invoices are NOT touched.');

  if (!CONFIRM) {
    console.log('\nPREVIEW ONLY — nothing changed. Run again with --confirm to apply.\n');
    return;
  }

  // Backup first, so the prices can be put back.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.resolve(__dirname, `customer_prices_backup_${stamp}.json`);
  fs.writeFileSync(
    backup,
    JSON.stringify({
      taken_at: new Date().toISOString(),
      rows: rows.rows.map((r: any) => ({
        id: String(r.id), item_id: String(r.item_id),
        service_id: r.service_id === null ? null : String(r.service_id),
        item_name: r.item_name, customer_price: r.customer_price === null ? null : String(r.customer_price),
      })),
    }, null, 2)
  );
  console.log(`\nBackup written: ${backup}`);

  if (!nullable) {
    await query(`ALTER TABLE customer_price_list MODIFY customer_price DECIMAL(10,2) NULL`);
    console.log('customer_price column is now nullable.');
  }
  const result: any = await query(`UPDATE customer_price_list SET customer_price = NULL, updated_at = NOW()`);
  console.log(`DONE. ${result.rowCount} regular-customer price(s) set to NULL.`);
  console.log(`To undo: npx ts-node --transpile-only scripts/clear_customer_prices.ts --restore "${backup}"\n`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
