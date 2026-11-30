import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LocalAccount } from 'viem';
import { hashCanonical, quoteRequestSchema, signCanonical, type LedgerClient, type QuoteRequest, type SellerEvent, type Terms } from '@dl/shared';
import { HspSchemaError, HspToolError, SETTLED, buildCartMandate, requireUsableChain, type HspClient, type PaymentStatus, type UsableChain } from '@dl/hsp';
import type { UpstreamForwarder } from './upstream.ts';

export type Fault = 'none' | 'fail' | 'timeout';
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
}

/** Static demo rates per 1 USD; quotes carry source "demo rate table". */
const RATES: Record<string, number> = { KES: 129.4, NGN: 1540, PHP: 58.2, KRW: 1390, EUR: 0.92 };
export const skuFor = (r: QuoteRequest) => `fx-quote:${r.from}-${r.to}`;
const termsBody = quoteRequestSchema.extend({ sellerId: z.string() });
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
    const { sellerId, ...request } = parsed.data;
    const seller = sellers.get(sellerId);
    if (!seller) return reply.code(404).send({ error: 'unknown seller', orderCreated: false });
    if (request.from !== 'USD' || !RATES[request.to]) return reply.code(422).send({ error: 'unsupported pair', orderCreated: false });
    const header = req.headers['x-demo-fault'];
    if (header !== undefined && !['none', 'fail', 'timeout'].includes(String(header))) {
      return reply.code(400).send({ error: 'bad X-Demo-Fault', orderCreated: false });
    }
    const fault: Fault = header !== undefined ? (header as Fault) : random() < seller.faultRate ? o.faultMode : 'none';

    const terms: Terms = {
      sku: skuFor(request), priceUsd: price, slaSeconds: o.slaSeconds,
      requestHash: hashCanonical(request), sellerId, payTo: seller.account.address,
    };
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
    };
    orders.set(order.flowId, order);
    save();
    await emit('ORDER_CREATED', order, { paymentRequestId: order.paymentRequestId, terms, termsHash, inducedFault: fault === 'none' ? null : fault }, fault !== 'none');
    return { terms, termsHash, flowId: order.flowId, paymentRequestId: order.paymentRequestId, simulated: o.client.simulated };
  });

  app.post('/quotes/deliver', async (req, reply) => {
    const parsed = deliverBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid request' });
    const order = orders.get(parsed.data.flowId);
    if (!order) return reply.code(404).send({ error: 'unknown order' });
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

  app.addHook('preClose', async () => { for (const done of [...hanging]) done(); });

  return {
    app,
    async idle() {
      while (background.size) await Promise.all(background);
      await o.ledger.flush();
    },
  };
}
