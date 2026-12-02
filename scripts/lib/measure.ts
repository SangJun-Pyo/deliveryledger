/** Fee in wei including the L2's L1 data fee, from a raw transaction receipt. */
export function feeOf(r: { gasUsed: string; effectiveGasPrice: string; l1Fee?: string | null }): { gas: bigint; wei: bigint } {
  const gas = BigInt(r.gasUsed);
  return { gas, wei: gas * BigInt(r.effectiveGasPrice) + BigInt(r.l1Fee ?? 0) };
}

export interface LatencyInput { createdAt: string; committedAt: string | null; settledAt: string | null; postedAt: string | null; readAt: string | null; submittedAt?: string | null }
/** hsp: from the buyer's submit_payment to the ledger seeing payment-safe (no human approval inside). */
export interface Latency { commit: number | null; settle: number | null; post: number | null; decrypt: number | null; hsp: number | null }
const gap = (a: string | null, b: string | null) => (a && b ? (Date.parse(b) - Date.parse(a)) / 1000 : null);
/** Seconds per segment, from timestamps recorded on one machine; null when an end is missing. */
export function latencyOf(i: LatencyInput): Latency {
  return { commit: gap(i.createdAt, i.committedAt), settle: gap(i.committedAt, i.settledAt), post: gap(i.settledAt, i.postedAt), decrypt: gap(i.postedAt, i.readAt), hsp: gap(i.submittedAt ?? null, i.settledAt) };
}
export const median = (xs: (number | null)[]): number | null => {
  const s = xs.filter((x): x is number => x !== null).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
