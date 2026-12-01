import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ZodType } from 'zod';
import { buyerEventSchema, heartbeatSchema, sellerEventSchema, signedReceiptSchema } from '@dl/shared';
import type { AnchorChain } from './anchor.ts';
import { caseIdOf, type EvidenceStore } from './evidence.ts';
import type { Explainer } from './explain.ts';
import { IngestError, type Ledger } from './ledger.ts';

export interface LedgerAppOptions {
  ingestToken?: string;
  evidence?: EvidenceStore;
  anchorChain?: AnchorChain | null;
  explainer?: Explainer | null;
  /** Public display facts: explorers, registry address, chain ids. */
  info?: Record<string, unknown>;
}

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new IngestError(400, `invalid body: ${r.error.issues.map((i) => i.path.join('.') || 'body').join(', ')}`);
  return r.data;
}

export function buildLedgerApp(ledger: Ledger, o: LedgerAppOptions = {}): FastifyInstance {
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
    ledger.heartbeat(h.agent, h.ts, h.simulated);
    return { ok: true };
  });

  type ById = { Params: { id: string } };
  const flowOf = (id: string): string => {
    const row = ledger.verdictRows().find((r) => r.id === id || caseIdOf(r.id) === id);
    if (!row) throw new IngestError(404, 'unknown case');
    return row.id;
  };
  const store = () => {
    if (!o.evidence) throw new IngestError(503, 'evidence store not configured');
    return o.evidence;
  };
  app.get('/sellers', async () => ledger.sellers());
  app.get('/info', async () => ({ ...ledger.ruleInfo(), explain: !!o.explainer, anchorChainId: o.anchorChain?.chainId ?? null, ...o.info }));
  app.get<ById>('/cases/:id/evidence', async (req) => {
    const flowId = flowOf(req.params.id);
    return { caseId: caseIdOf(flowId), flowId, ...store().get(flowId), anchors: ledger.getOrder(flowId)!.anchors };
  });
  app.get<ById>('/cases/:id/onchain', async (req) => {
    const caseId = caseIdOf(flowOf(req.params.id));
    if (!o.anchorChain) return { caseId, configured: false, evidenceHash: null };
    try {
      return { caseId, configured: true, chainId: o.anchorChain.chainId, evidenceHash: await o.anchorChain.evidenceOf(caseId) };
    } catch {
      throw new IngestError(502, 'anchor chain unreachable');
    }
  });
  app.post<ById>('/cases/:id/explain', async (req) => {
    const flowId = flowOf(req.params.id);
    if (!o.explainer) throw new IngestError(503, 'AI explanation is not configured');
    try {
      return { text: await o.explainer.explain(store().get(flowId)), label: 'AI-generated explanation' };
    } catch {
      throw new IngestError(502, 'AI explanation unavailable');
    }
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/orders', async () => ledger.listOrders());
  app.get<{ Params: { id: string } }>('/orders/:id', async (req, reply) => ledger.getOrder(req.params.id) ?? reply.code(404).send({ error: 'unknown order' }));
  return app;
}
