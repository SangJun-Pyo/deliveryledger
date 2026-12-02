'use client';
import Link from 'next/link';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BigPicture } from '@/components/big-picture';
import { SimulatedTag, VerdictBadge } from '@/components/ui';
import { StatusBanner } from '@/components/status';
import { Term } from '@/components/term';
import { VerifyOnchain } from '@/components/verify-onchain';
import type { PublicCase, Replay } from '@/lib/case';
import { GLOSSARY, short, time } from '@/lib/format';
import { BOND_NOTE, bondClaimOf } from '@/lib/bond';
import type { VerifyInput } from '@/lib/verify';

type Scenario = 'T1' | 'T2' | 'T5';
const PROMPTS: { text: string; run?: Scenario; kind?: 'explain' | 'proof'; featured?: boolean }[] = [
  { text: 'Buy a USD→KES quote for 500 USD', run: 'T1' },
  { text: 'Buy from a seller that never posts', run: 'T2' },
  { text: 'Buy from a seller that posts the wrong data, then prove it', run: 'T5', featured: true },
  { text: 'How do you know what the seller posted?', kind: 'explain' },
  { text: 'Show me everything on-chain so far', kind: 'proof' },
];
type Tone = 'done' | 'wait' | 'bad' | 'none';
interface Step { key: string; title: string; tone: Tone; chip: string; at: string | null; body: ReactNode }

const TONE: Record<Tone, string> = { done: 'bg-good text-white', wait: 'bg-neutral text-white', bad: 'bg-critical text-white', none: 'bg-warning text-black' };
/** Real HSP payments in the recorded runs were on Ethereum Sepolia (get_chain_config, 12/2). */
const SEPOLIA = 'https://sepolia.etherscan.io';
const Tx = ({ hash, explorer }: { hash: string | null; explorer: string }) => (hash ? <a className="link mono" href={`${explorer}/tx/${hash}`} target="_blank" rel="noreferrer">{short(hash, 10, 6)}</a> : null);

