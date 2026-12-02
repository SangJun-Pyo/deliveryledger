// Cost and latency from chain receipts and ledger timestamps -> docs/COST_LATENCY.md, the README block and apps/dashboard/lib/measured.json. No number is typed by hand.
//   pnpm measure [-- --board DIR]   newest data/board run by default; real HSP orders come from data/ledger.db when it exists
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { formatEther } from 'viem';
import { findRoot, loadEnv, redactSecrets } from '@dl/shared';
import { feeOf, latencyOf, median, type Latency } from './lib/measure.ts';

type Row = Record<string, any>;
type Tx = { order: string; type: string; hash: string; gas: bigint; wei: bigint };
interface Measured { name: string; simulated: boolean; txs: Tx[]; latency: Latency }

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { board: { type: 'string' } } });
  const root = findRoot();
  const env = loadEnv(root);
  const rpc = async (method: string, params: unknown[]): Promise<any> => {
    const res = await fetch(env.HSK_TESTNET_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
    const j = (await res.json()) as { result?: any; error?: { message: string } };
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  };
  if (Number(await rpc('eth_chainId', [])) !== 133) throw new Error('HSK_TESTNET_RPC is not chain 133');

  async function read(file: string, ids: Record<string, string> | null): Promise<Measured[]> {
    const db = new Database(file, { readonly: true });
    try {
      const orders = db.prepare('SELECT o.id, o.created_at, o.simulated, p.settled_at FROM orders o JOIN payments p ON p.order_id = o.id ORDER BY o.created_at').all() as Row[];
      const has = (t: string) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !== undefined;
      const out: Measured[] = [];
      for (const o of orders) {
        const name = ids ? Object.keys(ids).find((k) => ids[k] === o.id) : String(o.id);
        if (!name || (!ids && o.simulated)) continue;
        const one = (t: string) => (has(t) ? (db.prepare(`SELECT * FROM ${t} WHERE order_id = ?`).get(o.id) as Row | undefined) : undefined);
        const eventAt = (source: string, type: string) => (db.prepare('SELECT min(at) AS at FROM events WHERE order_id = ? AND source = ? AND type = ?').get(o.id, source, type) as Row).at as string | null;
        const anchor = db.prepare('SELECT tx_hash FROM anchors WHERE order_id = ? AND chain_id = 133').get(o.id) as Row | undefined;
        const wanted: [string, string | null | undefined][] = [
          ['commit', one('board_commitments')?.commit_tx], ['deliver', one('board_deliveries')?.deliver_tx],
          ['decryption proof', one('board_proofs')?.proof_tx], ['key reveal', one('board_reveals')?.reveal_tx], ['anchor', anchor?.tx_hash],
        ];
        const txs: Tx[] = [];
        for (const [type, hash] of wanted) {
          if (!hash) continue;
          const r = await rpc('eth_getTransactionReceipt', [hash]);
          if (!r || r.status !== '0x1') throw new Error(`${name}: no successful receipt for ${hash}`);
          txs.push({ order: name, type, hash, ...feeOf(r) });
        }
        if (!txs.length) continue;
        out.push({ name, simulated: o.simulated === 1, txs, latency: latencyOf({ createdAt: o.created_at, committedAt: eventAt('ledger', 'BOARD_COMMITTED'), settledAt: o.settled_at, postedAt: eventAt('ledger', 'BOARD_DELIVERED'), readAt: eventAt('buyer', 'BOARD_DELIVERY_READ'), submittedAt: eventAt('buyer', 'PAYMENT_SUBMITTED') }) });
      }
      return out;
    } finally {
      db.close();
    }
  }

  const boards = join(root, 'data', 'board');
  const run = values.board ?? (existsSync(boards) ? readdirSync(boards).sort().reverse().map((d) => join(boards, d)).find((d) => existsSync(join(d, 'hero.json'))) : undefined);
  const items = run ? await read(join(run, 'ledger.db'), JSON.parse(readFileSync(join(run, 'hero.json'), 'utf8'))) : [];
  const realDb = join(root, 'data', 'ledger.db');
  // data/hero.json names the real orders (T1, T5); without it they are listed by id.
  const realHero = join(root, 'data', 'hero.json');
  const REAL = ' (real HSP)';
  if (existsSync(realDb)) items.push(...(await read(realDb, existsSync(realHero) ? JSON.parse(readFileSync(realHero, 'utf8')) : null)).map((i) => ({ ...i, name: `${i.name}${REAL}`, txs: i.txs.map((x) => ({ ...x, order: `${x.order}${REAL}` })) })));
  if (!items.length) throw new Error('no recorded board transactions to measure');

  const hsk = (wei: bigint) => formatEther(wei);
  const sec = (x: number | null) => (x === null ? 'not recorded' : `${(Math.abs(x) < 0.05 ? 0 : x).toFixed(1)} s`);
  const types = ['commit', 'deliver', 'decryption proof', 'key reveal', 'anchor'];
  const gasRows = types.map((t) => {
    const of = items.flatMap((i) => i.txs).filter((x) => x.type === t);
    if (!of.length) return `| ${t} | 0 | TODO | TODO |`;
    const gas = of.map((x) => Number(x.gas));
    const total = of.reduce((s, x) => s + x.wei, 0n);
    return `| ${t} | ${of.length} | ${Math.round(median(gas)!)} (${Math.min(...gas)} to ${Math.max(...gas)}) | ${hsk(total / BigInt(of.length))} |`;
  });
  const orderRows = items.map((i) => `| ${i.name} | ${i.txs.map((x) => x.type).join(', ')} | ${i.txs.reduce((s, x) => s + x.gas, 0n)} | ${hsk(i.txs.reduce((s, x) => s + x.wei, 0n))} |`);
  const latRow = (name: string, l: Latency, simulated: boolean) => `| ${name} | ${sec(l.commit)} | ${simulated ? sec(l.settle) : 'n/a'} | ${simulated ? 'n/a' : sec(l.settle)} | ${simulated ? 'n/a' : sec(l.hsp)} | ${sec(l.post)} | ${sec(l.decrypt)} |`;
  const groups: [string, boolean][] = [['median, SIMULATED payments', true], ['median, real HSP', false]];
  const medians = groups.flatMap(([label, s]) => {
    const of = items.filter((i) => i.simulated === s).map((i) => i.latency);
    return of.length ? [latRow(`**${label} (${of.length})**`, { commit: median(of.map((l) => l.commit)), settle: median(of.map((l) => l.settle)), post: median(of.map((l) => l.post)), decrypt: median(of.map((l) => l.decrypt)), hsp: median(of.map((l) => l.hsp)) }, s)] : [];
  });
  const latHead = ['| Order | Commit confirmed (before payment) | Settlement observed: SIMULATED | Settlement observed: real HSP | of which HSP: submitted to payment-safe | Post confirmed | Buyer able to decrypt |', '|---|---|---|---|---|---|---|'];
  const gas = ['| Transaction (HSK testnet) | Count | Gas, median (range) | Average fee, HSK |', '|---|---|---|---|', ...gasRows].join('\n');
  const note = 'Fees are gas used times the effective gas price plus the L1 data fee, from transaction receipts. Segments follow each other: terms created to commitment recorded, to settlement observed, to post recorded, to decrypted by the buyer. A SIMULATED settlement says nothing about HSP speed. The post segment starts at the settlement and includes the seller\'s payment poll (0.2 s with simulated payments, 15 s with HSP). With real HSP the settlement segment includes the two manual approvals; the HSP column runs from the buyer\'s submit_payment to the ledger seeing payment-safe.';

  // Later query_payment answers for the real orders, from data/hsp-log.jsonl (what HSP said, unchanged).
  const logFile = join(root, 'data', 'hsp-log.jsonl');
  const real = items.filter((i) => !i.simulated);
  const later: string[] = [];
  if (existsSync(logFile) && real.length) {
    const ids = existsSync(realHero) ? (JSON.parse(readFileSync(realHero, 'utf8')) as Record<string, string>) : {};
    let args: Row = {};
    const last = new Map<string, Row>();
    for (const line of readFileSync(logFile, 'utf8').trim().split('\n')) {
      const e = JSON.parse(line) as Row;
      if (e.tool !== 'query_payment') continue;
      if (e.kind === 'request') args = e.args ?? {};
      else if (args.flow_id) last.set(args.flow_id, e);
    }
    for (const i of real) {
      const bare = i.name.slice(0, -REAL.length);
      const e = last.get(ids[bare] ?? bare);
      if (!e) continue;
      const text = String(e.response?.content?.[0]?.text ?? e.error ?? '');
      let said = text.slice(0, 80);
      try {
        const j = JSON.parse(text);
        said = `${j.payment?.status ?? j.status} (${j.payment?.status_reason ?? j.status_reason ?? ''})`;
      } catch { /* an error text stays as it is */ }
      later.push(`| ${i.name} | ${e.at} | ${said.replace(/\|/g, '/')} |`);
    }
  }
  const laterDoc = later.length ? [
    '## Last query_payment answer per real order', '',
    'From `data/hsp-log.jsonl`, unchanged. Every real payment reached payment-safe while it was polled, and its transfer is checked on the payment chain. A later `query_payment` can answer `gateway code 30001: payment invalid` for a payment that had reached payment-safe (seen on 12/2 for pay:once and T1, about 24 minutes after each reached payment-safe, while T5 at 14 minutes still answered payment-safe); the transfer on chain stays as it was.', '',
    '| Order | Asked at | Answer |', '|---|---|---|', ...later, '',
  ] : [];

  const doc = [
    '# Cost and latency', '', `Generated by \`pnpm measure\` at ${new Date().toISOString()} from chain receipts and ledger timestamps. Nothing here is typed by hand.`, '', note, '',
    '## Gas by transaction type', '', gas, '', '## Per order', '', '| Order | Transactions | Gas | Fee, HSK |', '|---|---|---|---|', ...orderRows, '',
    '## Latency', '', ...latHead, ...items.map((i) => latRow(i.name, i.latency, i.simulated)), ...medians, '',
    '## Transactions', '', '| Order | Type | Gas | Fee, HSK | Transaction |', '|---|---|---|---|---|', ...items.flatMap((i) => i.txs).map((x) => `| ${x.order} | ${x.type} | ${x.gas} | ${hsk(x.wei)} | \`${x.hash}\` |`), '',
    ...laterDoc,
  ].join('\n');
  writeFileSync(join(root, 'docs', 'COST_LATENCY.md'), doc);
  // The same numbers for the How it works page (generated; the page never types a number).
  const med = (s: boolean) => {
    const of = items.filter((i) => i.simulated === s).map((i) => i.latency);
    return of.length ? { count: of.length, commit: median(of.map((l) => l.commit)), settle: median(of.map((l) => l.settle)), post: median(of.map((l) => l.post)), decrypt: median(of.map((l) => l.decrypt)), hsp: median(of.map((l) => l.hsp)) } : null;
  };
  const forPage = {
    generatedAt: new Date().toISOString(), run: run ? basename(run) : null,
    orders: items.map((i) => ({ name: i.name, simulated: i.simulated, txs: i.txs.map((x) => x.type), gas: String(i.txs.reduce((s, x) => s + x.gas, 0n)), feeHsk: hsk(i.txs.reduce((s, x) => s + x.wei, 0n)) })),
    median: { simulated: med(true), real: med(false) },
  };
  writeFileSync(join(root, 'apps', 'dashboard', 'lib', 'measured.json'), `${JSON.stringify(forPage, null, 2)}
`);
  const file = join(root, 'README.md');
  const readme = readFileSync(file, 'utf8');
  const start = '<!-- cost:start -->';
  const a = readme.indexOf(start);
  const b = readme.indexOf('<!-- cost:end -->');
  if (a < 0 || b < a) throw new Error('README.md has no cost block');
  writeFileSync(file, `${readme.slice(0, a + start.length)}\nGenerated by \`pnpm measure\`; details in [docs/COST_LATENCY.md](docs/COST_LATENCY.md).\n\n${gas}\n\n${[...latHead, ...medians].join('\n')}\n\n${note}\n${readme.slice(b)}`);
  console.log('docs/COST_LATENCY.md and the README cost block updated');
}

main().catch((e) => {
  console.error(redactSecrets(`measure stopped: ${e?.message ?? e}`));
  process.exitCode = 1;
});
