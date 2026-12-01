import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { isAddressEqual, keccak256, type Hex, type LocalAccount } from 'viem';
import {
  address, checkPayload, decryptAsBuyer, hash32, hashCanonical, orderIdOf, proveDecryption, signCanonical, signProof, termsSchema, wellFormed,
  type BoardReader, type BuyerEvent, type LedgerClient, type QuoteRequest, type ReceiptBody, type SignedReceipt, type Terms,
} from '@dl/shared';
import { SETTLED, payOrder, pollPayment, rawCap, requireUsableChain, type ApprovalRequest, type HspClient, type LogFn } from '@dl/hsp';
import { checkPolicy, type Policy, type SpendBook } from './policy.ts';
import { validateQuote } from './validate.ts';

const cardSchema = z.object({ sellers: z.array(z.object({ sellerId: z.string(), address })) });
const termsReply = z.object({ terms: termsSchema, termsHash: hash32, flowId: z.string().min(1), paymentRequestId: z.string().min(1), commitTx: hash32.nullish() });

export interface BuyerOptions {
  account: LocalAccount;
  client: HspClient;
  ledger: LedgerClient;
  sellerUrl: string;
  policy: Policy;
  spend: SpendBook;
  /** Human prompt, or null to rely on the budget policy alone (APPROVAL_MODE=policy). */
  approve: ((r: ApprovalRequest) => Promise<boolean>) | null;
  stateDir: string;
  log: LogFn;
  fallbackMaxRaw: bigint;
  /** Chain witness: no matching on-chain commitment, no payment. */
  board?: { reader: BoardReader; privateKey: Hex; publicKey: Hex; graceSec: number; pollMs?: number; clockSkewMs?: number };
  maxAttempts?: number;
  backoffMs?: number;
  attemptTimeoutMs?: number;
  pollMs?: number;
  heartbeatMs?: number;
}

export interface OrderInput {
  /** Unique name; rerunning the same key resumes instead of buying again. */
  key: string;
  request: QuoteRequest;
  sellerId: string;
  demoFault?: 'none' | 'fail' | 'timeout' | 'garbage';
  reporting?: boolean;
  /** Demo only: sign NOT_DELIVERED although the delivery arrived. Marked as induced. */
  demoFalseClaim?: boolean;
}