function stepsOf(c: PublicCase, scenario: Scenario, o: { explorer: string; rpcUrl: string; board: string; finished: boolean }): Step[] {
  const { board: b, payment: p } = c;
  const settled = p.status === 'payment-safe' || p.status === 'payment-finalized';
  const v = c.verdict;
  const none = v?.verdict === 'NOT_POSTED_BY_DEADLINE';
  const before = b.commit && p.settledAt ? Math.round((Date.parse(p.settledAt) - Date.parse(b.commit.at)) / 1000) : null;
  const steps: Step[] = [
    { key: 'terms', title: 'Terms', tone: 'done', chip: 'agreed', at: c.createdAt, body: <>Seller <strong>{c.sellerId}</strong> offers {c.terms.sku} for {c.terms.priceUsd.toFixed(2)} USD.{c.induced.fault && <> <span className="text-muted">Seller fault switched on for the demo: {c.induced.fault}.</span></>}</> },
    { key: 'commit', title: 'Commitment on HSK Chain (before payment)', tone: b.commit ? 'done' : 'wait', chip: b.commit ? 'on chain' : 'waiting', at: b.commit?.at ?? null, body: b.commit ? <>The seller fixed its exact answer as a <Term name="hash" />{before !== null && before >= 0 ? `, ${before} s before the payment settled` : ''}. <Tx hash={b.commit.tx} explorer={o.explorer} /></> : 'The seller is committing to its answer.' },
    { key: 'pay', title: 'Payment via HSP', tone: settled ? (c.simulatedPayment ? 'none' : 'done') : 'wait', chip: settled ? (c.simulatedPayment ? 'simulated' : p.status!) : 'waiting', at: p.settledAt, body: c.simulatedPayment
      ? <><SimulatedTag on /> This payment is SIMULATED: no HSP payment was made and no token moved. The records on HSK Chain are real.</>
      : <><strong>Real HSP payment (HSP QA, Sepolia USDC).</strong> HSP {p.status} (last HSP response), attribution verified: {p.attributionVerified === null ? 'unavailable' : p.attributionVerified ? 'yes' : 'no'}. Transfer confirmed on Sepolia: {p.txHash ? <a className="link mono" href={`${SEPOLIA}/tx/${p.txHash}`} target="_blank" rel="noreferrer">{short(p.txHash, 10, 6)}</a> : 'transaction unavailable'}. <span className="text-muted">flow_id <span className="mono">{c.flowId}</span></span></> },
    { key: 'post', title: 'Encrypted post on HSK Chain', tone: b.delivery ? 'done' : none ? 'bad' : 'wait', chip: b.delivery ? (b.delivery.late ? 'posted late' : 'posted') : none ? 'none by the deadline' : 'waiting', at: b.delivery?.at ?? null, body: b.delivery ? <>Readable by the buyer only. <Tx hash={b.delivery.tx} explorer={o.explorer} /></> : none ? 'Every block up to the deadline was read. Nothing was posted.' : 'Waiting for the seller to post. The deadline has not passed.' },
  ];
  if (b.delivery || !none) steps.push({ key: 'check', title: 'Buyer check', tone: c.buyerCheck ? (c.buyerCheck.reasons.length ? 'bad' : 'done') : 'wait', chip: c.buyerCheck ? (c.buyerCheck.reasons.length ? 'does not match' : 'matches') : 'waiting', at: c.buyerCheck?.at ?? null, body: c.buyerCheck ? (c.buyerCheck.reasons.length ? 'The buyer decrypted it: this is not what the seller committed to.' : 'The buyer decrypted it: it is what the seller committed to.') : 'The buyer will decrypt the post and compare it with the commitment.' });
  if (scenario === 'T5') {
    steps.push({ key: 'proof', title: 'Buyer decryption proof', tone: b.proof ? 'done' : 'wait', chip: b.proof ? 'on chain' : 'waiting', at: b.proof?.at ?? null, body: b.proof ? <>The buyer proved what the post decrypts to, without its key and without the seller. Seller key reveal: {b.reveal ? 'yes' : 'none'}. <Tx hash={b.proof.tx} explorer={o.explorer} /></> : 'The buyer will prove what the post decrypts to.' });
    const input: VerifyInput | null = b.commit?.tx && b.delivery?.tx && c.terms.buyerPubKey ? { rpcUrl: o.rpcUrl, chainId: 133, board: o.board, flowId: c.flowId, terms: { ...c.terms, buyerPubKey: c.terms.buyerPubKey }, txs: { commit: b.commit.tx, delivery: b.delivery.tx, proof: b.proof?.tx, reveal: b.reveal?.tx } } : null;
    steps.push({ key: 'verify', title: 'Verify publicly', tone: b.proof ? 'none' : 'wait', chip: b.proof ? 'your turn' : 'waiting', at: null, body: <VerifyOnchain input={input} /> });
  }
  const g = v ? GLOSSARY[v.verdict] : undefined;
  const final = v && !['PENDING_PAYMENT', 'AWAITING_DELIVERY'].includes(v.verdict) && (o.finished || v.verdict === 'NOT_POSTED_BY_DEADLINE' || v.verdict === 'COMMITTED_PAYLOAD_MISMATCH' || v.verdict === 'COMPLETED');
  steps.push({ key: 'verdict', title: 'Verdict', tone: final ? 'done' : 'wait', chip: final ? `rule version ${v.ruleVersion}` : 'waiting', at: final ? v.at : null, body: final ? (
    <div className="space-y-2">
      <VerdictBadge verdict={v.verdict} large />
      {g && <p>{g.proven} <span className="text-muted">Not proven: {g.notProven}</span></p>}
      <p className="text-muted">Decided by fixed rules, not by AI. Receipts alone (<Term name="rule version">rule version 1</Term>) would say: {c.v1 === 'NON_DELIVERY_SUSPECTED' ? 'non-delivery suspected' : c.v1 === 'INSUFFICIENT_EVIDENCE' ? 'insufficient evidence' : c.v1 === 'COMPLETED' ? 'completed' : 'not decided yet'}.</p>
    </div>
  ) : none ? null : 'The rules decide when the records are complete.' });
  const claim = final ? bondClaimOf(c.flowId) : undefined;
  if (claim) steps.push({ key: 'bond', title: 'Seller bond compensation', tone: 'done', chip: 'paid by the contract', at: claim.claimedAt ?? null, body: <>{claim.amount} DLBOND to the buyer. {BOND_NOTE} <Tx hash={claim.claimTx!} explorer={o.explorer} /></> });
  return steps;
}

