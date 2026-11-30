import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createPublicClient, erc20Abi, http, type Address, type LocalAccount } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { LedgerClient, findRoot, loadEnv, requireKey, type Env, type KeyName } from '@dl/shared';
import { McpHspClient, MockHspClient, jsonlLogger, requireUsableChain, type ApprovalRequest, type HspClient, type LogFn, type UsableChain } from '@dl/hsp';
import { Erc20Forwarder, SimulatedForwarder, buildSeller, type SellerApp, type SellerIdentity, type UpstreamForwarder } from '@dl/seller';
import { Anchorer, ChainWatcher, EvidenceStore, Ledger, buildLedgerApp, createExplainer, openDb, viemAnchorChain, type AnchorChain } from '@dl/ledger';
import { BuyerAgent, SpendBook, loadPolicy, parseRequest } from '@dl/buyer';

export interface Context {
  root: string;
  env: Env;
  mock: boolean;
  /** Real and simulated records never share a directory or database. */
  dataDir: string;
  client: HspClient;
  chain: UsableChain;
  buyer: LocalAccount;
  sellers: SellerIdentity[];
  log: LogFn;
}

const SELLERS: { id: string; key: KeyName; rate: 'SELLER_ALPHA_FAULT_RATE' | 'SELLER_BETA_FAULT_RATE' | 'SELLER_GAMMA_FAULT_RATE' }[] = [
  { id: 'vendor-alpha', key: 'SELLER_ALPHA_PRIVATE_KEY', rate: 'SELLER_ALPHA_FAULT_RATE' },
  { id: 'vendor-beta', key: 'SELLER_BETA_PRIVATE_KEY', rate: 'SELLER_BETA_FAULT_RATE' },
  { id: 'vendor-gamma', key: 'SELLER_GAMMA_PRIVATE_KEY', rate: 'SELLER_GAMMA_FAULT_RATE' },
];

export async function createContext(opts: { mock: boolean }): Promise<Context> {
  const root = findRoot();
  const env = loadEnv(root);
  const mock = opts.mock || env.HSP_MODE === 'mock';
  if (mock) {
    console.log('*** SIMULATED: offline mock, no real HSP payment ***');
    if (opts.mock) Object.assign(env, { SLA_SECONDS: 2, GRACE_SEC: 1 }); // quick offline run
  }
  const account = (k: KeyName) => privateKeyToAccount(mock ? generatePrivateKey() : requireKey(k));
  const buyer = account('BUYER_PRIVATE_KEY');
  const sellers = SELLERS.map((s) => ({ id: s.id, account: account(s.key), faultRate: env[s.rate] }));
  const wallets = [buyer, ...sellers.map((s) => s.account)].map((a) => a.address);
  if (new Set(wallets).size !== wallets.length) throw new Error('Buyer and the three sellers need four different wallets');

  const dataDir = mock ? join(root, 'data', 'mock', new Date().toISOString().replace(/[:.]/g, '-')) : join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  const log = jsonlLogger(join(dataDir, 'hsp-log.jsonl'));
  const client: HspClient = mock ? new MockHspClient({ log }) : new McpHspClient({ url: env.HSP_MCP_URL, merchantName: env.MERCHANT_NAME, log });
  const chain = requireUsableChain(await client.getChainConfig());
  return { root, env, mock, dataDir, client, chain, buyer, sellers, log };
}

function requireChainEnv(c: Context): { rpcUrl: string; upstream: Address } {
  if (!c.env.PAYMENT_RPC_URL) throw new Error('PAYMENT_RPC_URL is not set');
  if (!c.env.UPSTREAM_WALLET) throw new Error('UPSTREAM_WALLET is not set');
  return { rpcUrl: c.env.PAYMENT_RPC_URL, upstream: c.env.UPSTREAM_WALLET };
}

/** Balance checks before spending anything. */
export async function preflight(c: Context, orders: number): Promise<void> {
  if (c.mock) return;
  const { rpcUrl } = requireChainEnv(c);
  const rpc = createPublicClient({ transport: http(rpcUrl) });
  const id = await rpc.getChainId();
  if (id !== c.chain.chainId) throw new Error(`PAYMENT_RPC_URL is chain ${id}, HSP uses ${c.chain.chainId}`);
  const token = { address: c.chain.tokenAddress, abi: erc20Abi } as const;
  const [balance, decimals] = await Promise.all([
    rpc.readContract({ ...token, functionName: 'balanceOf', args: [c.buyer.address] }),
    rpc.readContract({ ...token, functionName: 'decimals' }),
  ]);
  if (balance < BigInt(orders) * 10n ** BigInt(decimals)) throw new Error(`Buyer ${c.buyer.address} holds ${balance} raw units; ${orders} orders need about ${orders} tokens`);
  for (const s of c.sellers) {
    if ((await rpc.getBalance({ address: s.account.address })) === 0n) throw new Error(`Seller ${s.id} (${s.account.address}) has no gas for the upstream transfer`);
  }
}

