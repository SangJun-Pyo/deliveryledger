/** Mirrors apps/ledger/src/public-case.ts. */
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
export interface Replay { run: string; recordedAt: string; board: { address: string; chainId: number }; cases: Record<string, PublicCase> }
