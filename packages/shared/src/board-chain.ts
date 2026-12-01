import { createPublicClient, createWalletClient, http, keccak256, parseEventLogs, zeroAddress, type Address, type Hex, type LocalAccount, type Log } from 'viem';
import { boardAbi, commitTyped, deliverTyped, proofTyped, revealTyped, signedBy, type BoardEvent, type BoardOrder, type BoardRelay, type CommitMsg, type DeliverMsg, type ProofMsg, type RevealMsg } from './board.ts';

/** Runs jobs one after another; a failed job does not block the next. One per wallet keeps nonces in order. */
export type Lane = <T>(job: () => Promise<T>) => Promise<T>;
export function createLane(): Lane {
  let tail: Promise<unknown> = Promise.resolve();
  return (job) => {
    const p = tail.then(job, job);
    tail = p.catch(() => {});
    return p;
  };
}

const CONFIRMATIONS = 2;
const RANGE = 500;

/** DeliveryBoard on a real chain. Without `operator` it can only read. */
export function viemBoard(o: { rpcUrl: string; chainId: number; address: Address; operator?: LocalAccount; lane?: Lane; lookback?: number }): BoardRelay {
  const chain = { id: o.chainId, name: `hsk-${o.chainId}`, nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [o.rpcUrl] } } };
  const pub = createPublicClient({ chain, transport: http(o.rpcUrl) });
  const wallet = o.operator ? createWalletClient({ account: o.operator, chain, transport: http(o.rpcUrl) }) : null;
  const lane = o.lane ?? createLane();
  const times = new Map<bigint, number>();
  const timeOf = async (n: bigint) => {
    let t = times.get(n);
    if (t === undefined) {
      t = Number((await pub.getBlock({ blockNumber: n })).timestamp);
      times.set(n, t);
    }
    return t;
  };
  const toEvents = async (logs: Log[]): Promise<BoardEvent[]> => {
    const out: BoardEvent[] = [];
    for (const l of parseEventLogs({ abi: boardAbi, logs, strict: true })) {
      if (l.address.toLowerCase() !== o.address.toLowerCase()) continue;
      const seen = { orderId: l.args.orderId, tx: l.transactionHash, at: await timeOf(l.blockNumber!) };
      if (l.eventName === 'Committed') out.push({ ...seen, kind: 'committed', seller: l.args.seller, buyer: l.args.buyer, commitment: l.args.commitment, deliverBy: Number(l.args.deliverBy) });
      else if (l.eventName === 'Delivered') out.push({ ...seen, kind: 'delivered', ciphertext: l.args.ciphertext, ciphertextHash: l.args.ciphertextHash, late: l.args.late });
      else if (l.eventName === 'DecryptionProof') out.push({ ...seen, kind: 'proved', sharedPoint: l.args.sharedPoint, proof: l.args.proof });
      else out.push({ ...seen, kind: 'revealed', ephemeralPrivKey: l.args.ephemeralPrivKey });
    }
    return out;
  };
  let checked = false;
  const send = (call: { functionName: 'commit' | 'deliver' | 'revealKey' | 'submitDecryptionProof'; args: readonly unknown[] }, kind: BoardEvent['kind']): Promise<BoardEvent> =>
    lane(async () => {
      if (!wallet) throw new Error('this board client can only read');
      if (!checked) {
        if ((await pub.getChainId()) !== o.chainId) throw new Error(`board RPC is not chain ${o.chainId}`);
        checked = true;
      }
      // The simulation reports a contract error before any gas is spent.
      const { request } = await pub.simulateContract({ account: o.operator!, address: o.address, abi: boardAbi, ...call } as never);
      const hash = await wallet.writeContract(request as never);
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 });
      if (r.status !== 'success') throw new Error(`board tx ${hash} reverted`);
      const ev = (await toEvents(r.logs)).find((e) => e.kind === kind);
      if (!ev) throw new Error(`board tx ${hash} emitted no ${kind} event`);
      return ev;
    });

  return {
    simulated: false, chainId: o.chainId, address: o.address,
    async head() {
      return Number(await pub.getBlockNumber({ cacheTime: 0 }));
    },
    async order(orderId) {
      const [seller, buyer, commitment, deliverBy, committedAt, deliveredAt, ciphertextHash, revealed] = await pub.readContract({ address: o.address, abi: boardAbi, functionName: 'orders', args: [orderId] });
      if (seller === zeroAddress) return null;
      return { seller, buyer, commitment, deliverBy: Number(deliverBy), committedAt: Number(committedAt), deliveredAt: Number(deliveredAt), ciphertextHash, revealed };
    },
    async delivered(orderId, fromBlock) {
      const head = await this.head();
      for (let from = fromBlock; from <= head; from += RANGE) {
        const logs = await pub.getContractEvents({ address: o.address, abi: boardAbi, eventName: 'Delivered', args: { orderId }, fromBlock: BigInt(from), toBlock: BigInt(Math.min(from + RANGE - 1, head)), strict: true });
        const ev = (await toEvents(logs as unknown as Log[]))[0];
        if (ev?.kind === 'delivered') return ev;
      }
      return null;
    },
    async scan(fromBlock) {
      const safe = (await this.head()) - CONFIRMATIONS;
      const events: BoardEvent[] = [];
      const start = fromBlock ?? Math.max(0, safe - (o.lookback ?? 200));
      const end = Math.min(safe, start + RANGE * 20 - 1);
      for (let from = start; from <= end; from += RANGE) {
        events.push(...(await toEvents(await pub.getLogs({ address: o.address, fromBlock: BigInt(from), toBlock: BigInt(Math.min(from + RANGE - 1, end)) }))));
      }
      return { events, next: Math.max(start, end + 1), seenUntil: await timeOf(BigInt(Math.max(end, 0))) };
    },
    commit: (m, sig) => send({ functionName: 'commit', args: [m.orderId, m.seller, m.buyer, m.commitment, BigInt(m.deliverBy), sig] }, 'committed'),
    deliver: (m, sig) => send({ functionName: 'deliver', args: [m.orderId, m.ciphertext, sig] }, 'delivered'),
    reveal: (m, sig) => send({ functionName: 'revealKey', args: [m.orderId, m.ephemeralPrivKey, sig] }, 'revealed'),
    prove: (m, sig) => send({ functionName: 'submitDecryptionProof', args: [m.orderId, m.sharedPoint, m.proof, sig] }, 'proved'),
  };
}

