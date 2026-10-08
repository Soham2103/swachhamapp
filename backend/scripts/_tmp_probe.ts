import { query } from '../src/config/database';
async function main() {
  const t = await query<any>("SHOW TABLES");
  const names = t.rows.map((r: any) => Object.values(r)[0] as string);
  console.log('>> settings-ish tables:', names.filter((n) => /setting|config|option|pref/i.test(n)).join(', ') || '(none)');
  console.log('>> total tables:', names.length);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