type Attempt = ReceiptBody['attempts'][number];
export interface OrderRecord {
  key: string;
  request: QuoteRequest;
  sellerId: string;
  reporting: boolean;
  stage: 'ordering' | 'ordered' | 'submitting' | 'submitted' | 'settled' | 'signed' | 'done' | 'rejected' | 'payment-failed';
  simulated: boolean;
  terms?: Terms;
  termsHash?: `0x${string}`;
  flowId?: string;
  paymentRequestId?: string;
  paidAt?: string;
  attempts: Attempt[];
  /** Best delivery result so far; saved so a restart cannot downgrade it. */
  outcome?: ReceiptBody['outcome'];
  payloadHash?: `0x${string}`;
  receipt?: SignedReceipt;
  falseClaim?: boolean;
  board?: { fromBlock: number; commitTx: Hex | null; deliveryTx?: Hex | null; ciphertextHash?: Hex; commitmentMatched?: boolean; proofTx?: Hex | null };
  reason?: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

/** Sends a heartbeat every interval until stopped. */
export class Heartbeat {
  private timer: NodeJS.Timeout | null = null;
  private readonly ledger: LedgerClient;
  private readonly simulated: boolean;
  private readonly ms: number;
  constructor(ledger: LedgerClient, simulated: boolean, ms = 10_000) {
    this.ledger = ledger;
    this.simulated = simulated;
    this.ms = ms;
  }
  async start(): Promise<void> {
    if (this.timer) return;
    this.timer = setInterval(() => void this.ledger.heartbeat('buyer', this.simulated), this.ms);
    await this.ledger.heartbeat('buyer', this.simulated);
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export class BuyerAgent {
  /** Heartbeats describe the agent, so orders running side by side share one. */
  readonly heartbeat: Heartbeat;
  private readonly o: BuyerOptions;

  constructor(o: BuyerOptions) {
    this.o = o;
    this.heartbeat = new Heartbeat(o.ledger, o.client.simulated, o.heartbeatMs);
    mkdirSync(o.stateDir, { recursive: true });
  }

  private file(key: string) {
    if (!/^[\w-]+$/.test(key)) throw new Error('Order key may contain letters, digits, _ and - only');
    return join(this.o.stateDir, `${key}.json`);
  }
  private save(r: OrderRecord) {
    const f = this.file(r.key);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(`${f}.tmp`, JSON.stringify(r, null, 2));
    renameSync(`${f}.tmp`, f);
  }
  load(key: string): OrderRecord | null {
    return existsSync(this.file(key)) ? JSON.parse(readFileSync(this.file(key), 'utf8')) : null;
  }

  /** Local log always; the ledger only while reporting is on for this order. */
  private async event(r: OrderRecord, type: BuyerEvent['type'], data: Record<string, unknown>, induced = false) {
    this.o.log({ kind: 'buyer_event', simulated: r.simulated, key: r.key, flowId: r.flowId, type, induced, data });
    if (!r.flowId || (!r.reporting && type !== 'REPORTING_OFF')) return;
    await this.o.ledger.post('/ingest/buyer-event', {
      id: randomUUID(), type, flowId: r.flowId, at: new Date().toISOString(), induced, simulated: r.simulated, data,
    } satisfies BuyerEvent);
  }

  async run(i: OrderInput): Promise<OrderRecord> {
    let r = this.load(i.key);
    if (r && (hashCanonical(r.request) !== hashCanonical(i.request) || r.sellerId !== i.sellerId)) {
      throw new Error(`Saved order ${i.key} was for a different request`);
    }
    if (r?.stage === 'ordering') {
      throw new Error(`Order ${i.key}: the terms request was sent but its result is unknown. Check the seller/HSP logs; delete ${this.file(i.key)} only if no order exists.`);
    }
    if (!r) r = await this.order(i);
    if (r.reporting) await this.heartbeat.start();
    else this.heartbeat.stop();

    if (r.stage === 'ordered') await this.pay(r);
    if (r.stage === 'submitting' || r.stage === 'submitted') await this.awaitSettlement(r);
    if (r.stage === 'settled') await (r.terms!.commitment ? this.receiveFromBoard(r) : this.receive(r));
    if (r.stage === 'signed') {
      if (r.reporting) await this.o.ledger.post('/ingest/receipt', r.receipt);
      else this.o.log({ kind: 'receipt_withheld', simulated: r.simulated, key: r.key, flowId: r.flowId, induced: true, outcome: r.receipt!.outcome });
      r.stage = 'done';
      this.save(r);
    }
    return r;
  }

  private async order(i: OrderInput): Promise<OrderRecord> {
    const r: OrderRecord = {
      key: i.key, request: i.request, sellerId: i.sellerId, reporting: i.reporting ?? true,
      stage: 'ordering', simulated: this.o.client.simulated, attempts: [], ...(i.demoFalseClaim ? { falseClaim: true } : {}),
    };
    const { board } = this.o;
    if (board) r.board = { fromBlock: await board.reader.head(), commitTx: null };
    const cardRes = await fetch(new URL('/.well-known/agent-card.json', this.o.sellerUrl), { signal: AbortSignal.timeout(10_000) });
    const identity = cardSchema.parse(await cardRes.json()).sellers.find((s) => s.sellerId === i.sellerId);
    if (!identity) throw new Error(`Seller ${i.sellerId} is not on the agent card`);

    this.save(r);
    const res = await fetch(new URL('/quotes/terms', this.o.sellerUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(i.demoFault ? { 'x-demo-fault': i.demoFault } : {}) },
      body: JSON.stringify({ ...i.request, sellerId: i.sellerId, ...(board ? { buyer: this.o.account.address, buyerPubKey: board.publicKey } : {}) }),
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await res.json()) as { error?: string; orderCreated?: unknown };
    if (!res.ok) {
      if (body.orderCreated === false) rmSync(this.file(r.key)); // definitely nothing to pay for
      throw new Error(`Seller refused terms: HTTP ${res.status} ${body.error ?? ''}`);
    }
    const t = termsReply.parse(body);
    Object.assign(r, { terms: t.terms, termsHash: t.termsHash, flowId: t.flowId, paymentRequestId: t.paymentRequestId });

    if (r.board) r.board.commitTx = t.commitTx ?? null;
    const bad: string[] = [];
    if (hashCanonical(t.terms) !== t.termsHash) bad.push('termsHash does not match terms');
    if (t.terms.requestHash !== hashCanonical(i.request)) bad.push('terms are for a different request');
    if (t.terms.sellerId !== i.sellerId) bad.push('terms are from a different seller');
    if (!isAddressEqual(t.terms.payTo, identity.address)) bad.push('payTo is not the seller identity');
    bad.push(...checkPolicy(this.o.policy, t.terms, this.o.spend.spentToday(t.flowId)));
    bad.push(...(await this.checkCommitment(t.terms, t.flowId)));
    await this.event(r, 'POLICY_DECISION', { approved: bad.length === 0, violations: bad, policy: this.o.policy });
    r.stage = bad.length ? 'rejected' : 'ordered';
    if (bad.length) r.reason = bad.join('; ');
    this.save(r);
    if (r.falseClaim) await this.event(r, 'DEMO_FALSE_CLAIM', { note: 'the buyer is told to sign NOT_DELIVERED whatever arrives' }, true);
    if (!r.reporting) await this.event(r, 'REPORTING_OFF', { note: 'demo-induced observation gap' }, true);
    return r;
  }

  /** Reads the board itself: what the seller or the ledger says about the commitment is not enough to pay. */
  private async checkCommitment(terms: Terms, flowId: string): Promise<string[]> {
    const { board, account } = this.o;
    if (!board) return [];
    if (!terms.commitment || !terms.deliverBy || !terms.buyer || !terms.buyerPubKey) return ['no commitment in the terms'];
    const bad: string[] = [];
    if (!isAddressEqual(terms.buyer, account.address) || terms.buyerPubKey !== board.publicKey) bad.push('terms are for another buyer');
    let c = await board.reader.order(orderIdOf(flowId));
    for (let n = 0; !c && n < 5; n++) { // the RPC node may lag behind the one that saw the transaction
      await sleep(board.pollMs ?? 3000);
      c = await board.reader.order(orderIdOf(flowId));
    }
    if (!c) return [...bad, 'no commitment on the DeliveryBoard'];
    if (!isAddressEqual(c.seller, terms.payTo)) bad.push('on-chain commitment is from another seller');
    if (!isAddressEqual(c.buyer, account.address)) bad.push('on-chain commitment is for another buyer');
    if (c.commitment !== terms.commitment) bad.push('on-chain commitment differs from the terms');
    if (c.deliverBy !== terms.deliverBy) bad.push('on-chain deliverBy differs from the terms');
    if (c.deliverBy * 1000 < Date.now() + terms.slaSeconds * 1000) bad.push('deliverBy leaves less than the SLA');
    if (c.deliveredAt) bad.push('already delivered');
    return bad;
  }

  private async pay(r: OrderRecord) {
    const { o } = this;
    const terms = r.terms!;
    const chain = requireUsableChain(await o.client.getChainConfig());
    const pending: Promise<void>[] = [];
    await payOrder({
      client: o.client, account: o.account, chain, flowId: r.flowId!, paymentRequestId: r.paymentRequestId!, payTo: terms.payTo,
      maxRaw: rawCap(terms.priceUsd, chain.decimals, o.fallbackMaxRaw),
      approve: async (req) => {
        const violations = [...checkPolicy(o.policy, terms, o.spend.spentToday(r.flowId!)), ...(await this.checkCommitment(terms, r.flowId!))];
        const approved = violations.length === 0 && (o.approve === null || (await o.approve(req)));
        await this.event(r, 'APPROVAL', { ...req, approved, mode: o.approve ? 'manual' : 'policy', violations });
        if (approved && req.stage === 'submit') o.spend.record(r.flowId!, terms.priceUsd);
        return approved;
      },
      onStage: (s) => {
        r.stage = s === 'prepared' ? 'ordered' : s;
        this.save(r);
        if (s === 'submitted') pending.push(this.event(r, 'PAYMENT_SUBMITTED', {}));
      },
      log: (e) => {
        o.log(e);
        if (e.kind === 'signed') pending.push(this.event(r, 'SIGNED', { cartHash: e.cartHash, signature: e.signature, payer: o.account.address }));
      },
    });
    await Promise.all(pending);
  }

  private async awaitSettlement(r: OrderRecord) {
    const s = await pollPayment(this.o.client, r.flowId!, {
      intervalMs: this.o.pollMs ?? 15_000,
      onUpdate: (u, pending) => this.o.log({ kind: 'poll', simulated: r.simulated, key: r.key, flowId: r.flowId, status: u.status, pending }),
    });
    r.paidAt = new Date().toISOString();
    r.stage = s.status && SETTLED.has(s.status) ? 'settled' : 'payment-failed';
    if (s.statusReason) r.reason = s.statusReason;
    this.save(r);
    if (r.stage === 'settled') await this.event(r, 'PAYMENT_SETTLED', { status: s.status, txHash: s.txHash, attributionVerified: s.attributionVerified });
  }

  /** Watches the chain, decrypts, checks the payload against the pre-payment commitment, then signs. */
  private async receiveFromBoard(r: OrderRecord) {
    const board = this.o.board;
    if (!board) throw new Error('This order needs the DeliveryBoard (DELIVERY_BOARD_ADDRESS)');
    const terms = r.terms!;
    const skew = board.clockSkewMs ?? 15_000;
    const until = Math.max(terms.deliverBy! * 1000, Date.parse(r.paidAt!) + terms.slaSeconds * 1000) + board.graceSec * 1000;
    const orderId = orderIdOf(r.flowId!);
    let d: Awaited<ReturnType<BoardReader['delivered']>> = null;
    while (!d) {
      const last = Date.now() > until + skew; // one look after the deadline, then stop
      try {
        if ((await board.reader.order(orderId))?.deliveredAt) d = await board.reader.delivered(orderId, r.board!.fromBlock);
      } catch (e) {
        this.o.log({ kind: 'board_error', simulated: r.simulated, key: r.key, error: e instanceof Error ? e.message.split('\n')[0] : String(e) });
        await sleep(board.pollMs ?? 3000);
        continue; // an unreachable chain is not a missing delivery
      }
      if (d || last) break;
      await sleep(board.pollMs ?? 3000);
    }
    if (d) {
      let reasons: string[];
      let payload: unknown = null;
      try {
        payload = JSON.parse(decryptAsBuyer(d.ciphertext, orderId, board.privateKey));
        r.payloadHash = hashCanonical(payload);
        r.board!.commitmentMatched = r.payloadHash === terms.commitment;
        reasons = [...(r.board!.commitmentMatched ? [] : ['payload hash is not the committed one']), ...checkPayload(payload, terms, d.at * 1000)];
      } catch {
        r.board!.commitmentMatched = false;
        reasons = ['the ciphertext does not decrypt for this buyer'];
      }
      r.board!.deliveryTx = d.tx;
      r.board!.ciphertextHash = keccak256(d.ciphertext);
      r.outcome = reasons.length ? 'INVALID_DELIVERY' : 'DELIVERED';
      this.o.log({ kind: 'delivery', simulated: r.simulated, key: r.key, flowId: r.flowId, payload, reasons });
      this.save(r);
      await this.event(r, 'BOARD_DELIVERY_READ', { tx: d.tx, ciphertextHash: r.board!.ciphertextHash, commitmentMatched: r.board!.commitmentMatched, reasons });
      if (r.outcome !== 'DELIVERED' && r.reporting) await this.proveMismatch(r, d.ciphertext, orderId);
      // A complaint must clearly postdate the delivery it is about.
      if (r.outcome !== 'DELIVERED' || r.falseClaim) await sleep(d.at * 1000 + skew + 1500 - Date.now());
    }
    const lie = r.falseClaim === true;
    const body: ReceiptBody = {
      flowId: r.flowId!, paymentRequestId: r.paymentRequestId!, termsHash: r.termsHash!, outcome: lie ? 'NOT_DELIVERED' : r.outcome ?? 'NOT_DELIVERED',
      deliveredPayloadHash: lie ? null : r.payloadHash ?? null, attempts: [],
      boardDeliveryTx: lie ? null : r.board!.deliveryTx ?? null, ciphertextHash: lie ? null : r.board!.ciphertextHash ?? null, commitmentMatched: lie ? false : r.board!.commitmentMatched ?? false,
      signedAt: new Date().toISOString(),
    };
    r.receipt = { ...body, buyerSig: await signCanonical(this.o.account, body) };
    r.stage = 'signed';
    this.save(r);
  }

  /** Publishes the ECDH point of this one delivery with a proof, so that anyone can see what was posted. The seller is not needed. */
  private async proveMismatch(r: OrderRecord, ciphertext: Hex, orderId: Hex) {
    const { board, account } = this.o;
    if (!wellFormed(ciphertext, orderId)) return; // visible to everyone already, and proving it could expose another delivery
    try {
      const m = { orderId, ...proveDecryption(ciphertext, orderId, board!.privateKey) };
      const sent = await this.o.ledger.request<{ txHash: Hex | null }>('/relay/proof', { flowId: r.flowId, sharedPoint: m.sharedPoint, proof: m.proof, buyerSig: await signProof(account, board!.reader, m) });
      r.board!.proofTx = sent.txHash;
      this.save(r);
      await this.event(r, 'BOARD_PROOF', { tx: sent.txHash });
    } catch (e) {
      // The signed complaint still goes out; the proof can be sent later.
      this.o.log({ kind: 'board_error', simulated: r.simulated, key: r.key, error: e instanceof Error ? e.message.split('\n')[0] : String(e) });
    }
  }

  private async receive(r: OrderRecord) {
    const { o } = this;
    const terms = r.terms!;
    const paidAt = Date.parse(r.paidAt!);
    const maxAttempts = o.maxAttempts ?? 3;

    while (r.outcome !== 'DELIVERED' && r.attempts.length < maxAttempts) {
      if (r.attempts.length) await sleep(o.backoffMs ?? 5000);
      const started = Date.now();
      const a: Attempt = { n: r.attempts.length + 1, httpStatus: null, latencyMs: 0, error: null, at: new Date(started).toISOString() };
      try {
        const res = await fetch(new URL('/quotes/deliver', o.sellerUrl), {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ flowId: r.flowId }), signal: AbortSignal.timeout(o.attemptTimeoutMs ?? 15_000),
        });
        a.httpStatus = res.status;
        if (res.ok) {
          const payload: unknown = await res.json();
          const reasons = await validateQuote(payload, { flowId: r.flowId!, request: r.request, termsHash: r.termsHash!, seller: terms.payTo, paidAt, now: Date.now() });
          r.payloadHash = hashCanonical(payload);
          r.outcome = reasons.length ? 'INVALID_DELIVERY' : 'DELIVERED';
          if (reasons.length) a.error = `invalid: ${reasons.join('; ')}`;
          o.log({ kind: 'delivery', simulated: r.simulated, key: r.key, flowId: r.flowId, payload, reasons });
        } else {
          a.error = `HTTP ${res.status}`;
        }
      } catch (e) {
        a.error = e instanceof Error ? (e.name === 'TimeoutError' ? 'timeout' : e.message) : String(e);
      }
      a.latencyMs = Date.now() - started;
      r.attempts.push(a);
      this.save(r);
      await this.event(r, 'DELIVERY_ATTEMPT', { ...a });
    }

    const outcome = r.outcome ?? 'NOT_DELIVERED';
    // A negative receipt is only fair once the seller's SLA has passed.
    if (outcome !== 'DELIVERED') await sleep(paidAt + terms.slaSeconds * 1000 - Date.now() + 1);
    const body: ReceiptBody = {
      flowId: r.flowId!, paymentRequestId: r.paymentRequestId!, termsHash: r.termsHash!, outcome,
      deliveredPayloadHash: r.payloadHash ?? null, attempts: r.attempts, signedAt: new Date().toISOString(),
    };
    r.receipt = { ...body, buyerSig: await signCanonical(o.account, body) };
    r.stage = 'signed';
    this.save(r);
  }
}
