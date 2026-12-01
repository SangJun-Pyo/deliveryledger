import type { Hex } from 'viem';
import { z } from 'zod';
import { commitTyped, deliverTyped, hex, hash32, orderIdOf, proofTyped, revealTyped, signedBy, type BoardEvent, type BoardRelay } from '@dl/shared';
import { IngestError, type Ledger } from './ledger.ts';

export const relayCommitSchema = z.object({ flowId: z.string().min(1), sellerSig: hex });
export const relayDeliverSchema = z.object({ flowId: z.string().min(1), ciphertext: hex, sellerSig: hex });
export const relayRevealSchema = z.object({ flowId: z.string().min(1), ephemeralPrivKey: hash32, sellerSig: hex });

export const relayProofSchema = z.object({ flowId: z.string().min(1), sharedPoint: hex, proof: hex, buyerSig: hex });

const MAX_CIPHERTEXT_BYTES = 4096;

/** Pays gas for signed board actions. Only for recorded orders, and only with the signature of the seller (or the buyer, for a proof). */
export class Relay {
  private readonly recent = new Map<string, number[]>();
  private readonly ledger: Ledger;
  private readonly main: BoardRelay;
  private readonly sim: BoardRelay | null;
  private readonly perMinute: number;
  constructor(ledger: Ledger, board: BoardRelay, o: { sim?: BoardRelay | null; perMinute?: number } = {}) {
    this.ledger = ledger;
    this.main = board;
    this.sim = o.sim ?? null;
    this.perMinute = o.perMinute ?? 30;
  }

  boardOf(flowId: string): BoardRelay {
    return this.sim && this.ledger.onSimBoard(flowId) ? this.sim : this.main;
  }

  private order(flowId: string) {
    const o = this.ledger.boardOrder(flowId);
    if (!o) throw new IngestError(404, 'unknown order');
    if (!o.terms.commitment || !o.terms.deliverBy || !o.terms.buyer) throw new IngestError(422, 'the terms carry no commitment');
    return { ...o, board: this.boardOf(flowId), orderId: orderIdOf(flowId), commitment: o.terms.commitment, deliverBy: o.terms.deliverBy, buyer: o.terms.buyer };
  }
  private limit(sellerId: string, board: BoardRelay) {
    if (board.simulated) return; // no gas is spent
    const now = Date.now();
    const list = (this.recent.get(sellerId) ?? []).filter((t) => now - t < 60_000);
    if (list.length >= this.perMinute) throw new IngestError(429, 'relay limit reached');
    this.recent.set(sellerId, [...list, now]);
  }
  private async run(board: BoardRelay, send: () => Promise<BoardEvent>) {
    let e: BoardEvent;
    try {
      e = await send();
    } catch (err) {
      throw new IngestError(502, `board: ${err instanceof Error ? ((err as { shortMessage?: string }).shortMessage ?? err.message).split('\n')[0] : 'failed'}`);
    }
    this.ledger.applyBoard(e, board.simulated);
    return { txHash: e.tx, at: e.at, simulated: board.simulated };
  }
  private async done(flowId: string, kind: BoardEvent['kind']): Promise<{ txHash: Hex | null; at: number; simulated: boolean } | null> {
    const known = this.ledger.boardSeen(flowId, kind);
    return known && { txHash: known.tx as Hex | null, at: Date.parse(known.at) / 1000, simulated: this.boardOf(flowId).simulated };
  }

  async commit(i: z.infer<typeof relayCommitSchema>) {
    const o = this.order(i.flowId);
    const { board } = o;
    const m = { orderId: o.orderId, seller: o.payTo, buyer: o.buyer, commitment: o.commitment, deliverBy: o.deliverBy };
    if (!(await signedBy(o.payTo, commitTyped(board, m), i.sellerSig))) throw new IngestError(422, 'not signed by the seller');
    this.limit(o.sellerId, board);
    return (await this.done(i.flowId, 'committed')) ?? this.run(board, () => board.commit(m, i.sellerSig));
  }
  async deliver(i: z.infer<typeof relayDeliverSchema>) {
    const o = this.order(i.flowId);
    const { board } = o;
    if ((i.ciphertext.length - 2) / 2 > MAX_CIPHERTEXT_BYTES) throw new IngestError(413, 'ciphertext too large');
    const m = { orderId: o.orderId, ciphertext: i.ciphertext };
    if (!(await signedBy(o.payTo, deliverTyped(board, m), i.sellerSig))) throw new IngestError(422, 'not signed by the seller');
    this.limit(o.sellerId, board);
    return (await this.done(i.flowId, 'delivered')) ?? this.run(board, () => board.deliver(m, i.sellerSig));
  }
  async prove(i: z.infer<typeof relayProofSchema>) {
    const o = this.order(i.flowId);
    const { board } = o;
    const m = { orderId: o.orderId, sharedPoint: i.sharedPoint, proof: i.proof };
    if (!(await signedBy(o.buyer, proofTyped(board, m), i.buyerSig))) throw new IngestError(422, 'not signed by the buyer');
    this.limit(o.buyer, board);
    return (await this.done(i.flowId, 'proved')) ?? this.run(board, () => board.prove(m, i.buyerSig));
  }
  async reveal(i: z.infer<typeof relayRevealSchema>) {
    const o = this.order(i.flowId);
    const { board } = o;
    const m = { orderId: o.orderId, ephemeralPrivKey: i.ephemeralPrivKey };
    if (!(await signedBy(o.payTo, revealTyped(board, m), i.sellerSig))) throw new IngestError(422, 'not signed by the seller');
    this.limit(o.sellerId, board);
    return (await this.done(i.flowId, 'revealed')) ?? this.run(board, () => board.reveal(m, i.sellerSig));
  }
}
