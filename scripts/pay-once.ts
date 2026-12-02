// One 1 USD payment end to end, approved by hand. Progress is saved so a rerun queries instead of paying twice.
//   pnpm pay:once                real HSP (manual approval, always)
//   pnpm pay:once -- --new-order start a new order once the previous one is finished or expired
//   pnpm pay:once:mock           offline, SIMULATED
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { findRoot, loadEnv, redactSecrets, requireKey } from '@dl/shared';
import {
  HspToolError, McpHspClient, MockHspClient, SETTLED, TERMINAL, buildCartMandate, jsonlLogger, payOrder, pollPayment, requireUsableChain,
  type ApprovalRequest, type Hex, type HspClient,
} from '@dl/hsp';

interface State {
  stage: 'creating' | 'created' | 'submitting' | 'submitted' | 'done';
  orderId: string;
  payer: string;
  payTo: Hex;
  cartExpiry: string;
  flowId?: string;
  paymentRequestId?: string;
  finalStatus?: string;
}

const args = new Set(process.argv.slice(2).filter((a) => a !== '--'));
const unknownArgs = [...args].filter((a) => !['--mock', '--yes', '--new-order'].includes(a));

async function ask(r: ApprovalRequest): Promise<boolean> {
  console.log(`\nApproval needed before ${r.stage.toUpperCase()}`);
  console.log(`  pay_to:          ${r.payTo}\n  payer:           ${r.payer}\n  token_total_raw: ${r.tokenTotalRaw}`);
  if (args.has('--mock') && args.has('--yes')) return true;
  if (!process.stdin.isTTY) throw new Error('Manual approval needs an interactive terminal');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question('Type "yes" to continue: ')).trim() === 'yes';
  } finally {
    rl.close();
  }
}

async function main() {
  if (unknownArgs.length) throw new Error(`Unknown option ${unknownArgs.join(' ')}`);
  const root = findRoot();
  const env = loadEnv(root);
  const mock = args.has('--mock') || env.HSP_MODE === 'mock';
  if (args.has('--yes') && !args.has('--mock')) throw new Error('--yes is only allowed with --mock');
  if (mock) console.log('*** SIMULATED: offline mock, no real HSP payment ***');

  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  const log = jsonlLogger(join(data, mock ? 'hsp-log.mock.jsonl' : 'hsp-log.jsonl'));
  const stateFile = join(data, 'pay-once-state.json');
  const save = (s: State) => {
    if (mock) return; // the mock forgets its orders on exit
    writeFileSync(`${stateFile}.tmp`, JSON.stringify(s, null, 2));
    renameSync(`${stateFile}.tmp`, stateFile);
  };

  const account = privateKeyToAccount(mock ? generatePrivateKey() : requireKey('BUYER_PRIVATE_KEY'));
  const payTo = privateKeyToAccount(mock ? generatePrivateKey() : requireKey('SELLER_ALPHA_PRIVATE_KEY')).address;
  if (account.address === payTo) throw new Error('Buyer and seller must be different wallets');

  const client: HspClient = mock
    ? new MockHspClient({ log })
    : new McpHspClient({ url: env.HSP_MCP_URL, merchantName: env.MERCHANT_NAME, pay: { chainId: env.HSP_PAY_CHAIN_ID, symbol: env.HSP_PAY_TOKEN }, log, rawDir: join(root, 'data', 'hsp-raw') });
  try {
    let state: State | null = !mock && existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null;

    if (state && args.has('--new-order')) {
      const expired = Date.parse(state.cartExpiry) < Date.now();
      const replaceable = state.stage === 'done' || (['creating', 'created'].includes(state.stage) && expired);
      if (!replaceable) throw new Error(`Order ${state.flowId ?? state.orderId} is at stage "${state.stage}"; not creating another. Rerun without --new-order.`);
      renameSync(stateFile, join(data, `pay-once-state.${state.orderId}.json`));
      state = null;
    }
    if (state?.stage === 'creating') {
      throw new Error(`create_order for ${state.orderId} was sent but its result is unknown. Check data/hsp-log.jsonl. After ${state.cartExpiry} use --new-order.`);
    }
    if (state && (state.payer !== account.address || state.payTo !== payTo)) throw new Error('Wallets in .env differ from the saved order');

    let chain: ReturnType<typeof requireUsableChain> | null = null;
    if (!state) {
      chain = requireUsableChain(await client.getChainConfig());
      const expiresAt = new Date(Date.now() + 60 * 60_000);
      state = { stage: 'creating', orderId: `dl-${randomUUID()}`, payer: account.address, payTo, cartExpiry: expiresAt.toISOString() };
      const cartMandate = buildCartMandate({ orderId: state.orderId, chain, payTo, priceUsd: 1, description: 'FX quote (pay-once check)', expiresAt });
      save(state);
      const order = await client.createOrder({ merchantName: env.MERCHANT_NAME, payTo, cartMandate }).catch((e) => {
        // Refused by the local schema check or explicitly by HSP: no order exists. Anything else (timeout) stays locked.
        const noOrder = e instanceof HspToolError || /nothing was sent/.test(String(e?.message));
        if (!mock && noOrder) renameSync(stateFile, join(data, `pay-once-state.${state!.orderId}.rejected.json`));
        throw e;
      });
      state = { ...state, stage: 'created', flowId: order.flowId, paymentRequestId: order.paymentRequestId };
      save(state);
    }
    console.log(`flow_id:            ${state.flowId}\npayment_request_id: ${state.paymentRequestId}`);

    if (state.stage === 'created') {
      if (Date.parse(state.cartExpiry) < Date.now()) throw new Error('The saved order has expired; rerun with --new-order');
      chain ??= requireUsableChain(await client.getChainConfig());
      const current = state;
      await payOrder({
        client, account, chain, payTo, log,
        flowId: current.flowId!, paymentRequestId: current.paymentRequestId!,
        maxRaw: BigInt(env.PAY_ONCE_MAX_RAW),
        approve: ask,
        onStage: (s) => save({ ...current, stage: s === 'prepared' ? 'created' : s }),
      });
      state = { ...current, stage: 'submitted' };
    } else {
      console.log(`Resuming at stage "${state.stage}": querying only, nothing will be resubmitted.`);
    }

    const s = await pollPayment(client, state.flowId!, {
      intervalMs: mock ? 50 : 15_000,
      onUpdate: (u, pending) => console.log(`${new Date().toISOString()}  ${u.status ?? 'unavailable'}${pending ? '  (Pending confirmation)' : ''}`),
    });
    if (s.status && TERMINAL.has(s.status)) save({ ...state, stage: 'done', finalStatus: s.status });

    console.log(`\n${mock ? 'SIMULATED ' : ''}result`);
    console.log(`  status:               ${s.status}${s.status === 'payment-safe' ? ' (not final yet)' : ''}`);
    if (s.statusReason) console.log(`  status_reason:        ${s.statusReason}`);
    console.log(`  tx hash:              ${s.txHash ?? 'unavailable'}`);
    console.log(`  attribution_verified: ${s.attributionVerified ?? 'unavailable'}`);
    console.log(`  gas_fee_advanced:     ${s.gasFeeAdvanced ?? 'unavailable'}`);
    if (mock) return;
    const accepted = s.status !== null && SETTLED.has(s.status) && s.attributionVerified === true && s.txHash !== null;
    console.log(`\nM0 acceptance: ${accepted ? 'PASS' : 'NOT MET'}`);
    if (!accepted) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch((e) => {
  console.error(redactSecrets(`pay:once stopped: ${e?.message ?? e}`));
  process.exitCode = 1;
});
