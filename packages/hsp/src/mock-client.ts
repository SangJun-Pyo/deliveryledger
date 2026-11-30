import { randomUUID } from 'node:crypto';
import { recoverTypedDataAddress } from 'viem';
import { parseChainConfig, parsePrepared, parseStatus } from './fields.ts';
import type { LogFn } from './log.ts';
import { HspToolError, REQUIRED_TOOLS, type CreateOrderInput, type HspClient, type Hex, type PreparedPayment, type Protocol } from './types.ts';

const TOKEN = '0x00000000000000000000000000000000000000aa' as const;
const CHAIN_ID = 11155111;

export interface MockOptions {
  log?: LogFn;
  outcome?: 'finalized' | 'failed';
  /** Number of upcoming submit calls to reject with Gateway error 30043. */
  expireSubmits?: number;
  quoteTtlMs?: number;
}

/**
 * Offline stand-in for development and tests; never used in the demo.
 * Every record carries simulated:true, and it never invents a tx hash or an attribution result.
 */
export class MockHspClient implements HspClient {
  readonly simulated = true;
  private readonly opts: MockOptions;
  private orders = new Map<string, { input: CreateOrderInput; prId: string; polls: number; submitted: boolean; valueRaw: string }>();

  constructor(opts: MockOptions = {}) {
    this.opts = { ...opts };
  }

  private rec(tool: string, args: unknown, response: unknown) {
    this.opts.log?.({ kind: 'mock', simulated: true, tool, args, response });
  }
  private order(flowId: string) {
    const o = this.orders.get(flowId);
    if (!o) throw new HspToolError('mock', 'not_found', `unknown flow_id ${flowId}`);
    return o;
  }

  async listTools(): Promise<string[]> {
    return [...REQUIRED_TOOLS];
  }

  async getChainConfig() {
    const raw = {
      simulated: true, network: `eip155:${CHAIN_ID}`, chain_id: CHAIN_ID, token_address: TOKEN,
      symbol: 'USDC', decimals: 6, payment_protocol: 'eip3009',
    };
    this.rec('get_chain_config', {}, raw);
    return parseChainConfig(raw, true);
  }

  async createOrder(input: CreateOrderInput) {
    const flowId = `mock-flow-${randomUUID()}`;
    const prId = `mock-pr-${randomUUID()}`;
    const contents = input.cartMandate.contents as { payment_request: { details: { total: { amount: { value: string } } } } };
    const valueRaw = String(Math.round(Number(contents.payment_request.details.total.amount.value) * 1e6));
    this.orders.set(flowId, { input, prId, polls: 0, submitted: false, valueRaw });
    const raw = { simulated: true, flow_id: flowId, payment_request_id: prId };
    this.rec('create_order', input, raw);
    return { flowId, paymentRequestId: prId, paymentUrl: null, raw, simulated: true };
  }

  async getOrder(flowId: string) {
    return { simulated: true, flow_id: flowId, payment_request_id: this.order(flowId).prId };
  }

  async preparePayment({ flowId, payer }: { flowId: string; payer: Hex; protocol: Protocol }) {
    const o = this.order(flowId);
    const now = Date.now();
    const raw = {
      simulated: true,
      eip712: {
        domain: { name: 'USDC', version: '2', chainId: CHAIN_ID, verifyingContract: TOKEN },
        types: {
          TransferWithAuthorization: [
            { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
            { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
          ],
        },
        primaryType: 'TransferWithAuthorization',
        message: {
          from: payer, to: o.input.payTo, value: o.valueRaw, validAfter: '0',
          validBefore: String(Math.floor(now / 1000) + 300), nonce: `0x${randomUUID().replaceAll('-', '').padStart(64, '0')}`,
        },
      },
      cart_hash: 'mock-cart-hash',
      token_total_raw: o.valueRaw,
      quote_expires_at: new Date(now + (this.opts.quoteTtlMs ?? 300_000)).toISOString(),
      pay_to: o.input.payTo,
      payer,
      payment_request_id: o.prId,
      payment_payload: { mock: true, flowId },
      payment_mandate_contents: { mock: true, payment_request_id: o.prId },
    };
    this.rec('prepare_payment', { flowId, payer }, raw);
    return parsePrepared(raw, true);
  }

  async finalizePayment({ signature, prepared }: { signature: Hex; prepared: PreparedPayment }) {
    const typed = prepared.eip712 as Parameters<typeof recoverTypedDataAddress>[0];
    const signer = await recoverTypedDataAddress({ ...typed, signature });
    if (signer.toLowerCase() !== prepared.payer.toLowerCase()) throw new HspToolError('finalize_payment', 'bad_signature', 'signer is not payer');
    const out = { paymentMandateJson: { mock: true, flowId: (prepared.paymentPayload as { flowId: string }).flowId, signature } };
    this.rec('finalize_payment', { signature }, out);
    return out;
  }

  async submitPayment(mandate: unknown) {
    const { flowId } = mandate as { flowId: string };
    if ((this.opts.expireSubmits ?? 0) > 0) {
      this.opts.expireSubmits!--;
      throw new HspToolError('submit_payment', '30043', 'quote expired (mock)');
    }
    const o = this.order(flowId);
    if (o.submitted) throw new HspToolError('submit_payment', 'duplicate', 'already submitted');
    o.submitted = true;
    const raw = { simulated: true, status: 'payment-submitted' };
    this.rec('submit_payment', mandate, raw);
    return { status: raw.status, raw };
  }

  async queryPayment({ flowId, paymentRequestId }: { flowId?: string; paymentRequestId?: string }) {
    const id = flowId ?? [...this.orders].find(([, o]) => o.prId === paymentRequestId)?.[0] ?? '';
    const o = this.order(id);
    const steps = this.opts.outcome === 'failed'
      ? ['payment-submitted', 'payment-failed']
      : ['payment-submitted', 'payment-processing', 'payment-safe', 'payment-finalized'];
    const status = o.submitted ? steps[Math.min(o.polls++, steps.length - 1)] : undefined;
    const raw = {
      simulated: true, flow_id: id,
      payment: { status, status_reason: status === 'payment-failed' ? 'mock failure' : '', tx_signature: '' },
    };
    this.rec('query_payment', { flowId: id }, raw);
    return parseStatus(raw, true);
  }

  async close() {}
}
