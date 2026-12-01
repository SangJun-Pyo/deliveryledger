import { flagsOf } from '@/components/ui';
import type { Info, OrderDetail, Row } from './api';
import { amount, sharePct } from './format';

/** Money facts of one order. */
export function facts(d: OrderDetail, info: Info) {
  const p = d.payment;
  const out = d.transfers.map((t) => t.amount_raw as string);
  const first = d.transfers[0];
  return {
    received: amount(p.received_raw, info.decimals),
    forwarded: out.length ? amount(String(out.reduce((s, x) => s + BigInt(x), 0n)), info.decimals) : 'none',
    share: sharePct(out, p.received_raw),
    rapid: flagsOf(d.verdict?.flags_json).includes('RAPID_OUTFLOW'),
    delay: first && p.settled_at ? Math.max(0, Math.round((Date.parse(first.block_time) - Date.parse(p.settled_at)) / 1000)) : null,
  };
}
export const sameFlow = (a: ReturnType<typeof facts>, b: ReturnType<typeof facts>) => a.rapid && b.rapid && a.share !== null && a.share === b.share && a.received === b.received;
/** The newest order with one of the verdicts, real payments first. */
export function pickOrder(orders: Row[] | null, ...verdicts: string[]): string | undefined {
  const of = (orders ?? []).filter((o) => verdicts.includes(o.verdict));
  return (of.find((o) => !o.simulated) ?? of[0])?.id as string | undefined;
}
