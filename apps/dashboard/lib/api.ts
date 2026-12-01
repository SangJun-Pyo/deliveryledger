import 'server-only';

export const LEDGER_URL = process.env.LEDGER_URL || 'http://localhost:4000';
export type Row = Record<string, any>;

/** The dashboard reads only from the ledger. null = not found, throws when the ledger is unreachable. */
export async function ledger<T = any>(path: string): Promise<T | null> {
  const res = await fetch(new URL(path, LEDGER_URL), { cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Ledger answered HTTP ${res.status}`);
  return (await res.json()) as T;
}

export interface Info {
  mode: string; merchantName: string; paymentChainId: number; registry: string | null; anchorChainId: number | null;
  explorers: Record<string, string>; decimals: number | null; explain: boolean; ruleVersion: number; graceSec: number; outflowWindowSec: number;
  board: { address: string; chainId: number; simulated: boolean } | null;
}
export const getInfo = () => ledger<Info>('/info') as Promise<Info>;

export interface OrderDetail {
  order: Row; payment: Row; transfers: Row[]; attempts: Row[]; receipt: Row | null; verdict: Row | null; anchors: Row[]; events: Row[];
  frozen: { verdict: string; ruleVersion: number; at: string } | null;
  v1: { verdict: string; rule: string } | null;
  board: { commitment: Row | null; delivery: Row | null; reveal: Row | null; proof: Row | null };
}
export const getOrder = (id: string) => ledger<OrderDetail>(`/orders/${encodeURIComponent(id)}`);
