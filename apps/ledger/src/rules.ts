/** Deterministic reconciliation rules (spec §7). Pure: no clock, no database, no LLM. */
export const RULE_VERSION = 1;
export const OUTFLOW_SHARE_BPS = 7000n;
export const HEARTBEAT_GAP_SEC = 30;
/** Settlement is observed up to one poll late, so a linked transfer may look slightly older than settled_at. */
export const OUTFLOW_EARLY_MS = 60_000;

export type Verdict =
  | 'PAYMENT_FAILED' | 'PENDING_PAYMENT' | 'COMPLETED' | 'AWAITING_DELIVERY' | 'NON_DELIVERY_SUSPECTED' | 'INSUFFICIENT_EVIDENCE'
  // Rule version 2 (rules-v2.ts)
  | 'NO_COMMITMENT' | 'NON_DELIVERY_PROVEN' | 'DELIVERY_VALID_PROVEN' | 'INVALID_DELIVERY_PROVEN' | 'INVALID_DELIVERY_PRESUMED'
  | 'DISPUTE_AWAITING_REVEAL' | 'BUYER_CLAIM_CONTRADICTED' | 'DELIVERED_ONCHAIN'
  // Rule version 3 (rules-v3.ts)
  | 'NOT_POSTED_BY_DEADLINE' | 'POSTED_ONCHAIN' | 'POSTED_ONCHAIN_DISPUTED' | 'COMMITTED_PAYLOAD_VERIFIED' | 'COMMITTED_PAYLOAD_MISMATCH';

export const VERDICT_CODE: Partial<Record<Verdict, number>> = {
  PAYMENT_FAILED: 1, COMPLETED: 2, NON_DELIVERY_SUSPECTED: 3, INSUFFICIENT_EVIDENCE: 4,
  NO_COMMITMENT: 5, NON_DELIVERY_PROVEN: 6, DELIVERY_VALID_PROVEN: 7, INVALID_DELIVERY_PROVEN: 8, INVALID_DELIVERY_PRESUMED: 9,
  BUYER_CLAIM_CONTRADICTED: 10, DELIVERED_ONCHAIN: 11,
  NOT_POSTED_BY_DEADLINE: 12, POSTED_ONCHAIN: 13, POSTED_ONCHAIN_DISPUTED: 14, COMMITTED_PAYLOAD_VERIFIED: 15, COMMITTED_PAYLOAD_MISMATCH: 16,
};
export const isTerminal = (v: Verdict) => VERDICT_CODE[v] !== undefined;

export interface RuleInput {
  now: number;
  status: string | null;
  settledAt: number | null;
  slaSeconds: number;
  graceSec: number;
  outflowWindowSec: number;
  receivedRaw: bigint | null;
  transfers: { amountRaw: bigint; at: number }[];
  receipt: { outcome: 'DELIVERED' | 'NOT_DELIVERED' | 'INVALID_DELIVERY'; sigValid: boolean; termsMatch: boolean; signedAt: number } | null;
  failedAttempts: number;
  heartbeats: number[];
}

export interface Decision { verdict: Verdict; flags: string[]; rule: string; deadline: number | null }

export function deadlineOf(i: Pick<RuleInput, 'settledAt' | 'slaSeconds' | 'graceSec'>): number | null {
  return i.settledAt === null ? null : i.settledAt + (i.slaSeconds + i.graceSec) * 1000;
}

/** True when no stretch of [from, to] longer than the gap limit is without a heartbeat. */
export function observed(heartbeats: number[], from: number, to: number): boolean {
  const points = [from, ...heartbeats.filter((t) => t >= from && t <= to).sort((a, b) => a - b), to];
  return points.every((t, n) => n === 0 || t - points[n - 1]! <= HEARTBEAT_GAP_SEC * 1000);
}

export function rapidOutflow(i: Pick<RuleInput, 'settledAt' | 'receivedRaw' | 'transfers' | 'outflowWindowSec'>): boolean {
  const { settledAt, receivedRaw } = i;
  if (settledAt === null || receivedRaw === null || receivedRaw <= 0n) return false;
  const out = i.transfers
    .filter((t) => t.at >= settledAt - OUTFLOW_EARLY_MS && t.at <= settledAt + i.outflowWindowSec * 1000)
    .reduce((sum, t) => sum + t.amountRaw, 0n);
  return out * 10_000n >= receivedRaw * OUTFLOW_SHARE_BPS;
}

