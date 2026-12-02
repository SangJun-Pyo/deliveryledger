import { isAddress, isAddressEqual, recoverTypedDataAddress, type Address, type LocalAccount, type TypedDataDefinition } from 'viem';
import type { UsableChain } from './cart.ts';
import type { LogFn } from './log.ts';
import {
  HspBlockedError, HspSchemaError, HspToolError, TERMINAL,
  type HspClient, type Hex, type PaymentStatus, type PreparedPayment,
} from './types.ts';

const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';

export interface ApprovalRequest { stage: 'sign' | 'submit'; payTo: string; payer: string; tokenTotalRaw: string }
/** Hard cap for one order: the price plus 20% for fees, in raw token units. */
export function rawCap(priceUsd: number, decimals: number | undefined, fallback: bigint): bigint {
  return decimals === undefined ? fallback : BigInt(Math.ceil(priceUsd * 120)) * 10n ** BigInt(decimals) / 100n;
}

export interface PayOptions {
  client: HspClient;
  account: LocalAccount;
  chain: UsableChain;
  flowId: string;
  paymentRequestId: string;
  payTo: Hex;
  maxRaw: bigint;
  approve: (r: ApprovalRequest) => Promise<boolean>;
  /** "submitting" fires BEFORE submit_payment, so a crash is recovered by querying instead of paying twice. */
  onStage: (stage: 'prepared' | 'submitting' | 'submitted') => void;
  log: LogFn;
}

interface Eip712 {
  domain: Record<string, unknown>;
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
}

function asEip712(v: unknown): Eip712 {
  const o = typeof v === 'string' ? JSON.parse(v) : v;
  if (!o || typeof o !== 'object' || !o.domain || !o.types || !o.primaryType || !o.message) throw new HspSchemaError('eip712 is incomplete');
  return o as Eip712;
}

const addr = (v: unknown): v is Address => typeof v === 'string' && isAddress(v, { strict: false });
const same = (a: unknown, b: string) => addr(a) && addr(b) && isAddressEqual(a, b);

function toBig(v: unknown): bigint | null {
  return typeof v === 'number' || (typeof v === 'string' && /^(\d+|0x[0-9a-fA-F]+)$/.test(v)) ? BigInt(v) : null;
}

/** Checks that what we are about to sign is exactly the payment we intended. */
export function checkPrepared(
  p: PreparedPayment,
  o: Pick<PayOptions, 'chain' | 'payTo' | 'maxRaw' | 'paymentRequestId'> & { payer: Address },
): void {
  const must = (ok: boolean, why: string) => {
    if (!ok) throw new HspSchemaError(`Refusing to sign: ${why}`);
  };
  must(p.paymentRequestId === o.paymentRequestId, 'payment_request_id differs from the order');
  must(same(p.payer, o.payer), 'payer is not our wallet');
  must(same(p.payTo, o.payTo), 'pay_to is not the expected seller');
  const total = BigInt(p.tokenTotalRaw);
  must(total > 0n && total <= o.maxRaw, `token_total_raw ${total} is outside the cap ${o.maxRaw}`);

  const t = asEip712(p.eip712);
  must(toBig(t.domain.chainId) === BigInt(o.chain.chainId), 'EIP-712 chainId differs from get_chain_config');
  if (o.chain.paymentProtocol === 'eip3009') {
    must(['TransferWithAuthorization', 'ReceiveWithAuthorization'].includes(t.primaryType), `unexpected primaryType ${t.primaryType}`);
    must(same(t.domain.verifyingContract, o.chain.tokenAddress), 'verifyingContract is not the configured token');
    must(same(t.message.from, o.payer), 'message.from is not our wallet');
    must(same(t.message.to, p.payTo), 'message.to is not pay_to');
    must(toBig(t.message.value) === total, 'message.value differs from token_total_raw');
  } else {
    const permitted = t.message.permitted as { token?: unknown; amount?: unknown } | undefined;
    must(t.primaryType.startsWith('Permit'), `unexpected primaryType ${t.primaryType}`);
    must(same(t.domain.verifyingContract, PERMIT2), 'verifyingContract is not Permit2');
    must(same(permitted?.token, o.chain.tokenAddress), 'permitted token is not the configured token');
    must(toBig(permitted?.amount) === total, 'permitted amount differs from token_total_raw');
    // x402 binds the recipient in the witness; without it the spender could redirect the funds.
    must(same((t.message.witness as { to?: unknown } | undefined)?.to, p.payTo), 'witness.to is not pay_to');
  }
}