const HSK = { 'hsk-testnet': 133, 'hsk-mainnet': 177 } as const;
export const EXPLORERS: Record<number, string> = { 11155111: 'https://sepolia.etherscan.io', 84532: 'https://sepolia.basescan.org', 421614: 'https://sepolia.arbiscan.io', 177: 'https://hsk.blockscout.com' };

export function anchorRpc(env: Env): { chainId: number; rpcUrl: string } {
  const rpcUrl = env.ANCHOR_CHAIN === 'hsk-mainnet' ? env.HSK_MAINNET_RPC : env.HSK_TESTNET_RPC;
  if (!rpcUrl) throw new Error('HSK_MAINNET_RPC is not set');
  return { chainId: HSK[env.ANCHOR_CHAIN], rpcUrl };
}

/** Null (no anchoring) unless the registry is configured; never used for simulated data. */
export function createAnchorChain(c: Context): AnchorChain | null {
  if (c.mock || !c.env.EVIDENCE_REGISTRY_ADDRESS) return null;
  return viemAnchorChain({ ...anchorRpc(c.env), registry: c.env.EVIDENCE_REGISTRY_ADDRESS, operator: privateKeyToAccount(requireKey('OPERATOR_PRIVATE_KEY')) });
}

export interface RunningLedger { ledger: Ledger; url: string; tick(): Promise<void>; close(): Promise<void> }

export async function startLedger(c: Context, o: { port: number; host?: string; pollMs?: number; simClient?: HspClient }): Promise<RunningLedger> {
  const host = o.host ?? '127.0.0.1';
  if (host !== '127.0.0.1' && !c.env.INGEST_TOKEN) throw new Error('INGEST_TOKEN is required when the ledger is not bound to 127.0.0.1');
  const onError = (m: string) => c.log({ kind: 'ledger_error', simulated: c.mock, error: m });
  const ledger = new Ledger({
    db: openDb(join(c.dataDir, 'ledger.db')), client: c.client, buyer: c.buyer.address, onError, simClient: o.simClient, graceSec: c.env.GRACE_SEC,
    sellers: Object.fromEntries(c.sellers.map((s) => [s.id, s.account.address])), outflowWindowSec: c.env.OUTFLOW_WINDOW_SEC,
  });
  const watcher = c.mock ? null : new ChainWatcher({
    ledger, client: createPublicClient({ transport: http(requireChainEnv(c).rpcUrl) }), chainId: c.chain.chainId,
    token: c.chain.tokenAddress, sellers: c.sellers.map((s) => s.account.address),
  });
  const evidence = new EvidenceStore(ledger, join(c.dataDir, 'evidence'));
  const anchorChain = createAnchorChain(c);
  const anchorer = new Anchorer({ ledger, store: evidence, chain: anchorChain, uriBase: c.env.PUBLIC_URL?.replace(/\/$/, ''), onError, ...(c.mock ? { settleDelayMs: 500 } : {}) });
  const tick = async () => {
    await ledger.poll();
    await watcher?.tick().catch((e) => onError(`chain watcher: ${e instanceof Error ? e.message.split('\n')[0] : e}`));
    ledger.reconcile();
    await anchorer.tick();
  };
  const app = buildLedgerApp(ledger, {
    ingestToken: c.env.INGEST_TOKEN, evidence, anchorChain,
    explainer: c.env.ANTHROPIC_API_KEY ? createExplainer({ apiKey: c.env.ANTHROPIC_API_KEY, model: c.env.ANTHROPIC_MODEL }) : null,
    info: {
      mode: c.mock ? 'SIMULATED' : 'HSP QA', merchantName: c.env.MERCHANT_NAME, paymentChainId: c.chain.chainId, token: c.chain.tokenAddress, registry: c.env.EVIDENCE_REGISTRY_ADDRESS ?? null,
      explorers: { ...EXPLORERS, ...(c.env.HSK_TESTNET_EXPLORER ? { 133: c.env.HSK_TESTNET_EXPLORER } : {}) },
      decimals: c.chain.decimals ?? null,
    },
  });
  const url = await app.listen({ port: o.port, host });
  await tick(); // also sets the chain cursor before the first order
  const timer = setInterval(() => void tick(), o.pollMs ?? 15_000);
  return {
    ledger, url, tick,
    async close() {
      clearInterval(timer);
      await app.close();
      ledger.db.close();
    },
  };
}

