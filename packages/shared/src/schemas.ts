import { z } from 'zod';

const hexOf = (pattern: RegExp, label: string) =>
  z.custom<`0x${string}`>((v) => typeof v === 'string' && pattern.test(v), label);
export const hex = hexOf(/^0x[0-9a-fA-F]+$/, 'hex string');
export const hash32 = hexOf(/^0x[0-9a-fA-F]{64}$/, '32-byte hash');
export const address = hexOf(/^0x[0-9a-fA-F]{40}$/, 'address');
export const timestamp = z.iso.datetime({ offset: true });
const currency = z.string().regex(/^[A-Z]{3}$/);

export const quoteRequestSchema = z.object({ from: currency, to: currency, amount: z.number().positive() });
export type QuoteRequest = z.infer<typeof quoteRequestSchema>;

export const termsSchema = z.object({
  sku: z.string().min(1),
  priceUsd: z.number().positive(),
  slaSeconds: z.number().int().positive(),
  requestHash: hash32,
  sellerId: z.string().min(1),
  payTo: address,
  // Chain witness (addendum A): present when the seller commits to its payload before payment.
  buyer: address.optional(),
  buyerPubKey: hex.optional(),
  commitment: hash32.optional(),
  /** Unix seconds. */
  deliverBy: z.number().int().positive().optional(),
});
export type Terms = z.infer<typeof termsSchema>;

export const deliveredQuoteSchema = quoteRequestSchema.extend({
  flowId: z.string().min(1),
  rate: z.number().positive(),
  recipientGets: z.number().positive(),
  quotedAt: timestamp,
  validUntil: timestamp,
  source: z.string(),
  termsHash: hash32,
  sellerSig: hex,
});
export type DeliveredQuote = z.infer<typeof deliveredQuoteSchema>;

export const deliveryAttemptSchema = z.object({
  n: z.number().int().positive(),
  httpStatus: z.number().int().nullable(),
  latencyMs: z.number().nonnegative(),
  error: z.string().nullable(),
  at: timestamp,
});

export const receiptBodySchema = z.object({
  flowId: z.string().min(1),
  paymentRequestId: z.string().min(1),
  termsHash: hash32,
  outcome: z.enum(['DELIVERED', 'NOT_DELIVERED', 'INVALID_DELIVERY']),
  deliveredPayloadHash: hash32.nullable(),
  attempts: z.array(deliveryAttemptSchema),
  boardDeliveryTx: hash32.nullable().optional(),
  ciphertextHash: hash32.nullable().optional(),
  commitmentMatched: z.boolean().optional(),
  signedAt: timestamp,
});
export type ReceiptBody = z.infer<typeof receiptBodySchema>;
export const signedReceiptSchema = receiptBodySchema.extend({ buyerSig: hex });
export type SignedReceipt = z.infer<typeof signedReceiptSchema>;