export function quoteExpiryMs(v: string | number | null, preparedAt: number): number {
  const local = preparedAt + 5 * 60_000;
  if (v === null) return local;
  if (typeof v === 'number' || /^\d+$/.test(v)) return Number(v) < 1e12 ? Number(v) * 1000 : Number(v);
  const t = Date.parse(v);
  return Number.isNaN(t) ? local : t;
}

export async function signExact(account: LocalAccount, raw: unknown): Promise<Hex> {
  const t = asEip712(raw);
  // When types omit EIP712Domain viem derives it and skips a string chainId; the hashed value itself is unchanged.
  const domain = t.types.EIP712Domain ? t.domain : { ...t.domain, chainId: Number(t.domain.chainId) };
  const def = { ...t, domain } as unknown as TypedDataDefinition;
  const signature = await account.signTypedData(def);
  const signer = await recoverTypedDataAddress({ ...def, signature } as Parameters<typeof recoverTypedDataAddress>[0]);
  if (!isAddressEqual(signer, account.address)) throw new Error('Local signature check failed');
  return signature;
}

const isQuoteExpired = (e: unknown) => e instanceof HspToolError && e.code === '30043';

/** prepare → check → approve → sign → finalize → approve → submit. Re-prepares (new quote, new signature) on expiry. */
export async function payOrder(o: PayOptions): Promise<void> {
  // Live create_order description: "after the order is created, call get_order with flow_id before signing".
  await o.client.getOrder(o.flowId);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const preparedAt = Date.now();
    const p = await o.client.preparePayment({ flowId: o.flowId, payer: o.account.address, protocol: o.chain.paymentProtocol });
    checkPrepared(p, { ...o, payer: o.account.address });
    o.onStage('prepared');
    const expired = () => Date.now() >= quoteExpiryMs(p.quoteExpiresAt, preparedAt);
    const ask = async (stage: 'sign' | 'submit') => {
      const req = { stage, payTo: p.payTo, payer: p.payer, tokenTotalRaw: p.tokenTotalRaw };
      const approved = await o.approve(req);
      o.log({ kind: 'approval', simulated: o.client.simulated, flowId: o.flowId, ...req, approved });
      if (!approved) throw new Error(`Not approved at stage "${stage}"; nothing was submitted`);
    };
    const requote = () => o.log({ kind: 'quote_expired', simulated: o.client.simulated, flowId: o.flowId, attempt });

    await ask('sign');
    if (expired()) { requote(); continue; }
    const signature = await signExact(o.account, p.eip712);
    o.log({ kind: 'signed', simulated: o.client.simulated, flowId: o.flowId, cartHash: p.cartHash, signature });
    let mandate: unknown;
    try {
      mandate = (await o.client.finalizePayment({ signature, prepared: p })).paymentMandateJson;
    } catch (e) {
      if (isQuoteExpired(e)) { requote(); continue; }
      throw e;
    }
    await ask('submit');
    if (expired()) { requote(); continue; }
    o.onStage('submitting');
    try {
      await o.client.submitPayment(mandate);
    } catch (e) {
      // Only an explicit "quote expired" rejection proves nothing was taken; anything else must be queried.
      if (isQuoteExpired(e)) { o.onStage('prepared'); requote(); continue; }
      throw e;
    }
    o.onStage('submitted');
    return;
  }
  throw new Error('Quote expired three times; order is kept, run again to re-prepare');
}

export interface PollOptions {
  intervalMs?: number;
  pendingAfterMs?: number;
  maxConsecutiveErrors?: number;
  onUpdate?: (s: PaymentStatus, pending: boolean) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Polls until a stop status. Never creates or resubmits anything. */
export async function pollPayment(client: HspClient, flowId: string, o: PollOptions = {}): Promise<PaymentStatus> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const start = now();
  let errors = 0;
  for (;;) {
    try {
      const s = await client.queryPayment({ flowId });
      errors = 0;
      const done = s.status !== null && TERMINAL.has(s.status);
      o.onUpdate?.(s, !done && now() - start > (o.pendingAfterMs ?? 600_000));
      if (done) return s;
    } catch (e) {
      if (e instanceof HspBlockedError || e instanceof HspSchemaError) throw e; // waiting will not fix these
      if (++errors >= (o.maxConsecutiveErrors ?? 5)) throw e;
    }
    await sleep(o.intervalMs ?? 15_000);
  }
}
