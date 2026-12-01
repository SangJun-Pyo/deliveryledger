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

export const VERDICTS: Record<string, { label: string; tone: 'good' | 'critical' | 'warning' | 'neutral'; icon: string; hint: string }> = {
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
