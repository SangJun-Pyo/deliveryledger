import { z } from 'zod';
import { timestamp } from './schemas.ts';

const base = { id: z.uuid(), flowId: z.string().min(1), at: timestamp, induced: z.boolean().default(false), data: z.record(z.string(), z.unknown()).default({}) };

export const sellerEventSchema = z.object({
  ...base,
  type: z.enum(['ORDER_CREATED', 'PAYMENT_OBSERVED', 'DELIVERY_SERVED', 'DELIVERY_FAILED', 'BOARD_COMMITTED', 'BOARD_DELIVERED', 'BOARD_REVEALED', 'BOARD_ERROR', 'UPSTREAM_TRANSFER_SENT', 'UPSTREAM_TRANSFER_FAILED']),
  sellerId: z.string().min(1),
  simulated: z.boolean(),
});
export type SellerEvent = z.infer<typeof sellerEventSchema>;

export const buyerEventSchema = z.object({
  ...base,
  type: z.enum(['POLICY_DECISION', 'APPROVAL', 'SIGNED', 'PAYMENT_SUBMITTED', 'PAYMENT_SETTLED', 'DELIVERY_ATTEMPT', 'BOARD_DELIVERY_READ', 'BOARD_PROOF', 'DEMO_FALSE_CLAIM', 'REPORTING_OFF']),
  simulated: z.boolean(),
});
export type BuyerEvent = z.infer<typeof buyerEventSchema>;

export const heartbeatSchema = z.object({ agent: z.string().min(1), ts: timestamp, simulated: z.boolean() });
