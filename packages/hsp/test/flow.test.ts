import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { recoverTypedDataAddress } from 'viem';
import {
  HspBlockedError, HspToolError, MockHspClient, buildCartMandate, checkPrepared, parseChainConfig, parseStatus,
  payOrder, pollPayment, quoteExpiryMs, requireUsableChain, signExact, type Hex, type PreparedPayment,
} from '../src/index.ts';

const seller = privateKeyToAccount(generatePrivateKey()).address;
const account = privateKeyToAccount(generatePrivateKey());

async function setup(opts: ConstructorParameters<typeof MockHspClient>[0] = {}) {
  const client = new MockHspClient(opts);
  const chain = requireUsableChain(await client.getChainConfig());
  const order = await client.createOrder({
    merchantName: 'FinVibe', payTo: seller,
    cartMandate: buildCartMandate({ orderId: 'o1', chain, payTo: seller, priceUsd: 1, description: 'fx-quote', expiresAt: new Date(Date.now() + 3.6e6) }),
  });
  const stages: string[] = [];
  const base = {
    client, account, chain, flowId: order.flowId, paymentRequestId: order.paymentRequestId, payTo: seller,
    maxRaw: 1_500_000n, approve: async () => true, onStage: (s: string) => void stages.push(s), log: () => {},
  };
  return { client, chain, order, stages, base };
}
const noSleep = { sleep: async () => {} };

describe('payOrder', () => {
  it('pays, stops at payment-safe, and the mock invents no hash or attribution', async () => {
    const { client, order, stages, base } = await setup();
    await payOrder(base);
    expect(stages).toEqual(['prepared', 'submitting', 'submitted']);
    const s = await pollPayment(client, order.flowId, noSleep);
    expect(s).toMatchObject({ status: 'payment-safe', txHash: null, attributionVerified: null, simulated: true });
  });
  it('reports a failed payment with its reason', async () => {
    const { client, order, base } = await setup({ outcome: 'failed' });
    await payOrder(base);
    expect(await pollPayment(client, order.flowId, noSleep)).toMatchObject({ status: 'payment-failed', statusReason: 'mock failure' });
  });
  it('re-prepares and re-signs on 30043', async () => {
    const { client, stages, base } = await setup({ expireSubmits: 1 });
    const fin = vi.spyOn(client, 'finalizePayment');
    await payOrder(base);
    expect(fin.mock.calls.length).toBe(2);
    expect(fin.mock.calls[0]![0].signature).not.toBe(fin.mock.calls[1]![0].signature);
    expect(stages.at(-1)).toBe('submitted');
  });
  it('never submits an expired quote', async () => {
    const { client, base } = await setup({ quoteTtlMs: -1 });
    const submit = vi.spyOn(client, 'submitPayment');
    await expect(payOrder(base)).rejects.toThrow(/expired three times/);
    expect(submit).not.toHaveBeenCalled();
  });
  it.each(['sign', 'submit'])('submits nothing when %s is declined', async (stage) => {
    const { client, base } = await setup();
    const submit = vi.spyOn(client, 'submitPayment');
    await expect(payOrder({ ...base, approve: async (r) => r.stage !== stage })).rejects.toThrow(/Not approved/);
    expect(submit).not.toHaveBeenCalled();
  });
  it('does not resubmit after an ambiguous failure', async () => {
    const { client, stages, base } = await setup();
    const submit = vi.spyOn(client, 'submitPayment').mockRejectedValue(new Error('timeout'));
    await expect(payOrder(base)).rejects.toThrow('timeout');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(stages.at(-1)).toBe('submitting');
  });
});

describe('checkPrepared', () => {
  const tamper = async (edit: (p: any) => void) => {
    const { client, order, base } = await setup();
    const p = structuredClone(await client.preparePayment({ flowId: order.flowId, payer: account.address, protocol: 'eip3009' })) as PreparedPayment;
    edit(p);
    return () => checkPrepared(p, { ...base, payer: account.address });
  };
  it('accepts the intended payment', async () => expect(await tamper(() => {})).not.toThrow());
  it.each<[string, (p: any) => void]>([
    ['other payee', (p) => { p.payTo = account.address; }],
    ['other recipient in the typed data', (p) => { p.eip712.message.to = account.address; }],
    ['other value', (p) => { p.eip712.message.value = '999'; }],
    ['over the cap', (p) => { p.tokenTotalRaw = p.eip712.message.value = '1500001'; }],
    ['other chain', (p) => { p.eip712.domain.chainId = 1; }],
    ['other token', (p) => { p.eip712.domain.verifyingContract = account.address; }],
    ['other order', (p) => { p.paymentRequestId = 'x'; }],
    ['other primaryType', (p) => { p.eip712.primaryType = 'Permit'; }],
    ['missing typed data', (p) => { p.eip712 = {}; }],
  ])('refuses: %s', async (_n, edit) => expect(await tamper(edit)).toThrow());
});

describe('signExact', () => {
  it('binds a string chainId into the domain', async () => {
    const { client, order } = await setup();
    const p = await client.preparePayment({ flowId: order.flowId, payer: account.address, protocol: 'eip3009' });
    const typed = structuredClone(p.eip712) as any;
    typed.domain.chainId = '11155111';
    const signature: Hex = await signExact(account, typed);
    expect(await recoverTypedDataAddress({ ...(p.eip712 as any), signature })).toBe(account.address);
    expect(await signExact(account, JSON.stringify(typed))).toBe(signature);
  });
});

