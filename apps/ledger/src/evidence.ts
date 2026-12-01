import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keccak256, stringToBytes, type Hex } from 'viem';
import { canonicalJson, hashCanonical } from '@dl/shared';
import type { Ledger } from './ledger.ts';

type Row = Record<string, any>;
export const caseIdOf = (flowId: string): Hex => keccak256(stringToBytes(flowId));

/** Public chain facts; the ciphertext itself is in the transaction and represented by its hash. */
const boardOf = ({ commitment: c, delivery: x, reveal: r, proof: p }: Row) => ({
  commitment: c && { hash: c.commitment, deliverBy: c.deliver_by, tx: c.commit_tx, at: c.committed_at, simulated: c.simulated === 1 },
  delivery: x && { ciphertextHash: x.ciphertext_hash, tx: x.deliver_tx, at: x.delivered_at, late: x.late === 1, simulated: x.simulated === 1 },
  reveal: r && { ephemeralPrivKey: r.ephemeral_priv, tx: r.reveal_tx, at: r.revealed_at, keyMatches: r.key_matches === 1, payloadHash: r.decrypted_hash, commitmentMatch: r.commitment_match === 1, schemaValid: r.schema_valid === 1, simulated: r.simulated === 1 },
  decryptionProof: p && { sharedPoint: p.shared_point, proof: p.proof, tx: p.proof_tx, at: p.proved_at, valid: p.proof_valid === 1, payloadHash: p.decrypted_hash, commitmentMatch: p.commitment_match === 1, schemaValid: p.schema_valid === 1, simulated: p.simulated === 1 },
});

/** Spec §8 bundle, plus the labels that keep simulated and demo-induced cases recognizable. */
export function buildEvidence(ledger: Ledger, flowId: string, now: Date): Row {
  const d = ledger.getOrder(flowId) as Row | null;
  if (!d?.verdict) throw new Error('no verdict yet');
  const { order: o, payment: p, verdict: v, receipt: r } = d;
  return {
    caseId: caseIdOf(flowId),
    ruleVersion: v.rule_version,
    verdict: v.verdict,
    rule: v.rule_fired,
    flags: JSON.parse(v.flags_json),
    simulated: o.simulated === 1,
    demoInduced: { fault: o.induced_fault, reportingOff: o.induced_reporting_off === 1, falseClaim: o.induced_false_claim === 1 },
    order: { sellerId: o.seller_id, terms: JSON.parse(o.terms_json), termsHash: o.terms_hash, flowId, paymentRequestId: o.payment_request_id, createdAt: o.created_at },
    payment: {
      status: p.status, statusReason: p.status_reason, txHash: p.tx_hash, network: p.network, settledAt: p.settled_at, receivedRaw: p.received_raw,
      attributionVerified: p.attribution_verified === null ? null : p.attribution_verified === 1,
    },
    transfers: d.transfers.map((t: Row) => ({ from: t.from_addr, to: t.to_addr, token: t.token, amountRaw: t.amount_raw, txHash: t.tx_hash, blockTime: t.block_time, simulated: t.simulated === 1 })),
    attempts: d.attempts.map((a: Row) => ({ n: a.n, httpStatus: a.http_status, latencyMs: a.latency_ms, error: a.error, at: a.at })),
    receipt: r ? { ...JSON.parse(r.body_json), buyerSig: r.buyer_sig, sigValid: r.sig_valid === 1, termsMatch: r.terms_match === 1 } : null,
    ...(v.rule_version >= 2 ? { board: boardOf(d.board) } : {}),
    generatedAt: now.toISOString(),
  };
}

export interface Evidence { frozen: boolean; evidenceHash: Hex; bundle: Row }

/** Frozen bundles are written once and never changed; before that a live preview is returned. */
export class EvidenceStore {
  private readonly dir: string;
  private readonly ledger: Ledger;
  constructor(ledger: Ledger, dir: string) {
    this.ledger = ledger;
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }
  private file(flowId: string) {
    return join(this.dir, `${caseIdOf(flowId)}.json`);
  }
  get(flowId: string): Evidence {
    const frozen = existsSync(this.file(flowId));
    const bundle = frozen ? JSON.parse(readFileSync(this.file(flowId), 'utf8')) : buildEvidence(this.ledger, flowId, new Date());
    return { frozen, evidenceHash: hashCanonical(bundle), bundle };
  }
  /** The frozen decision, shown next to the live one. Null before freezing. */
  frozen(flowId: string): { verdict: string; ruleVersion: number; at: string } | null {
    if (!existsSync(this.file(flowId))) return null;
    const b = JSON.parse(readFileSync(this.file(flowId), 'utf8')) as Row;
    return { verdict: b.verdict, ruleVersion: b.ruleVersion, at: b.generatedAt };
  }
  freeze(flowId: string, now: Date): Evidence {
    if (!existsSync(this.file(flowId))) writeFileSync(this.file(flowId), canonicalJson(buildEvidence(this.ledger, flowId, now)), { flag: 'wx' });
    return this.get(flowId);
  }
}
