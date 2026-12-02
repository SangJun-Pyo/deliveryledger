import Link from 'next/link';
import { useId } from 'react';

export const GITHUB_URL = 'https://github.com/SangJun-Pyo/deliveryledger';
export const DORAHACKS_URL = 'https://dorahacks.io/build/52826';
/** Set when the video is published. */
export const VIDEO_URL: string | null = 'https://youtu.be/MKOiqT0fBEk';

/** Same drawing as brand/mark.svg, in theme colors. */
export function Mark({ className = 'size-9' }: { className?: string }) {
  const id = useId();
  const fill = `url(#${id})`;
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden>
      <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" y1="10" x2="64" y2="54"><stop stopColor="var(--g1)" /><stop offset="1" stopColor="var(--g2)" /></linearGradient></defs>
      <g fill="none" stroke={fill} strokeWidth="5.5"><rect x="2.75" y="21" width="24" height="22" rx="11" /><rect x="37.25" y="21" width="24" height="22" rx="11" /></g>
      <rect x="13.5" y="11.5" width="37" height="41" rx="10" fill={fill} stroke="var(--surface)" strokeWidth="4" />
      <path d="M23 32.5l6.5 6.5L42 25.5" fill="none" stroke="var(--surface)" strokeWidth="5.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
export const Logo = () => <span className="inline-flex items-center gap-2.5 text-xl font-bold tracking-tight"><Mark />DeliveryLedger</span>;

export function Footer() {
  const links: [string, string][] = [['GitHub', GITHUB_URL], ['DoraHacks', DORAHACKS_URL], ['Proof', '/proof']];
  return (
    <footer className="mt-12 border-t border-line bg-surface">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-8 gap-y-4 px-5 py-7">
        <div className="space-y-1"><Logo /><p>HSP settles the payment. DeliveryLedger shows what was posted, and lets anyone check it.</p></div>
        <nav aria-label="Project links" className="flex flex-wrap gap-x-6 gap-y-2 font-semibold">
          {links.map(([label, href]) => (href.startsWith('http') ? <a key={label} className="link" href={href} target="_blank" rel="noreferrer">{label}</a> : <Link key={label} className="link" href={href}>{label}</Link>))}
          {VIDEO_URL ? <a className="link" href={VIDEO_URL} target="_blank" rel="noreferrer">Video</a> : <span className="text-muted">Video: coming soon</span>}
        </nav>
      </div>
    </footer>
  );
}

/** [from, to, step, label, label x, label y] */
type Edge = [[number, number], [number, number], number, string, number, number];
interface Layout { box: [number, number]; nodes: [number, number, number, number, string, string][]; edges: Edge[]; font: number; sub: number; label: number }
const WIDE: Layout = {
  box: [680, 400], font: 28, sub: 21, label: 23,
  nodes: [[4, 34, 196, 100, 'Buyer agent', 'signs, checks'], [250, 34, 180, 100, 'HSP', 'settles'], [480, 34, 196, 100, 'Seller', 'sells data'], [116, 296, 448, 96, 'DeliveryBoard on HSK Chain', 'public, anyone can re-check']],
  edges: [[[202, 84], [244, 84], 2, '2 Pay', 224, 26], [[432, 84], [474, 84], 2, '', 0, 0], [[524, 138], [440, 290], 1, '1 Commit', 414, 206], [[606, 138], [522, 290], 3, '3 Post', 622, 226], [[92, 138], [182, 290], 4, '4 Prove', 78, 226], [[250, 290], [160, 138], 3, 'read', 244, 206]],
};
const NARROW: Layout = {
  box: [360, 420], font: 18, sub: 17, label: 18,
  nodes: [[0, 40, 112, 72, 'Buyer agent', 'checks'], [142, 40, 76, 72, 'HSP', 'settles'], [248, 40, 112, 72, 'Seller', 'sells'], [30, 320, 300, 86, 'DeliveryBoard on HSK Chain', 'anyone can re-check']],
  edges: [[[113, 76], [138, 76], 2, '2 Pay', 128, 24], [[219, 76], [244, 76], 2, '', 0, 0], [[268, 116], [218, 314], 1, '1 Commit', 196, 190], [[342, 116], [314, 314], 3, '3 Post', 273, 280], [[18, 116], [46, 314], 4, '4 Prove', 80, 280], [[140, 314], [92, 116], 3, 'read', 138, 160]],
};
/** The arrows run through the gradient in the order of the steps, 1 to 4. */
const tone = (n: number) => `color-mix(in oklab, var(--g2) ${(n / 4) * 100}%, var(--g1))`;
function Flow({ l, id, className }: { l: Layout; id: string; className: string }) {
  return (
    <svg viewBox={`0 0 ${l.box[0]} ${l.box[1]}`} className={className} role="img" aria-label="The seller commits on the DeliveryBoard, the buyer agent pays the seller through HSP, the seller posts the encrypted answer on the DeliveryBoard, and the buyer reads it or proves what was posted.">
      <defs>
        {[1, 2, 3, 4].map((n) => <marker key={n} id={`${id}-${n}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L10 5L0 10z" style={{ fill: tone(n) }} /></marker>)}
        {l.edges.map(([a, b, n], i) => <linearGradient key={i} id={`${id}-g${i}`} gradientUnits="userSpaceOnUse" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]}><stop style={{ stopColor: tone(n - 1) }} /><stop offset="1" style={{ stopColor: tone(n) }} /></linearGradient>)}
      </defs>
      {l.nodes.map(([x, y, width, height, title, sub]) => (
        <g key={title}><rect x={x} y={y} width={width} height={height} rx="14" fill="var(--page)" stroke="var(--line)" strokeWidth="2.5" /><text x={x + width / 2} y={y + height / 2 - l.font * 0.14} textAnchor="middle" fontSize={l.font} fontWeight="700" fill="var(--ink)">{title}</text><text x={x + width / 2} y={y + height / 2 + l.sub * 1.2} textAnchor="middle" fontSize={l.sub} fill="var(--muted)">{sub}</text></g>
      ))}
      {l.edges.map(([a, b, n, label, x, y], i) => (
        <g key={i}><path d={`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`} fill="none" stroke={`url(#${id}-g${i})`} strokeWidth={l.box[0] > 400 ? 4 : 3} markerEnd={`url(#${id}-${n})`} />{label && <text x={x} y={y} textAnchor="middle" fontSize={l.label} fontWeight="700" fill="var(--accent)">{label}</text>}</g>
      ))}
    </svg>
  );
}
/** The same picture as the panel of the demo video. */
export function FlowDiagram() {
  return <><Flow l={WIDE} id="flow-wide" className="hidden w-full sm:block" /><Flow l={NARROW} id="flow-narrow" className="w-full sm:hidden" /></>;
}
