import type { Address } from 'viem';
import { deliveredQuoteSchema, verifyCanonical, type QuoteRequest } from '@dl/shared';

export interface QuoteExpectation {
  flowId: string;
  request: QuoteRequest;
  termsHash: string;
  seller: Address;
  paidAt: number;
  now: number;
}

/** Returns every reason the delivery does not match what was bought; empty means valid. */
export async function validateQuote(payload: unknown, x: QuoteExpectation): Promise<string[]> {
  const parsed = deliveredQuoteSchema.safeParse(payload);
  if (!parsed.success) return [`malformed: ${parsed.error.issues.map((i) => i.path.join('.') || 'body').join(', ')}`];
  const q = parsed.data;
  const bad: string[] = [];
  if (q.flowId !== x.flowId) bad.push('flowId mismatch');
  if (q.from !== x.request.from || q.to !== x.request.to) bad.push('currency pair mismatch');
  if (q.amount !== x.request.amount) bad.push('amount mismatch');
  const quotedAt = Date.parse(q.quotedAt);
  if (quotedAt < x.paidAt - 5000) bad.push('quotedAt before payment');
  if (quotedAt > x.now) bad.push('quotedAt in the future');
  if (Date.parse(q.validUntil) <= x.now) bad.push('quote expired');
  if (q.termsHash !== x.termsHash) bad.push('termsHash mismatch');
  // Signed over the payload exactly as received, so extra fields are covered too.
  const { sellerSig, ...signed } = payload as Record<string, unknown>;
  if (!(await verifyCanonical(x.seller, signed, sellerSig as `0x${string}`))) bad.push('sellerSig does not match the seller identity');
  return bad;
}
