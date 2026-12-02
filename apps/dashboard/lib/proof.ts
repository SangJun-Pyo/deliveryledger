import 'server-only';
import { createPublicClient, http, parseAbi, parseEventLogs, type Address, type Hex, type Log } from 'viem';
import { keccak256, stringToBytes } from 'viem';
import { contracts } from './contracts';
import { allReplays } from './replays';
import { HSK_RPC, LAB_URL } from './public';
import { ledger, type Row } from './api';

const abi = parseAbi([
  'event Committed(bytes32 indexed orderId, address indexed seller, address indexed buyer, bytes32 commitment, uint64 deliverBy)',
  'event Delivered(bytes32 indexed orderId, bytes ciphertext, bytes32 ciphertextHash, uint64 at, bool late)',
  'event KeyRevealed(bytes32 indexed orderId, bytes32 ephemeralPrivKey)',
  'event DecryptionProof(bytes32 indexed orderId, bytes sharedPoint, bytes proof)',
  'event CaseAnchored(bytes32 indexed caseId, bytes32 evidenceHash, uint8 verdict, uint32 ruleVersion, string uri, uint256 ts)',
  'event Claimed(bytes32 indexed orderId, address indexed buyer, uint256 amount)',
]);
const client = createPublicClient({ transport: http(HSK_RPC, { batch: { batchSize: 50 }, timeout: 20_000, retryCount: 2 }) });
const RANGE = 2000n;
const OVERLAP = 30n;

export interface ProofTx { title: string; label: string; hash: string; block: string; time: string; from: string; ok: boolean }
export interface ProofContract { name: string; address: string; code: boolean; deploy: ProofTx | null; note?: string; events?: number }
export interface HspPayment { label: string; flowId: string; status: string; hash: string; ok: boolean | null }
export interface Proof { readAt: string; head: string; current: ProofContract[]; superseded: ProofContract[]; commits: ProofTx[]; posts: ProofTx[]; openings: ProofTx[]; anchors: ProofTx[]; claims: ProofTx[]; payments: HspPayment[]; paymentsError: boolean }

// Logs of blocks that were already read are kept; every request continues from there and re-reads the newest ones.
let logs = new Map<string, Log>();
let readTo: bigint | null = null;
const blockTimes = new Map<bigint, string>();

async function timeOf(block: bigint): Promise<string> {
  let t = blockTimes.get(block);
  if (!t) blockTimes.set(block, (t = new Date(Number((await client.getBlock({ blockNumber: block })).timestamp) * 1000).toISOString()));
  return t;
}
async function txLine(hash: Hex, title: string, label: string): Promise<ProofTx> {
  const r = await client.getTransactionReceipt({ hash });
  return { title, label, hash, block: String(r.blockNumber), time: await timeOf(r.blockNumber), from: r.from, ok: r.status === 'success' };
}
async function contract(c: { name: string; address: string; deployTx: string }): Promise<ProofContract> {
  const [code, receipt] = await Promise.all([client.getCode({ address: c.address as Address }), client.getTransactionReceipt({ hash: c.deployTx as Hex })]);
  const made = receipt.contractAddress?.toLowerCase() === c.address.toLowerCase();
  return { name: c.name, address: c.address, code: !!code && code !== '0x', deploy: made ? await txLine(c.deployTx as Hex, `${c.name} deployed`, 'deployment') : null };
}