/** Same wallets and settings, mock payments: every record it produces is SIMULATED. */
export function simulatedContext(c: Context): Context {
  return { ...c, mock: true, dataDir: join(c.dataDir, 'sim', new Date().toISOString().replace(/[:.]/g, '-')), client: new MockHspClient({ log: jsonlLogger(join(c.dataDir, 'hsp-log.sim.jsonl')) }), env: { ...c.env, SLA_SECONDS: 5 } };
}

export async function startSeller(c: Context, o: { port: number; host?: string; ledgerUrl: string }): Promise<SellerApp & { url: string }> {
  let forwarder: UpstreamForwarder;
  if (c.mock) forwarder = new SimulatedForwarder(c.env.UPSTREAM_SHARE);
  else {
    const { rpcUrl, upstream } = requireChainEnv(c);
    forwarder = new Erc20Forwarder({ rpcUrl, upstream, chainId: c.chain.chainId, token: c.chain.tokenAddress, share: c.env.UPSTREAM_SHARE });
  }
  const seller = buildSeller({
    identities: c.sellers, client: c.client, forwarder, merchantName: c.env.MERCHANT_NAME, slaSeconds: c.env.SLA_SECONDS,
    faultMode: c.env.FAULT_MODE, storeFile: join(c.dataDir, 'seller-orders.json'),
    ledger: new LedgerClient(o.ledgerUrl, c.env.INGEST_TOKEN, (m) => c.log({ kind: 'seller_ledger_error', simulated: c.mock, error: m })),
  });
  const url = await seller.app.listen({ port: o.port, host: o.host ?? '127.0.0.1' });
  return { ...seller, url };
}

export async function promptApproval(r: ApprovalRequest): Promise<boolean> {
  console.log(`\nApproval needed before ${r.stage.toUpperCase()}`);
  console.log(`  pay_to:          ${r.payTo}\n  payer:           ${r.payer}\n  token_total_raw: ${r.tokenTotalRaw}`);
  if (!process.stdin.isTTY) throw new Error('Manual approval needs an interactive terminal (or APPROVAL_MODE=policy)');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question('Type "yes" to continue: ')).trim() === 'yes';
  } finally {
    rl.close();
  }
}

export function createBuyer(c: Context, o: { sellerUrl: string; ledgerUrl: string; maxDailyUsd?: number }): { agent: BuyerAgent; ledger: LedgerClient; parse: (text: string) => ReturnType<typeof parseRequest> } {
  const log = jsonlLogger(join(c.dataDir, 'buyer-log.jsonl'));
  const ledger = new LedgerClient(o.ledgerUrl, c.env.INGEST_TOKEN, (m) => log({ kind: 'ledger_error', simulated: c.mock, error: m }));
  const agent = new BuyerAgent({
    account: c.buyer, client: c.client, ledger, sellerUrl: o.sellerUrl, log,
    policy: { ...loadPolicy(join(c.root, 'policy.json')), ...(o.maxDailyUsd ? { maxDailyUsd: o.maxDailyUsd } : {}) }, spend: new SpendBook(join(c.dataDir, 'buyer-spend.json')),
    approve: c.mock || c.env.APPROVAL_MODE === 'policy' ? null : promptApproval,
    stateDir: join(c.dataDir, 'buyer-orders'), fallbackMaxRaw: BigInt(c.env.PAY_ONCE_MAX_RAW),
    ...(c.mock ? { pollMs: 50, backoffMs: 100, heartbeatMs: 500 } : {}),
  });
  return {
    agent, ledger,
    parse: (text) => parseRequest(text, {
      apiKey: c.mock ? undefined : c.env.ANTHROPIC_API_KEY, model: c.env.ANTHROPIC_MODEL, log: (e) => log({ kind: 'parse', simulated: c.mock, ...e }),
    }),
  };
}
