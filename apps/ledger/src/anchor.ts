import { createWalletClient, http, parseAbi, publicActions, type Address, type Hex, type LocalAccount } from 'viem';
import type { EvidenceStore } from './evidence.ts';
import { caseIdOf } from './evidence.ts';
import type { Ledger } from './ledger.ts';
import { VERDICT_CODE, isTerminal, type Verdict } from './rules.ts';

export const registryAbi = parseAbi([
  'function anchor(bytes32 caseId, bytes32 evidenceHash, uint8 verdict, uint32 ruleVersion, string uri)',
  'function evidenceOf(bytes32) view returns (bytes32)',
  'function ruleVersionOf(bytes32) view returns (uint32)',
  'function operator() view returns (address)',
]);
const ZERO = `0x${'0'.repeat(64)}`;

export interface AnchorInput { caseId: Hex; evidenceHash: Hex; verdict: number; ruleVersion: number; uri: string }
export interface AnchorChain {
  chainId: number;
  evidenceOf(caseId: Hex): Promise<Hex | null>;
  send(i: AnchorInput): Promise<Hex>;
  /** True once mined successfully, false when reverted. */
  confirm(tx: Hex): Promise<boolean>;
}

export function viemAnchorChain(o: { rpcUrl: string; chainId: number; registry: Address; operator: LocalAccount }): AnchorChain {
  const chain = { id: o.chainId, name: `hsk-${o.chainId}`, nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [o.rpcUrl] } } };
  const c = createWalletClient({ account: o.operator, chain, transport: http(o.rpcUrl) }).extend(publicActions);
  const contract = { address: o.registry, abi: registryAbi } as const;
  let checked = false;
  return {
    chainId: o.chainId,
    async evidenceOf(caseId) {
      const h = await c.readContract({ ...contract, functionName: 'evidenceOf', args: [caseId] });
      return h === ZERO ? null : h;
    },
    async send(i) {
      if (!checked) {
        if ((await c.getChainId()) !== o.chainId) throw new Error(`anchor RPC is not chain ${o.chainId}`);
        checked = true;
      }
      return c.writeContract({ ...contract, functionName: 'anchor', args: [i.caseId, i.evidenceHash, i.verdict, i.ruleVersion, i.uri] });
    },
    async confirm(tx) {
      return (await c.waitForTransactionReceipt({ hash: tx, timeout: 60_000 })).status === 'success';
    },
  };
}

export interface AnchorerOptions {
  ledger: Ledger;
  store: EvidenceStore;
  chain: AnchorChain | null;
  uriBase?: string;
  /** Wait past the deadline so that the money flow has been observed before the bundle is frozen. */
  settleDelayMs?: number;
  now?: () => number;
  onError?: (m: string) => void;
}

/** Freezes each decided case once and anchors its hash. Simulated cases are frozen but never anchored. */
export class Anchorer {
  private readonly o: AnchorerOptions;
  private running = false;
  constructor(o: AnchorerOptions) {
    this.o = o;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const row of this.o.ledger.verdictRows()) {
        if (!isTerminal(row.verdict) || (this.o.chain && row.anchoredOn.includes(this.o.chain.chainId))) continue;
        const now = this.o.now?.() ?? Date.now();
        if (row.verdict !== 'PAYMENT_FAILED' && (row.deadline === null || now <= row.deadline + (this.o.settleDelayMs ?? 30_000))) continue;
        try {
          await this.one(row.id, row.simulated, new Date(now));
        } catch (e) {
          (this.o.onError ?? console.error)(`anchor ${row.id}: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async one(flowId: string, simulated: boolean, now: Date) {
    const { ledger, store, chain } = this.o;
    const ev = store.freeze(flowId, now);
    if (simulated || !chain) return;
    const caseId = caseIdOf(flowId);
    const key = `anchor:${chain.chainId}:${caseId}`;
    const uri = `${this.o.uriBase ?? ''}/cases/${caseId}/evidence`;
    const done = (tx: Hex | null) => ledger.addAnchor({ caseId, orderId: flowId, evidenceHash: ev.evidenceHash, chainId: chain.chainId, txHash: tx, uri });
    const onchain = await chain.evidenceOf(caseId);
    let tx = ledger.getMeta(key) as Hex | null;
    if (onchain) {
      if (onchain !== ev.evidenceHash) throw new Error('a different hash is already anchored for this case');
      return done(tx);
    }
    if (!tx) {
      const b = ev.bundle;
      tx = await chain.send({ caseId, evidenceHash: ev.evidenceHash, verdict: VERDICT_CODE[b.verdict as Verdict]!, ruleVersion: b.ruleVersion, uri });
      ledger.setMeta(key, tx); // saved before waiting: a restart looks it up instead of sending again
    }
    if (!(await chain.confirm(tx))) {
      ledger.deleteMeta(key);
      throw new Error(`anchor tx ${tx} reverted`);
    }
    done(tx);
  }
}
