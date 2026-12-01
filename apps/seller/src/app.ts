import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import { bytesToHex, type Hex, type LocalAccount } from 'viem';
import {
  address, canonicalJson, encryptFor, hashCanonical, hex, newEphemeralKey, orderIdOf, pubKeyMatches, quoteRequestSchema, signCanonical, signCommit, signDeliver, signReveal,
  type BoardDomain, type BoardPayload, type LedgerClient, type QuoteRequest, type SellerEvent, type Terms,
} from '@dl/shared';
import { HspBlockedError, HspSchemaError, HspToolError, SETTLED, buildCartMandate, requireUsableChain, type HspClient, type PaymentStatus, type UsableChain } from '@dl/hsp';
import type { UpstreamForwarder } from './upstream.ts';

/** garbage: posts a ciphertext whose payload does not match the commitment (board orders only). */
export type Fault = 'none' | 'fail' | 'timeout' | 'garbage';
export interface SellerIdentity { id: string; account: LocalAccount; faultRate: number }

export interface SellerOptions {
  identities: SellerIdentity[];
  client: HspClient;
  ledger: LedgerClient;
  forwarder: UpstreamForwarder;
  merchantName: string;
  slaSeconds: number;
  faultMode: Fault;
  storeFile: string;
  priceUsd?: number;
  random?: () => number;
  /** Chain witness: when set, buyers that send a public key get a commitment and an encrypted on-chain delivery. */
  board?: BoardDomain;
  paymentWindowSec?: number;
  graceSec?: number;
  pollMs?: number;
}

interface StoredOrder {
  flowId: string;
  paymentRequestId: string;
  terms: Terms;
  termsHash: `0x${string}`;
  request: QuoteRequest;
  fault: Fault;
  observed: boolean;
  /** "sending" is saved before the transfer so a restart can never send it twice. */
  forward: 'none' | 'sending' | 'sent' | 'failed';
  /** The ephemeral key is saved before the delivery is sent: without it a dispute cannot be answered. */
  board?: { payload: BoardPayload; committed: boolean; ephemeralPrivKey?: Hex; ciphertext?: Hex; delivered: boolean; stopped?: boolean };
}

/** Static demo rates per 1 USD; quotes carry source "demo rate table". */
const RATES: Record<string, number> = { KES: 129.4, NGN: 1540, PHP: 58.2, KRW: 1390, EUR: 0.92 };
export const skuFor = (r: QuoteRequest) => `fx-quote:${r.from}-${r.to}`;
const termsBody = quoteRequestSchema.extend({ sellerId: z.string(), buyer: address.optional(), buyerPubKey: hex.optional() });
const deliverBody = z.object({ flowId: z.string().min(1) });

export interface SellerApp { app: FastifyInstance; idle(): Promise<void> }

