import Link from 'next/link';
import { SimulatedTag, Tag } from '@/components/ui';
import data from '@/lib/measured.json';

type Median = { count: number; commit: number | null; settle: number | null; post: number | null; decrypt: number | null; hsp?: number | null };
/** Written by pnpm measure. */
const measured = data as { generatedAt: string; run: string | null; orders: { name: string; simulated: boolean; txs: string[]; gas: string; feeHsk: string }[]; median: { simulated: Median | null; real: Median | null } };

const SCENARIO: Record<string, string> = { T1: 'Normal', T2: 'Never posts', T3: 'No receipt from the buyer', T4: 'False complaint, seller reveals', T5: 'Wrong data, buyer proves' };
const TX: Record<string, string> = { commit: 'commit', deliver: 'post', 'decryption proof': 'decryption proof', 'key reveal': 'key reveal', anchor: 'anchor' };
const s = (x: number | null | undefined) => (x == null ? 'not measured yet' : `${x.toFixed(1)} s`);
const Next = () => <span className="mr-2"><Tag>Next</Tag></span>;

export function AfterVerdict() {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="card space-y-3 p-5">
        <h3 className="text-lg font-bold">Who it is for</h3>
        <ul className="list-disc space-y-1.5 pl-6">
          <li><b>HSP merchants</b> that sell data or API calls to AI agents.</li>
          <li><b>Marketplace operators</b> who list paid data and APIs for agents, and handle &quot;I paid and got nothing&quot; tickets.</li>
          <li><b>Builders of buying agents</b>: the agent pays only when a commitment is on chain, and checks what it gets.</li>
        </ul>
      </div>
      <div className="card space-y-3 p-5">
        <h3 className="text-lg font-bold">What you can do with a verdict today</h3>
        <ul className="list-disc space-y-1.5 pl-6">
          <li>Answer a ticket with evidence instead of two logs: the order page shows each step with its HSK Chain transaction.</li>
          <li>Attach the case&apos;s evidence bundle to a dispute. It is public JSON that never changes once the case is closed, so anyone can recompute its hash.</li>
          <li>See sellers with repeated problems on <Link className="link" href="/sellers">Sellers</Link>. They are referred to review, never labelled.</li>
          <li><b>Not posted by the deadline: claim the seller&apos;s bond.</b> The SellerBond contract pays the buyer from its own read of the DeliveryBoard, with no one deciding by hand. The operator only attests that the payment happened, since it is on another chain. Demo on HSK testnet with a test token (DLBOND), not a refund of the payment; content disputes are not compensated.</li>
        </ul>
        <h3 className="pt-2 text-lg font-bold">Not built yet</h3>
        <ul className="space-y-1.5">
          <li><Next />Bond compensation with a real token, and for content proven wrong.</li>
          <li><Next />Verdicts published to an ERC-8004 validation registry, so other agents can use them.</li>
        </ul>
      </div>
    </div>
  );
}

const CALLS: [string, string, string][] = [
  ['get_chain_config', 'ledger, once', 'Which network and token payments use.'],
  ['create_order', 'seller', 'The HSP order for the agreed terms, merchant FinVibe.'],
  ['prepare_payment', 'buyer agent', 'The payment to sign. The agent signs it exactly as returned, only if payee, token, amount and cap match its own terms.'],
  ['finalize_payment', 'buyer agent', 'Turns the signature into a payment mandate.'],
  ['submit_payment', 'buyer agent', 'Sends it. Submitted is not settled.'],
  ['query_payment', 'ledger and seller', 'Every 15 s until settled or failed. The payment state on every page comes only from this.'],
];

export function HspAndNumbers({ real }: { real: boolean }) {
  const sim = measured.median.simulated;
  const live = measured.median.real;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="card space-y-3 p-5">
        <h3 className="text-lg font-bold">How HSP is used</h3>
        <p>Through the HSP MCP server, in this order:</p>
        <ol className="space-y-2">
          {CALLS.map(([tool, who, what], i) => <li key={tool} className="flex gap-3"><span className="w-5 shrink-0 text-right font-bold">{i + 1}</span><div><span className="mono font-semibold">{tool}</span> <span className="text-muted">({who})</span><br />{what}</div></li>)}
        </ol>
        <p>Each response is stored with the order as it came. What HSP signs and hashes is passed on unchanged; we never build those values ourselves.</p>
        {real
          ? <p className="font-semibold">T1 and T5 were paid for real on HSP QA, in Sepolia USDC, merchant FinVibe: HSP reported payment-safe with attribution verified, and each transfer is confirmed on Sepolia. The T2 to T4 replays and every live run on Lab use <SimulatedTag on /> payments: an offline stand-in with the same calls, no token moves.</p>
          : <p className="font-semibold"><SimulatedTag on /> Payments here are SIMULATED: an offline stand-in with the same calls. No token moves. The HSK Chain transactions are real.</p>}
      </div>
      <div className="card space-y-3 p-5">
        <h3 className="text-lg font-bold">What it costs, how long it takes</h3>
        <p>Fees on HSK testnet, from the transaction receipts of the recorded runs:</p>
        <div className="overflow-x-auto">
          <table className="grid-table fit-table">
            <thead><tr><th>Order</th><th>Transactions</th><th>Fee, HSK</th></tr></thead>
            <tbody>{measured.orders.map((o) => <tr key={o.name}><td>{o.name} {SCENARIO[o.name.split(' ')[0]!] ?? ''}</td><td>{o.txs.map((t) => TX[t] ?? t).join(', ')}</td><td className="num">{Number(o.feeHsk).toPrecision(3)}</td></tr>)}</tbody>
          </table>
        </div>
        {sim && <ul className="list-disc space-y-1 pl-6">
          <li>Commitment confirmed on chain, before payment: median {s(sim.commit)}</li>
          <li>Post confirmed after the settlement: median {s(sim.post)}</li>
          <li>Buyer able to read the answer: median {s(sim.decrypt)}</li>
          <li>HSP settlement, submit to payment-safe: {live?.hsp != null ? `median ${s(live.hsp)} over ${live.count} real payments` : 'not measured yet'}</li>
        </ul>}
        <p className="text-muted">Generated by <span className="mono">pnpm measure</span> from {measured.orders.length} recorded orders ({sim?.count ?? 0} with SIMULATED payments, {live?.count ?? 0} with real HSP payments). Details in <a className="link" href="https://github.com/SangJun-Pyo/deliveryledger/blob/main/docs/COST_LATENCY.md">COST_LATENCY.md</a>.</p>
      </div>
    </div>
  );
}
