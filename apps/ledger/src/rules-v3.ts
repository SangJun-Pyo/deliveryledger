import { rapidOutflow, type Decision, type Verdict } from './rules.ts';
import { dueOf, type RuleInputV2 } from './rules-v2.ts';

/** Addendum B §B1: a verdict names exactly the fact that was verified. Pure; all times are in milliseconds. */
export const RULE_VERSION_3 = 3;

/** Anyone can repeat an opening from public data: a key the seller revealed, a proof by the buyer, or a posting that cannot be opened at all. */
export interface Opening { by: 'seller reveal' | 'buyer proof' | 'malformed posting'; commitmentMatch: boolean; schemaValid: boolean }
export interface RuleInputV3 extends Omit<RuleInputV2, 'reveal' | 'revealWindowSec'> { opening: Opening | null }

export function decideV3(i: RuleInputV3): Decision {
  const flags = rapidOutflow(i) ? ['RAPID_OUTFLOW'] : []; // context only
  let deadline: number | null = null;
  const out = (verdict: Verdict, rule: string): Decision => ({ verdict, flags, rule, deadline });

  if (i.status === 'payment-failed') return out('PAYMENT_FAILED', 'P1: HSP status is payment-failed');
  if (i.settledAt === null) return out('PENDING_PAYMENT', 'P2: payment not settled');
  const c = i.commitment;
  if (!c || c.committedAt > i.settledAt + i.clockSkewMs) {
    if (!c && i.chainSeenUntil < i.settledAt) return out('AWAITING_DELIVERY', 'P4: chain not read up to the payment yet');
    return out('NO_COMMITMENT', 'P3: no matching on-chain commitment before payment');
  }
  const due = dueOf({ settledAt: i.settledAt, slaSeconds: i.slaSeconds, deliverBy: c.deliverBy });
  deadline = due + i.graceSec * 1000;
  const posted = i.delivery && i.delivery.at <= deadline ? i.delivery : null;
  if (i.delivery && i.delivery.at > due) flags.push('LATE_POST');
  if (!posted) {
    if (i.now <= deadline) return out('AWAITING_DELIVERY', 'P4: deadline not reached');
    if (i.chainSeenUntil <= deadline) return out('AWAITING_DELIVERY', 'P4: chain not read up to the deadline yet');
    return out('NOT_POSTED_BY_DEADLINE', '1: nothing posted on the board by the deadline');
  }
  const r = i.receipt?.sigValid && i.receipt.termsMatch ? i.receipt : null;
  // A complaint signed before the post says nothing about it.
  const complaint = r && r.outcome !== 'DELIVERED' && r.signedAt > posted.at + i.clockSkewMs ? r : null;
  if (i.opening) {
    if (i.opening.commitmentMatch && i.opening.schemaValid) {
      if (complaint) flags.push('BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD');
      return out('COMMITTED_PAYLOAD_VERIFIED', `2: opened by ${i.opening.by}; the payload matches the commitment and the terms`);
    }
    return out('COMMITTED_PAYLOAD_MISMATCH', i.opening.by === 'malformed posting' ? '2: the posting cannot be opened by anyone, so it is not the committed payload' : `2: opened by ${i.opening.by}; the payload does not match the commitment or the terms`);
  }
  if (complaint) return out('POSTED_ONCHAIN_DISPUTED', `3: posted; the buyer signed ${complaint.outcome}; nobody has opened it publicly`);
  if (r?.outcome === 'DELIVERED' && r.commitmentMatched) return out('COMPLETED', '4: posted, and the buyer signed that it matches the commitment');
  return out('POSTED_ONCHAIN', r && r.outcome !== 'DELIVERED' ? '5: posted; the buyer complaint is older' : '5: posted, no receipt that confirms the commitment');
}
