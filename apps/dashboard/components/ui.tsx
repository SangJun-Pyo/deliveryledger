import type { ReactNode } from 'react';
import { Term } from '@/components/term';
import { NA, VERDICTS, explain, short } from '@/lib/format';

const DOT = { good: 'bg-good text-white', critical: 'bg-critical text-white', warning: 'bg-warning text-black', neutral: 'bg-neutral text-white' };

export function VerdictBadge({ verdict, large = false }: { verdict: string | null | undefined; large?: boolean }) {
  const v = VERDICTS[verdict ?? ''];
  if (!v) return <span className="text-muted">{NA}</span>;
  return (
    <span className={`inline-flex items-center gap-2 font-semibold ${large ? 'text-xl' : ''}`} title={explain(verdict!)}>
      <span aria-hidden className={`inline-flex shrink-0 items-center justify-center rounded-full font-bold ${DOT[v.tone]} ${large ? 'size-7 text-base' : 'size-5 text-xs'}`}>{v.icon}</span>
      {v.label}
    </span>
  );
}

export function Tag({ children, title }: { children: ReactNode; title?: string }) {
  return <span title={title} className="inline-block whitespace-nowrap rounded border border-line px-1.5 py-px text-sm font-semibold text-muted">{children}</span>;
}

export function SimulatedTag({ on }: { on: unknown }) {
  return on ? <Term name="SIMULATED" className="inline-block cursor-help whitespace-nowrap rounded border-2 border-dashed border-ink px-1.5 py-px text-sm font-bold" /> : null;
}

export function OrderTags({ order, flags }: { order: Record<string, any>; flags: string[] }) {
  return (
    <span className="inline-flex flex-wrap gap-1.5">
      <SimulatedTag on={order.simulated} />
      {flags.includes('RAPID_OUTFLOW') && <Tag><Term name="rapid outflow">Rapid outflow</Term></Tag>}
      {order.induced_fault && <Tag title="This fault was switched on for the demo">demo-induced fault: {order.induced_fault}</Tag>}
      {!!order.induced_reporting_off && <Tag title="Buyer reporting was switched off for the demo">demo-induced reporting gap</Tag>}
      {!!order.induced_false_claim && <Tag title="The buyer was told to deny a delivery for the demo">demo-induced false claim</Tag>}
      {(flags.includes('LATE_POST') || flags.includes('LATE_DELIVERY')) && <Tag>Late post</Tag>}
      {flags.includes('BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD') && <Tag title="The buyer complained after the post, and the opened payload matches the commitment. Context, never a verdict.">buyer claim not supported by payload</Tag>}
    </span>
  );
}

export function Hash({ value, href, full = false }: { value: string | null | undefined; href?: string | null; full?: boolean }) {
  if (!value) return <span className="text-muted">{NA}</span>;
  const text = <span className="mono" title={value}>{full ? value : short(value)}</span>;
  return href ? <a className="link" href={href} target="_blank" rel="noreferrer">{text}</a> : text;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="card px-6 py-10 text-muted">{children}</div>;
}

export const flagsOf = (json: string | null | undefined): string[] => (json ? JSON.parse(json) : []);
