// Long-running services on real HSP: pnpm serve [ledger|seller]   (default: both)
import { redactSecrets } from '@dl/shared';
import { createContext, startLedger, startSeller } from './lib/services.ts';

async function main() {
  const which = process.argv.slice(2).find((a) => a !== '--') ?? 'both';
  if (!['ledger', 'seller', 'both'].includes(which)) throw new Error('usage: serve [ledger|seller]');
  const c = await createContext({ mock: false });
  const host = process.env.BIND_HOST || '127.0.0.1';
  const port = (u: string) => Number(new URL(u).port || 80);
  const ledger = which !== 'seller' ? await startLedger(c, { port: port(c.env.LEDGER_URL), host }) : null;
  if (ledger) console.log(`ledger ${ledger.url}`);
  const seller = which !== 'ledger' ? await startSeller(c, { port: port(c.env.SELLER_URL), host, ledgerUrl: c.env.LEDGER_URL }) : null;
  if (seller) console.log(`seller ${seller.url}`);
  const stop = async () => {
    await seller?.idle();
    await seller?.app.close();
    await ledger?.close();
    await c.client.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((e) => {
  console.error(redactSecrets(`serve stopped: ${e?.message ?? e}`));
  process.exitCode = 1;
});
