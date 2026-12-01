import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { hashCanonical, signCanonical, type ReceiptBody, type SellerEvent, type Terms } from '@dl/shared';
import { HspBlockedError, MockHspClient, parseStatus } from '@dl/hsp';
import { ChainWatcher, Ledger, buildLedgerApp, openDb } from '../src/index.ts';

const buyer = privateKeyToAccount(generatePrivateKey());
const seller = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const T0 = Date.parse('2026-12-01T00:00:00Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();

let clock: number;
let client: MockHspClient;
let ledger: Ledger;
let errors: string[];
beforeEach(() => {
  clock = T0;
  errors = [];
  client = new MockHspClient();
  ledger = new Ledger({
    db: openDb(':memory:'), client, buyer: buyer.address, sellers: { s1: seller.address, s2: other.address },
    outflowWindowSec: 600, graceSec: 30, now: () => clock, onError: (m) => errors.push(m),
  });
});

const terms: Terms = { sku: 'fx-quote:USD-KES', priceUsd: 1, slaSeconds: 60, requestHash: hashCanonical({ a: 1 }), sellerId: 's1', payTo: seller.address };
const ev = (type: SellerEvent['type'], data: Record<string, unknown> = {}, over: Partial<SellerEvent> = {}): SellerEvent =>
  ({ id: randomUUID(), type, flowId: 'f1', sellerId: 's1', at: iso(0), induced: false, simulated: false, data, ...over });
const created = (over: Partial<SellerEvent> = {}, data: Record<string, unknown> = {}) =>
  ev('ORDER_CREATED', { paymentRequestId: 'p1', terms, termsHash: hashCanonical(terms), inducedFault: null, ...data }, over);
const body = (over: Partial<ReceiptBody> = {}): ReceiptBody => ({
  flowId: 'f1', paymentRequestId: 'p1', termsHash: hashCanonical(terms), outcome: 'DELIVERED', deliveredPayloadHash: hashCanonical({ q: 1 }),
  attempts: [{ n: 1, httpStatus: 200, latencyMs: 5, error: null, at: iso(1) }], signedAt: iso(2), ...over,
});
const sign = async (b: ReceiptBody, by = buyer) => ({ ...b, buyerSig: await signCanonical(by, b) });
const status = (s: string, extra = {}) => parseStatus({ payment: { status: s, ...extra } }, false);
const receipt = () => ledger.getOrder('f1')!.receipt as Record<string, unknown> | null;

describe('seller events', () => {
  it('stores an order once and marks it simulated when any source is simulated', () => {
    const e = created();
    ledger.ingestSeller(e);
    ledger.ingestSeller(e);
    ledger.ingestSeller(created());
    expect(ledger.listOrders()).toHaveLength(1);
    expect((ledger.getOrder('f1')!.order as any).simulated).toBe(1);
  });
  it.each([
    ['wrong hash', created({}, { termsHash: hashCanonical(1) })],
    ['unknown seller', created({ sellerId: 'nope' })],
    ['terms of another seller', created({ sellerId: 's2' })],
    ['payTo not the identity', (() => { const t = { ...terms, payTo: other.address }; return created({}, { terms: t, termsHash: hashCanonical(t) }); })()],
    ['malformed', created({}, { terms: {} })],
  ])('rejects: %s', (_n, e) => {
    expect(() => ledger.ingestSeller(e)).toThrow();
    expect(ledger.listOrders()).toHaveLength(0);
  });
  it('rejects changed terms and events of another seller', () => {
    ledger.ingestSeller(created());
    const t = { ...terms, slaSeconds: 1 };
    expect(() => ledger.ingestSeller(created({}, { terms: t, termsHash: hashCanonical(t) }))).toThrow(/other terms/);
    expect(() => ledger.ingestSeller(ev('DELIVERY_SERVED', {}, { sellerId: 's2' }))).toThrow(/another seller/);
    expect(() => ledger.ingestSeller(ev('DELIVERY_SERVED', {}, { flowId: 'zz' }))).toThrow(/unknown order/);
  });
  it('keeps the event log append-only', () => {
    ledger.ingestSeller(created());
    expect(() => ledger.db.exec('DELETE FROM events')).toThrow(/append-only/);
    expect(() => ledger.db.exec("UPDATE events SET type = 'x'")).toThrow(/append-only/);
  });
});

describe('receipts', () => {
  beforeEach(() => ledger.ingestSeller(created()));
  it('accepts the buyer signature and is idempotent', async () => {
    const r = await sign(body());
    expect(await ledger.ingestReceipt(r)).toEqual({ sigValid: true, termsMatch: true });
    await ledger.ingestReceipt(r);
    expect(receipt()).toMatchObject({ outcome: 'DELIVERED', sig_valid: 1, terms_match: 1 });
    expect(ledger.getOrder('f1')!.attempts).toHaveLength(1);
  });
  it('keeps a forged receipt invalid, and lets the real one replace it but not vice versa', async () => {
    await ledger.ingestReceipt(await sign(body(), other));
    expect(receipt()).toMatchObject({ sig_valid: 0 });
    expect(ledger.getOrder('f1')!.attempts).toHaveLength(0);
    await ledger.ingestReceipt(await sign(body({ outcome: 'NOT_DELIVERED', deliveredPayloadHash: null })));
    expect(receipt()).toMatchObject({ outcome: 'NOT_DELIVERED', sig_valid: 1 });
    await expect(ledger.ingestReceipt(await sign(body(), other))).rejects.toThrow(/already/);
    await expect(ledger.ingestReceipt(await sign(body()))).rejects.toThrow(/already/);
    expect(receipt()).toMatchObject({ outcome: 'NOT_DELIVERED', sig_valid: 1 });
  });
  it('detects edits after signing and other terms', async () => {
    expect(await ledger.ingestReceipt({ ...(await sign(body({ outcome: 'NOT_DELIVERED' }))), outcome: 'DELIVERED' })).toMatchObject({ sigValid: false });
    expect(await ledger.ingestReceipt(await sign(body({ termsHash: hashCanonical('x') })))).toEqual({ sigValid: true, termsMatch: false });
    await expect(ledger.ingestReceipt(await sign(body({ flowId: 'zz' })))).rejects.toThrow(/unknown order/);
  });
});

describe('payment status', () => {
  beforeEach(() => ledger.ingestSeller(created()));
  const pay = () => ledger.getOrder('f1')!.payment as Record<string, unknown>;
  it('fixes settled_at at the first settled observation', () => {
    ledger.applyStatus('f1', status('payment-submitted'));
    expect(pay()).toMatchObject({ status: 'payment-submitted', settled_at: null, tx_hash: null });
    clock += 5000;
    ledger.applyStatus('f1', status('payment-safe', { tx_signature: '0xab' }));
    clock += 5000;
    ledger.applyStatus('f1', status('payment-finalized'));
    expect(pay()).toMatchObject({ status: 'payment-finalized', settled_at: iso(5), tx_hash: '0xab' });
    ledger.applyStatus('f1', status('payment-processing'));
    expect(pay().status).toBe('payment-finalized');
  });
  it('ignores the buyer or seller claiming settlement', () => {
    ledger.ingestSeller(ev('PAYMENT_OBSERVED', { status: 'payment-finalized', txHash: '0xfake' }));
    ledger.ingestBuyer({ id: randomUUID(), type: 'PAYMENT_SETTLED', flowId: 'f1', at: iso(1), induced: false, simulated: false, data: { status: 'payment-safe' } });
    expect(pay()).toMatchObject({ status: null, settled_at: null, tx_hash: null });
  });
  it('polls open orders only, survives errors and stops when blocked', async () => {
    const q = vi.spyOn(client, 'queryPayment').mockRejectedValueOnce(new Error('net')).mockResolvedValueOnce(status('payment-safe'));
    await ledger.poll();
    expect(errors[0]).toMatch(/net/);
    await ledger.poll();
    await ledger.poll();
    expect(q).toHaveBeenCalledTimes(2);
    ledger.ingestSeller(created({ flowId: 'f2' }));
    q.mockRejectedValue(new HspBlockedError('blocked'));
    await ledger.poll();
    await ledger.poll();
    expect(q).toHaveBeenCalledTimes(3);
  });
});

describe('transfers', () => {
  const hash = `0x${'a'.repeat(64)}`;
  const real = (over = {}) => ({ id: `${hash}:0`, from: seller.address, to: other.address, token: '0xt', amountRaw: '800000', txHash: hash, blockTime: iso(20), simulated: false, ...over });
  const rows = (f = 'f1') => ledger.getOrder(f)!.transfers as any[];
  // Orders count as simulated with the mock client, so real-mode linking needs a real-looking one.
  const realOrder = (flowId: string, settled: number) => {
    ledger.ingestSeller(created({ flowId }));
    ledger.db.prepare('UPDATE orders SET simulated = 0 WHERE id = ?').run(flowId);
    clock = T0 + settled * 1000;
    ledger.applyStatus(flowId, status('payment-safe'));
  };
  it('links to the most recent settled order in the window', () => {
    realOrder('f1', 0);
    realOrder('f2', 10);
    ledger.addTransfer(real());
    expect(rows('f2')).toHaveLength(1);
    ledger.addTransfer(real({ id: 'late', txHash: '0xbb', blockTime: iso(5000) }));
    expect(rows('f1').length + rows('f2').length).toBe(1);
  });
  it('tolerates settlement being observed just after the transfer', () => {
    realOrder('f1', 30);
    ledger.addTransfer(real());
    expect(rows()).toHaveLength(1);
  });
  it.each(['claim first', 'transfer first'])('prefers the declared tx (%s)', (order) => {
    realOrder('f1', 0);
    realOrder('f2', 10);
    const claim = () => ledger.ingestSeller(ev('UPSTREAM_TRANSFER_SENT', { txHash: hash, amountRaw: '800000', receivedRaw: '1000000', to: '0x', token: '0xt', from: seller.address, simulated: false }));
    if (order === 'claim first') { claim(); ledger.addTransfer(real()); } else { ledger.addTransfer(real()); claim(); }
    expect(rows('f1')).toHaveLength(1);
    expect(rows('f2')).toHaveLength(0);
  });
  it('never creates a real transfer from a claim, nor a simulated one on a real order', () => {
    realOrder('f1', 0);
    for (const simulated of [true, false]) {
      ledger.ingestSeller(ev('UPSTREAM_TRANSFER_SENT', { txHash: simulated ? null : hash, amountRaw: '1', receivedRaw: '1', to: '0x', token: '0xt', from: seller.address, simulated }));
    }
    expect(rows()).toHaveLength(0);
  });
  it('ignores unknown senders and duplicates', () => {
    realOrder('f1', 0);
    ledger.addTransfer(real({ from: buyer.address }));
    ledger.addTransfer(real());
    ledger.addTransfer(real());
    expect(rows()).toHaveLength(1);
  });
});

describe('ChainWatcher', () => {
  it('covers every block once, stays behind the head and resumes from its cursor', async () => {
    let head = 1000n;
    const ranges: [bigint, bigint][] = [];
    let fail = false;
    const rpc = {
      getBlockNumber: async () => head,
      getBlock: async () => ({ timestamp: BigInt(T0 / 1000) }),
      getLogs: async (a: any) => {
        if (fail) throw new Error('rpc');
        ranges.push([a.fromBlock, a.toBlock]);
        return a.fromBlock <= 960n && a.toBlock >= 960n
          ? [{ transactionHash: '0xAB', logIndex: 3, blockNumber: 960n, args: { from: seller.address, to: other.address, value: 5n } }] : [];
      },
    };
    const w = () => new ChainWatcher({ ledger, client: rpc as any, chainId: 1, token: other.address, sellers: [seller.address], lookback: 50n, maxRange: 30n });
    await w().tick();
    expect(ranges).toEqual([[948n, 977n], [978n, 998n]]);
    expect(ledger.db.prepare('SELECT id, amount_raw, order_id FROM transfers').all()).toEqual([{ id: '0xAB:3', amount_raw: '5', order_id: null }]);
    head = 1010n;
    fail = true;
    await expect(w().tick()).rejects.toThrow('rpc');
    fail = false;
    await w().tick();
    expect(ranges.at(-1)).toEqual([999n, 1008n]);
  });
});

describe('HTTP', () => {
  it('requires the ingest token and validates bodies', async () => {
    const app = buildLedgerApp(ledger, { ingestToken: 'x'.repeat(16) });
    const post = (url: string, payload: object, auth?: string) =>
      app.inject({ method: 'POST', url, payload, headers: auth ? { authorization: auth } : {} }).then((r) => r.statusCode);
    const good = `Bearer ${'x'.repeat(16)}`;
    expect(await post('/ingest/seller-event', created())).toBe(401);
    expect(await post('/ingest/heartbeat', { agent: 'buyer', ts: iso(0), simulated: false }, 'Bearer nope')).toBe(401);
    expect(await post('/ingest/seller-event', { x: 1 }, good)).toBe(400);
    expect(await post('/ingest/seller-event', created(), good)).toBe(200);
    expect(await post('/ingest/receipt', await sign(body()), good)).toBe(200);
    expect((await app.inject('/orders')).json()).toHaveLength(1);
    expect((await app.inject('/orders/nope')).statusCode).toBe(404);
    await app.close();
  });
  it('stores heartbeats at arrival time, so a gap cannot be backfilled', () => {
    clock = T0 + 99_000;
    ledger.heartbeat('buyer', iso(1), false);
    expect(ledger.db.prepare('SELECT ts FROM heartbeats').all()).toEqual([{ ts: iso(99) }]);
  });
});

describe('simulated and real data never mix', () => {
  const failed = { n: 1, httpStatus: 503, latencyMs: 5, error: 'HTTP 503', at: iso(1) };
  const run = (orderSimulated: boolean, beatSimulated: boolean) => {
    const real = Object.assign(Object.create(client), { simulated: false }) as MockHspClient;
    const l = new Ledger({
      db: openDb(':memory:'), client: real, buyer: buyer.address, sellers: { s1: seller.address },
      outflowWindowSec: 600, graceSec: 30, now: () => clock, onError: (m) => errors.push(m),
    });
    l.ingestSeller(created({ simulated: orderSimulated }));
    l.applyStatus('f1', status('payment-finalized'));
    l.ingestBuyer({ id: randomUUID(), type: 'DELIVERY_ATTEMPT', flowId: 'f1', at: iso(1), induced: false, simulated: orderSimulated, data: failed });
    for (let s = 0; s <= 90; s += 10) {
      clock = T0 + s * 1000;
      l.heartbeat('buyer', iso(s), beatSimulated);
    }
    clock = T0 + 91_000;
    l.reconcile();
    return (l.getOrder('f1')!.verdict as any).verdict;
  };
  it.each([
    [false, false, 'NON_DELIVERY_SUSPECTED'], [true, true, 'NON_DELIVERY_SUSPECTED'],
    [false, true, 'INSUFFICIENT_EVIDENCE'], [true, false, 'INSUFFICIENT_EVIDENCE'],
  ])('order simulated=%s, heartbeats simulated=%s: %s', (o, b, want) => {
    expect(run(o, b)).toBe(want);
  });

  it('labels every table', async () => {
    ledger.ingestSeller(created());
    ledger.applyStatus('f1', status('payment-finalized'));
    await ledger.ingestReceipt(await sign(body()));
    ledger.ingestSeller(ev('UPSTREAM_TRANSFER_SENT', { txHash: null, amountRaw: '8', receivedRaw: '10', to: 'x', token: 't', from: seller.address, simulated: true }));
    ledger.heartbeat('buyer', iso(0), false);
    for (const t of ['orders', 'payments', 'transfers', 'delivery_attempts', 'receipts', 'heartbeats', 'verdicts', 'events']) {
      const row = ledger.db.prepare(`SELECT count(*) n, min(simulated) m FROM ${t}`).get() as { n: number; m: number };
      expect([t, row.n > 0, row.m]).toEqual([t, true, 1]);
    }
  });
});
