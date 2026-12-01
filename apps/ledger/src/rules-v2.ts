import { rapidOutflow, type Decision, type RuleInput, type Verdict } from './rules.ts';

/** Chain witness rules (addendum A §4). Pure, like v1; all times are in milliseconds. */
export const RULE_VERSION_2 = 2;

export interface RuleInputV2 extends Omit<RuleInput, 'receipt'> {
  /** Only a commitment that matches the order's seller, buyer and terms is passed in. */
  commitment: { committedAt: number; deliverBy: number } | null;
  delivery: { at: number } | null;
  reveal: { keyMatches: boolean; commitmentMatch: boolean; schemaValid: boolean } | null;
  receipt: (NonNullable<RuleInput['receipt']> & { receivedAt: number; commitmentMatched: boolean }) | null;
  /** Time of the newest board block that has been read. Absence is only a fact up to here. */
  chainSeenUntil: number;
  revealWindowSec: number;
  /** Tolerance between block time and wall clocks. */
  clockSkewMs: number;
}

/** The seller always has the full SLA after settlement, even when the buyer paid late. */
export function dueOf(i: { settledAt: number; slaSeconds: number; deliverBy: number }): number {
  return Math.max(i.deliverBy, i.settledAt + i.slaSeconds * 1000);
}

export function decideV2(i: RuleInputV2): Decision {
  const flags = rapidOutflow(i) ? ['RAPID_OUTFLOW'] : []; // context only
  let deadline: number | null = null;
  const out = (verdict: Verdict, rule: string): Decision => ({ verdict, flags, rule, deadline });

  if (i.status === 'payment-failed') return out('PAYMENT_FAILED', 'P1: HSP status is payment-failed');
  if (i.settledAt === null) return out('PENDING_PAYMENT', 'P2: payment not settled');

  const c = i.commitment;
  if (!c || c.committedAt > i.settledAt + i.clockSkewMs) {
    if (!c && i.chainSeenUntil < i.settledAt) return out('AWAITING_DELIVERY', '2: chain not read up to the payment yet');
    return out('NO_COMMITMENT', '1: no matching on-chain commitment before payment');
  }
  const due = dueOf({ settledAt: i.settledAt, slaSeconds: i.slaSeconds, deliverBy: c.deliverBy });
  deadline = due + i.graceSec * 1000;
  const d = i.delivery && i.delivery.at <= deadline ? i.delivery : null;
  if (i.delivery && i.delivery.at > due) flags.push('LATE_DELIVERY');
  if (!d) {
    if (i.now <= deadline) return out('AWAITING_DELIVERY', '2: deadline not reached');
    if (i.chainSeenUntil <= deadline) return out('AWAITING_DELIVERY', '2: chain not read up to the deadline yet');
    return out('NON_DELIVERY_PROVEN', '3: no delivery on the board by the deadline');
  }
  // A key that does not open the ciphertext counts as no reveal.
  if (i.reveal?.keyMatches) {
    return i.reveal.commitmentMatch && i.reveal.schemaValid
      ? out('DELIVERY_VALID_PROVEN', '4: revealed payload matches the commitment and the terms')
      : out('INVALID_DELIVERY_PROVEN', '4: revealed payload does not match the commitment or the terms');
  }
  const r = i.receipt?.sigValid && i.receipt.termsMatch ? i.receipt : null;
  if (r?.outcome === 'DELIVERED') {
    return r.commitmentMatched
      ? out('COMPLETED', '7: on-chain delivery, and the buyer signed that it matches the commitment')
      : out('INSUFFICIENT_EVIDENCE', '7: the receipt does not confirm the commitment');
  }
  // A complaint signed before the delivery says nothing about it.
  if (r && r.signedAt > d.at + i.clockSkewMs) {
    if (r.outcome === 'NOT_DELIVERED') return out('BUYER_CLAIM_CONTRADICTED', '6: buyer signed NOT_DELIVERED, but the delivery is on the board');
    if (i.now <= r.receivedAt + i.revealWindowSec * 1000) return out('DISPUTE_AWAITING_REVEAL', '5: buyer signed INVALID_DELIVERY; the seller may reveal');
    return out('INVALID_DELIVERY_PRESUMED', '5: the seller did not reveal in time');
  }
  return out('DELIVERED_ONCHAIN', r ? '8: on-chain delivery; the buyer complaint is older' : '8: on-chain delivery, no buyer receipt');
}
