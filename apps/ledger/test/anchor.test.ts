import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { canonicalJson, hashCanonical, signCanonical, type ReceiptBody, type Terms } from '@dl/shared';
import { MockHspClient, parseStatus } from '@dl/hsp';
import { Anchorer, EvidenceStore, Ledger, buildLedgerApp, caseIdOf, openDb, type AnchorChain, type AnchorInput } from '../src/index.ts';

const buyer = privateKeyToAccount(generatePrivateKey());
const seller = privateKeyToAccount(generatePrivateKey());
const T0 = Date.parse('2026-12-02T00:00:00Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const terms: Terms = { sku: 'fx-quote:USD-KES', priceUsd: 1, slaSeconds: 60, requestHash: hashCanonical({ a: 1 }), sellerId: 's1', payTo: seller.address };

class FakeChain implements AnchorChain {
  chainId: number;
  stored = new Map<Hex, Hex>();
  sent: AnchorInput[] = [];
  failConfirm: 'throw' | 'revert' | null = null;
  constructor(id = 133) { this.chainId = id; }
  async evidenceOf(id: Hex) { return this.stored.get(id) ?? null; }
  async send(i: AnchorInput) { this.sent.push(i); if (this.failConfirm !== 'revert') this.stored.set(i.caseId, i.evidenceHash); return `0x${'e'.repeat(64)}` as Hex; }
  async confirm() { if (this.failConfirm === 'throw') throw new Error('rpc down'); return this.failConfirm !== 'revert'; }
}

let dir: string;
let clock: number;
let ledger: Ledger;
let store: EvidenceStore;
let errors: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dl-ev-'));
  clock = T0;
  errors = [];
  ledger = new Ledger({ db: openDb(':memory:'), client: new MockHspClient(), buyer: buyer.address, sellers: { s1: seller.address }, outflowWindowSec: 600, graceSec: 30, now: () => clock, onError: () => {} });
  store = new EvidenceStore(ledger, dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (s: number) => { clock = T0 + s * 1000; ledger.reconcile(); };
const anchorer = (chain: AnchorChain | null) => new Anchorer({ ledger, store, chain, now: () => clock, onError: (m) => errors.push(m) });
function order(real = true) {
  ledger.ingestSeller({
    id: randomUUID(), type: 'ORDER_CREATED', flowId: 'f1', sellerId: 's1', at: iso(0), induced: false, simulated: false,
    data: { paymentRequestId: 'p1', terms, termsHash: hashCanonical(terms), inducedFault: null },
  });
  if (real) ledger.db.exec('UPDATE orders SET simulated = 0');
}
const settle = () => ledger.applyStatus('f1', parseStatus({ payment: { status: 'payment-safe', tx_signature: '0xab' } }, false));
async function deliver() {
  const body: ReceiptBody = { flowId: 'f1', paymentRequestId: 'p1', termsHash: hashCanonical(terms), outcome: 'DELIVERED', deliveredPayloadHash: hashCanonical(1), attempts: [], signedAt: iso(5) };
  await ledger.ingestReceipt({ ...body, buyerSig: await signCanonical(buyer, body) });
}

describe('Anchorer', () => {
  it('waits for the money flow, then freezes and anchors exactly once', async () => {
    const chain = new FakeChain();
    order(); settle(); await deliver();
    expect(ledger.verdictRows()[0]!.verdict).toBe('COMPLETED');
    at(119); await anchorer(chain).tick();
    expect(chain.sent).toEqual([]);
    at(121); await anchorer(chain).tick(); await anchorer(chain).tick();
    expect(chain.sent).toHaveLength(1);
    const ev = store.get('f1');
    expect(chain.sent[0]).toMatchObject({ caseId: caseIdOf('f1'), evidenceHash: ev.evidenceHash, verdict: 2, ruleVersion: 1 });
    expect(ledger.getOrder('f1')!.anchors).toMatchObject([{ chain_id: 133, evidence_hash: ev.evidenceHash, tx_hash: `0x${'e'.repeat(64)}` }]);
  });
  it('a frozen bundle never changes and hashes to the anchored value from disk', async () => {
    const chain = new FakeChain();
    order(); settle(); at(200); await anchorer(chain).tick();
    const before = store.get('f1');
    expect(before).toMatchObject({ frozen: true, bundle: { verdict: 'INSUFFICIENT_EVIDENCE' } });
    await deliver(); // late arrival changes the live verdict, not the evidence
    expect(ledger.verdictRows()[0]!.verdict).toBe('COMPLETED');
    expect(store.get('f1')).toEqual(before);
    const disk = readFileSync(join(dir, `${caseIdOf('f1')}.json`), 'utf8');
    expect(disk).toBe(canonicalJson(before.bundle));
    expect(hashCanonical(JSON.parse(disk))).toBe(chain.stored.get(caseIdOf('f1')));
  });
  it('resumes after losing the connection without sending twice', async () => {
    const chain = new FakeChain();
    chain.failConfirm = 'throw';
    order(); settle(); at(200);
    await anchorer(chain).tick();
    expect(errors[0]).toMatch(/rpc down/);
    chain.failConfirm = null;
    await anchorer(chain).tick();
    expect(chain.sent).toHaveLength(1);
    expect(ledger.getOrder('f1')!.anchors).toHaveLength(1);
  });
  it('retries a reverted tx', async () => {
    const chain = new FakeChain();
    chain.failConfirm = 'revert';
    order(); settle(); at(200); await anchorer(chain).tick();
    expect(ledger.getOrder('f1')!.anchors).toEqual([]);
    chain.failConfirm = null;
    await anchorer(chain).tick();
    expect(chain.sent).toHaveLength(2);
  });
  it('refuses to claim an anchor that holds another hash', async () => {
    const chain = new FakeChain();
    chain.stored.set(caseIdOf('f1'), hashCanonical('other'));
    order(); settle(); at(200); await anchorer(chain).tick();
    expect(errors[0]).toMatch(/different hash/);
    expect(ledger.getOrder('f1')!.anchors).toEqual([]);
  });
  it('freezes but never anchors simulated or undecided cases', async () => {
    const chain = new FakeChain();
    order(false);
    at(500); await anchorer(chain).tick(); // pending payment
    expect(store.get('f1').frozen).toBe(false);
    settle(); at(1000); await anchorer(chain).tick();
    expect(store.get('f1')).toMatchObject({ frozen: true, bundle: { simulated: true } });
    expect(chain.sent).toEqual([]);
  });
  it('re-anchors the same bundle on a second chain', async () => {
    const test = new FakeChain(133);
    const main = new FakeChain(177);
    order(); settle(); at(200);
    await anchorer(test).tick(); await anchorer(main).tick(); await anchorer(test).tick();
    expect(main.sent[0]!.evidenceHash).toBe(test.sent[0]!.evidenceHash);
    expect(test.sent).toHaveLength(1);
    expect(ledger.getOrder('f1')!.anchors).toHaveLength(2);
    expect(ledger.listOrders()).toHaveLength(1);
    expect(ledger.verdictRows()).toHaveLength(1);
  });
});

describe('case API', () => {
  it('serves evidence, on-chain lookup, sellers and the explanation', async () => {
    const chain = new FakeChain();
    order(); settle(); at(200); await anchorer(chain).tick();
    const explainer = { explain: async () => 'because' };
    const app = buildLedgerApp(ledger, { evidence: store, anchorChain: chain, explainer, ingestToken: 'x'.repeat(16) });
    const get = async (url: string) => (await app.inject(url)).json();
    for (const id of ['f1', caseIdOf('f1')]) {
      const e = await get(`/cases/${id}/evidence`);
      expect(hashCanonical(e.bundle)).toBe(e.evidenceHash);
      expect((await get(`/cases/${id}/onchain`)).evidenceHash).toBe(e.evidenceHash);
    }
    expect((await get('/sellers'))[0]).toMatchObject({ sellerId: 's1', insufficient: 1 });
    expect((await app.inject({ method: 'POST', url: '/cases/f1/explain' })).json()).toMatchObject({ text: 'because', label: 'AI-generated explanation' });
    expect((await app.inject('/cases/nope/evidence')).statusCode).toBe(404);
    const bare = buildLedgerApp(ledger);
    expect((await bare.inject({ method: 'POST', url: '/cases/f1/explain' })).statusCode).toBe(503);
  });
});

describe('ledger verdicts', () => {
  it('polls simulated orders only with the simulated client', async () => {
    const real = new MockHspClient();
    Object.defineProperty(real, 'simulated', { value: false });
    const asked: string[] = [];
    real.queryPayment = async ({ flowId }) => { asked.push(flowId!); return parseStatus({}, false); };
    const sim = new MockHspClient();
    sim.queryPayment = async () => parseStatus({ payment: { status: 'payment-safe' } }, true);
    const make = (simClient?: MockHspClient) => {
      const l = new Ledger({ db: openDb(':memory:'), client: real, simClient, buyer: buyer.address, sellers: { s1: seller.address }, outflowWindowSec: 600, graceSec: 30 });
      for (const [flowId, simulated] of [['r', false], ['s', true]] as const) {
        l.ingestSeller({ id: randomUUID(), type: 'ORDER_CREATED', flowId, sellerId: 's1', at: new Date().toISOString(), induced: false, simulated, data: { paymentRequestId: 'p', terms, termsHash: hashCanonical(terms), inducedFault: null } });
      }
      return l;
    };
    const without = make();
    await without.poll();
    expect((without.getOrder('s')!.payment as any).status).toBeNull();
    const both = make(sim);
    await both.poll();
    expect((both.getOrder('s')!.payment as any).status).toBe('payment-safe');
    expect(asked).toEqual(['r', 'r']);
  });
  it('records every verdict change', () => {
    order(); settle(); at(200);
    const types = (ledger.getOrder('f1')!.events as any[]).filter((e) => e.type === 'VERDICT').map((e) => JSON.parse(e.payload_json).to);
    expect(types).toEqual(['PENDING_PAYMENT', 'AWAITING_DELIVERY', 'INSUFFICIENT_EVIDENCE']);
  });
});