async function labels(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const id = (flow: string) => keccak256(stringToBytes(flow));
  for (const r of allReplays()) for (const [name, c] of Object.entries(r.cases)) out.set(id(c.flowId), `recorded run ${name}`);
  if (LAB_URL) {
    try {
      const res = await fetch(new URL('/labels', LAB_URL), { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (res.ok) for (const [flow, label] of Object.entries((await res.json()) as Record<string, string>)) if (!out.has(id(flow))) out.set(id(flow), label);
    } catch { /* labels are a convenience; the records below come from the chain */ }
  }
  return out;
}

async function load(): Promise<Proof> {
  const all = [contracts.board, contracts.registry, contracts.bond, contracts.bondToken, ...contracts.superseded];
  const [head, currentInfo, oldInfo, names] = await Promise.all([
    client.getBlockNumber({ cacheTime: 0 }), Promise.all([contract(contracts.board), contract(contracts.registry), contract(contracts.bond), contract(contracts.bondToken)]), Promise.all(contracts.superseded.map((c) => contract(c))), labels(),
  ]);
  const deployed = [...currentInfo, ...oldInfo].flatMap((c) => (c.deploy ? [BigInt(c.deploy.block)] : []));
  if (!deployed.length) throw new Error('no deployment found');
  let from = readTo === null ? deployed.reduce((a, b) => (a < b ? a : b)) : readTo - OVERLAP;
  if (readTo !== null) for (const [k, l] of logs) if (l.blockNumber! >= from) logs.delete(k);
  while (from <= head) {
    const to = from + RANGE - 1n < head ? from + RANGE - 1n : head;
    for (const l of await client.getLogs({ address: all.map((c) => c.address as Address), fromBlock: from, toBlock: to })) logs.set(`${l.transactionHash}:${l.logIndex}`, l);
    from = to + 1n;
  }
  readTo = head;

  // Cases of recorded runs whose payment was SIMULATED (anchored only by the 12/2 exception).
  const simulated = new Set(allReplays().flatMap((r) => Object.values(r.cases).filter((c) => c.simulatedPayment).map((c) => keccak256(stringToBytes(c.flowId)).toLowerCase())));
  const at = (l: Log, address: string) => l.address.toLowerCase() === address.toLowerCase();
  const lines = async (address: string, event: string, title: (args: any) => string) => {
    const events = parseEventLogs({ abi, logs: [...logs.values()].filter((l) => at(l, address)), strict: true }).filter((e) => e.eventName === event).slice(-150).reverse();
    return Promise.all(events.map((e) => { const a = e.args as any; return txLine(e.transactionHash!, title(a), names.get(a.orderId ?? a.caseId) ?? 'unlabeled'); }));
  };
  const [commits, posts, proofs, reveals, anchors, claims] = await Promise.all([
    lines(contracts.board.address, 'Committed', () => 'Seller committed to the payload'),
    lines(contracts.board.address, 'Delivered', (a) => `Encrypted delivery posted${a.late ? ', late' : ''}`),
    lines(contracts.board.address, 'DecryptionProof', () => 'Buyer decryption proof'),
    lines(contracts.board.address, 'KeyRevealed', () => 'Seller revealed the delivery key'),
    lines(contracts.registry.address, 'CaseAnchored', (a) => `Evidence hash anchored (rule version ${a.ruleVersion})${simulated.has(String(a.caseId).toLowerCase()) ? ' · SIMULATED payment, real anchor' : ''}`),
    lines(contracts.bond.address, 'Claimed', (a) => `Seller bond paid ${Number(a.amount) / 1e18} DLBOND (test token) to the buyer: nothing posted by the deadline`),
  ]);
  const { payments, failed } = await hspPayments();
  return {
    readAt: new Date().toISOString(), head: String(head), current: currentInfo,
    superseded: oldInfo.map((c, i) => ({ ...c, note: contracts.superseded[i]!.why, events: [...logs.values()].filter((l) => at(l, c.address)).length })),
    commits, posts, openings: [...proofs, ...reveals].sort((a, b) => Number(b.block) - Number(a.block)), anchors, claims, payments, paymentsError: failed,
  };
}

/** Real HSP payments only: recorded runs and the ledger. The transaction status is read from the payment chain. */
async function hspPayments(): Promise<{ payments: HspPayment[]; failed: boolean }> {
  const found = new Map<string, { label: string; status: string; hash: string }>();
  for (const r of allReplays()) for (const [name, c] of Object.entries(r.cases)) if (!c.simulatedPayment && c.payment.txHash) found.set(c.flowId, { label: `recorded run ${name}`, status: c.payment.status ?? 'unavailable', hash: c.payment.txHash });
  let failed = false;
  try {
    for (const o of (await ledger<Row[]>('/orders')) ?? []) if (!o.simulated && o.tx_hash && !found.has(o.id)) found.set(o.id, { label: 'ledger', status: o.status ?? 'unavailable', hash: o.tx_hash });
  } catch {
    failed = true;
  }
  const pay = createPublicClient({ transport: http(process.env.PAYMENT_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com', { timeout: 10_000 }) });
  return {
    failed,
    payments: await Promise.all([...found].map(async ([flowId, p]) => {
      const ok = /^0x[0-9a-f]{64}$/i.test(p.hash) ? await pay.getTransactionReceipt({ hash: p.hash as Hex }).then((r) => r.status === 'success', () => null) : null;
      return { flowId, ...p, ok };
    })),
  };
}

let cached: { at: number; value: Promise<Proof> } | null = null;
/** At most 60 s old; concurrent visitors share one read, and a failed read is not kept. */
export function getProof(): Promise<Proof> {
  if (!cached || Date.now() - cached.at > 60_000) {
    const value = load();
    const entry = { at: Date.now(), value };
    cached = entry;
    value.catch(() => { if (cached === entry) cached = null; });
  }
  return cached.value;
}
