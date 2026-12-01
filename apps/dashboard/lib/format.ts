export const NA = 'unavailable';
export const short = (v: string | null | undefined, head = 10, tail = 6) => (!v ? NA : v.length <= head + tail + 1 ? v : `${v.slice(0, head)}…${v.slice(-tail)}`);

export const time = (iso: string | null | undefined) =>
  !iso ? NA : new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso));

/** Exact decimal rendering of raw token units; falls back to raw units when decimals are unknown. */
export function amount(raw: string | null | undefined, decimals: number | null): string {
  if (raw === null || raw === undefined) return NA;
  if (decimals === null) return `${raw} raw`;
  const s = raw.padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals);
  const frac = decimals ? s.slice(-decimals).replace(/0+$/, '') : '';
  return `${whole}.${frac.padEnd(2, '0')}`;
}

export function sharePct(parts: string[], total: string | null | undefined): number | null {
  if (!total || BigInt(total) === 0n) return null;
  return Number((parts.reduce((sum, p) => sum + BigInt(p), 0n) * 1000n) / BigInt(total)) / 10;
}

export const txUrl = (explorers: Record<string, string>, chainId: number | null, tx: string | null | undefined) =>
  chainId !== null && tx && explorers[chainId] ? `${explorers[chainId]!.replace(/\/$/, '')}/tx/${tx}` : null;

/** Plain words for recorded values; the raw value stays in the title. */
export const OUTCOMES: Record<string, string> = { DELIVERED: 'Buyer said: delivered', NOT_DELIVERED: 'Buyer said: not delivered', INVALID_DELIVERY: 'Buyer said: not what was promised' };
export const STATUSES: Record<string, string> = {
  'payment-required': 'Not paid yet', 'payment-submitted': 'Submitted', 'payment-verified': 'Verified', 'payment-processing': 'Processing', 'payment-included': 'In a block',
  'payment-safe': 'Settled (safe)', 'payment-finalized': 'Settled (final)', 'payment-failed': 'Failed',
};

/** The glossary behind every badge: what a verdict shows, and what it does not. */
export const GLOSSARY: Record<string, { proven: string; notProven: string }> = {
  NOT_POSTED_BY_DEADLINE: { proven: 'No delivery was posted on the DeliveryBoard by the deadline; every block up to it was read.', notProven: 'That nothing was sent off-chain.' },
  POSTED_ONCHAIN: { proven: 'A ciphertext was posted by the deadline.', notProven: 'That the buyer read it, or that it opens.' },
  POSTED_ONCHAIN_DISPUTED: { proven: 'A ciphertext was posted, and the buyer signed a complaint afterwards. Nobody has opened it publicly.', notProven: 'Who is right. Nothing follows automatically.' },
  COMMITTED_PAYLOAD_VERIFIED: { proven: 'The posted ciphertext opens to a payload that matches the commitment made before payment and fits the terms.', notProven: 'That the buyer agent read it, or that the data is good.' },
  COMMITTED_PAYLOAD_MISMATCH: { proven: 'What was posted is not the committed payload, or does not fit the terms.', notProven: 'Why.' },
  COMPLETED: { proven: 'The buyer signed that the delivery matches. Under rule version 3 it was also posted on-chain by the deadline.', notProven: 'That the data is good.' },
  NO_COMMITMENT: { proven: 'No matching commitment was on-chain before the payment settled.', notProven: 'Whether anything was delivered.' },
  INSUFFICIENT_EVIDENCE: { proven: 'The records do not decide the case.', notProven: 'Delivery or non-delivery.' },
  NON_DELIVERY_SUSPECTED: { proven: 'The buyer recorded no valid delivery.', notProven: 'That the buyer is right.' },
  PAYMENT_FAILED: { proven: 'HSP reported a failed payment.', notProven: 'Why.' },
};
export const explain = (verdict: string): string => {
  const g = GLOSSARY[verdict];
  return g ? `Proven: ${g.proven} Not proven: ${g.notProven}` : VERDICTS[verdict]?.hint ?? '';
};