describe('parsing', () => {
  // The get_chain_config response of 12/2, as received: every enabled network and token.
  const live = JSON.parse(readFileSync(new URL('./fixtures/chain-config.live.json', import.meta.url), 'utf8'));
  it('picks exactly the selected token from the live list', () => {
    expect(requireUsableChain(parseChainConfig(live, false, { chainId: 11155111, symbol: 'USDC' }))).toEqual({
      network: 'sepolia', chainId: 11155111, tokenAddress: '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238', coin: 'USDC', decimals: 6, paymentProtocol: 'eip3009',
    });
    // USDC1 is another USDC on Sepolia: exact symbol only.
    expect(parseChainConfig(live, false, { chainId: 11155111, symbol: 'USDC1' }).tokenAddress).toBe('0x56dc763551f106c9ea80cca0521f7a7bca79ec9e');
  });
  it('refuses the live list without a selection, or with one that matches nothing', () => {
    expect(() => requireUsableChain(parseChainConfig(live, false))).toThrow(/several values for token/);
    expect(() => requireUsableChain(parseChainConfig(live, false, { chainId: 11155111, symbol: 'usdc' }))).toThrow(/could not determine/);
    expect(() => requireUsableChain(parseChainConfig(live, false, { chainId: 1, symbol: 'USDC' }))).toThrow(/could not determine/);
  });
  it('builds the cart in the live create_order shape', () => {
    const chain = requireUsableChain(parseChainConfig(live, false, { chainId: 11155111, symbol: 'USDC' }));
    const c = buildCartMandate({ orderId: 'o1', chain, payTo: seller, priceUsd: 1, description: 'fx', expiresAt: new Date(0) }) as any;
    expect(c.contents.user_cart_confirmation_required).toBe(true);
    expect(c.contents.payment_request.method_data).toEqual([{ supported_methods: 'https://www.x402.org/', data: {
      x402Version: 2, network: 'sepolia', chain_id: 11155111, contract_address: '0x1c7d4b196cb0c7b01d743fbc6116a902379c7238', pay_to: seller, coin: 'USDC' } }]);
    expect(c.contents.payment_request.details.total.amount).toEqual({ currency: 'USD', value: '1.00' });
  });
  it('refuses to guess between several tokens', () => {
    const c = parseChainConfig({ network: 'eip155:133', payment_protocol: 'eip3009', tokens: [
      { token_address: `0x${'1'.repeat(40)}` }, { token_address: `0x${'2'.repeat(40)}` } ] }, false);
    expect(c.chainId).toBe(133);
    expect(c.ambiguous).toEqual(['tokenAddress']);
    expect(() => requireUsableChain(c)).toThrow(/tokenAddress/);
  });
  it('refuses a mainnet', () => {
    const c = parseChainConfig({ network: 'eip155:177', payment_protocol: 'eip3009', token_address: `0x${'1'.repeat(40)}` }, false);
    expect(() => requireUsableChain(c)).toThrow(/testnet/);
  });
  it('reads nested status and leaves unknown values null', () => {
    expect(parseStatus({ status: 'ok', attribution_verified: true, payment: { status: 'payment-included', tx_signature: '0xab' } }, false))
      .toMatchObject({ status: 'payment-included', txHash: '0xab', attributionVerified: true });
    expect(parseStatus({ status: 'ok' }, false)).toMatchObject({ status: null, txHash: null, attributionVerified: null });
  });
  it('reads expiry in seconds, ms and RFC3339', () => {
    expect(quoteExpiryMs(1_800_000_000, 0)).toBe(1_800_000_000_000);
    expect(quoteExpiryMs('1800000000000', 0)).toBe(1_800_000_000_000);
    expect(quoteExpiryMs('2027-01-15T08:00:00Z', 0)).toBe(1_800_000_000_000);
    expect(quoteExpiryMs(null, 0)).toBe(300_000);
  });
});

describe('pollPayment', () => {
  const ok = parseStatus({ payment: { status: 'payment-finalized' } }, false);
  const wait = parseStatus({ payment: { status: 'payment-timeout' } }, false);
  const client = (...steps: unknown[]) => {
    const c = new MockHspClient();
    const spy = vi.spyOn(c, 'queryPayment');
    for (const s of steps) s instanceof Error ? spy.mockRejectedValueOnce(s) : spy.mockResolvedValueOnce(s as typeof ok);
    return { c, spy };
  };
  it('keeps polling through payment-timeout and transient errors, flagging pending', async () => {
    const { c, spy } = client(wait, new Error('socket'), wait, ok);
    let t = 0;
    const pending: boolean[] = [];
    await pollPayment(c, 'f', { sleep: async () => { t += 400_000; }, now: () => t, onUpdate: (_s, p) => pending.push(p) });
    expect(spy).toHaveBeenCalledTimes(4);
    expect(pending).toEqual([false, true, false]);
  });
  it('stops at once when blocked, and after repeated errors', async () => {
    const a = client(new HspBlockedError('no'));
    await expect(pollPayment(a.c, 'f', noSleep)).rejects.toThrow('no');
    expect(a.spy).toHaveBeenCalledTimes(1);
    const b = client(...Array(5).fill(new HspToolError('q', null, 'down')));
    await expect(pollPayment(b.c, 'f', noSleep)).rejects.toThrow('down');
    expect(b.spy).toHaveBeenCalledTimes(5);
  });
});