const smooth = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

function Steps({ steps, shown, active }: { steps: Step[]; shown: number; active: number }) {
  const last = useRef<HTMLLIElement>(null);
  useEffect(() => { if (shown > 1) last.current?.scrollIntoView({ behavior: smooth(), block: 'nearest' }); }, [shown]);
  return (
    <ol className="space-y-3">
      {steps.map((s, i) => { const pending = i >= shown; return (
        <li key={s.key} data-step={s.key} data-pending={pending || undefined} data-current={i === shown - 1 || undefined} aria-hidden={pending || undefined} inert={pending} ref={i === shown - 1 ? last : undefined} className={`card step p-4 sm:p-5 ${pending ? '' : 'step-in'} ${i === active ? 'active' : ''}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold">{s.title}</h3>
            <span className={`rounded-full px-3 py-0.5 text-sm font-bold ${TONE[s.tone]}`}>{s.chip}</span>
          </div>
          {s.at && <p className="text-sm text-muted tabular-nums">{time(s.at)} KST</p>}
          <div className="mt-1.5">{s.body}</div>
        </li>
      ); })}
    </ol>
  );
}

function ReplayRun({ scenario, replay, explorer, rpcUrl }: { scenario: Scenario; replay: { replay: Replay; case: PublicCase }; explorer: string; rpcUrl: string }) {
  const steps = stepsOf(replay.case, scenario, { explorer, rpcUrl, board: replay.replay.board.address, finished: true });
  const [shown, setShown] = useState(1);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return setShown(steps.length);
    if (shown >= steps.length) return;
    if (new URLSearchParams(location.search).get('pace') === 'manual') { // used by the video script
      const next = () => setShown((n) => n + 1);
      addEventListener('lab-next', next, { once: true });
      return () => removeEventListener('lab-next', next);
    }
    // True order and gaps, compressed: a gap of minutes still takes about two seconds.
    const [a, b] = [steps[shown - 1]!.at, steps[shown]!.at];
    const gap = a && b ? Math.abs(Date.parse(b) - Date.parse(a)) : 1500;
    const t = setTimeout(() => setShown(shown + 1), Math.min(2200, Math.max(700, gap / 4)));
    return () => clearTimeout(t);
  }, [shown, steps.length]);
  return (
    <div className="space-y-3" data-run={scenario} data-complete={shown >= steps.length}>
      <p className="text-muted">Replay of run <span className="mono">{replay.replay.run}</span>, recorded {time(replay.case.createdAt)} KST. The HSK Chain transactions are real; waiting times are compressed.</p>
      <Steps steps={steps} shown={shown} active={shown < steps.length ? shown - 1 : -1} />
    </div>
  );
}

function LiveRun({ scenario, id, explorer, rpcUrl, board }: { scenario: Scenario; id: string; explorer: string; rpcUrl: string; board: string }) {
  const [run, setRun] = useState<{ state: string; case: PublicCase | null } | null>(null);
  const [lost, setLost] = useState(false);
  const decided = run?.case?.verdict && !['PENDING_PAYMENT', 'AWAITING_DELIVERY'].includes(run.case.verdict.verdict);
  const over = run?.state === 'failed' || (run?.state === 'done' && decided);
  useEffect(() => {
    if (over) return;
    let misses = 0;
    const load = async () => {
      try {
        const res = await fetch(`/api/lab/run/${id}`, { cache: 'no-store' });
        if (!res.ok) throw new Error();
        setRun(await res.json());
        misses = 0;
        setLost(false);
      } catch {
        if (++misses > 4) setLost(true);
      }
    };
    void load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [id, over]);
  const steps = run?.case ? stepsOf(run.case, scenario, { explorer, rpcUrl, board, finished: run.state === 'done' }) : [];
  return (
    <div className="space-y-3" data-run={scenario} data-complete={!!over}>
      <p className="text-muted">Live run. The payment is SIMULATED; the HSK Chain transactions are being made now.{scenario === 'T2' && ' This one waits for the real deadline, about two minutes.'}</p>
      {!run?.case && run?.state !== 'failed' && (
        <div className="space-y-3" role="status"><p className="font-semibold">Asking the seller for terms…</p>{Array.from({ length: { T1: 6, T2: 5, T5: 8 }[scenario] }, (_x, i) => <div key={i} aria-hidden className="card skeleton" />)}</div>
      )}
      <Steps steps={steps} shown={steps.length} active={over ? -1 : steps.findIndex((s) => s.tone === 'wait')} />
      {run?.state === 'failed' && <p className="card p-5" role="alert">This run stopped before it finished. Whatever is on chain above is real. Try the replay.</p>}
      {lost && <p className="card p-5" role="alert">The lab is not reachable just now. This page keeps trying.</p>}
    </div>
  );
}

function ExplainCard() {
  const items = [
    ['Commit', 'Before payment, the seller puts the hash of its exact answer on HSK Chain. The buyer does not pay without it.'],
    ['Post', 'After payment, the seller posts the answer on HSK Chain, encrypted to the buyer. Everyone sees whether and when; only the buyer can read it.'],
    ['Prove', 'If it is not the committed answer, the buyer proves what the post decrypts to. Its private key stays private and the seller is not needed.'],
    ['Check', 'Anyone decrypts with the proof, hashes the result and compares it with the commitment.'],
  ];
  return (
    <div className="space-y-3">
      <ol className="grid gap-3 sm:grid-cols-2">{items.map(([t, d], i) => <li key={t} className="card p-5"><h3 className="font-bold">{i + 1}. {t}</h3><p className="mt-1">{d}</p></li>)}</ol>
      <p>Not shown by this: whether the data is good, whether the buyer used it, or whether something was sent off-chain. The proof code has not been audited externally.</p>
    </div>
  );
}

interface Item { n: number; text: string; node: ReactNode }

export function LabClient({ replays, live, liveBoard, freeText, realPayments, rpcUrl, explorer }: {
  replays: Record<string, { replay: Replay; case: PublicCase } | null>; live: boolean; liveBoard: string | null; freeText: boolean; realPayments: boolean; rpcUrl: string; explorer: string;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [mode, setMode] = useState<'replay' | 'live'>('replay');
  const [text, setText] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pressed, setPressed] = useState<string | null>(null);
  const n = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  const add = (t: string, node: ReactNode) => {
    setItems((x) => [...x.slice(-5), { n: ++n.current, text: t, node }]);
    setTimeout(() => end.current?.previousElementSibling?.scrollIntoView({ behavior: smooth(), block: 'start' }), 50);
  };
  const post = async (body: object) => {
    const res = await fetch('/api/lab/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json = (await res.json()) as { id?: string; parsed?: string | null; error?: string };
    if (!res.ok) throw new Error(json.error ?? 'The lab refused the request.');
    return json;
  };
  async function go(t: string, run?: Scenario, kind?: string) {
    setNote(null);
    setPressed(t);
    setBusy(true);
    try {
      await run2(t, run, kind);
    } finally {
      setPressed(null);
      setBusy(false);
    }
  }
  async function run2(t: string, run?: Scenario, kind?: string) {
    // Long enough to see that the press was taken; fixed, so that recordings repeat.
    if (mode !== 'live' || !run) await new Promise((done) => setTimeout(done, 300));
    if (kind === 'explain') return add(t, <ExplainCard />);
    if (kind === 'proof') return add(t, <p className="card p-5">Contracts, commitments, posts, proofs and anchors, read from the chain: <Link className="link font-semibold" href="/proof">open the proof page</Link>.</p>);
    if (!run) return;
    if (mode === 'live') {
      try {
        const { id } = await post({ scenario: run });
        add(t, <LiveRun scenario={run} id={id!} explorer={explorer} rpcUrl={rpcUrl} board={liveBoard!} />);
      } catch (e) {
        setNote(e instanceof Error ? e.message : 'The live run could not start.');
      }
      return;
    }
    const r = replays[run];
    add(t, r ? <ReplayRun scenario={run} replay={r} explorer={explorer} rpcUrl={rpcUrl} /> : <p className="card p-5">No recorded run for this yet.</p>);
  }
  async function ask() {
    const t = text.trim();
    if (!t) return;
    const exact = PROMPTS.find((p) => p.text.toLowerCase() === t.toLowerCase());
    setText('');
    if (exact) return go(exact.text, exact.run, exact.kind);
    if (!freeText) return setNote('Free-text parsing is off in this demo. Pick one of the prompts.');
    setBusy(true);
    setPressed('ask');
    try {
      const { parsed } = await post({ text: t });
      if (parsed === 'explain' || parsed === 'proof') return go(t, undefined, parsed);
      if (parsed === 'T1' || parsed === 'T2' || parsed === 'T5') return go(t, parsed);
      setNote('That is not something this lab can run. Pick one of the prompts.');
    } catch (e) {
      setNote(e instanceof Error ? e.message : 'Free-text parsing is unavailable.');
    }
    setBusy(false);
    setPressed(null);
  }
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <StatusBanner real={realPayments} />
      <header className={`hero space-y-3 ${items.length ? '' : 'pt-2 sm:pt-6'}`}>
        <h1 className="text-3xl font-bold tracking-tight text-balance sm:text-5xl">What did your agent actually get?</h1>
        <p className="max-w-xl text-lg">An agent pays another agent for data. See what the seller committed to, what it posted, and check it yourself.</p>
      </header>
      {items.map((i) => (
        <section key={i.n} className="scroll-mt-4 space-y-4">
          <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-accent px-4 py-2.5 font-semibold text-page">{i.text}</p>
          {i.node}
        </section>
      ))}
      <div ref={end} className="space-y-4">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <input className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-4 py-3 placeholder:text-muted" placeholder="Ask DeliveryLedger…" aria-label="Ask DeliveryLedger" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
          <button className="btn btn-strong" disabled={busy} aria-busy={pressed === 'ask'}>Ask</button>
        </form>
        {note && <p className="font-semibold" role="status">{note}</p>}
        <div className="flex flex-col items-start gap-2">
          {PROMPTS.map((p) => (
            <button key={p.text} className={`btn text-left ${p.featured ? 'btn-strong' : ''}`} disabled={busy} aria-busy={pressed === p.text} onClick={() => void go(p.text, p.run, p.kind)}>{p.text}</button>
          ))}
        </div>
        <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <legend className="sr-only">Run mode</legend>
          <label className="flex items-center gap-2"><input type="radio" name="mode" checked={mode === 'replay'} onChange={() => setMode('replay')} /> Replay a recorded run</label>
          <label className={`flex items-center gap-2 ${live ? '' : 'text-muted'}`}><input type="radio" name="mode" disabled={!live} checked={mode === 'live'} onChange={() => setMode('live')} /> {live ? 'Live on HSK testnet, simulated payment' : 'Live runs are off'}</label>
        </fieldset>
        {!freeText && <p>Free-text parsing is off in this demo. The prompts above work.</p>}
      </div>
      {items.length === 0 && (
        <section aria-label="How it works" className="space-y-6">
          <BigPicture />
          <p className="flex flex-wrap gap-x-6 gap-y-2 text-lg"><Link className="link font-semibold" href="/compare">See two orders side by side →</Link><Link className="link font-semibold" href="/">How it works →</Link></p>
        </section>
      )}
    </div>
  );
}
