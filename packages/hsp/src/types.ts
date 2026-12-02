export const REQUIRED_TOOLS = [
  'get_chain_config', 'create_order', 'get_order', 'prepare_payment',
  'finalize_payment', 'estimate_fee', 'submit_payment', 'query_payment',
] as const;

export type Hex = `0x${string}`;
export type Protocol = 'eip3009' | 'permit2';

/** Normalized view; a field is undefined when absent OR ambiguous in `raw`. */
export interface ChainConfig {
  network?: string;
  chainId?: number;
  tokenAddress?: Hex;
  coin?: string;
  decimals?: number;
  paymentProtocol?: Protocol;
  ambiguous: string[];
  raw: unknown;
  simulated: boolean;
}

/** Which enabled token to pay with, when get_chain_config lists several: chain id and exact symbol. */
export interface PaySelection { chainId: number; symbol: string }

export interface CreateOrderInput {
  merchantName: string;
  payTo: Hex;
  cartMandate: Record<string, unknown>;
}

export interface CreatedOrder {
  flowId: string;
  paymentRequestId: string;
  paymentUrl: string | null;
  raw: unknown;
  simulated: boolean;
}

/** HSP values are kept exactly as returned. */
export interface PreparedPayment {
  eip712: unknown;
  cartHash: unknown;
  paymentPayload: unknown;
  paymentMandateContents: unknown;
  tokenTotalRaw: string;
  quoteExpiresAt: string | number | null;
  payTo: string;
  payer: string;
  paymentRequestId: string;
  raw: unknown;
  simulated: boolean;
}

export interface PaymentStatus {
  /** null = HSP did not return a recognizable status ("unavailable"). */
  status: string | null;
  statusReason: string | null;
  txHash: string | null;
  attributionVerified: boolean | null;
  gasFeeAdvanced: boolean | null;
  raw: unknown;
  simulated: boolean;
}

export interface HspClient {
  readonly simulated: boolean;
  listTools(): Promise<string[]>;
  getChainConfig(): Promise<ChainConfig>;
  createOrder(input: CreateOrderInput): Promise<CreatedOrder>;
  getOrder(flowId: string): Promise<unknown>;
  preparePayment(input: { flowId: string; payer: Hex; protocol: Protocol }): Promise<PreparedPayment>;
  finalizePayment(input: { signature: Hex; prepared: PreparedPayment }): Promise<{ paymentMandateJson: unknown }>;
  submitPayment(paymentMandateJson: unknown): Promise<{ status: string | null; raw: unknown }>;
  queryPayment(input: { flowId?: string; paymentRequestId?: string }): Promise<PaymentStatus>;
  close(): Promise<void>;
}

/** The server answered and rejected the call. */
export class HspToolError extends Error {
  readonly tool: string;
  readonly code: string | null;
  constructor(tool: string, code: string | null, detail: string) {
    super(`HSP tool ${tool} failed${code ? ` (${code})` : ''}: ${detail}`);
    this.tool = tool;
    this.code = code;
  }
}
/** Endpoint refused this machine; do not retry. */
export class HspBlockedError extends Error {}
/** Arguments or results do not match expectations: nothing was sent, or the result is unusable. */
export class HspSchemaError extends Error {}

export const TERMINAL = new Set(['payment-safe', 'payment-finalized', 'payment-failed']);
export const SETTLED = new Set(['payment-safe', 'payment-finalized']);
