// T1 legit resale, T2 non-delivery, T3 observation gap, and with the DeliveryBoard T4 false buyer claim, T5 garbage + buyer proof. Starts ledger + seller in-process, buys, prints what was recorded.
// A rerun with the same --run name resumes: finished orders are skipped and nothing is paid twice.
//   pnpm demo:hero [-- --run NAME]   real HSP; with HSP_MODE=mock payments are SIMULATED and board transactions are real
//   pnpm demo:hero -- --external     use running services (LEDGER_URL, SELLER_URL) instead of starting them
//   pnpm demo:hero:mock [-- --keep]  offline, SIMULATED; --keep leaves the ledger up for the dashboard,
//                                    --extra N adds N orders per seller for the Sellers page
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { redactSecrets } from '@dl/shared';
import { createBuyer, createContext, preflight, startLedger, startSeller } from './lib/services.ts';

const REQUEST = 'How much KES does the recipient get if I send 500 USD to Kenya?';
interface Hero { name: string; sellerId: string; demoFault: 'none' | 'fail' | 'garbage'; reporting: boolean; falseClaim?: boolean; reveal?: boolean; proof?: boolean }
const V1_HEROES: Hero[] = [
  { name: 'T1', sellerId: 'vendor-alpha', demoFault: 'none', reporting: true },
  { name: 'T2', sellerId: 'vendor-gamma', demoFault: 'fail', reporting: true },
  { name: 'T3', sellerId: 'vendor-beta', demoFault: 'none', reporting: false },
];
const BOARD_HEROES: Hero[] = [
  ...V1_HEROES,
  { name: 'T4', sellerId: 'vendor-alpha', demoFault: 'none', reporting: true, falseClaim: true, reveal: true },
  { name: 'T5', sellerId: 'vendor-gamma', demoFault: 'garbage', reporting: true, proof: true },
];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const EXPECTED_V1: Record<string, string> = { T1: 'COMPLETED', T2: 'NON_DELIVERY_SUSPECTED', T3: 'INSUFFICIENT_EVIDENCE' };
const EXPECTED_V3: Record<string, string> = { T1: 'COMPLETED', T2: 'NOT_POSTED_BY_DEADLINE', T3: 'POSTED_ONCHAIN', T4: 'COMMITTED_PAYLOAD_VERIFIED', T5: 'COMMITTED_PAYLOAD_MISMATCH' };
type Row = Record<string, string | number | null>;

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { mock: { type: 'boolean', default: false }, run: { type: 'string', default: 'hero' }, external: { type: 'boolean', default: false }, keep: { type: 'boolean', default: false }, extra: { type: 'string', default: '0' }, only: { type: 'string' } } });
  if (!/^[0-5]$/.test(values.extra)) throw new Error('--extra takes 0 to 5 (orders per seller)');
  if (values.extra !== '0' && !values.mock) throw new Error('--extra is for --mock; use demo:batch on real HSP');
  if (values.mock && values.external) throw new Error('--external needs real HSP');
  const c = await createContext({ mock: values.mock });
  if (c.board && c.env.RULE_VERSION === 2) throw new Error('the hero scenarios use rule version 3; version 2 is kept for comparison');
  const EXPECTED = c.board ? EXPECTED_V3 : EXPECTED_V1;
  const only = values.only?.split(',');
  const HEROES = (c.board ? BOARD_HEROES : V1_HEROES).filter((h) => !only || only.includes(h.name));
  if (!HEROES.length) throw new Error('--only names no scenario');
  const boardReal = c.board && !c.board.simulated;
  const portOf = (u: string) => Number(new URL(u).port || 80);
  let ledger: Awaited<ReturnType<typeof startLedger>> | undefined;
  let seller: Awaited<ReturnType<typeof startSeller>> | undefined;
  let buyer: ReturnType<typeof createBuyer> | undefined;
  try {
    if (!values.external) {
      ledger = await startLedger(c, { port: c.mock && !values.keep ? 0 : portOf(c.env.LEDGER_URL), pollMs: c.mock ? (boardReal ? 3000 : 200) : 15_000 });
      seller = await startSeller(c, { port: c.mock ? 0 : portOf(c.env.SELLER_URL), ledgerUrl: ledger.url });
    }
    const ledgerUrl = ledger?.url ?? c.env.LEDGER_URL;
    buyer = createBuyer(c, { sellerUrl: seller?.url ?? c.env.SELLER_URL, ledgerUrl });
    const fetchOrder = async (id: string): Promise<Record<string, unknown> | null> => {
      const res = await fetch(new URL(`/orders/${id}`, ledgerUrl));
      return res.ok ? ((await res.json()) as Record<string, unknown>) : null;
    };
    const { agent } = buyer;
    const keys = HEROES.map((h) => `${values.run}-${h.name}`);
    const todo = keys.filter((k) => !['submitting', 'submitted', 'settled', 'signed', 'done'].includes(agent.load(k)?.stage ?? '')).length;
    if (todo) await preflight(c, todo);

    const request = await buyer.parse(REQUEST);
    console.log(`Request: "${REQUEST}"\nParsed (${request.parser}): ${request.from}->${request.to} ${request.amount}`);
    const { parser: _parser, ...quote } = request;

    const extras = c.sellers.flatMap((s) => Array.from({ length: Number(values.extra) }, (_x, i) => ({ key: `extra-${s.id}-${i}`, request: quote, sellerId: s.id })));
    const extraRuns = Promise.all(extras.map((e) => agent.run(e)));
    if (!c.board) await extraRuns;

    const flows = new Map<string, string>();
    for (const [i, h] of HEROES.entries()) {
      const key = keys[i]!;
      const before = agent.load(key)?.stage;
      const r = await agent.run({ key, request: quote, sellerId: h.sellerId, demoFault: h.demoFault, reporting: h.reporting, demoFalseClaim: h.falseClaim });
      flows.set(h.name, r.flowId!);
      if (h.falseClaim) console.log(`   the buyer was told to sign NOT_DELIVERED (demo-induced)`);
      console.log(`${h.name} ${h.sellerId}: ${r.stage}, receipt ${r.receipt?.outcome ?? 'none'}${h.reporting ? '' : ' (withheld, demo-induced)'}${r.reason ? `, ${r.reason}` : ''}`);
      // Keep the observation gap open past T3's deadline, so no later heartbeat covers it.
      if (!h.reporting && r.stage === 'done' && before !== 'done') await sleep((c.env.SLA_SECONDS + c.env.GRACE_SEC) * 1000);
    }
    await extraRuns;
    await seller?.idle();
    await buyer.ledger.flush();
    for (const h of HEROES.filter((x) => x.reveal)) {
      await ledger?.tick();
      const res = await fetch(new URL(`/disputes/${encodeURIComponent(flows.get(h.name)!)}/reveal`, seller?.url ?? c.env.SELLER_URL), { method: 'POST' });
      console.log(`${h.name} seller reveal: HTTP ${res.status} ${JSON.stringify(await res.json())}`);
    }
    // Deadlines pass, the watcher waits for confirmations, then cases are frozen and anchored.
    for (const until = Date.now() + (c.mock && !boardReal ? 15_000 : c.mock ? 300_000 : 720_000); Date.now() < until; await sleep(c.mock && !boardReal ? 200 : 5000)) {
      await ledger?.tick();
      const all = await Promise.all([...flows].map(async ([name, id]) => ({ name, d: await fetchOrder(id) })));
      const info = (await (await fetch(new URL('/info', ledgerUrl))).json()) as { anchorChainId: number | null };
      const ready = all.every(({ name, d }) => d && [EXPECTED[name], 'PAYMENT_FAILED'].includes(String((d.verdict as Row | null)?.verdict)) &&
        (d.transfers as Row[]).length > 0 && (info.anchorChainId === null || (d.anchors as Row[]).length > 0));
      if (ready) break;
    }

    const tag = c.mock ? 'SIMULATED ' : '';
    console.log(`\n${tag}ledger`);
    const problems: string[] = [];
    for (const h of HEROES) {
      const d = await fetchOrder(flows.get(h.name)!);
      if (!d) { problems.push(`${h.name}: not in ledger`); continue; }
      const p = d.payment as Row;
      const t = d.transfers as Row[];
      const a = d.attempts as Row[];
      const r = d.receipt as Row | null;
      console.log(`${h.name} ${flows.get(h.name)}`);
      console.log(`   payment ${p.status ?? 'unavailable'}  tx ${p.tx_hash ?? 'unavailable'}  attribution ${p.attribution_verified ?? 'unavailable'}`);
      console.log(`   transfers ${t.map((x) => `${x.amount_raw} ${x.tx_hash ?? '(no tx, simulated)'}`).join(', ') || 'none'}`);
      console.log(`   attempts ${a.map((x) => x.http_status ?? x.error).join(', ') || 'none'}  receipt ${r ? `${r.outcome} sig ${r.sig_valid ? 'valid' : 'INVALID'}` : 'none'}`);
      const v = d.verdict as Row | null;
      const anchors = d.anchors as Row[];
      const b = d.board as { commitment: Row | null; delivery: Row | null; reveal: Row | null; proof: Row | null };
      const v1 = d.v1 as { verdict: string } | null;
      if (c.board) {
        const tag = boardReal ? 'REAL, HSK testnet' : 'SIMULATED';
        console.log(`   board (${tag}) commit ${b.commitment?.commit_tx ?? (b.commitment ? 'yes' : 'none')}  deliver ${b.delivery?.deliver_tx ?? (b.delivery ? 'yes' : 'none')}  reveal ${b.reveal?.reveal_tx ?? (b.reveal ? 'yes' : 'none')}  proof ${b.proof?.proof_tx ?? (b.proof ? 'yes' : 'none')}`);
        console.log(`   rule version 1 would say ${v1?.verdict}`);
      }
      console.log(`   verdict ${v?.verdict ?? 'none'} ${v?.flags_json ?? ''}  anchor ${anchors[0]?.tx_hash ?? (anchors.length ? 'on-chain, tx unavailable' : 'none')}`);
      const need = (ok: boolean, what: string) => { if (!ok) problems.push(`${h.name}: ${what}`); };
      need(p.status === 'payment-safe' || p.status === 'payment-finalized', 'not settled');
      need(t.length > 0, 'no outbound transfer');
      need(v?.verdict === EXPECTED[h.name], `expected ${EXPECTED[h.name]}`);
      need(String(v?.flags_json).includes('RAPID_OUTFLOW'), 'no RAPID_OUTFLOW flag');
      if (!c.mock) {
        need(!!p.tx_hash, 'no payment tx hash');
        need(p.attribution_verified === 1, 'attribution not verified');
      }
      if (c.board) {
        need(!!b.commitment, 'no commitment');
        need(!boardReal || !!b.commitment?.commit_tx, 'no commitment tx');
        need(!!b.commitment && Date.parse(String(b.commitment.committed_at)) <= Date.parse(String(p.settled_at)), 'commitment is not before the payment');
        need(h.name === 'T2' ? !b.delivery : !!b.delivery, h.name === 'T2' ? 'unexpected delivery' : 'no delivery on the board');
        if (h.name === 'T1') need(r?.outcome === 'DELIVERED' && r.sig_valid === 1, 'no valid DELIVERED receipt');
        if (h.name === 'T3') need(r === null && (d.order as Row).induced_reporting_off === 1, 'expected a demo-induced missing receipt');
        if (h.name === 'T4') need(r?.outcome === 'NOT_DELIVERED' && (d.order as Row).induced_false_claim === 1, 'expected a demo-induced false claim');
        if (h.name === 'T4') need(String(v?.flags_json).includes('BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD'), 'no claim flag');
        if (h.reveal) need(!!b.reveal, 'no reveal');
        if (h.proof) need(b.proof?.proof_valid === 1 && !b.reveal, 'no valid buyer proof, or the seller helped');
        continue;
      }
      if (h.name === 'T1') need(r?.outcome === 'DELIVERED' && r.sig_valid === 1 && r.terms_match === 1, 'no valid DELIVERED receipt');
      if (h.name === 'T2') need(r?.outcome === 'NOT_DELIVERED' && r.sig_valid === 1 && a.length === 3, 'no valid NOT_DELIVERED receipt with 3 attempts');
      if (h.name === 'T3') need(r === null && (d.order as Row).induced_reporting_off === 1, 'expected a demo-induced missing receipt');
    }
    if (buyer.ledger.pending) problems.push(`${buyer.ledger.pending} buyer records not delivered to the ledger`);
    console.log(`\nRecords: ${relative(c.root, c.dataDir)}`);
    if (boardReal) writeFileSync(join(c.dataDir, 'hero.json'), JSON.stringify(Object.fromEntries(flows), null, 2));
    console.log(problems.length ? `\nProblems:\n  ${problems.join('\n  ')}` : `\n${c.mock ? (boardReal ? 'Hero run OK: payments SIMULATED, DeliveryBoard transactions real' : 'SIMULATED run OK (does not count for acceptance)') : 'Real hero run: PASS'}`);
    if (problems.length) process.exitCode = 1;
    if (values.keep) {
      console.log(`\nLedger stays up at ${ledgerUrl} (Ctrl+C to stop)`);
      await new Promise((r) => process.once('SIGINT', r));
    }
  } finally {
    buyer?.agent.heartbeat.stop();
    await seller?.app.close();
    await ledger?.close();
    await c.client.close();
  }
}

main().catch((e) => {
  console.error(redactSecrets(`demo:hero stopped: ${e?.message ?? e}`));
  process.exitCode = 1;
});