export function decide(i: RuleInput): Decision {
  const deadline = deadlineOf(i);
  // Context only: the flag is never read below.
  const flags = rapidOutflow(i) ? ['RAPID_OUTFLOW'] : [];
  const out = (verdict: Verdict, rule: string): Decision => ({ verdict, flags, rule, deadline });

  if (i.status === 'payment-failed') return out('PAYMENT_FAILED', '1: HSP status is payment-failed');
  if (i.settledAt === null || deadline === null) return out('PENDING_PAYMENT', '2: payment not settled');

  // A receipt the buyer did not sign counts as no receipt, so a forged one cannot move the verdict.
  const r = i.receipt?.sigValid ? i.receipt : null;
  if (r?.outcome === 'DELIVERED' && r.termsMatch && r.signedAt <= deadline) return out('COMPLETED', '3: valid DELIVERED receipt signed before the deadline');
  if (i.now <= deadline) return out('AWAITING_DELIVERY', '4: deadline not reached');
  if (r && r.outcome !== 'DELIVERED') return out('NON_DELIVERY_SUSPECTED', `5a: buyer-signed ${r.outcome} receipt`);
  if (!r && i.failedAttempts >= 1 && observed(i.heartbeats, i.settledAt, deadline)) {
    return out('NON_DELIVERY_SUSPECTED', '5b: no receipt, buyer observed throughout, failed attempts logged');
  }
  return out('INSUFFICIENT_EVIDENCE', r ? '6: receipt does not prove delivery within terms' : '6: no valid receipt and an observation gap');
}

export interface SellerStats {
  sellerId: string;
  orders: number;
  simulated: number;
  completed: number;
  nonDelivery: number;
  insufficient: number;
  paymentFailed: number;
  open: number;
  /** nonDelivery / (completed + nonDelivery + insufficient); null when nothing is decided yet. */
  nonDeliveryRate: number | null;
  nonDeliveryWithOutflow: number;
  escalation: 'REFER_TO_REVIEW' | null;
  note: string | null;
}

/** v1 can only suspect; v2 and v3 count what the chain shows. A case is in one set only. */
const AGAINST_SELLER: Verdict[] = ['NON_DELIVERY_SUSPECTED', 'NON_DELIVERY_PROVEN', 'INVALID_DELIVERY_PROVEN', 'INVALID_DELIVERY_PRESUMED', 'NOT_POSTED_BY_DEADLINE', 'COMMITTED_PAYLOAD_MISMATCH'];
const DELIVERED: Verdict[] = ['COMPLETED', 'DELIVERY_VALID_PROVEN', 'DELIVERED_ONCHAIN', 'BUYER_CLAIM_CONTRADICTED', 'POSTED_ONCHAIN', 'COMMITTED_PAYLOAD_VERIFIED'];
const UNDECIDED: Verdict[] = ['INSUFFICIENT_EVIDENCE', 'NO_COMMITMENT', 'POSTED_ONCHAIN_DISPUTED'];

export function sellerStats(sellerId: string, rows: { verdict: Verdict; flags: string[]; simulated: boolean }[]): SellerStats {
  const count = (...v: Verdict[]) => rows.filter((r) => v.includes(r.verdict)).length;
  const completed = count(...DELIVERED);
  const nonDelivery = count(...AGAINST_SELLER);
  const insufficient = count(...UNDECIDED);
  const decided = completed + nonDelivery + insufficient;
  const rate = decided ? nonDelivery / decided : null;
  const withOutflow = rows.filter((r) => AGAINST_SELLER.includes(r.verdict) && r.flags.includes('RAPID_OUTFLOW')).length;
  const escalate = nonDelivery >= 3 && rate !== null && rate >= 0.3;
  return {
    sellerId, orders: rows.length, simulated: rows.filter((r) => r.simulated).length, completed, nonDelivery, insufficient,
    paymentFailed: count('PAYMENT_FAILED'), open: count('PENDING_PAYMENT', 'AWAITING_DELIVERY', 'DISPUTE_AWAITING_REVEAL'),
    nonDeliveryRate: rate, nonDeliveryWithOutflow: withOutflow,
    escalation: escalate ? 'REFER_TO_REVIEW' : null,
    note: escalate && withOutflow >= 2 ? 'repeated non-delivery with rapid outflow — consider AML review' : null,
  };
}
