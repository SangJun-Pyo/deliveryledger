'use client';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { Term } from '@/components/term';
import { SimulatedTag, VerdictBadge } from '@/components/ui';
import type { PublicCase } from '@/lib/case';
import { GLOSSARY, OUTCOMES, short, time } from '@/lib/format';

type Scenario = 'T1' | 'T2' | 'T5';
type Tone = 'ok' | 'bad' | 'plain';
const LANES = ['Buyer agent', 'Seller agent', 'HSP', 'DeliveryBoard', 'Anyone'] as const;
const X = [90, 290, 490, 690, 890];
const SCENARIOS: [Scenario, string][] = [['T1', 'Normal'], ['T2', 'Never posts'], ['T5', 'Wrong data']];
const WHERE = { chain: ['🌐', 'public on HSK Chain'], buyer: ['🔒', 'only the buyer'], agents: ['🔒', 'between the two agents'], hsp: ['🏦', 'HSP'] } as const;

interface FlowStep {
  n: number; title: string; text: ReactNode; from: number; to: number; via?: number; arrow: string; tone: Tone;
  who: string; signed: ReactNode; where: keyof typeof WHERE; example: ReactNode;
}

function stepsOf(s: Scenario, c: PublicCase, explorer: string): FlowStep[] {
  const { board: b, payment: p } = c;
  const tx = (hash: string | null | undefined) => (hash ? <a className="link mono" href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer">{short(hash, 10, 6)}</a> : 'not recorded');
  const iso = (sec: number | null) => (sec ? time(new Date(sec * 1000).toISOString()) : 'not recorded');
  const bad = c.buyerCheck ? c.buyerCheck.reasons.length > 0 : false;
  const steps: FlowStep[] = [
    { n: 1, title: 'Terms', arrow: 'terms', from: 1, to: 0, tone: 'plain', where: 'agents', who: 'Seller agent', text: <>The seller offers a price and a deadline. The buyer agent checks them against its budget rules.</>, signed: <>Nothing yet. The <Term name="hash" /> of the terms goes into the HSP order.</>, example: <>{c.terms.sku}, {c.terms.priceUsd.toFixed(2)} USD, post by {iso(c.terms.deliverBy)} KST</> },
    { n: 2, title: 'Commit', arrow: 'hash of the answer', from: 1, to: 3, tone: 'plain', where: 'chain', who: 'Seller agent (the operator pays the gas)', text: <>Before it is paid, the seller puts the <Term name="hash" /> of its exact answer on HSK Chain. This is the <Term name="commitment" />.</>, signed: 'The commitment, by the seller (EIP-712).', example: tx(b.commit?.tx) },
    { n: 3, title: 'Pay', arrow: 'pay', from: 0, to: 1, via: 2, tone: 'plain', where: 'hsp', who: 'Buyer agent', text: <>The buyer reads the commitment from the chain itself. Only if it is there does the buyer sign and pay through HSP.</>, signed: 'The payment authorization, by the buyer (EIP-712).', example: c.simulatedPayment ? <><SimulatedTag on /> no HSP payment was made</> : <>Real HSP payment (HSP QA, Sepolia USDC): HSP {p.status} (last HSP response), transfer confirmed on Sepolia {p.txHash ? <a className="link mono" href={`https://sepolia.etherscan.io/tx/${p.txHash}`} target="_blank" rel="noreferrer">{short(p.txHash, 10, 6)}</a> : 'transaction unavailable'}</> },
  ];
  if (s === 'T2') {
    steps.push({ n: 4, title: 'Nothing by the deadline', arrow: 'nothing by the deadline', from: 1, to: 3, tone: 'bad', where: 'chain', who: 'Nobody', text: <>The seller was paid and posted nothing. Anyone can re-check that on the board; the buyer&apos;s word is not needed. The fault is switched on for the demo.</>, signed: 'Nothing.', example: <>no transaction; deadline {iso(c.terms.deliverBy)} KST plus 30 s, every block up to it read</> });
    return steps;
  }
  steps.push(
    { n: 4, title: 'Post', arrow: 'encrypted answer', from: 1, to: 3, tone: 'plain', where: 'chain', who: 'Seller agent (the operator pays the gas)', text: <>The seller posts its answer encrypted to the buyer. Everyone sees that the <Term name="ciphertext" /> is there and when; only the buyer can read it.</>, signed: 'The posting, by the seller (EIP-712).', example: tx(b.delivery?.tx) },
    { n: 5, title: 'Decrypt and check', arrow: bad ? 'not the committed answer' : 'matches', from: 3, to: 0, tone: bad ? 'bad' : 'ok', where: 'buyer', who: 'Buyer agent', text: bad ? <>The buyer opens it and compares it with the commitment. It is something else. The seller&apos;s fault is switched on for the demo.</> : <>The buyer opens it and compares it with the commitment. It is the committed answer.</>, signed: 'A receipt, by the buyer (EIP-191).', example: c.receipt ? <>{OUTCOMES[c.receipt.outcome] ?? c.receipt.outcome}, {time(c.receipt.signedAt)} KST</> : 'no receipt recorded' },
  );
  if (s === 'T5') steps.push(
    { n: 6, title: 'Prove', arrow: 'decryption proof', from: 0, to: 3, tone: 'plain', where: 'chain', who: 'Buyer agent (the operator pays the gas)', text: <>The buyer publishes a <Term name="decryption proof" />. Its private key stays private, and the seller is not needed.</>, signed: 'The proof, by the buyer (EIP-712).', example: tx(b.proof?.tx) },
    { n: 7, title: 'Check', arrow: 'does not match', from: 3, to: 4, tone: 'bad', where: 'chain', who: 'Anyone', text: <>Anyone decrypts with the proof, hashes the result and compares it with the commitment. Fixed rules give the verdict.</>, signed: 'Nothing. No private key is needed.', example: <Link className="link font-semibold" href="/lab">run the check in the Lab</Link> },
  );
  return steps;
}

const COLOR: Record<Tone, string> = { ok: 'var(--flow-ok)', bad: 'var(--flow-bad)', plain: 'var(--accent)' };
const ROW = 78;
const TOP = 92;

function Lanes({ steps, at, pick }: { steps: FlowStep[]; at: number; pick: (i: number) => void }) {
  const height = TOP + steps.length * ROW + 10;
  return (
    <svg viewBox={`0 0 980 ${height}`} className="w-full" aria-hidden>
      <defs>{(['ok', 'bad', 'plain'] as const).map((t) => <marker key={t} id={`lane-${t}`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M0 0L10 5L0 10z" style={{ fill: COLOR[t] }} /></marker>)}</defs>
      {LANES.map((l, i) => (
        <g key={l}><line x1={X[i]} y1="54" x2={X[i]} y2={height} stroke="var(--line)" strokeWidth="2.5" /><rect x={X[i]! - 86} y="6" width="172" height="52" rx="12" fill="var(--page)" stroke={i === 3 ? 'var(--accent)' : 'var(--line)'} strokeWidth="2.5" /><text x={X[i]} y={i === 3 ? 29 : 39} textAnchor="middle" fontSize="21" fontWeight="700" fill="var(--ink)">{l}</text>{i === 3 && <text x={X[i]} y="50" textAnchor="middle" fontSize="19" fill="var(--muted)">HSK Chain</text>}</g>
      ))}
      {steps.map((s, i) => {
        const y = TOP + i * ROW + 34;
        const on = i === at;
        const [a, b] = [X[s.from]!, X[s.to]!];
        const dir = Math.sign(b - a);
        const color = COLOR[s.tone];
        const none = s.arrow === 'nothing by the deadline';
        const mid = s.via !== undefined ? (a + X[s.via]!) / 2 + 60 : (a + b) / 2;
        return (
          <g key={s.n} className="cursor-pointer" onClick={() => pick(i)} style={{ opacity: on ? 1 : i < at ? 0.75 : 0.28, transition: 'opacity 200ms' }}>
            <rect x="0" y={y - 40} width="980" height={ROW - 8} rx="10" fill="var(--page)" style={{ opacity: on ? 0.75 : 0 }} />
            {none ? <><path d={`M${a + 16} ${y}H${b - 40}`} stroke={color} strokeWidth="4" strokeDasharray="10 9" /><g stroke={color} strokeWidth="5.5" strokeLinecap="round"><path d={`M${b - 12} ${y - 12}L${b + 12} ${y + 12}M${b + 12} ${y - 12}L${b - 12} ${y + 12}`} /></g></>
              : s.via !== undefined ? <><path d={`M${a + 16} ${y}H${X[s.via]! - 6}`} stroke={color} strokeWidth={on ? 5 : 3.5} markerEnd={`url(#lane-${s.tone})`} /><path d={`M${X[s.via]! - 6} ${y + 20}H${b + 8}`} stroke={color} strokeWidth={on ? 5 : 3.5} markerEnd={`url(#lane-${s.tone})`} /><text x={(X[s.via]! + b) / 2} y={y + 13} textAnchor="middle" fontSize="18" fontWeight="650" fill={color}>settled</text></>
                : <path d={`M${a + dir * 16} ${y}H${b - dir * 6}`} stroke={color} strokeWidth={on ? 5 : 3.5} markerEnd={`url(#lane-${s.tone})`} />}
            <circle cx={a} cy={y} r="17" fill={color} /><text x={a} y={y + 7} textAnchor="middle" fontSize="19" fontWeight="800" fill="var(--surface)">{s.n}</text>
            <text x={mid} y={y - 12} textAnchor="middle" fontSize="20" fontWeight="700" fill={color}>{s.arrow}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Detail({ s }: { s: FlowStep }) {
  const [icon, label] = WHERE[s.where];
  return (
    <div className="space-y-3">
      <p>{s.text}</p>
      <dl className="flow-facts">
        <dt>Who acts</dt><dd>{s.who}</dd>
        <dt>What is signed</dt><dd>{s.signed}</dd>
        <dt>Where it lives</dt><dd><span aria-hidden>{icon}</span> {label}</dd>
        <dt>Real example</dt><dd>{s.example}</dd>
      </dl>
    </div>
  );
}

export function Flow({ cases, explorer }: { cases: Partial<Record<Scenario, { run: string; case: PublicCase }>>; explorer: string }) {
  const has = SCENARIOS.filter(([s]) => cases[s]);
  const [scenario, setScenario] = useState<Scenario>(has[0]?.[0] ?? 'T1');
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const data = cases[scenario];
  const steps = data ? stepsOf(scenario, data.case, explorer) : [];
  const last = steps.length - 1;
  useEffect(() => {
    if (!playing) return;
    if (at >= last) return setPlaying(false);
    const t = setTimeout(() => setAt(at + 1), 2200); // fixed, so that a recording looks the same every time
    return () => clearTimeout(t);
  }, [playing, at, last]);
  if (!data) return <p className="card p-5">No recorded run yet.</p>;
  const pick = (i: number) => { setPlaying(false); setAt(Math.max(0, Math.min(last, i))); };
  const s = steps[Math.min(at, last)]!;
  const v = data.case.verdict;
  const g = v ? GLOSSARY[v.verdict] : undefined;
  return (
    <div id="flow-box" className="space-y-4" data-scenario={scenario} data-at={at + 1} data-steps={steps.length}>
      <div role="radiogroup" aria-label="Scenario" className="flex flex-wrap gap-2">
        {has.map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={scenario === id} className={`btn ${scenario === id ? 'btn-strong solid' : ''}`} onClick={() => { setScenario(id); setAt(0); setPlaying(false); }}>{label} ({id})</button>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn" disabled={at === 0} onClick={() => pick(at - 1)}>Prev</button>
        <button type="button" className="btn" disabled={at >= last} onClick={() => pick(at + 1)}>Next</button>
        <button type="button" className="btn" onClick={() => { if (playing) return setPlaying(false); if (at >= last) setAt(0); setPlaying(true); }}>{playing ? 'Pause' : 'Play'}</button>
        <span className="tabular-nums" aria-live="polite">Step {at + 1} of {steps.length}: {s.title}</span>
      </div>

      <div className="hidden gap-5 lg:grid lg:grid-cols-[1fr_23rem]">
        <div className="card p-4"><Lanes steps={steps} at={at} pick={pick} /></div>
        <div className="card space-y-3 p-5"><h3 className="text-lg font-bold">{s.n}. {s.title}</h3><Detail s={s} /></div>
      </div>

      <ol className="space-y-0 lg:hidden">
        {steps.map((x, i) => (
          <li key={x.n} className="relative pb-3 pl-12">
            {i < last && <span aria-hidden className="absolute bottom-0 left-[1.05rem] top-9 w-0.5 bg-line" />}
            <span aria-hidden className="absolute left-0 top-1 flex size-9 items-center justify-center rounded-full font-bold text-surface" style={{ background: COLOR[x.tone], opacity: i <= at ? 1 : 0.4 }}>{x.n}</span>
            <button type="button" aria-expanded={i === at} className="flow-row card w-full p-4 text-left" data-on={i === at || undefined} onClick={() => pick(i)}>
              <span className="block text-lg font-bold">{x.title}</span>
              <span className="mt-1 flex flex-wrap items-center gap-1.5 text-sm font-semibold"><span className="lane-chip">{x.who === 'Nobody' ? 'Seller agent' : LANES[x.from]}</span><span aria-label="to">→</span>{x.via !== undefined && <><span className="lane-chip">{LANES[x.via]}</span><span aria-label="to">→</span></>}<span className="lane-chip">{LANES[x.to]}</span></span>
              {x.tone === 'bad' && <span className="mt-1 block font-semibold" style={{ color: COLOR.bad }}>{x.arrow}</span>}
            </button>
            {i === at && <div className="card mt-2 p-4"><Detail s={x} /></div>}
          </li>
        ))}
      </ol>

      {v && (
        <div className={`card space-y-2 p-5 ${at >= last ? 'active' : ''}`}>
          <p className="font-semibold">Outcome of this recorded run</p>
          <VerdictBadge verdict={v.verdict} large />
          {g && <p>Proven: {g.proven} <span className="text-muted">Not proven: {g.notProven}</span></p>}
        </div>
      )}
      <p className="text-muted">Run <span className="mono">{data.run}</span>. Links and times come from the recorded run. {data.case.simulatedPayment ? 'The payment is simulated; the HSK Chain transactions are real.' : 'The payment is a real HSP payment (HSP QA, Sepolia USDC); the HSK Chain transactions are real.'}</p>
    </div>
  );
}