export const VERDICTS: Record<string, { label: string; tone: 'good' | 'critical' | 'warning' | 'neutral'; icon: string; hint: string }> = {
  NOT_POSTED_BY_DEADLINE: { label: 'Not posted by deadline', tone: 'critical', icon: '✕', hint: 'Paid, and nothing was posted on the DeliveryBoard by the deadline. Review.' },
  POSTED_ONCHAIN: { label: 'Posted on-chain', tone: 'good', icon: '✓', hint: 'A ciphertext was posted by the deadline. There is no receipt that confirms its content.' },
  POSTED_ONCHAIN_DISPUTED: { label: 'Posted, disputed', tone: 'warning', icon: '!', hint: 'Posted, and the buyer disputes it. Nobody has opened it publicly. Review.' },
  COMMITTED_PAYLOAD_VERIFIED: { label: 'Committed payload verified', tone: 'good', icon: '✓', hint: 'Opened publicly: the payload matches the commitment made before payment.' },
  COMMITTED_PAYLOAD_MISMATCH: { label: 'Committed payload mismatch', tone: 'critical', icon: '✕', hint: 'What was posted is not what the seller committed to before payment. Review.' },
  COMPLETED: { label: 'Completed', tone: 'good', icon: '✓', hint: 'The buyer signed for a delivery that matches the terms.' },
  NON_DELIVERY_SUSPECTED: { label: 'Non-delivery suspected', tone: 'critical', icon: '✕', hint: 'Paid, but the buyer records no valid delivery. Review.' },
  INSUFFICIENT_EVIDENCE: { label: 'Insufficient evidence', tone: 'warning', icon: '?', hint: 'Not enough buyer-side evidence. Confirm the receipt first.' },
  NON_DELIVERY_PROVEN: { label: 'Non-delivery proven', tone: 'critical', icon: '✕', hint: 'Paid, and nothing was posted on the DeliveryBoard by the deadline. Review.' },
  DELIVERED_ONCHAIN: { label: 'Delivered on-chain', tone: 'good', icon: '✓', hint: 'The delivery is on the DeliveryBoard. The buyer has not signed a receipt about it.' },
  BUYER_CLAIM_CONTRADICTED: { label: 'Buyer claim contradicted', tone: 'warning', icon: '!', hint: 'The buyer signed NOT_DELIVERED, but a delivery is on the DeliveryBoard. Review the claim.' },
  DISPUTE_AWAITING_REVEAL: { label: 'Dispute: awaiting reveal', tone: 'warning', icon: '…', hint: 'The buyer disputes the content. The seller can reveal the key so that anyone can check.' },
  DELIVERY_VALID_PROVEN: { label: 'Valid delivery proven', tone: 'good', icon: '✓', hint: 'The revealed payload matches the commitment made before payment.' },
  INVALID_DELIVERY_PROVEN: { label: 'Invalid delivery proven', tone: 'critical', icon: '✕', hint: 'The revealed payload does not match the commitment or the terms. Review.' },
  INVALID_DELIVERY_PRESUMED: { label: 'Invalid delivery presumed', tone: 'critical', icon: '✕', hint: 'The buyer disputes the content and the seller did not reveal the key in time. Review.' },
  NO_COMMITMENT: { label: 'No commitment', tone: 'warning', icon: '!', hint: 'Paid without a matching on-chain commitment. The buyer policy should have refused.' },
  PAYMENT_FAILED: { label: 'Payment failed', tone: 'neutral', icon: '–', hint: 'HSP reported that the payment failed.' },
  AWAITING_DELIVERY: { label: 'Awaiting delivery', tone: 'neutral', icon: '…', hint: 'Settled; the deadline has not passed.' },
  PENDING_PAYMENT: { label: 'Pending payment', tone: 'neutral', icon: '…', hint: 'The payment has not settled.' },
};