/** Offline board with the contract's rules. Everything it records is SIMULATED and has no transaction hash. */
export class MemoryBoard implements BoardRelay {
  readonly simulated = true;
  readonly chainId = 133;
  readonly address: Address = '0x00000000000000000000000000000000000000bb';
  private readonly orders = new Map<Hex, BoardOrder>();
  private readonly log: BoardEvent[] = [];
  private readonly now: () => number;
  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }
  private seconds() {
    return Math.floor(this.now() / 1000);
  }
  private add(e: BoardEvent) {
    this.log.push(e);
    return e;
  }
  async head() {
    return this.log.length;
  }
  async order(id: Hex) {
    const o = this.orders.get(id);
    return o ? { ...o } : null;
  }
  async delivered(id: Hex) {
    const e = this.log.find((x) => x.kind === 'delivered' && x.orderId === id);
    return e?.kind === 'delivered' ? e : null;
  }
  async scan(from: number | null) {
    return { events: this.log.slice(from ?? 0), next: this.log.length, seenUntil: this.now() / 1000 };
  }
  async commit(m: CommitMsg, sig: Hex) {
    if (this.orders.has(m.orderId)) throw new Error('AlreadyCommitted');
    if (m.deliverBy <= this.seconds()) throw new Error('BadInput');
    if (!(await signedBy(m.seller, commitTyped(this, m), sig))) throw new Error('BadSignature');
    const { orderId, ...rest } = m;
    this.orders.set(orderId, { ...rest, committedAt: this.seconds(), deliveredAt: 0, ciphertextHash: `0x${'0'.repeat(64)}`, revealed: false });
    return this.add({ kind: 'committed', ...m, tx: null, at: this.seconds() });
  }
  async deliver(m: DeliverMsg, sig: Hex) {
    const o = this.orders.get(m.orderId);
    if (!o) throw new Error('NotCommitted');
    if (o.deliveredAt) throw new Error('AlreadyDelivered');
    if (!(await signedBy(o.seller, deliverTyped(this, m), sig))) throw new Error('BadSignature');
    o.deliveredAt = this.seconds();
    o.ciphertextHash = keccak256(m.ciphertext);
    return this.add({ kind: 'delivered', ...m, ciphertextHash: o.ciphertextHash, late: o.deliveredAt > o.deliverBy, tx: null, at: o.deliveredAt });
  }
  private readonly proofs = new Set<Hex>();
  async prove(m: ProofMsg, sig: Hex) {
    const o = this.orders.get(m.orderId);
    if (!o?.deliveredAt) throw new Error('NotDelivered');
    if (this.proofs.has(m.orderId)) throw new Error('AlreadyProven');
    if (!(await signedBy(o.buyer, proofTyped(this, m), sig))) throw new Error('BadSignature');
    this.proofs.add(m.orderId);
    return this.add({ kind: 'proved', ...m, tx: null, at: this.seconds() });
  }
  async reveal(m: RevealMsg, sig: Hex) {
    const o = this.orders.get(m.orderId);
    if (!o?.deliveredAt) throw new Error('NotDelivered');
    if (o.revealed) throw new Error('AlreadyRevealed');
    if (!(await signedBy(o.seller, revealTyped(this, m), sig))) throw new Error('BadSignature');
    o.revealed = true;
    return this.add({ kind: 'revealed', ...m, tx: null, at: this.seconds() });
  }
}
