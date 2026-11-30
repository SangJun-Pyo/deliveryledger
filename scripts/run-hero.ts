// T1 legit resale, T2 non-delivery, T3 observation gap. Starts ledger + seller in-process, buys, prints what was recorded.
// A rerun with the same --run name resumes: finished orders are skipped and nothing is paid twice.
//   pnpm demo:hero [-- --run NAME]   real HSP
//   pnpm demo:hero:mock              offline, SIMULATED
import { parseArgs } from 'node:util';
import { redactSecrets } from '@dl/shared';
import { createBuyer, createContext, preflight, startLedger, startSeller } from './lib/services.ts';

const REQUEST = 'How much KES does the recipient get if I send 500 USD to Kenya?';
const HEROES = [
  { name: 'T1', sellerId: 'vendor-alpha', demoFault: 'none' as const, reporting: true },
  { name: 'T2', sellerId: 'vendor-gamma', demoFault: 'fail' as const, reporting: true },
  { name: 'T3', sellerId: 'vendor-beta', demoFault: 'none' as const, reporting: false },
];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Row = Record<string, string | number | null>;

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { mock: { type: 'boolean', default: false }, run: { type: 'string', default: 'hero' } } });
  const c = await createContext({ mock: values.mock });
  const portOf = (u: string) => Number(new URL(u).port || 80);
  let ledger: Awaited<ReturnType<typeof startLedger>> | undefined;
  let seller: Awaited<ReturnType<typeof startSeller>> | undefined;
  let buyer: ReturnType<typeof createBuyer> | undefined;
  try {
    ledger = await startLedger(c, { port: c.mock ? 0 : portOf(c.env.LEDGER_URL), pollMs: c.mock ? 200 : 15_000 });
    seller = await startSeller(c, { port: c.mock ? 0 : portOf(c.env.SELLER_URL), ledgerUrl: ledger.url });
    buyer = createBuyer(c, { sellerUrl: seller.url, ledgerUrl: ledger.url });
    const { agent } = buyer;
    const keys = HEROES.map((h) => `${values.run}-${h.name}`);
    const todo = keys.filter((k) => !['submitting', 'submitted', 'settled', 'signed', 'done'].includes(agent.load(k)?.stage ?? '')).length;
    if (todo) await preflight(c, todo);

    const request = await buyer.parse(REQUEST);
    console.log(`Request: "${REQUEST}"\nParsed (${request.parser}): ${request.from}->${request.to} ${request.amount}`);
    const { parser: _parser, ...quote } = request;

    const flows = new Map<string, string>();
    for (const [i, h] of HEROES.entries()) {
      const key = keys[i]!;
      const before = agent.load(key)?.stage;
      const r = await agent.run({ key, request: quote, sellerId: h.sellerId, demoFault: h.demoFault, reporting: h.reporting });
      flows.set(h.name, r.flowId!);
      console.log(`${h.name} ${h.sellerId}: ${r.stage}, receipt ${r.receipt?.outcome ?? 'none'}${h.reporting ? '' : ' (withheld, demo-induced)'}${r.reason ? `, ${r.reason}` : ''}`);
      // Keep the observation gap open past T3's deadline, so no later heartbeat covers it.
      if (!h.reporting && r.stage === 'done' && before !== 'done') await sleep((c.env.SLA_SECONDS + c.env.GRACE_SEC) * 1000);
    }
    await seller.idle();
    await buyer.ledger.flush();
    for (let i = 0; i < (c.mock ? 1 : 8); i++) {
      await ledger.tick();
      const missing = [...flows.values()].filter((f) => (ledger!.ledger.getOrder(f)?.transfers as unknown[] | undefined)?.length === 0);
      if (!missing.length || c.mock) break;
      await sleep(10_000); // the watcher waits for confirmations
    }

    const tag = c.mock ? 'SIMULATED ' : '';
    console.log(`\n${tag}ledger`);
    const problems: string[] = [];
    for (const h of HEROES) {
      const d = ledger.ledger.getOrder(flows.get(h.name)!);
      if (!d) { problems.push(`${h.name}: not in ledger`); continue; }
      const p = d.payment as Row;
      const t = d.transfers as Row[];
      const a = d.attempts as Row[];
      const r = d.receipt as Row | null;
      console.log(`${h.name} ${flows.get(h.name)}`);
      console.log(`   payment ${p.status ?? 'unavailable'}  tx ${p.tx_hash ?? 'unavailable'}  attribution ${p.attribution_verified ?? 'unavailable'}`);
      console.log(`   transfers ${t.map((x) => `${x.amount_raw} ${x.tx_hash ?? '(no tx, simulated)'}`).join(', ') || 'none'}`);
      console.log(`   attempts ${a.map((x) => x.http_status ?? x.error).join(', ') || 'none'}  receipt ${r ? `${r.outcome} sig ${r.sig_valid ? 'valid' : 'INVALID'}` : 'none'}`);
      const need = (ok: boolean, what: string) => { if (!ok) problems.push(`${h.name}: ${what}`); };
      need(p.status === 'payment-safe' || p.status === 'payment-finalized', 'not settled');
      need(t.length > 0, 'no outbound transfer');
      if (!c.mock) {
        need(!!p.tx_hash, 'no payment tx hash');
        need(p.attribution_verified === 1, 'attribution not verified');
      }
      if (h.name === 'T1') need(r?.outcome === 'DELIVERED' && r.sig_valid === 1 && r.terms_match === 1, 'no valid DELIVERED receipt');
      if (h.name === 'T2') need(r?.outcome === 'NOT_DELIVERED' && r.sig_valid === 1 && a.length === 3, 'no valid NOT_DELIVERED receipt with 3 attempts');
      if (h.name === 'T3') need(r === null && (d.order as Row).induced_reporting_off === 1, 'expected a demo-induced missing receipt');
    }
    if (buyer.ledger.pending) problems.push(`${buyer.ledger.pending} buyer records not delivered to the ledger`);
    console.log(problems.length ? `\nProblems:\n  ${problems.join('\n  ')}` : `\n${c.mock ? 'SIMULATED run OK (does not count for M1 acceptance)' : 'M1 acceptance: PASS'}`);
    if (problems.length) process.exitCode = 1;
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
