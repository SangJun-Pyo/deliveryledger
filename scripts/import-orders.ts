// Copies the recorded rows of some orders from one ledger database into another, unchanged, so the public order pages
// (which read the lab's ledger) can show a run that was recorded elsewhere, e.g. the real HSP run on the server.
//   pnpm import:orders -- --from data/ledger.db --to data/lab/ledger.db --hero data/hero.json [--go]
// Without --go it only lists what would be copied. Refuses ids that already exist in the target and tables whose columns differ.
// Stop the service that writes the target first. Evidence bundles are files: copy evidence/<caseId>.json separately.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';

type Row = Record<string, unknown>;

function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: { from: { type: 'string' }, to: { type: 'string' }, hero: { type: 'string' }, go: { type: 'boolean', default: false } },
  });
  if (!values.from || !values.to || !values.hero) throw new Error('--from, --to and --hero are required');
  const ids = Object.values(JSON.parse(readFileSync(values.hero, 'utf8')) as Record<string, string>);
  if (!ids.length) throw new Error('hero file names no order');
  const src = new Database(values.from, { readonly: true, fileMustExist: true });
  const dst = new Database(values.to, { fileMustExist: true });
  const tables = (db: Database.Database) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
  const cols = (db: Database.Database, t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; type: string; pk: number }[]);

  const plan: { table: string; rows: Row[]; insert: string }[] = [];
  for (const t of tables(src)) {
    if (t === 'meta' || t.startsWith('sqlite_')) continue;
    const s = cols(src, t);
    const d = cols(dst, t);
    if (s.map((c) => `${c.name}:${c.type}`).join() !== d.map((c) => `${c.name}:${c.type}`).join()) throw new Error(`table ${t} differs between the two databases`);
    // An INTEGER primary key is a local row number: let the target assign it.
    const keep = s.filter((c) => !(c.pk === 1 && c.type.toUpperCase() === 'INTEGER')).map((c) => c.name);
    const key = t === 'orders' ? 'id' : keep.includes('order_id') ? 'order_id' : null;
    let rows: Row[];
    if (key) {
      rows = src.prepare(`SELECT ${keep.join(', ')} FROM ${t} WHERE ${key} IN (${ids.map(() => '?').join(', ')})`).all(...ids) as Row[];
    } else if (t === 'heartbeats') {
      // Heartbeats carry no order id: the ones with the same label in the window of these orders.
      const span = src.prepare(`SELECT min(created_at) AS a FROM orders WHERE id IN (${ids.map(() => '?').join(', ')})`).get(...ids) as { a: string };
      rows = src.prepare(`SELECT ${keep.join(', ')} FROM heartbeats WHERE simulated = 0 AND ts >= ?`).all(span.a) as Row[];
    } else {
      throw new Error(`table ${t} has no order_id; not copied blindly`);
    }
    const verb = t === 'heartbeats' ? 'INSERT OR IGNORE' : 'INSERT';
    plan.push({ table: t, rows, insert: `${verb} INTO ${t} (${keep.join(', ')}) VALUES (${keep.map((c) => `@${c}`).join(', ')})` });
  }
  const orders = plan.find((p) => p.table === 'orders')!.rows;
  if (orders.length !== ids.length) throw new Error(`source has ${orders.length} of ${ids.length} orders`);
  const taken = ids.filter((id) => dst.prepare('SELECT 1 FROM orders WHERE id = ?').get(id));
  if (taken.length) throw new Error(`target already has ${taken.join(', ')}`);

  for (const p of plan) console.log(`${p.table.padEnd(18)} ${p.rows.length}`);
  console.log(`orders: ${orders.map((o) => `${o.id} (simulated ${o.simulated})`).join(', ')}`);
  if (!values.go) return console.log('\nNothing written. Add --go to copy.');
  dst.transaction(() => { for (const p of plan) { const st = dst.prepare(p.insert); for (const r of p.rows) st.run(r); } })();
  console.log(`\nCopied into ${values.to}.`);
  src.close();
  dst.close();
}

try {
  main();
} catch (e) {
  console.error(`import:orders stopped: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
}
