import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { LedgerClient, MemoryBoard, encryptFor, hashCanonical, newEphemeralKey, orderIdOf, proveDecryption, publicKeyOf, signProof, signCommit, signDeliver, signReveal, type BoardOrder } from '@dl/shared';
import { MockHspClient } from '@dl/hsp';
import { SimulatedForwarder, buildSeller, type SellerIdentity } from '@dl/seller';
import { BoardWatcher, Ledger, Relay, buildLedgerApp, openDb } from '@dl/ledger';
import { BuyerAgent, SpendBook, type OrderInput } from '../src/index.ts';

const buyerKey = generatePrivateKey();
const buyer = privateKeyToAccount(buyerKey);
const identity: SellerIdentity = { id: 's1', account: privateKeyToAccount(generatePrivateKey()), faultRate: 0 };
const stranger = privateKeyToAccount(generatePrivateKey());
vi.setConfig({ testTimeout: 20_000 }); // some cases wait for real deadlines
const cleanups: (() => unknown)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const c of cleanups.splice(0).reverse()) await c(); });

async function world() {
  const dir = mkdtempSync(join(tmpdir(), 'dl-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const client = new MockHspClient();
  const board = new MemoryBoard();
  let offset = 0;
  const ledger = new Ledger({
    db: openDb(':memory:'), client, buyer: buyer.address, sellers: { s1: identity.account.address }, outflowWindowSec: 600, graceSec: 1,
    ruleVersion: 3, clockSkewMs: 1000, now: () => Date.now() + offset,
  });
  const watcher = new BoardWatcher(ledger, board);
  const token = 'test-token-of-sixteen-chars';
  const app = buildLedgerApp(ledger, { relay: new Relay(ledger, board), ingestToken: token });
  const ledgerUrl = await app.listen({ port: 0, host: '127.0.0.1' });
  cleanups.push(() => app.close());
  const seller = buildSeller({
    identities: [identity], client, forwarder: new SimulatedForwarder(0.8), merchantName: 'FinVibe', slaSeconds: 1, faultMode: 'fail', storeFile: join(dir, 'seller.json'),
    ledger: new LedgerClient(ledgerUrl, token), board: { chainId: board.chainId, address: board.address }, paymentWindowSec: 2, pollMs: 20,
  });
  const sellerUrl = await seller.app.listen({ port: 0, host: '127.0.0.1' });
  cleanups.push(() => seller.app.close());
  const agent = new BuyerAgent({
    account: buyer, client, ledger: new LedgerClient(ledgerUrl, token, () => {}), sellerUrl, spend: new SpendBook(join(dir, 'spend.json')),
    policy: { maxPerOrderUsd: 2, maxDailyUsd: 20, allowedSkus: ['fx-quote:USD-KES'], maxSlaSeconds: 120 },
    approve: null, stateDir: join(dir, 'orders'), log: () => {}, fallbackMaxRaw: 1_500_000n, pollMs: 5, heartbeatMs: 50,
    board: { reader: board, privateKey: buyerKey, publicKey: publicKeyOf(buyerKey), graceSec: 1, pollMs: 20, clockSkewMs: 1000 },
  });
  cleanups.push(() => agent.heartbeat.stop());
  const buy = (over: Partial<OrderInput> = {}) => agent.run({ key: 'k1', request: { from: 'USD', to: 'KES', amount: 500 }, sellerId: 's1', ...over });
  const settle = async (aheadMs = 0) => { await seller.idle(); await watcher.tick(); offset = aheadMs; if (aheadMs) ledger.setBoardSeen((Date.now() + aheadMs) / 1000); ledger.reconcile(); };
  const verdict = (id: string) => (ledger.getOrder(id)!.verdict as any).verdict as string;
  const relay = (path: string, body: object, auth = true) => fetch(`${ledgerUrl}/relay/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { dir, client, board, ledger, ledgerUrl, seller, sellerUrl, buy, settle, verdict, relay };
}

describe('chain witness', () => {
  it('commits before payment, delivers encrypted, and completes', async () => {
    const w = await world();
    const r = await w.buy();
    await w.settle();
    expect(r.receipt).toMatchObject({ outcome: 'DELIVERED', commitmentMatched: true });
    expect(w.verdict(r.flowId!)).toBe('COMPLETED');
    const d = w.ledger.getOrder(r.flowId!) as any;
    expect(d.board.commitment).toMatchObject({ simulated: 1, commit_tx: null });
    expect(Buffer.from(d.board.delivery.ciphertext_hex.slice(2), 'hex').toString('latin1')).not.toContain('KES');
    expect(d.v1.verdict).toBe('COMPLETED');
    const types = d.events.map((e: any) => e.type);
    expect(types.indexOf('BOARD_COMMITTED')).toBeLessThan(types.indexOf('SIGNED'));
  });
  it('no posting by the deadline is proven without the buyer', async () => {
    const w = await world();
    const r = await w.buy({ demoFault: 'fail', reporting: false });
    await w.settle(20_000);
    expect(w.ledger.getOrder(r.flowId!)!.receipt).toBeNull();
    expect(w.verdict(r.flowId!)).toBe('NOT_POSTED_BY_DEADLINE');
  });
  it('the chain fills a reporting gap', async () => {
    const w = await world();
    const r = await w.buy({ reporting: false });
    await w.settle(20_000);
    expect(w.verdict(r.flowId!)).toBe('POSTED_ONCHAIN');
    expect((w.ledger.getOrder(r.flowId!) as any).v1.verdict).toBe('INSUFFICIENT_EVIDENCE');
  });
  it('a false NOT_DELIVERED is disputed until the seller reveals, then counted for the buyer', async () => {
    const w = await world();
    const r = await w.buy({ demoFalseClaim: true });
    await w.settle(20_000);
    expect(r.receipt?.outcome).toBe('NOT_DELIVERED');
    expect(w.verdict(r.flowId!)).toBe('POSTED_ONCHAIN_DISPUTED');
    expect(w.ledger.buyers()[0]).toMatchObject({ claimsNotSupported: 0 });
    expect((await fetch(`${w.sellerUrl}/disputes/${r.flowId}/reveal`, { method: 'POST' })).status).toBe(200);
    expect(w.verdict(r.flowId!)).toBe('COMMITTED_PAYLOAD_VERIFIED');
    expect((w.ledger.getOrder(r.flowId!)!.verdict as any).flags_json).toContain('BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD');
    expect(w.ledger.getOrder(r.flowId!)!.order).toMatchObject({ induced_false_claim: 1 });
    expect((w.ledger.getOrder(r.flowId!) as any).v1.verdict).toBe('NON_DELIVERY_SUSPECTED');
    expect(w.ledger.buyers()[0]).toMatchObject({ claimsNotSupported: 1, escalation: null });
  });
  it('garbage: the buyer proves the mismatch without the seller; no reveal without a dispute', async () => {
    const w = await world();
    const reveal = (id: string) => fetch(`${w.sellerUrl}/disputes/${id}/reveal`, { method: 'POST' });
    const ok = await w.buy();
    await w.settle();
    expect((await reveal(ok.flowId!)).status).toBe(409);
    const r = await w.buy({ key: 'k2', demoFault: 'garbage' });
    await w.settle();
    expect(r.receipt).toMatchObject({ outcome: 'INVALID_DELIVERY', commitmentMatched: false });
    expect((await fetch(`${w.ledgerUrl}/cases/${ok.flowId}/verify`)).status).toBe(409);
    expect((w.ledger.getOrder(r.flowId!) as any).board).toMatchObject({ reveal: null, proof: { proof_valid: 1, commitment_match: 0 } });
    expect((await reveal(r.flowId!)).status).toBe(409);
    expect(w.verdict(r.flowId!)).toBe('COMMITTED_PAYLOAD_MISMATCH');
    expect(await (await fetch(`${w.ledgerUrl}/cases/${r.flowId}/verify`)).json()).toMatchObject({ by: 'buyer proof', valid: true, decrypted: true, commitmentMatch: false, chainMatches: true });
  });
  it('without the proof the same case stays disputed', async () => {
    const w = await world();
    vi.spyOn(w.board, 'prove').mockRejectedValue(new Error('down'));
    const r = await w.buy({ demoFault: 'garbage' });
    await w.settle();
    expect(w.verdict(r.flowId!)).toBe('POSTED_ONCHAIN_DISPUTED');
    expect((await fetch(`${w.ledgerUrl}/cases/${r.flowId}/verify`)).status).toBe(409);
  });
  it('a proof made with another key changes nothing', async () => {
    const w = await world();
    vi.spyOn(w.board, 'prove').mockRejectedValueOnce(new Error('down'));
    const r = await w.buy({ demoFault: 'garbage' });
    const d = (w.ledger.getOrder(r.flowId!) as any).board.delivery;
    const orderId = orderIdOf(r.flowId!);
    const m = { orderId, ...proveDecryption(d.ciphertext_hex, orderId, generatePrivateKey()) };
    expect((await w.relay('proof', { flowId: r.flowId, sharedPoint: m.sharedPoint, proof: m.proof, buyerSig: await signProof(stranger, w.board, m) })).status).toBe(422);
    expect((await w.relay('proof', { flowId: r.flowId, sharedPoint: m.sharedPoint, proof: m.proof, buyerSig: await signProof(buyer, w.board, m) })).status).toBe(200);
    expect(w.verdict(r.flowId!)).toBe('POSTED_ONCHAIN_DISPUTED');
  });
  it('a buyer lying about a valid delivery is answered by a reveal', async () => {
    const w = await world();
    const r = await w.buy({ demoFalseClaim: true });
    const stored = JSON.parse(readFileSync(join(w.dir, 'seller.json'), 'utf8'))[0];
    const m = { orderId: orderIdOf(r.flowId!), ephemeralPrivKey: stored.board.ephemeralPrivKey };
    expect((await w.relay('reveal', { flowId: r.flowId, ephemeralPrivKey: m.ephemeralPrivKey, sellerSig: await signReveal(identity.account, w.board, m) })).status).toBe(200);
    expect(w.verdict(r.flowId!)).toBe('COMMITTED_PAYLOAD_VERIFIED');
  });
});

describe('the buyer does not pay without the on-chain commitment', () => {
  const tamper = (change: (o: BoardOrder) => BoardOrder | null) => async () => {
    const w = await world();
    const real = w.board.order.bind(w.board);
    vi.spyOn(w.board, 'order').mockImplementation(async (id) => { const o = await real(id); return o && change(o); });
    const prepare = vi.spyOn(w.client, 'preparePayment');
    const r = await w.buy();
    expect(prepare).not.toHaveBeenCalled();
    expect(r.stage).toBe('rejected');
    return r.reason;
  };
  it('missing', async () => expect(await tamper(() => null)()).toContain('no commitment on the DeliveryBoard'));
  it('other seller', async () => expect(await tamper((o) => ({ ...o, seller: stranger.address }))()).toContain('another seller'));
  it('other buyer', async () => expect(await tamper((o) => ({ ...o, buyer: stranger.address }))()).toContain('another buyer'));
  it('other payload', async () => expect(await tamper((o) => ({ ...o, commitment: `0x${'1'.repeat(64)}` }))()).toContain('differs from the terms'));
  it('too little time', async () => expect(await tamper((o) => ({ ...o, deliverBy: 1 }))()).toContain('less than the SLA'));
  it('already delivered', async () => expect(await tamper((o) => ({ ...o, deliveredAt: 1 }))()).toContain('already delivered'));
});

describe('simulated orders next to real ones', () => {
  it('use their own board; its events never touch a real order, nor the other way round', async () => {
    const sim = new MockHspClient();
    const real = Object.assign(Object.create(sim) as MockHspClient, { simulated: false });
    const [board, simBoard] = [new MemoryBoard(), new MemoryBoard()];
    const ledger = new Ledger({
      db: openDb(':memory:'), client: real, simClient: sim, simBoard: true, buyer: buyer.address, sellers: { s1: identity.account.address }, outflowWindowSec: 600, graceSec: 1,
      ruleVersion: 3, clockSkewMs: 1000,
    });
    const commitment = `0x${'ab'.repeat(32)}` as const;
    const deliverBy = Math.floor(Date.now() / 1000) + 60;
    const terms = { sku: 'x', priceUsd: 1, slaSeconds: 1, requestHash: hashCanonical(1), sellerId: 's1', payTo: identity.account.address, buyer: buyer.address, buyerPubKey: publicKeyOf(buyerKey), commitment, deliverBy };
    const relay = new Relay(ledger, board, { sim: simBoard });
    for (const [flowId, simulated] of [['f-real', false], ['f-sim', true]] as const) {
      ledger.ingestSeller({ id: randomUUID(), type: 'ORDER_CREATED', flowId, sellerId: 's1', at: new Date().toISOString(), induced: false, simulated, data: { paymentRequestId: 'p', terms, termsHash: hashCanonical(terms), inducedFault: null } });
      const m = { orderId: orderIdOf(flowId), seller: terms.payTo, buyer: buyer.address, commitment, deliverBy };
      // An event from the wrong board first: it must not count.
      const wrong = simulated ? board : simBoard;
      ledger.applyBoard({ kind: 'committed', ...m, tx: null, at: 1 }, !simulated);
      expect(ledger.boardRows(flowId).commitment).toBeNull();
      await relay.commit({ flowId, sellerSig: await signCommit(identity.account, board, m) });
      expect(await (simulated ? simBoard : board).order(m.orderId)).not.toBeNull();
      expect(await wrong.order(m.orderId)).toBeNull();
    }
    expect(ledger.boardRows('f-sim').commitment).toMatchObject({ simulated: 1 });
    // MemoryBoard is always labeled simulated, so its event is refused for the real order.
    expect(ledger.boardRows('f-real').commitment).toBeNull();
    // "Read up to here" is kept per board: the simulated board's clock proves no absence for real orders.
    await new BoardWatcher(ledger, simBoard, true).tick();
    expect(ledger.getMeta('board:seen:sim')).not.toBeNull();
    expect(ledger.getMeta('board:seen')).toBeNull();
  });
});

describe('relay', () => {
  it('needs the token, a known order and the seller signature', async () => {
    const w = await world();
    const r = await w.buy({ demoFault: 'fail' });
    const orderId = orderIdOf(r.flowId!);
    const ciphertext = encryptFor(publicKeyOf(buyerKey), orderId, 'x', newEphemeralKey());
    const good = { flowId: r.flowId, ciphertext, sellerSig: await signDeliver(identity.account, w.board, { orderId, ciphertext }) };
    expect((await w.relay('deliver', good, false)).status).toBe(401);
    expect((await w.relay('deliver', { ...good, flowId: 'zz' })).status).toBe(404);
    expect((await w.relay('deliver', { ...good, sellerSig: await signDeliver(stranger, w.board, { orderId, ciphertext }) })).status).toBe(422);
    expect((await w.relay('deliver', { ...good, ciphertext: `0x${'00'.repeat(5000)}` })).status).toBe(413);
    const t = r.terms!;
    const m = { orderId, seller: t.payTo, buyer: t.buyer!, commitment: t.commitment!, deliverBy: t.deliverBy! };
    expect((await w.relay('commit', { flowId: r.flowId, sellerSig: await signCommit(stranger, w.board, m) })).status).toBe(422);
    // Repeating a finished action returns the first result instead of sending again.
    const send = vi.spyOn(w.board, 'commit');
    expect((await w.relay('commit', { flowId: r.flowId, sellerSig: await signCommit(identity.account, w.board, m) })).status).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });
});
