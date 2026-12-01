// Extra orders per seller, so the Sellers page has rates. Faults follow each seller's FAULT_RATE.
//   pnpm demo:batch -- --real 1 --sim 8     per seller; simulated rows are labeled SIMULATED everywhere
//   pnpm demo:batch -- --mock --sim 8       offline; every row SIMULATED
// Starts ledger + seller itself: stop `pnpm serve` first.
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { redactSecrets } from '@dl/shared';
import { createBuyer, createContext, preflight, simulatedContext, startLedger, startSeller } from './lib/services.ts';

const REQUEST = { from: 'USD', to: 'KES', amount: 500 };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: { real: { type: 'string', default: '0' }, sim: { type: 'string', default: '0' }, run: { type: 'string', default: 'batch' }, mock: { type: 'boolean', default: false }, keep: { type: 'boolean', default: false } },
  });
  const count = (v: string) => { if (!/^\d{1,2}$/.test(v)) throw new Error('--real and --sim take a number from 0 to 99'); return Number(v); };
  const real = count(values.real);
  const sim = count(values.sim);
  if (real + sim === 0) throw new Error('nothing to do: pass --real N and/or --sim N (orders per seller)');
  if (values.mock && real) throw new Error('--real cannot be combined with --mock');

  const c = await createContext({ mock: values.mock });
  if (c.mock && real) throw new Error('--real needs HSP_MODE=mcp');
  if (c.mock && !values.mock) throw new Error('HSP_MODE=mock: use --mock (offline), so that no real DeliveryBoard transactions are sent for a batch');
  const simC = c.mock ? c : simulatedContext(c);
  const port = (u: string) => Number(new URL(u).port || 80);
  const open: (() => unknown)[] = [];
  try {
    if (real) await preflight(c, real * c.sellers.length);
    const ledger = await startLedger(c, { port: port(c.env.LEDGER_URL), simClient: simC.client, simBoard: c.mock ? null : simC.board, pollMs: c.mock ? 500 : 15_000 });
    open.push(() => ledger.close());
    const results: Record<string, number> = {};
    const tally = (key: string) => { results[key] = (results[key] ?? 0) + 1; };

    if (real) {
      const seller = await startSeller(c, { port: port(c.env.SELLER_URL), ledgerUrl: ledger.url });
      open.push(() => seller.app.close());
      const b = createBuyer(c, { sellerUrl: seller.url, ledgerUrl: ledger.url });
      open.push(() => b.agent.heartbeat.stop());
      for (const s of c.sellers) for (let i = 1; i <= real; i++) { // one at a time: approvals and wallet nonces
        const r = await b.agent.run({ key: `${values.run}-${s.id}-${i}`, request: REQUEST, sellerId: s.id });
        console.log(`real ${s.id} #${i}: ${r.stage}, ${r.receipt?.outcome ?? 'no receipt'}${r.reason ? `, ${r.reason}` : ''}`);
        tally(`real ${s.id} ${r.receipt?.outcome ?? r.stage}`);
      }
      await seller.idle();
      await b.ledger.flush();
    }
    if (sim) {
      const seller = await startSeller(simC, { port: 0, ledgerUrl: ledger.url });
      open.push(() => seller.app.close());
      const b = createBuyer(simC, { sellerUrl: seller.url, ledgerUrl: ledger.url, maxDailyUsd: 1_000_000 });
      open.push(() => b.agent.heartbeat.stop());
      const id = randomUUID().slice(0, 8);
      await Promise.all(simC.sellers.flatMap((s) => Array.from({ length: sim }, async (_x, i) => {
        const r = await b.agent.run({ key: `sim-${id}-${s.id}-${i}`, request: REQUEST, sellerId: s.id });
        tally(`SIMULATED ${s.id} ${r.receipt?.outcome ?? r.stage}`);
      })));
      await seller.idle();
      await b.ledger.flush();
    }
    console.table(results);
    console.log('Waiting for deadlines...');
    for (const until = Date.now() + 180_000; Date.now() < until; await sleep(1000)) {
      await ledger.tick();
      if (ledger.ledger.verdictRows().every((r) => r.verdict !== 'AWAITING_DELIVERY')) break;
    }
    console.table(ledger.ledger.sellers().map(({ address: _a, ...s }) => s));
    if (values.keep) {
      console.log(`Ledger stays up at ${ledger.url} (Ctrl+C to stop)`);
      await new Promise((r) => process.once('SIGINT', r));
    }
  } finally {
    for (const close of open.reverse()) await close();
    await c.client.close();
  }
}

main().catch((e) => {
  console.error(redactSecrets(`demo:batch stopped: ${e?.message ?? e}`));
  process.exitCode = 1;
});
