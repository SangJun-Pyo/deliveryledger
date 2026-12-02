import { Empty, SimulatedTag } from '@/components/ui';
import { short } from '@/lib/format';
import { EXPLORER } from '@/lib/public';
import { getProof, type Proof, type ProofContract, type ProofTx } from '@/lib/proof';
import { meta } from '@/lib/meta';

export const metadata = meta("Proof", "Every line is read from HSK Chain: contracts, commitments, encrypted deliveries and decryption proofs.", "/proof");
export const dynamic = 'force-dynamic';

const utc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
const Chip = ({ ok, text }: { ok: boolean; text?: string }) => (
  <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold"><span aria-hidden className={`inline-flex size-5 items-center justify-center rounded-full text-xs font-bold text-white ${ok ? 'bg-good' : 'bg-critical'}`}>{ok ? '✓' : '✕'}</span>{text ?? (ok ? 'success' : 'reverted')}</span>
);
function Line({ t }: { t: ProofTx }) {
  return (
    <li className="grid gap-x-5 gap-y-1 px-5 py-3 lg:grid-cols-[1fr_11rem_auto] lg:items-center">
      <div className="min-w-0"><div className="font-semibold">{t.title}</div><div className="text-sm text-muted">{t.label}, from <span className="mono">{short(t.from, 8, 4)}</span></div></div>
      <a className="link mono" href={`${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer">{short(t.hash, 8, 6)}</a>
      <div className="lg:text-right"><Chip ok={t.ok} /><div className="text-sm text-muted tabular-nums">block {t.block}, {utc(t.time)}</div></div>
    </li>
  );
}
function Section({ title, lines, none }: { title: string; lines: ProofTx[]; none: string }) {
  return (
    <section className="space-y-2">
      <h3 className="font-bold">{title} <span className="font-normal text-muted">({lines.length})</span></h3>
      {lines.length ? <ol className="card divide-y divide-line">{lines.map((t) => <Line key={t.hash} t={t} />)}</ol> : <p className="card px-5 py-3 text-muted">None yet. {none}</p>}
    </section>
  );
}
const Contract = ({ c }: { c: ProofContract }) => (
  <div className="card space-y-1 p-5">
    <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-bold">{c.name}</span><Chip ok={c.code} text={c.code ? 'code on chain' : 'no code on chain'} /></div>
    <a className="link mono" href={`${EXPLORER}/address/${c.address}`} target="_blank" rel="noreferrer">{c.address}</a>
    {c.note && <p className="text-sm">{c.note} <span className="text-muted">{c.events} events.</span></p>}
  </div>
);

export default async function ProofPage() {
  let p: Proof;
  try {
    p = await getProof();
  } catch {
    return <Empty>HSK Chain testnet could not be read just now, so nothing is shown. Reload to try again.</Empty>;
  }
  return (
    <div className="space-y-10">
      <header className="space-y-4">
        <h1 className="text-3xl font-bold tracking-tight">Every line here is read from the chain.</h1>
        <p className="text-muted">Read at <span className="tabular-nums">{utc(p.readAt)}</span>, HSK Chain testnet block {p.head}. At most 60 seconds old.</p>
        <div className="grid gap-4 md:grid-cols-2">{p.current.map((c) => <Contract key={c.address} c={c} />)}</div>
      </header>
      <div className="space-y-6">
        <h2 className="text-xl font-bold tracking-tight">HSK Chain (133)</h2>
        <Section title="Buyer decryption proofs and key reveals" lines={p.openings} none="A delivery is opened only when its content is disputed." />
        <Section title="Encrypted deliveries" lines={p.posts} none="No seller has posted yet." />
        <Section title="Commitments, before payment" lines={p.commits} none="No seller has committed yet." />
        <Section title="Evidence anchors" lines={p.anchors} none="No evidence anchored yet." />
        <Section title="Seller bond compensation" lines={p.claims} none="Paid only when nothing was posted by the deadline on an order covered by a bond." />
        <Section title="Contract deployments" lines={[...p.current, ...p.superseded].flatMap((c) => (c.deploy ? [c.deploy] : []))} none="No deployment receipt found." />
      </div>
      <div className="space-y-3">
        <h2 className="text-xl font-bold tracking-tight">HSP payments</h2>
        {p.payments.length > 0 && <p className="text-sm text-muted">Flow ID and status as HSP reported them to the ledger. The transaction status is read from the payment chain.</p>}
        {p.payments.length ? (
          <ol className="card divide-y divide-line">{p.payments.map((x) => (
            <li key={x.flowId} className="grid gap-1 px-5 py-3 sm:grid-cols-[1fr_auto]">
              <div className="min-w-0"><div className="font-semibold">{x.status}</div><div className="mono">{x.flowId}</div><div className="text-sm text-muted">{x.label}</div></div>
              <div className="sm:text-right"><span className="mono">{short(x.hash, 10, 6)}</span><div>{x.ok === null ? <span className="text-sm text-muted">receipt unavailable</span> : <Chip ok={x.ok} />}</div></div>
            </li>
          ))}</ol>
        ) : p.paymentsError ? <p className="card px-5 py-3 text-muted">The payment records could not be read just now.</p>
          : <p className="card px-5 py-3 text-muted">No real HSP payment recorded. Payments marked <SimulatedTag on /> are not listed here.</p>}
      </div>
      <div className="space-y-3">
        <h2 className="text-xl font-bold tracking-tight">Superseded contracts</h2>
        <div className="grid gap-4 md:grid-cols-2">{p.superseded.map((c) => <Contract key={c.address} c={c} />)}</div>
      </div>
    </div>
  );
}
