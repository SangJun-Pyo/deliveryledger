import { randomUUID } from 'node:crypto';
import { isAddressEqual, type Address, type Hex } from 'viem';
import { z } from 'zod';
import {
  deliveryAttemptSchema, hash32, hashCanonical, orderIdOf, termsSchema, verifyCanonical, verifyPublicly, wellFormed,
  type BoardEvent, type BuyerEvent, type PublicCheck, type PublicInput, type ReceiptBody, type Terms, type SellerEvent, type SignedReceipt,
} from '@dl/shared';
import { HspBlockedError, SETTLED, TERMINAL, findAll, type HspClient, type PaymentStatus } from '@dl/hsp';
import type { Db } from './db.ts';
import { HEARTBEAT_GAP_SEC, OUTFLOW_EARLY_MS, RULE_VERSION, deadlineOf, decide, sellerStats, type Decision, type RuleInput, type SellerStats, type Verdict } from './rules.ts';
import { decideV2, dueOf } from './rules-v2.ts';
import { decideV3, type Opening } from './rules-v3.ts';

export type RuleVersion = 1 | 2 | 3;

export interface LedgerConfig {
  db: Db;
  client: HspClient;
  buyer: Address;
  sellers: Record<string, Address>;
  outflowWindowSec: number;
  graceSec: number;
  /** 1 = receipts only (default), 2 and 3 = chain witness. */
  ruleVersion?: RuleVersion;
  /** SIMULATED orders use a board of their own (demo:batch next to real orders). */
  simBoard?: boolean;
  revealWindowSec?: number;
  clockSkewMs?: number;
  /** Answers for SIMULATED orders living next to real ones; without it they are never polled. */
  simClient?: HspClient;
  now?: () => number;
  onError?: (message: string) => void;
}

export class IngestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ObservedTransfer {
  id: string; from: string; to: string; token: string; amountRaw: string; txHash: string | null; blockTime: string; simulated: boolean;
}

const orderCreated = z.object({
  paymentRequestId: z.string().min(1), terms: termsSchema, termsHash: hash32, inducedFault: z.enum(['fail', 'timeout', 'garbage']).nullable(),
});
const upstream = z.object({
  receivedRaw: z.string().regex(/^\d+$/),
  txHash: z.string().nullable(), amountRaw: z.string().regex(/^\d+$/), to: z.string(), token: z.string(), from: z.string(), simulated: z.boolean(),
});

export class Ledger {
  readonly db: Db;
  private readonly c: LedgerConfig;
  private polling = false;
  private blocked = false;

  constructor(c: LedgerConfig) {
    this.c = c;
    this.db = c.db;
  }

  private now() {
    return new Date(this.c.now?.() ?? Date.now()).toISOString();
  }
  private error(m: string) {
    (this.c.onError ?? ((x: string) => console.error(x)))(m);
  }
  hasOrder(flowId: string): boolean {
    return this.db.prepare('SELECT 1 FROM orders WHERE id = ?').get(flowId) !== undefined;
  }

