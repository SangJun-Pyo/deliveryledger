// One purchase from a natural-language request, against running services (pnpm serve):
//   pnpm buy -- --key my-order --seller vendor-alpha "How much KES if I send 500 USD to Kenya?"
import { parseArgs } from 'node:util';
import { redactSecrets } from '@dl/shared';
import { createBuyer, createContext, preflight } from './lib/services.ts';

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'), allowPositionals: true,
    options: { key: { type: 'string' }, seller: { type: 'string', default: 'vendor-alpha' } },
  });
  if (!values.key || positionals.length !== 1) throw new Error('usage: buy --key NAME [--seller ID] "request"');
  const c = await createContext({ mock: false });
  if (c.mock) throw new Error('buy needs real HSP; use demo:hero:mock offline');
  const buyer = createBuyer(c, { sellerUrl: c.env.SELLER_URL, ledgerUrl: c.env.LEDGER_URL });
  try {
    if (!buyer.agent.load(values.key)) await preflight(c, 1);
    const { parser, ...request } = await buyer.parse(positionals[0]!);
    console.log(`Parsed (${parser}): ${request.from}->${request.to} ${request.amount}`);
    const r = await buyer.agent.run({ key: values.key, request, sellerId: values.seller });
    console.log(`${r.stage}; flow ${r.flowId}; receipt ${r.receipt?.outcome ?? 'none'}${r.reason ? `; ${r.reason}` : ''}`);
    if (buyer.ledger.pending) throw new Error('Receipt was signed but the ledger is unreachable; it is saved in data/buyer-orders');
  } finally {
    buyer.agent.heartbeat.stop();
    await c.client.close();
  }
}

main().catch((e) => {
  console.error(redactSecrets(`buy stopped: ${e?.message ?? e}`));
  process.exitCode = 1;
});
