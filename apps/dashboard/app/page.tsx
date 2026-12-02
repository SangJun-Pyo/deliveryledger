import Link from 'next/link';
import { BigPicture } from '@/components/big-picture';
import { DecisionTree } from '@/components/decision';
import { AfterVerdict, HspAndNumbers } from '@/components/explain';
import { KoreanSummary } from '@/components/korean';
import { Flow } from '@/components/flow';
import { StatusBanner } from '@/components/status';
import { Term } from '@/components/term';
import { SimulatedTag, VerdictBadge } from '@/components/ui';
import { getInfo, getOrder, ledger, type Row } from '@/lib/api';
import { facts, pickOrder, sameFlow } from '@/lib/compare';
import { meta } from '@/lib/meta';
import { EXPLORER } from '@/lib/public';
import { realPayments, replayOf } from '@/lib/replays';

export const metadata = meta(null, 'HSP proves the payment. DeliveryLedger shows what was posted on HSK Chain, and lets anyone check it.', '/');
export const dynamic = 'force-dynamic';

/** Null when the ledger is not reachable: this page must work without it. */
async function comparison() {
  try {
    const [orders, info] = await Promise.all([ledger<Row[]>('/orders'), getInfo()]);
    const ids = [pickOrder(orders, 'COMPLETED'), pickOrder(orders, 'NOT_POSTED_BY_DEADLINE')];
    const [a, b] = await Promise.all(ids.map((id) => (id ? getOrder(id) : null)));
    if (!a || !b) return null;
    const f = [facts(a, info), facts(b, info)] as const;
    return { pair: [a, b], f, same: sameFlow(f[0], f[1]) };
  } catch {
    return null;
  }
}

const Card = ({ title, children }: { title: string; children: React.ReactNode }) => <div className="card space-y-1.5 p-5"><h3 className="text-lg font-bold">{title}</h3><p>{children}</p></div>;
const H2 = ({ children }: { children: React.ReactNode }) => <h2 className="text-2xl font-bold tracking-tight text-balance sm:text-3xl">{children}</h2>;

