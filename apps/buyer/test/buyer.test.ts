import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { LedgerClient, hashCanonical, signCanonical, verifyCanonical } from '@dl/shared';
import { HspToolError, MockHspClient } from '@dl/hsp';
import { SimulatedForwarder, buildSeller, type SellerIdentity } from '@dl/seller';
import { Ledger, buildLedgerApp, openDb } from '@dl/ledger';
import { BuyerAgent, SpendBook, checkPolicy, parseRequest, parseWithRegex, validateQuote, type BuyerOptions } from '../src/index.ts';

const buyer = privateKeyToAccount(generatePrivateKey());
const identity: SellerIdentity = { id: 's1', account: privateKeyToAccount(generatePrivateKey()), faultRate: 0 };
const request = { from: 'USD', to: 'KES', amount: 500 };
const policy = { maxPerOrderUsd: 2, maxDailyUsd: 20, allowedSkus: ['fx-quote:USD-KES'], maxSlaSeconds: 120 };
const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

async function world(o: { buyer?: Partial<BuyerOptions>; client?: MockHspClient; slaSeconds?: number; random?: () => number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dl-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const client = o.client ?? new MockHspClient();
  const ledger = new Ledger({ db: openDb(':memory:'), client, buyer: buyer.address, sellers: { s1: identity.account.address }, outflowWindowSec: 600, graceSec: 30 });
  const ledgerApp = buildLedgerApp(ledger);
  const ledgerUrl = await ledgerApp.listen({ port: 0, host: '127.0.0.1' });
  cleanups.push(() => ledgerApp.close());
  const forwarder = new SimulatedForwarder(0.8);
  const forward = vi.spyOn(forwarder, 'forward');
  const seller = buildSeller({
    identities: [identity], client, forwarder, merchantName: 'FinVibe', slaSeconds: o.slaSeconds ?? 1, faultMode: 'fail',
    storeFile: join(dir, 'seller.json'), ledger: new LedgerClient(ledgerUrl), random: o.random,
  });
  const sellerUrl = await seller.app.listen({ port: 0, host: '127.0.0.1' });
  cleanups.push(() => seller.app.close());
  const make = (over: Partial<BuyerOptions> = {}) => {
    const agent = new BuyerAgent({
      account: buyer, client, ledger: new LedgerClient(ledgerUrl, undefined, () => {}), sellerUrl, policy, spend: new SpendBook(join(dir, 'spend.json')),
      approve: null, stateDir: join(dir, 'orders'), log: () => {}, fallbackMaxRaw: 1_500_000n,
      pollMs: 5, backoffMs: 5, attemptTimeoutMs: 300, heartbeatMs: 50, ...o.buyer, ...over,
    });
    cleanups.push(() => agent.heartbeat.stop());
    return agent;
  };
  return { dir, client, ledger, seller, sellerUrl, forward, make, agent: make() };
}
const order = (over = {}) => ({ key: 'k1', request, sellerId: 's1', ...over });

describe('purchase', () => {
  it('pays, validates, signs and reports; the seller forwards once', async () => {
    const w = await world();
    const r = await w.agent.run(order());
    await w.seller.idle();
    expect(r.receipt).toMatchObject({ outcome: 'DELIVERED' });
    const { buyerSig, ...body } = r.receipt!;
    expect(await verifyCanonical(buyer.address, body, buyerSig)).toBe(true);
    const d = w.ledger.getOrder(r.flowId!)!;
    expect(d.receipt).toMatchObject({ sig_valid: 1, terms_match: 1 });
    expect(d.transfers).toMatchObject([{ amount_raw: '800000', simulated: 1, tx_hash: null }]);
    expect((d.events as any[]).map((e) => e.type)).toEqual(expect.arrayContaining(['ORDER_CREATED', 'POLICY_DECISION', 'APPROVAL', 'SIGNED', 'PAYMENT_SUBMITTED', 'DELIVERY_SERVED', 'RECEIPT_RECEIVED']));
    expect(w.forward).toHaveBeenCalledTimes(1);
  });
  it('a finished order is never bought again, even by a new process', async () => {
    const w = await world();
    await w.agent.run(order());
    const create = vi.spyOn(w.client, 'createOrder');
    const submit = vi.spyOn(w.client, 'submitPayment');
    expect((await w.make().run(order())).stage).toBe('done');
    expect(create).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    await expect(w.make().run(order({ request: { ...request, amount: 1 } }))).rejects.toThrow(/different request/);
  });
  it('after an ambiguous submit it only queries, then completes', async () => {
    const w = await world();
    const real = w.client.submitPayment.bind(w.client);
    const submit = vi.spyOn(w.client, 'submitPayment').mockImplementationOnce(async (m) => { await real(m); throw new Error('socket hang up'); });
    await expect(w.agent.run(order())).rejects.toThrow('socket');
    const r = await w.make().run(order());
    expect(r.receipt?.outcome).toBe('DELIVERED');
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it('failed delivery: three attempts, transfer still sent once, receipt only after the SLA', async () => {
    const w = await world();
    const r = await w.agent.run(order({ demoFault: 'fail' }));
    await w.seller.idle();
    expect(r.receipt).toMatchObject({ outcome: 'NOT_DELIVERED', deliveredPayloadHash: null });
    expect(r.attempts.map((a) => a.httpStatus)).toEqual([503, 503, 503]);
    expect(Date.parse(r.receipt!.signedAt)).toBeGreaterThanOrEqual(Date.parse(r.paidAt!) + 1000);
    const d = w.ledger.getOrder(r.flowId!)!;
    expect(d.order).toMatchObject({ induced_fault: 'fail' });
    expect(d.attempts).toHaveLength(3);
    expect(w.forward).toHaveBeenCalledTimes(1);
  });
  it('a hanging seller times out', async () => {
    const w = await world();
    const r = await w.agent.run(order({ demoFault: 'timeout' }));
    expect(r.attempts.map((a) => a.error)).toEqual(['timeout', 'timeout', 'timeout']);
    expect(r.receipt?.outcome).toBe('NOT_DELIVERED');
  });
  it('observation gap: receipt is signed but withheld, heartbeats stop, gap is marked induced', async () => {
    const w = await world();
    const beats = () => (w.ledger.db.prepare('SELECT count(*) n FROM heartbeats').get() as any).n;
    const r = await w.agent.run(order({ reporting: false }));
    await new Promise((x) => setTimeout(x, 150));
    expect(r.receipt?.outcome).toBe('DELIVERED');
    expect(beats()).toBe(0);
    const d = w.ledger.getOrder(r.flowId!)!;
    expect(d.receipt).toBeNull();
    expect(d.attempts).toEqual([]);
    expect(d.order).toMatchObject({ induced_reporting_off: 1 });
    expect((d.events as any[]).filter((e) => e.source === 'buyer').map((e) => e.type)).toEqual(['REPORTING_OFF']);
  });
  it('a failed payment is never delivered or receipted', async () => {
    const w = await world({ client: new MockHspClient({ outcome: 'failed' }) });
    const r = await w.agent.run(order());
    expect(r).toMatchObject({ stage: 'payment-failed', reason: 'mock failure' });
    expect(r.receipt).toBeUndefined();
    expect(w.forward).not.toHaveBeenCalled();
  });
  it('policy violations stop before any payment', async () => {
    const w = await world({ buyer: { policy: { ...policy, maxPerOrderUsd: 0.5 } } });
    const prepare = vi.spyOn(w.client, 'preparePayment');
    expect(await w.agent.run(order())).toMatchObject({ stage: 'rejected', reason: expect.stringContaining('maxPerOrderUsd') });
    expect(prepare).not.toHaveBeenCalled();
  });
  it('daily limit counts earlier orders', async () => {
    const w = await world({ buyer: { policy: { ...policy, maxDailyUsd: 1 } } });
    expect((await w.agent.run(order())).stage).toBe('done');
    expect((await w.agent.run(order({ key: 'k2' }))).stage).toBe('rejected');
  });
  it('an uncertain create_order locks the key; a definite rejection frees it', async () => {
    const w = await world();
    const create = vi.spyOn(w.client, 'createOrder').mockRejectedValueOnce(new HspToolError('create_order', '1', 'no'));
    await expect(w.agent.run(order())).rejects.toThrow(/refused terms/);
    create.mockRejectedValueOnce(new Error('timeout'));
    await expect(w.agent.run(order())).rejects.toThrow(/refused terms/);
    await expect(w.agent.run(order())).rejects.toThrow(/result is unknown/);
    expect(create).toHaveBeenCalledTimes(2);
  });
});

describe('seller', () => {
  it('serves nothing before settlement and forwards nothing', async () => {
    const w = await world();
    const post = (path: string, body: object) => fetch(w.sellerUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const { flowId } = (await (await post('/quotes/terms', { ...request, sellerId: 's1' })).json()) as { flowId: string };
    expect((await post('/quotes/deliver', { flowId })).status).toBe(402);
    expect((await post('/quotes/deliver', { flowId: 'zz' })).status).toBe(404);
    expect((await post('/quotes/terms', { ...request, to: 'XXX', sellerId: 's1' })).status).toBe(422);
    expect((await post('/quotes/terms', { ...request, sellerId: 'zz' })).status).toBe(404);
    expect(w.forward).not.toHaveBeenCalled();
  });
});

describe('validateQuote', () => {
  const now = Date.parse('2026-12-01T00:01:00Z');
  const base = {
    flowId: 'f', ...request, rate: 129.4, recipientGets: 64700, quotedAt: '2026-12-01T00:00:30.000Z', validUntil: '2026-12-01T00:10:00.000Z',
    source: 'demo rate table', termsHash: hashCanonical('t'),
  };
  const x = { flowId: 'f', request, termsHash: hashCanonical('t'), seller: identity.account.address, paidAt: Date.parse('2026-12-01T00:00:20Z'), now };
  const check = async (over: object, by = identity.account) => {
    const q = { ...base, ...over };
    return validateQuote({ ...q, sellerSig: await signCanonical(by, q) }, x);
  };
  it('accepts a matching quote', async () => expect(await check({})).toEqual([]));
  it.each([
    ['pair', { to: 'NGN' }], ['amount', { amount: 5 }], ['flowId', { flowId: 'g' }], ['termsHash', { termsHash: hashCanonical('u') }],
    ['before payment', { quotedAt: '2026-12-01T00:00:10.000Z' }], ['future', { quotedAt: '2026-12-01T00:02:00.000Z' }],
    ['expired', { validUntil: '2026-12-01T00:00:59.000Z' }], ['malformed', { rate: 'x' }],
  ])('rejects: %s', async (word, over) => expect((await check(over)).join()).toContain(word));
  it('rejects another signer and edits after signing', async () => {
    expect(await check({}, buyer)).toEqual([expect.stringContaining('sellerSig')]);
    const sig = await signCanonical(identity.account, base);
    expect(await validateQuote({ ...base, rate: 1, sellerSig: sig }, x)).toEqual([expect.stringContaining('sellerSig')]);
    expect(await validateQuote({ ...base, extra: 1, sellerSig: sig }, x)).toEqual([expect.stringContaining('sellerSig')]);
    expect(await validateQuote(null, x)).toHaveLength(1);
  });
});

describe('request parsing', () => {
  it.each([
    'How much KES does the recipient get if I send 500 USD to Kenya?', 'Send $500 to Kenya', 'convert USD 500 into KES', '500 dollars to kenya please',
  ])('regex: %s', (t) => expect(parseWithRegex(t)).toEqual(request));
  it('keeps thousands separators and decimals', () => expect(parseWithRegex('send 1,250.50 USD to Nigeria')).toEqual({ from: 'USD', to: 'NGN', amount: 1250.5 }));
  it.each(['hello', 'send 500 USD', 'send 500 to Kenya', 'send 500 USD or 600 USD to Kenya', 'send 500 USD to Kenya or Nigeria'])('refuses to guess: %s', (t) => {
    expect(() => parseWithRegex(t)).toThrow();
  });
  const llm = (res: unknown) => ({ beta: { messages: { create: async () => res } } }) as any;
  const reply = (text: string, stop_reason = 'end_turn') => ({ model: 'm', stop_reason, content: [{ type: 'text', text }] });
  const ask = (client: any) => parseRequest('Send 500 USD to Kenya', { model: 'm', log: () => {}, client });
  it('uses a valid LLM answer', async () => expect(await ask(llm(reply('{"from":"USD","to":"KES","amount":500}')))).toEqual({ ...request, parser: 'llm' }));
  it.each([['bad JSON', reply('nope')], ['bad value', reply('{"from":"usd","to":"KES","amount":-1}')], ['refusal', reply('', 'refusal')]])('falls back on %s', async (_n, res) => {
    expect(await ask(llm(res))).toEqual({ ...request, parser: 'regex' });
  });
});

describe('policy', () => {
  const t = { priceUsd: 1, sku: 'fx-quote:USD-KES', slaSeconds: 60 };
  it('reports every violation', () => {
    expect(checkPolicy(policy, t, 19)).toEqual([]);
    expect(checkPolicy(policy, { priceUsd: 3, sku: 'x', slaSeconds: 999 }, 19)).toHaveLength(4);
  });
});