export function buildSeller(o: SellerOptions): SellerApp {
  const price = o.priceUsd ?? 1;
  const random = o.random ?? Math.random;
  const sellers = new Map(o.identities.map((i) => [i.id, i]));
  const orders = new Map<string, StoredOrder>(
    existsSync(o.storeFile) ? (JSON.parse(readFileSync(o.storeFile, 'utf8')) as StoredOrder[]).map((x) => [x.flowId, x]) : [],
  );
  mkdirSync(dirname(o.storeFile), { recursive: true });
  const save = () => {
    writeFileSync(`${o.storeFile}.tmp`, JSON.stringify([...orders.values()], null, 2));
    renameSync(`${o.storeFile}.tmp`, o.storeFile);
  };
  let chain: UsableChain | null = null;
  const getChain = async () => (chain ??= requireUsableChain(await o.client.getChainConfig()));
  const background = new Set<Promise<void>>();
  const lanes = new Map<string, Promise<void>>(); // one transfer at a time per wallet (nonces)
  const hanging = new Set<() => void>();

  const emit = (type: SellerEvent['type'], order: StoredOrder, data: Record<string, unknown> = {}, induced = false) =>
    o.ledger.post('/ingest/seller-event', {
      id: randomUUID(), type, flowId: order.flowId, sellerId: order.terms.sellerId,
      at: new Date().toISOString(), induced, simulated: o.client.simulated, data,
    } satisfies SellerEvent);

  function startForward(order: StoredOrder, payment: PaymentStatus) {
    if (order.forward !== 'none') return;
    order.forward = 'sending';
    save();
    const seller = sellers.get(order.terms.sellerId)!;
    const run = async () => {
      try {
        const r = await o.forwarder.forward({ payment, priceUsd: order.terms.priceUsd, seller: seller.account });
        order.forward = 'sent';
        save();
        await emit('UPSTREAM_TRANSFER_SENT', order, { ...r, from: seller.account.address });
      } catch (e) {
        order.forward = 'failed';
        save();
        await emit('UPSTREAM_TRANSFER_FAILED', order, { error: e instanceof Error ? e.message.split('\n')[0] : String(e) });
      }
    };
    const p = (lanes.get(seller.id) ?? Promise.resolve()).then(run);
    lanes.set(seller.id, p);
    background.add(p);
    void p.finally(() => background.delete(p));
  }

  const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref(); });
  let closing = false;
  const watched = new Set<string>();

  /** Delivers on settlement without waiting for the buyer to ask: the chain, not the buyer, is the witness. */
  function watchPayment(order: StoredOrder) {
    if (!order.board?.committed || order.board.delivered || order.board.stopped || watched.has(order.flowId)) return;
    watched.add(order.flowId);
    const giveUp = order.terms.deliverBy! * 1000 + 600_000;
    const run = async () => {
      while (!closing && Date.now() < giveUp) {
        try {
          const payment = await o.client.queryPayment({ flowId: order.flowId });
          if (payment.status === 'payment-failed') return;
          if (payment.status && SETTLED.has(payment.status)) {
            if (!order.observed) {
              order.observed = true;
              save();
              void emit('PAYMENT_OBSERVED', order, { status: payment.status, txHash: payment.txHash });
            }
            startForward(order, payment);
            await deliverOnBoard(order);
            return;
          }
        } catch (e) {
          if (e instanceof HspBlockedError) return;
          await emit('BOARD_ERROR', order, { error: e instanceof Error ? e.message.split('\n')[0] : String(e) });
        }
        await sleep(o.pollMs ?? 15_000);
      }
    };
    const p = run().finally(() => watched.delete(order.flowId));
    // Not in `background`: an unpaid order must not keep idle() waiting.
    void p.catch(() => {});
  }

  async function deliverOnBoard(order: StoredOrder) {
    const b = order.board!;
    if (b.delivered) return;
    if (order.fault === 'fail' || order.fault === 'timeout') {
      b.stopped = true;
      save();
      await emit('DELIVERY_FAILED', order, { reason: `fault injection: ${order.fault}, nothing is posted` }, true);
      return;
    }
    const seller = sellers.get(order.terms.sellerId)!.account;
    const orderId = orderIdOf(order.flowId);
    if (!b.ciphertext) {
      const key = newEphemeralKey();
      const content = order.fault === 'garbage' ? { note: 'not the committed payload', nonce: bytesToHex(randomBytes(32)) } : b.payload;
      b.ciphertext = encryptFor(order.terms.buyerPubKey!, orderId, canonicalJson(content), key);
      b.ephemeralPrivKey = key;
      save();
    }
    const sellerSig = await signDeliver(seller, o.board!, { orderId, ciphertext: b.ciphertext });
    const sent = await o.ledger.request<{ txHash: Hex | null }>('/relay/deliver', { flowId: order.flowId, ciphertext: b.ciphertext, sellerSig });
    b.delivered = true;
    save();
    await emit('BOARD_DELIVERED', order, { txHash: sent.txHash }, order.fault === 'garbage');
  }

  const app = Fastify({ bodyLimit: 64 * 1024, forceCloseConnections: true });

  app.get('/.well-known/agent-card.json', async () => ({
    name: 'FxQuoteVendor',
    description: 'FX quotes paid per call through HSP',
    skills: [{ id: 'fx-quote', pairs: Object.keys(RATES).map((to) => `USD-${to}`) }],
    price: { amount: price, currency: 'USD' },
    slaSeconds: o.slaSeconds,
    payment: { method: 'HSP', merchantName: o.merchantName },
    sellers: o.identities.map((i) => ({ sellerId: i.id, address: i.account.address })),
    simulated: o.client.simulated,
  }));

  app.post('/quotes/terms', async (req, reply) => {
    const parsed = termsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid request', orderCreated: false });
    const { sellerId, buyer, buyerPubKey, ...request } = parsed.data;
    const seller = sellers.get(sellerId);
    if (!seller) return reply.code(404).send({ error: 'unknown seller', orderCreated: false });
    if (request.from !== 'USD' || !RATES[request.to]) return reply.code(422).send({ error: 'unsupported pair', orderCreated: false });
    const header = req.headers['x-demo-fault'];
    if (header !== undefined && !['none', 'fail', 'timeout', 'garbage'].includes(String(header))) {
      return reply.code(400).send({ error: 'bad X-Demo-Fault', orderCreated: false });
    }
    const fault: Fault = header !== undefined ? (header as Fault) : random() < seller.faultRate ? o.faultMode : 'none';

    if (fault === 'garbage' && !o.board) return reply.code(400).send({ error: 'garbage needs the delivery board', orderCreated: false });
    if ((buyer === undefined) !== (buyerPubKey === undefined)) return reply.code(400).send({ error: 'buyer and buyerPubKey go together', orderCreated: false });
    if (buyer && buyerPubKey && !pubKeyMatches(buyerPubKey, buyer)) return reply.code(422).send({ error: 'buyerPubKey does not belong to buyer', orderCreated: false });

    const base = { sku: skuFor(request), priceUsd: price, slaSeconds: o.slaSeconds, requestHash: hashCanonical(request), sellerId, payTo: seller.account.address };
    let payload: BoardPayload | null = null;
    if (o.board && buyer && buyerPubKey) {
      const now = Date.now();
      const rate = Math.round(RATES[request.to]! * (1 + (random() - 0.5) * 0.006) * 1e4) / 1e4;
      payload = {
        ...request, sku: base.sku, sellerId, requestHash: base.requestHash, rate, recipientGets: Math.round(request.amount * rate * 100) / 100,
        quotedAt: new Date(now).toISOString(), validUntil: new Date(now + 60 * 60_000).toISOString(), source: 'demo rate table', nonce: bytesToHex(randomBytes(32)),
      };
    }
    // The terms hash goes into the HSP cart description, so the payment itself refers to the commitment.
    const terms: Terms = payload
      ? { ...base, buyer: buyer!, buyerPubKey: buyerPubKey!, commitment: hashCanonical(payload), deliverBy: Math.floor(Date.now() / 1000) + (o.paymentWindowSec ?? 120) + o.slaSeconds }
      : base;
    const termsHash = hashCanonical(terms);
    let created;
    try {
      const cartMandate = buildCartMandate({
        orderId: `dl-${randomUUID()}`, chain: await getChain(), payTo: terms.payTo, priceUsd: price,
        description: `${terms.sku} terms=${termsHash}`, expiresAt: new Date(Date.now() + 3_600_000),
      });
      created = await o.client.createOrder({ merchantName: o.merchantName, payTo: terms.payTo, cartMandate });
    } catch (e) {
      // A timeout may have created the order: say so, so that nobody blindly creates a second one.
      const rejected = e instanceof HspToolError || (e instanceof HspSchemaError && /nothing was sent|get_chain_config|testnet/.test(e.message));
      return reply.code(502).send({ error: e instanceof Error ? e.message : String(e), orderCreated: rejected ? false : 'unknown' });
    }
    const order: StoredOrder = {
      flowId: created.flowId, paymentRequestId: created.paymentRequestId, terms, termsHash, request, fault, observed: false, forward: 'none',
      ...(payload ? { board: { payload, committed: false, delivered: false } } : {}),
    };
    orders.set(order.flowId, order);
    save();
    await emit('ORDER_CREATED', order, { paymentRequestId: order.paymentRequestId, terms, termsHash, inducedFault: fault === 'none' ? null : fault }, fault !== 'none');
    let commitTx: Hex | null = null;
    if (order.board) {
      const orderId = orderIdOf(order.flowId);
      try {
        const sellerSig = await signCommit(seller.account, o.board!, { orderId, seller: terms.payTo, buyer: terms.buyer!, commitment: terms.commitment!, deliverBy: terms.deliverBy! });
        commitTx = (await o.ledger.request<{ txHash: Hex | null }>('/relay/commit', { flowId: order.flowId, sellerSig })).txHash;
      } catch (e) {
        // Nothing was paid, but the HSP order exists; the buyer keeps its key locked.
        return reply.code(502).send({ error: `commitment failed: ${e instanceof Error ? e.message : e}`, orderCreated: true });
      }
      order.board.committed = true;
      save();
      await emit('BOARD_COMMITTED', order, { txHash: commitTx });
      watchPayment(order);
    }
    return { terms, termsHash, flowId: order.flowId, paymentRequestId: order.paymentRequestId, commitTx, simulated: o.client.simulated };
  });

  app.post('/quotes/deliver', async (req, reply) => {
    const parsed = deliverBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid request' });
    const order = orders.get(parsed.data.flowId);
    if (!order) return reply.code(404).send({ error: 'unknown order' });
    if (order.board) return reply.code(409).send({ error: 'this order is delivered on the DeliveryBoard' });
    let payment: PaymentStatus;
    try {
      payment = await o.client.queryPayment({ flowId: order.flowId });
    } catch (e) {
      return reply.code(502).send({ error: `payment check failed: ${e instanceof Error ? e.message : e}` });
    }
    if (!payment.status || !SETTLED.has(payment.status)) return reply.code(402).send({ error: 'payment not settled', status: payment.status });
    if (!order.observed) {
      order.observed = true;
      save();
      void emit('PAYMENT_OBSERVED', order, { status: payment.status, txHash: payment.txHash });
    }
    startForward(order, payment);

    if (order.fault === 'fail') {
      void emit('DELIVERY_FAILED', order, { reason: 'fault injection: fail' }, true);
      return reply.code(503).send({ error: 'quote service unavailable' });
    }
    if (order.fault === 'timeout') {
      void emit('DELIVERY_FAILED', order, { reason: 'fault injection: timeout' }, true);
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); hanging.delete(done); resolve(); };
        const timer = setTimeout(done, (order.terms.slaSeconds + 5) * 1000);
        hanging.add(done);
        reply.raw.once('close', done);
      });
      return reply.code(504).send({ error: 'timed out' });
    }

    const rate = Math.round(RATES[order.request.to]! * (1 + (random() - 0.5) * 0.006) * 1e4) / 1e4;
    const now = Date.now();
    const quote = {
      flowId: order.flowId, ...order.request, rate, recipientGets: Math.round(order.request.amount * rate * 100) / 100,
      quotedAt: new Date(now).toISOString(), validUntil: new Date(now + 10 * 60_000).toISOString(),
      source: 'demo rate table', termsHash: order.termsHash,
    };
    const sellerSig = await signCanonical(sellers.get(order.terms.sellerId)!.account, quote);
    void emit('DELIVERY_SERVED', order, { payloadHash: hashCanonical({ ...quote, sellerSig }) });
    return { ...quote, sellerSig };
  });

  // Voluntary, and only while the ledger records a dispute: a reveal makes the payload public, so nobody can trigger one at will.
  app.post<{ Params: { flowId: string } }>('/disputes/:flowId/reveal', async (req, reply) => {
    const order = orders.get(req.params.flowId);
    if (!order?.board?.delivered || !order.board.ephemeralPrivKey) return reply.code(404).send({ error: 'no board delivery for this order' });
    try {
      const { verdict } = await o.ledger.get<{ verdict: { verdict: string } | null }>(`/orders/${encodeURIComponent(order.flowId)}`);
      if (!['DISPUTE_AWAITING_REVEAL', 'POSTED_ONCHAIN_DISPUTED'].includes(verdict?.verdict ?? '')) return reply.code(409).send({ error: 'no open dispute' });
      const ephemeralPrivKey = order.board.ephemeralPrivKey;
      const sellerSig = await signReveal(sellers.get(order.terms.sellerId)!.account, o.board!, { orderId: orderIdOf(order.flowId), ephemeralPrivKey });
      const sent = await o.ledger.request<{ txHash: Hex | null }>('/relay/reveal', { flowId: order.flowId, ephemeralPrivKey, sellerSig });
      await emit('BOARD_REVEALED', order, { txHash: sent.txHash });
      return { revealed: true, txHash: sent.txHash };
    } catch (e) {
      return reply.code(502).send({ error: e instanceof Error ? e.message : String(e) });
    }
  });

  app.addHook('onReady', async () => { for (const order of orders.values()) watchPayment(order); });
  app.addHook('preClose', async () => { closing = true; for (const done of [...hanging]) done(); });

  return {
    app,
    async idle() {
      while (background.size) await Promise.all(background);
      await o.ledger.flush();
    },
  };
}