  /** False when this event id was already stored. */
  private record(id: string, orderId: string | null, source: string, type: string, payload: unknown, at: string): boolean {
    return this.db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,?)').run(id, orderId, source, type, JSON.stringify(payload), at, this.simulatedFlag(orderId, payload)).changes === 1;
  }
  /** The order's label decides. Before the order is stored, the event's own label; a simulated client always counts. */
  private simulatedFlag(orderId: string | null, payload?: unknown): number {
    const row = orderId === null ? undefined : this.db.prepare('SELECT simulated FROM orders WHERE id = ?').get(orderId) as { simulated: number } | undefined;
    return row?.simulated ?? Number(this.c.client.simulated || (payload as { simulated?: unknown } | null | undefined)?.simulated === true);
  }
  private note(orderId: string | null, type: string, payload: unknown) {
    this.record(randomUUID(), orderId, 'ledger', type, payload, this.now());
  }

  ingestSeller(e: SellerEvent): void {
    this.db.transaction(() => {
      if (e.type === 'ORDER_CREATED') {
        const d = orderCreated.safeParse(e.data);
        if (!d.success) throw new IngestError(400, 'bad ORDER_CREATED data');
        const { terms, termsHash, paymentRequestId, inducedFault } = d.data;
        if (hashCanonical(terms) !== termsHash) throw new IngestError(422, 'termsHash does not match terms');
        const known = this.c.sellers[e.sellerId];
        if (terms.buyer && !isAddressEqual(terms.buyer, this.c.buyer)) throw new IngestError(422, 'unknown buyer');
        if (!known || terms.sellerId !== e.sellerId || !isAddressEqual(terms.payTo, known)) throw new IngestError(422, 'seller identity mismatch');
        const old = this.db.prepare('SELECT terms_hash FROM orders WHERE id = ?').get(e.flowId) as { terms_hash: string } | undefined;
        if (old && old.terms_hash !== termsHash) throw new IngestError(409, 'order already recorded with other terms');
        if (!this.record(e.id, e.flowId, 'seller', e.type, e, e.at) || old) return;
        this.db.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?,?,0,0)').run(
          e.flowId, e.sellerId, e.flowId, paymentRequestId, JSON.stringify(terms), termsHash, terms.priceUsd, terms.slaSeconds,
          e.at, Number(e.simulated || this.c.client.simulated), inducedFault,
        );
        this.db.prepare('INSERT INTO payments (order_id, pay_to, simulated) VALUES (?,?,?)').run(e.flowId, terms.payTo, this.simulatedFlag(e.flowId));
        return;
      }
      const row = this.db.prepare('SELECT seller_id, simulated FROM orders WHERE id = ?').get(e.flowId) as { seller_id: string; simulated: number } | undefined;
      if (!row) throw new IngestError(404, 'unknown order');
      if (row.seller_id !== e.sellerId) throw new IngestError(422, 'order belongs to another seller');
      if (!this.record(e.id, e.flowId, 'seller', e.type, e, e.at)) return;
      if (e.type === 'UPSTREAM_TRANSFER_SENT') {
        const t = upstream.safeParse(e.data);
        if (!t.success) throw new IngestError(400, 'bad UPSTREAM_TRANSFER_SENT data');
        if (t.data.simulated && row.simulated) {
          this.addTransfer({ id: `sim:${e.flowId}`, from: t.data.from, to: t.data.to, token: t.data.token, amountRaw: t.data.amountRaw, txHash: null, blockTime: e.at, simulated: true }, e.flowId);
          this.db.prepare('UPDATE payments SET received_raw = ? WHERE order_id = ?').run(t.data.receivedRaw, e.flowId);
        } else if (t.data.txHash) {
          // A seller's claim only links a transfer the watcher saw on-chain; it never creates one.
          this.db.prepare('UPDATE transfers SET order_id = ? WHERE tx_hash = ? AND seller_id = ?').run(e.flowId, t.data.txHash.toLowerCase(), e.sellerId);
        }
      }
    })();
    this.reconcile(e.flowId);
  }

  ingestBuyer(e: BuyerEvent): void {
    this.db.transaction(() => {
      if (!this.hasOrder(e.flowId)) throw new IngestError(404, 'unknown order');
      if (!this.record(e.id, e.flowId, 'buyer', e.type, e, e.at)) return;
      if (e.type === 'REPORTING_OFF') this.db.prepare('UPDATE orders SET induced_reporting_off = 1 WHERE id = ?').run(e.flowId);
      if (e.type === 'DEMO_FALSE_CLAIM') this.db.prepare('UPDATE orders SET induced_false_claim = 1 WHERE id = ?').run(e.flowId);
      if (e.type === 'APPROVAL') {
        const d = e.data as { payer?: unknown; tokenTotalRaw?: unknown };
        if (typeof d.payer === 'string' && typeof d.tokenTotalRaw === 'string') {
          this.db.prepare('UPDATE payments SET payer = ?, token_total_raw = ? WHERE order_id = ?').run(d.payer, d.tokenTotalRaw, e.flowId);
        }
      }
      if (e.type === 'DELIVERY_ATTEMPT') {
        const a = deliveryAttemptSchema.safeParse(e.data);
        if (!a.success) throw new IngestError(400, 'bad DELIVERY_ATTEMPT data');
        this.addAttempt(e.flowId, a.data);
      }
    })();
    this.reconcile(e.flowId);
  }

  private addAttempt(orderId: string, a: z.infer<typeof deliveryAttemptSchema>) {
    this.db.prepare('INSERT OR IGNORE INTO delivery_attempts (order_id, n, http_status, latency_ms, error, at, simulated) VALUES (?,?,?,?,?,?,?)')
      .run(orderId, a.n, a.httpStatus, a.latencyMs, a.error, a.at, this.simulatedFlag(orderId));
  }

  /** First valid receipt wins. An invalid one is kept for display but never replaces or blocks a valid one. */
  async ingestReceipt(r: SignedReceipt): Promise<{ sigValid: boolean; termsMatch: boolean }> {
    const order = this.db.prepare('SELECT terms_hash, payment_request_id FROM orders WHERE id = ?').get(r.flowId) as
      { terms_hash: string; payment_request_id: string } | undefined;
    if (!order) throw new IngestError(404, 'unknown order');
    const { buyerSig, ...body } = r;
    const sigValid = await verifyCanonical(this.c.buyer, body, buyerSig);
    const termsMatch = r.termsHash === order.terms_hash && r.paymentRequestId === order.payment_request_id;
    const bodyJson = JSON.stringify(body);
    this.db.transaction(() => {
      const old = this.db.prepare('SELECT sig_valid, body_json FROM receipts WHERE order_id = ?').get(r.flowId) as { sig_valid: number; body_json: string } | undefined;
      if (old && old.body_json === bodyJson && (old.sig_valid || !sigValid)) return; // same receipt again
      this.note(r.flowId, 'RECEIPT_RECEIVED', { outcome: r.outcome, sigValid, termsMatch });
      if (old?.sig_valid) throw new IngestError(409, 'a valid receipt is already recorded');
      this.db.prepare('INSERT OR REPLACE INTO receipts VALUES (?,?,?,?,?,?,?,?,?,?)').run(
        r.flowId, r.outcome, r.deliveredPayloadHash, JSON.stringify(r.attempts), buyerSig, Number(sigValid), Number(termsMatch), r.signedAt, bodyJson, this.simulatedFlag(r.flowId),
      );
      if (sigValid) for (const a of r.attempts) this.addAttempt(r.flowId, a);
    })();
    this.reconcile(r.flowId);
    return { sigValid, termsMatch };
  }

  heartbeat(agent: string, _claimed: string, simulated: boolean): void {
    // Stored at arrival time: a sender must not be able to backfill an observation window.
    this.db.prepare('INSERT INTO heartbeats VALUES (?,?,?)').run(agent, this.now(), Number(simulated || this.c.client.simulated));
  }

  /** Queries HSP for every order without a stop status. Orders older than 24 h are left alone. */
  async poll(): Promise<void> {
    if (this.polling || this.blocked) return;
    this.polling = true;
    try {
      const since = new Date(Date.parse(this.now()) - 86_400_000).toISOString();
      const rows = this.db.prepare('SELECT o.id, o.simulated, p.status FROM orders o JOIN payments p ON p.order_id = o.id WHERE o.created_at > ?').all(since) as { id: string; simulated: number; status: string | null }[];
      for (const row of rows) {
        const client = this.clientFor(row.simulated === 1);
        if (!client || (row.status && TERMINAL.has(row.status))) continue;
        try {
          this.applyStatus(row.id, await client.queryPayment({ flowId: row.id }));
        } catch (e) {
          if (e instanceof HspBlockedError) {
            this.blocked = true;
            this.error(`HSP poller stopped: ${e.message}`);
            return;
          }
          this.error(`HSP query failed for ${row.id}: ${e instanceof Error ? e.message : e}`);
        }
      }
    } finally {
      this.polling = false;
    }
  }

  async pollOne(flowId: string): Promise<void> {
    const row = this.db.prepare('SELECT p.status, o.simulated FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.id = ?').get(flowId) as { status: string | null; simulated: number } | undefined;
    const client = row && this.clientFor(row.simulated === 1);
    if (!client || this.blocked || (row.status && TERMINAL.has(row.status))) return;
    try {
      this.applyStatus(flowId, await client.queryPayment({ flowId }));
    } catch (e) {
      this.error(`HSP query failed for ${flowId}: ${e instanceof Error ? e.message : e}`);
    }
  }

  applyStatus(flowId: string, s: PaymentStatus): void {
    this.db.transaction(() => {
      const old = this.db.prepare('SELECT status, settled_at FROM payments WHERE order_id = ?').get(flowId) as { status: string | null; settled_at: string | null };
      if (old.status && TERMINAL.has(old.status) && !(s.status && TERMINAL.has(s.status))) return; // a late, older answer
      const at = this.now();
      const settledAt = old.settled_at ?? (s.status && SETTLED.has(s.status) ? at : null);
      const network = findAll(s.raw, ['network']).find((v): v is string => typeof v === 'string') ?? null;
      this.db.prepare(`UPDATE payments SET status = coalesce(?, status), status_reason = coalesce(?, status_reason), tx_hash = coalesce(?, tx_hash),
        network = coalesce(?, network), attribution_verified = coalesce(?, attribution_verified), settled_at = ?, last_polled_at = ?, raw_json = ? WHERE order_id = ?`)
        .run(s.status, s.statusReason, s.txHash, network, s.attributionVerified === null ? null : Number(s.attributionVerified), settledAt, at, JSON.stringify(s.raw), flowId);
      if (s.status && s.status !== old.status) {
        this.note(flowId, 'PAYMENT_STATUS', { from: old.status, to: s.status, reason: s.statusReason, txHash: s.txHash, attributionVerified: s.attributionVerified });
      }
    })();
    this.reconcile(flowId);
  }

  /** Stores an observed outbound transfer and links it: seller-declared tx first, else the latest settled order in the window. */
  addTransfer(t: ObservedTransfer, linkTo?: string): void {
    const seller = Object.entries(this.c.sellers).find(([, a]) => a.toLowerCase() === t.from.toLowerCase());
    if (!seller) return;
    const tx = t.txHash?.toLowerCase() ?? null;
    let orderId = linkTo ?? null;
    if (!orderId && tx) {
      const declared = this.db.prepare(
        `SELECT e.order_id AS id FROM events e JOIN orders o ON o.id = e.order_id
         WHERE e.source = 'seller' AND e.type = 'UPSTREAM_TRANSFER_SENT' AND o.seller_id = ? AND lower(json_extract(e.payload_json, '$.data.txHash')) = ?`,
      ).get(seller[0], tx) as { id: string } | undefined;
      orderId = declared?.id ?? null;
    }
    if (!orderId) {
      const time = Date.parse(t.blockTime);
      const latest = new Date(time + OUTFLOW_EARLY_MS).toISOString();
      const earliest = new Date(time - this.c.outflowWindowSec * 1000).toISOString();
      const row = this.db.prepare(
        `SELECT o.id FROM orders o JOIN payments p ON p.order_id = o.id
         WHERE o.seller_id = ? AND o.simulated = ? AND p.settled_at BETWEEN ? AND ? ORDER BY p.settled_at DESC LIMIT 1`,
      ).get(seller[0], Number(t.simulated), earliest, latest) as { id: string } | undefined;
      orderId = row?.id ?? null;
    }
    this.db.prepare('INSERT OR IGNORE INTO transfers VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(t.id, orderId, seller[0], t.from, t.to, t.token, t.amountRaw, tx, t.blockTime, Number(t.simulated));
    if (orderId && !this.db.inTransaction) this.reconcile(orderId);
  }

  private clientFor(simulated: boolean): HspClient | null {
    return !simulated || this.c.client.simulated ? this.c.client : (this.c.simClient ?? null);
  }

  /** Applies the rules to one order, or to all of them (deadlines pass without any event). */
  reconcile(flowId?: string): void {
    const ids = flowId ? [flowId] : (this.db.prepare('SELECT id FROM orders').all() as { id: string }[]).map((r) => r.id);
    for (const id of ids) this.db.transaction(() => this.reconcileOne(id))();
  }

  private get version(): RuleVersion {
    return this.c.ruleVersion ?? RULE_VERSION;
  }

  /** What a rule version says about the recorded facts right now. Pure rules, no side effects. */
  decideAs(version: RuleVersion, id: string): (Decision & { simulated: number }) | null {
    const x = this.ruleInput(id);
    if (!x) return null;
    if (version === 1) return { ...decide(x.input), simulated: x.simulated };
    const b = this.boardRows(id);
    const at = this.db.prepare("SELECT max(at) AS at FROM events WHERE order_id = ? AND source = 'ledger' AND type = 'RECEIPT_RECEIVED'").get(id) as { at: string | null };
    const r = x.input.receipt;
    const input = {
      ...x.input,
      commitment: b.commitment && { committedAt: Date.parse(b.commitment.committed_at), deliverBy: Date.parse(b.commitment.deliver_by) },
      delivery: b.delivery && { at: Date.parse(b.delivery.delivered_at) },
      receipt: r && { ...r, receivedAt: at.at ? Date.parse(at.at) : r.signedAt, commitmentMatched: (x.body as Partial<ReceiptBody>).commitmentMatched === true && (x.body as Partial<ReceiptBody>).ciphertextHash === b.delivery?.ciphertext_hash },
      chainSeenUntil: Number(this.getMeta(this.seenKey(x.simulated === 1)) ?? 0), clockSkewMs: this.c.clockSkewMs ?? 15_000,
    };
    const reveal = b.reveal && { keyMatches: b.reveal.key_matches === 1, commitmentMatch: b.reveal.commitment_match === 1, schemaValid: b.reveal.schema_valid === 1 };
    const d = version === 3 ? decideV3({ ...input, opening: this.opening(id) }) : decideV2({ ...input, reveal, revealWindowSec: this.c.revealWindowSec ?? 300 });
    return { ...d, simulated: x.simulated };
  }

  /** What anyone can establish about the posted content from public data. A reveal that does not fit the ciphertext opens nothing. */
  private opening(id: string): Opening | null {
    const { delivery, proof, reveal } = this.boardRows(id);
    if (!delivery) return null;
    if (!wellFormed(delivery.ciphertext_hex, orderIdOf(id))) return { by: 'malformed posting', commitmentMatch: false, schemaValid: false };
    if (proof?.proof_valid === 1) return { by: 'buyer proof', commitmentMatch: proof.commitment_match === 1, schemaValid: proof.schema_valid === 1 };
    return reveal?.key_matches === 1 ? { by: 'seller reveal', commitmentMatch: reveal.commitment_match === 1, schemaValid: reveal.schema_valid === 1 } : null;
  }

  private ruleInput(id: string): { input: RuleInput; simulated: number; body: unknown } | null {
    const o = this.db.prepare('SELECT o.sla_seconds, p.* FROM orders o JOIN payments p ON p.order_id = o.id WHERE o.id = ?').get(id) as
      { sla_seconds: number; simulated: number; status: string | null; settled_at: string | null; received_raw: string | null; token_total_raw: string | null } | undefined;
    if (!o) return null;
    const settledAt = o.settled_at ? Date.parse(o.settled_at) : null;
    const { graceSec, outflowWindowSec } = this.c;
    const deadline = deadlineOf({ settledAt, slaSeconds: o.sla_seconds, graceSec });
    // A simulated buyer's heartbeats never cover a real order, nor the other way round.
    const beats = settledAt === null || deadline === null ? [] : (this.db.prepare("SELECT ts FROM heartbeats WHERE agent = 'buyer' AND simulated = ? AND ts BETWEEN ? AND ?")
      .all(o.simulated, new Date(settledAt).toISOString(), new Date(deadline).toISOString()) as { ts: string }[]).map((h) => Date.parse(h.ts));
    const r = this.db.prepare('SELECT outcome, sig_valid, terms_match, signed_at, body_json FROM receipts WHERE order_id = ?').get(id) as
      { outcome: 'DELIVERED' | 'NOT_DELIVERED' | 'INVALID_DELIVERY'; sig_valid: number; terms_match: number; signed_at: string; body_json: string } | undefined;
    const failed = this.db.prepare('SELECT count(*) AS n FROM delivery_attempts WHERE order_id = ? AND (error IS NOT NULL OR http_status IS NULL OR http_status <> 200)').get(id) as { n: number };
    const transfers = this.db.prepare('SELECT amount_raw, block_time FROM transfers WHERE order_id = ?').all(id) as { amount_raw: string; block_time: string }[];
    const received = o.received_raw ?? o.token_total_raw;
    const input: RuleInput = {
      now: Date.parse(this.now()), status: o.status, settledAt, slaSeconds: o.sla_seconds, graceSec, outflowWindowSec,
      receivedRaw: received === null ? null : BigInt(received),
      transfers: transfers.map((t) => ({ amountRaw: BigInt(t.amount_raw), at: Date.parse(t.block_time) })),
      receipt: r ? { outcome: r.outcome, sigValid: r.sig_valid === 1, termsMatch: r.terms_match === 1, signedAt: Date.parse(r.signed_at) } : null,
      failedAttempts: failed.n, heartbeats: beats,
    };
    return { input, simulated: o.simulated, body: r ? JSON.parse(r.body_json) : {} };
  }

  private reconcileOne(id: string): void {
    const d = this.decideAs(this.version, id);
    if (!d) return;
    const flags = JSON.stringify(d.flags);
    const old = this.db.prepare('SELECT verdict, flags_json, rule_fired, rule_version FROM verdicts WHERE order_id = ?').get(id) as
      { verdict: string; flags_json: string; rule_fired: string; rule_version: number } | undefined;
    if (old && old.verdict === d.verdict && old.flags_json === flags && old.rule_fired === d.rule && old.rule_version === this.version) return;
    this.db.prepare('INSERT OR REPLACE INTO verdicts VALUES (?,?,?,?,?,?,?)').run(id, d.verdict, flags, d.rule, this.version, this.now(), d.simulated);
    this.note(id, 'VERDICT', { from: old?.verdict ?? null, to: d.verdict, flags: d.flags, rule: d.rule, ruleVersion: this.version });
  }

  // --- DeliveryBoard (addendum A) ---

  boardOrder(flowId: string): { sellerId: string; payTo: Address; terms: Terms } | null {
    const row = this.db.prepare('SELECT seller_id, terms_json FROM orders WHERE id = ?').get(flowId) as { seller_id: string; terms_json: string } | undefined;
    if (!row) return null;
    const terms = JSON.parse(row.terms_json) as Terms;
    return { sellerId: row.seller_id, payTo: terms.payTo, terms };
  }
  private readonly flowByBoardId = new Map<string, string>();
  private flowOfBoard(orderId: string): string | null {
    if (!this.flowByBoardId.has(orderId)) {
      for (const { id } of this.db.prepare('SELECT id FROM orders').all() as { id: string }[]) this.flowByBoardId.set(orderIdOf(id), id);
    }
    return this.flowByBoardId.get(orderId) ?? null;
  }
  boardRows(id: string): { commitment: Record<string, any> | null; delivery: Record<string, any> | null; reveal: Record<string, any> | null; proof: Record<string, any> | null } {
    const one = (table: string) => (this.db.prepare(`SELECT * FROM ${table} WHERE order_id = ?`).get(id) as Record<string, any> | undefined) ?? null;
    return { commitment: one('board_commitments'), delivery: one('board_deliveries'), reveal: one('board_reveals'), proof: one('board_proofs') };
  }
  boardSeen(id: string, kind: BoardEvent['kind']): { tx: string | null; at: string } | null {
    const b = this.boardRows(id);
    if (kind === 'committed') return b.commitment && { tx: b.commitment.commit_tx, at: b.commitment.committed_at };
    if (kind === 'delivered') return b.delivery && { tx: b.delivery.deliver_tx, at: b.delivery.delivered_at };
    if (kind === 'proved') return b.proof && { tx: b.proof.proof_tx, at: b.proof.proved_at };
    return b.reveal && { tx: b.reveal.reveal_tx, at: b.reveal.revealed_at };
  }

  /** Stores one board event. Commitments that differ from the order's terms are noted but never used. */
  applyBoard(e: BoardEvent, simulated: boolean): void {
    const id = this.flowOfBoard(e.orderId);
    if (!id) return;
    // A simulated board says nothing about a real order, nor the real one about orders that have a simulated board.
    if (simulated ? !this.isSimulated(id) : this.onSimBoard(id)) return;
    const { terms } = this.boardOrder(id)!;
    const at = new Date(e.at * 1000).toISOString();
    const sim = Number(simulated);
    this.db.transaction(() => {
      if (e.kind === 'committed') {
        const same = isAddressEqual(e.seller, terms.payTo) && isAddressEqual(e.buyer, this.c.buyer) && e.commitment === terms.commitment && e.deliverBy === terms.deliverBy;
        if (!same) return this.record(`board-mismatch:${e.orderId}`, id, 'ledger', 'BOARD_MISMATCH', { tx: e.tx, seller: e.seller }, this.now());
        const n = this.db.prepare('INSERT OR IGNORE INTO board_commitments VALUES (?,?,?,?,?,?)').run(id, e.commitment, new Date(e.deliverBy * 1000).toISOString(), e.tx, at, sim).changes;
        if (n) this.note(id, 'BOARD_COMMITTED', { tx: e.tx, simulated });
        return;
      }
      const b = this.boardRows(id);
      if (!b.commitment) return;
      if (e.kind === 'delivered') {
        const n = this.db.prepare('INSERT OR IGNORE INTO board_deliveries VALUES (?,?,?,?,?,?,?)').run(id, e.ciphertextHash, e.ciphertext, e.tx, at, Number(e.late), sim).changes;
        if (n) this.note(id, 'BOARD_DELIVERED', { tx: e.tx, simulated });
        return;
      }
      if (!b.delivery) return;
      if (e.kind === 'proved') {
        if (b.proof) return;
        const v = this.openDelivery(id, { shared: { sharedPoint: e.sharedPoint, proof: e.proof } });
        this.db.prepare('INSERT INTO board_proofs VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, e.sharedPoint, e.proof, e.tx, at, Number(v.by === 'buyer proof' && v.valid), v.payloadHash, Number(v.commitmentMatch), Number(v.schemaValid), sim);
        this.note(id, 'BOARD_PROOF', { tx: e.tx, simulated, valid: v.valid, commitmentMatch: v.commitmentMatch, schemaValid: v.schemaValid });
        return;
      }
      if (b.reveal) return;
      const v = this.openDelivery(id, { ephemeralPrivKey: e.ephemeralPrivKey });
      this.db.prepare('INSERT OR IGNORE INTO board_reveals VALUES (?,?,?,?,?,?,?,?,?)').run(id, e.ephemeralPrivKey, e.tx, at, Number(v.by === 'seller reveal' && v.valid), v.payloadHash, Number(v.commitmentMatch), Number(v.schemaValid), sim);
      this.note(id, 'BOARD_REVEALED', { tx: e.tx, simulated, commitmentMatch: v.commitmentMatch, schemaValid: v.schemaValid });
    })();
    this.reconcile(id);
  }
  private isSimulated(id: string): boolean {
    return (this.db.prepare('SELECT simulated FROM orders WHERE id = ?').get(id) as { simulated: number } | undefined)?.simulated === 1;
  }
  /** Whether this order lives on the separate simulated board. */
  onSimBoard(id: string): boolean {
    return this.c.simBoard === true && this.isSimulated(id);
  }
  private seenKey(simulated: boolean): string {
    return simulated && this.c.simBoard ? 'board:seen:sim' : 'board:seen';
  }
  setBoardSeen(unixSeconds: number, simBoard = false): void {
    this.setMeta(this.seenKey(simBoard), String(unixSeconds * 1000));
  }
  private openDelivery(id: string, key: Pick<PublicInput, 'ephemeralPrivKey' | 'shared'>): PublicCheck {
    const b = this.boardRows(id);
    const { terms } = this.boardOrder(id)!;
    return verifyPublicly({
      orderId: orderIdOf(id), ciphertext: b.delivery!.ciphertext_hex, ...key, buyer: this.c.buyer, buyerPubKey: terms.buyerPubKey ?? '0x',
      commitment: b.commitment!.commitment, terms, deliveredAt: Date.parse(b.delivery!.delivered_at) / 1000,
    });
  }
  /** The public verifier: revealed key or buyer proof + on-chain ciphertext + buyer public key. No private keys. */
  publicCheck(id: string): (PublicCheck & { commitment: string; ciphertextHash: string }) | null {
    const b = this.boardRows(id);
    if (!b.delivery || !b.commitment) return null;
    const key = { ...(b.reveal ? { ephemeralPrivKey: b.reveal.ephemeral_priv as Hex } : {}), ...(b.proof ? { shared: { sharedPoint: b.proof.shared_point as Hex, proof: b.proof.proof as Hex } } : {}) };
    if (!b.reveal && !b.proof && this.opening(id)?.by !== 'malformed posting') return null;
    return { ...this.openDelivery(id, key), commitment: b.commitment.commitment, ciphertextHash: b.delivery.ciphertext_hash };
  }
  /** Buyers whose complaint is not supported by what was posted. A pattern is a reason to look. */
  buyers(): { address: string; orders: number; claimsNotSupported: number; escalation: 'REFER_TO_REVIEW' | null }[] {
    const rows = this.verdictRows();
    const n = rows.filter((r) => r.verdict === 'BUYER_CLAIM_CONTRADICTED' || r.flags.includes('BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD')).length;
    return [{ address: this.c.buyer, orders: rows.length, claimsNotSupported: n, escalation: n >= 3 ? 'REFER_TO_REVIEW' : null }];
  }

  verdictRows(): { id: string; sellerId: string; verdict: Verdict; flags: string[]; simulated: boolean; anchoredOn: number[]; deadline: number | null }[] {
    const rows = this.db.prepare(
      `SELECT o.id, o.seller_id, o.simulated, o.sla_seconds, p.settled_at, v.verdict, v.flags_json, c.deliver_by,
         (SELECT group_concat(a.chain_id) FROM anchors a WHERE a.order_id = o.id) AS chains
       FROM orders o JOIN payments p ON p.order_id = o.id JOIN verdicts v ON v.order_id = o.id LEFT JOIN board_commitments c ON c.order_id = o.id ORDER BY o.created_at`,
    ).all() as { deliver_by: string | null; id: string; seller_id: string; simulated: number; sla_seconds: number; settled_at: string | null; verdict: Verdict; flags_json: string; chains: string | null }[];
    return rows.map((r) => ({
      id: r.id, sellerId: r.seller_id, verdict: r.verdict, flags: JSON.parse(r.flags_json), simulated: r.simulated === 1, anchoredOn: r.chains?.split(',').map(Number) ?? [],
      deadline: this.version >= 2 && r.settled_at && r.deliver_by
        ? dueOf({ settledAt: Date.parse(r.settled_at), slaSeconds: r.sla_seconds, deliverBy: Date.parse(r.deliver_by) }) + this.c.graceSec * 1000
        : deadlineOf({ settledAt: r.settled_at ? Date.parse(r.settled_at) : null, slaSeconds: r.sla_seconds, graceSec: this.c.graceSec }),
    }));
  }

  sellers(): (SellerStats & { address: string })[] {
    const rows = this.verdictRows();
    return Object.entries(this.c.sellers).map(([id, address]) => ({ ...sellerStats(id, rows.filter((r) => r.sellerId === id)), address }));
  }

  addAnchor(a: { caseId: string; orderId: string; evidenceHash: string; chainId: number; txHash: string | null; uri: string }): void {
    this.db.prepare('INSERT OR IGNORE INTO anchors VALUES (?,?,?,?,?,?,?)').run(a.caseId, a.orderId, a.evidenceHash, a.chainId, a.txHash, a.uri, this.now());
    this.note(a.orderId, 'ANCHORED', a);
  }

  /** Real settled orders whose on-chain credit to the seller has not been read yet. */
  needReceived(): { id: string; tx: string; payTo: string }[] {
    return this.db.prepare(`SELECT o.id, p.tx_hash AS tx, p.pay_to AS payTo FROM orders o JOIN payments p ON p.order_id = o.id
      WHERE o.simulated = 0 AND p.settled_at IS NOT NULL AND p.tx_hash IS NOT NULL AND p.received_raw IS NULL`).all() as { id: string; tx: string; payTo: string }[];
  }
  setReceived(id: string, raw: bigint): void {
    this.db.prepare('UPDATE payments SET received_raw = ? WHERE order_id = ?').run(String(raw), id);
    this.reconcile(id);
  }

  deleteMeta(key: string): void {
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(key);
  }
  ruleInfo() {
    return { ruleVersion: this.version, revealWindowSec: this.c.revealWindowSec ?? 300, graceSec: this.c.graceSec, outflowWindowSec: this.c.outflowWindowSec, heartbeatGapSec: HEARTBEAT_GAP_SEC };
  }

  getMeta(key: string): string | null {
    return (this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
  }
  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run(key, value);
  }

  listOrders(): unknown[] {
    return this.db.prepare(
      `SELECT o.id, o.seller_id, o.price_usd, o.created_at, o.simulated, o.induced_fault, o.induced_reporting_off, o.induced_false_claim, p.status, p.tx_hash, p.settled_at,
         p.attribution_verified, r.outcome, r.sig_valid, v.verdict, v.flags_json, v.rule_fired, v.decided_at, (SELECT count(*) FROM anchors a WHERE a.order_id = o.id) AS anchors, (SELECT count(*) FROM transfers t WHERE t.order_id = o.id) AS transfers,
         (SELECT count(*) FROM delivery_attempts a WHERE a.order_id = o.id) AS attempts
       FROM orders o JOIN payments p ON p.order_id = o.id LEFT JOIN receipts r ON r.order_id = o.id
         LEFT JOIN verdicts v ON v.order_id = o.id ORDER BY o.created_at DESC`,
    ).all();
  }

  getOrder(id: string): Record<string, unknown> | null {
    const order = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!order) return null;
    const all = (sql: string) => this.db.prepare(sql).all(id);
    return {
      order,
      payment: this.db.prepare('SELECT * FROM payments WHERE order_id = ?').get(id) ?? null,
      transfers: all('SELECT * FROM transfers WHERE order_id = ? ORDER BY block_time'),
      attempts: all('SELECT * FROM delivery_attempts WHERE order_id = ? ORDER BY n'),
      receipt: this.db.prepare('SELECT * FROM receipts WHERE order_id = ?').get(id) ?? null,
      verdict: this.db.prepare('SELECT * FROM verdicts WHERE order_id = ?').get(id) ?? null,
      /** What rule version 1 would say about the same records; shown for comparison only. */
      v1: this.version >= 2 ? (({ verdict, rule }) => ({ verdict, rule }))(this.decideAs(1, id)!) : null,
      board: this.boardRows(id),
      anchors: all('SELECT * FROM anchors WHERE order_id = ?'),
      events: all('SELECT * FROM events WHERE order_id = ? ORDER BY at, rowid'),
    };
  }
}
