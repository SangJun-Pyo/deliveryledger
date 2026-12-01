import type { Ledger } from './ledger.ts';

type Row = Record<string, any>;

/** One order reduced to what the public pages show: no payment internals, no signatures, no seller secrets. */
export interface PublicCase {
  flowId: string; sellerId: string; createdAt: string; simulatedPayment: boolean;
  induced: { fault: string | null; reportingOff: boolean; falseClaim: boolean };
  terms: { sku: string; priceUsd: number; slaSeconds: number; requestHash: string; sellerId: string; buyer: string | null; buyerPubKey: string | null; commitment: string | null; deliverBy: number | null };
  termsHash: string;
  payment: { status: string | null; txHash: string | null; settledAt: string | null; attributionVerified: boolean | null };
  board: {
    simulated: boolean;
    commit: { tx: string | null; at: string } | null;
    delivery: { tx: string | null; at: string; late: boolean; ciphertextHash: string } | null;
    proof: { tx: string | null; at: string; valid: boolean } | null;
    reveal: { tx: string | null; at: string } | null;
  };
  buyerCheck: { at: string; commitmentMatched: boolean; reasons: string[] } | null;
  receipt: { outcome: string; signedAt: string; signatureValid: boolean } | null;
  verdict: { verdict: string; rule: string; flags: string[]; ruleVersion: number; at: string } | null;
  v1: string | null;
  anchors: { chainId: number; tx: string | null }[];
}

export function publicCase(ledger: Ledger, flowId: string): PublicCase | null {
  const d = ledger.getOrder(flowId) as Row | null;
  if (!d) return null;
  const { order: o, payment: p, board: b, receipt: r, verdict: v } = d;
  const t = JSON.parse(o.terms_json) as Row;
  const read = (d.events as Row[]).filter((e) => e.source === 'buyer' && e.type === 'BOARD_DELIVERY_READ').map((e) => JSON.parse(e.payload_json) as Row).at(-1);
  return {
    flowId, sellerId: o.seller_id, createdAt: o.created_at, simulatedPayment: o.simulated === 1,
    induced: { fault: o.induced_fault, reportingOff: o.induced_reporting_off === 1, falseClaim: o.induced_false_claim === 1 },
    terms: { sku: t.sku, priceUsd: t.priceUsd, slaSeconds: t.slaSeconds, requestHash: t.requestHash, sellerId: t.sellerId, buyer: t.buyer ?? null, buyerPubKey: t.buyerPubKey ?? null, commitment: t.commitment ?? null, deliverBy: t.deliverBy ?? null },
    termsHash: o.terms_hash,
    payment: { status: p.status, txHash: p.tx_hash, settledAt: p.settled_at, attributionVerified: p.attribution_verified === null ? null : p.attribution_verified === 1 },
    board: {
      simulated: b.commitment?.simulated === 1,
      commit: b.commitment && { tx: b.commitment.commit_tx, at: b.commitment.committed_at },
      delivery: b.delivery && { tx: b.delivery.deliver_tx, at: b.delivery.delivered_at, late: b.delivery.late === 1, ciphertextHash: b.delivery.ciphertext_hash },
      proof: b.proof && { tx: b.proof.proof_tx, at: b.proof.proved_at, valid: b.proof.proof_valid === 1 },
      reveal: b.reveal && { tx: b.reveal.reveal_tx, at: b.reveal.revealed_at },
    },
    buyerCheck: read ? { at: read.at, commitmentMatched: read.data.commitmentMatched === true, reasons: read.data.reasons ?? [] } : null,
    receipt: r ? { outcome: r.outcome, signedAt: r.signed_at, signatureValid: r.sig_valid === 1 } : null,
    verdict: v ? { verdict: v.verdict, rule: v.rule_fired, flags: JSON.parse(v.flags_json), ruleVersion: v.rule_version, at: v.decided_at } : null,
    v1: d.v1?.verdict ?? null,
    anchors: (d.anchors as Row[]).map((a) => ({ chainId: a.chain_id, tx: a.tx_hash })),
  };
}
