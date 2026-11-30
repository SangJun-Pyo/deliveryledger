import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ZodType } from 'zod';
import { buyerEventSchema, heartbeatSchema, sellerEventSchema, signedReceiptSchema } from '@dl/shared';
import { IngestError, type Ledger } from './ledger.ts';

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new IngestError(400, `invalid body: ${r.error.issues.map((i) => i.path.join('.') || 'body').join(', ')}`);
  return r.data;
}

export function buildLedgerApp(ledger: Ledger, o: { ingestToken?: string } = {}): FastifyInstance {
  const app = Fastify({ bodyLimit: 256 * 1024, forceCloseConnections: true });

  app.setErrorHandler((e, _req, reply) => {
    if (e instanceof IngestError) return reply.code(e.status).send({ error: e.message });
    const status = (e as { statusCode?: number }).statusCode ?? 500;
    return reply.code(status).send({ error: status < 500 && e instanceof Error ? e.message : 'internal error' });
  });

  app.addHook('onRequest', async (req) => {
    if (!o.ingestToken || !req.url.startsWith('/ingest/')) return;
    const got = Buffer.from(req.headers.authorization ?? '');
    const want = Buffer.from(`Bearer ${o.ingestToken}`);
    if (got.length !== want.length || !timingSafeEqual(got, want)) throw new IngestError(401, 'ingest token required');
  });

  app.post('/ingest/seller-event', async (req) => {
    const e = parse(sellerEventSchema, req.body);
    ledger.ingestSeller(e);
    if (e.type === 'PAYMENT_OBSERVED') void ledger.pollOne(e.flowId);
    return { ok: true };
  });
  app.post('/ingest/buyer-event', async (req) => {
    const e = parse(buyerEventSchema, req.body);
    ledger.ingestBuyer(e);
    if (e.type === 'PAYMENT_SETTLED') void ledger.pollOne(e.flowId); // a hint to look now; HSP's answer is what counts
    return { ok: true };
  });
  app.post('/ingest/receipt', async (req) => ({ ok: true, ...(await ledger.ingestReceipt(parse(signedReceiptSchema, req.body))) }));
  app.post('/ingest/heartbeat', async (req) => {
    const h = parse(heartbeatSchema, req.body);
    ledger.heartbeat(h.agent, h.ts);
    return { ok: true };
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/orders', async () => ledger.listOrders());
  app.get<{ Params: { id: string } }>('/orders/:id', async (req, reply) => ledger.getOrder(req.params.id) ?? reply.code(404).send({ error: 'unknown order' }));
  return app;
}