export default async function HowItWorks() {
  const cmp = await comparison();
  const cases = Object.fromEntries((['T1', 'T2', 'T5'] as const).flatMap((s) => { const x = replayOf(s); return x ? [[s, { run: x.replay.run, case: x.case }]] : []; }));
  return (
    <div className="space-y-16">
      <section className="hero space-y-6 pt-2 sm:pt-8">
        <h1 className="max-w-4xl text-4xl font-bold tracking-tight text-balance sm:text-6xl">HSP proves the payment. Nobody proves the delivery.</h1>
        <p className="max-w-2xl text-lg">AI agents pay each other for data. DeliveryLedger makes the seller commit to its answer on HSK Chain before it is paid, and lets anyone check what it posted afterwards.</p>
        <div className="flex flex-wrap gap-3"><Link className="btn btn-strong" href="/lab">Try it in the Lab</Link><a className="btn" href="#flow">See how it works</a></div>
        <div className="grid gap-4 md:grid-cols-3">
          <Card title="Paid is not delivered">HSP tells you that a payment settled. Its merchant docs show payment states, but no refund or dispute API.</Card>
          <Card title="Money looks the same">A reseller who passes on 80% of the money, and a seller who never delivers and passes on 80%, look identical in the money flow.</Card>
          <Card title="Receipts are one side's word">The seller&apos;s log says sent. The buyer&apos;s log says nothing came. Each side can be wrong, or lie.</Card>
        </div>
      </section>

      <section className="space-y-5">
        <H2>The big picture</H2>
        <BigPicture heading="h3" side />
      </section>

      <section id="flow" className="scroll-mt-4 space-y-5">
        <H2>One purchase, step by step</H2>
        <p className="max-w-2xl">Time runs downward. Pick a scenario, then go through the steps. Every example is from a recorded run.</p>
        <Flow cases={cases} explorer={EXPLORER} />
      </section>

      <section className="space-y-5">
        <H2>What is public, what is private</H2>
        <div className="card overflow-x-auto">
          <table className="grid-table stack-table">
            <thead><tr><th>Item</th><th>Who can see it</th><th>Where</th></tr></thead>
            <tbody>
              <tr><td className="font-semibold"><Term name="commitment">Commitment</Term> (<Term name="hash" />)</td><td>🌐 everyone</td><td>HSK Chain</td></tr>
              <tr><td className="font-semibold">Posted answer (<Term name="ciphertext" />)</td><td>🌐 everyone sees that it exists; 🔒 only the buyer can read it</td><td>HSK Chain</td></tr>
              <tr><td className="font-semibold">The answer itself</td><td>🔒 buyer and seller, unless a proof or reveal opens it</td><td>the two agents</td></tr>
              <tr><td className="font-semibold"><Term name="decryption proof">Decryption proof</Term></td><td>🌐 everyone; it opens that one answer</td><td>HSK Chain</td></tr>
              <tr><td className="font-semibold">Payment</td><td>🏦 HSP and the payment chain{realPayments() ? '' : <> (<SimulatedTag on /> so far)</>}</td><td>HSP, testnet</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-5">
        <H2>How a verdict is decided</H2>
        <p className="max-w-2xl">A verdict names the fact that was checked, and nothing more.</p>
        <DecisionTree />
        <p>Decided by fixed rules (<Term name="rule version">rule version 3</Term>), never by AI. Before this tree, the payment must have settled and a matching commitment must have been on chain. A posting that nobody can open counts as a mismatch.</p>
      </section>

      <section className="space-y-5">
        <H2>The money moved the same way. The verdicts differ.</H2>
        {cmp?.same ? (
          <div className="card overflow-x-auto">
            <table className="grid-table fit-table">
              <thead><tr><th>{cmp.pair.some((d) => d.order.simulated) ? <SimulatedTag on /> : ''}</th>{cmp.pair.map((d) => <th key={d.order.id}>{d.order.seller_id}</th>)}</tr></thead>
              <tbody>
                <tr><th scope="row">Received</th>{cmp.f.map((x, i) => <td key={i}>{x.received}</td>)}</tr>
                <tr><th scope="row">Passed on</th>{cmp.f.map((x, i) => <td key={i}>{x.forwarded} ({x.share}%)</td>)}</tr>
                <tr><th scope="row">On the board</th>{cmp.pair.map((d) => <td key={d.order.id}>{d.board.delivery ? 'posted' : 'nothing by the deadline'}</td>)}</tr>
                <tr><th scope="row">Verdict</th>{cmp.pair.map((d) => <td key={d.order.id}><VerdictBadge verdict={d.verdict?.verdict} /></td>)}</tr>
              </tbody>
            </table>
          </div>
        ) : <p>Two orders with the same money flow end differently, because of what is on the board.</p>}
        <p><Link className="link text-lg font-semibold" href="/compare">Open the full comparison →</Link></p>
      </section>

      <section className="space-y-5">
        <H2>Who it is for, and what a verdict is for</H2>
        <AfterVerdict />
      </section>

      <section className="space-y-5">
        <H2>How HSP is used, and what it costs</H2>
        <HspAndNumbers real={realPayments()} />
      </section>

      <section className="space-y-5">
        <H2>Honest limits</H2>
        <ul className="list-disc space-y-1.5 pl-6">
          <li>Data quality is not verified. A committed but bad answer stays undecidable.</li>
          <li>Posting is not reading, and something could have been sent off-chain.</li>
          <li>Opening an order makes its data public: once the buyer publishes a decryption proof or the seller reveals the key, anyone can read that order&apos;s answer, forever.</li>
          <li>The contract records proofs and checks only who signed them. Whether a proof holds is checked off-chain, by anyone, for example in your browser.</li>
          <li>The proof code was written by us and has not been audited externally.</li>
        </ul>
        <StatusBanner real={realPayments()} />
      </section>

      <KoreanSummary real={realPayments()} />
    </div>
  );
}
