import Link from 'next/link';
import type { ReactNode } from 'react';
import { Empty, Hash, OrderTags, SimulatedTag, VerdictBadge, flagsOf } from '@/components/ui';
import { getInfo, getOrder, ledger, type Info, type OrderDetail, type Row } from '@/lib/api';
import { NA, amount, sharePct, time, txUrl } from '@/lib/format';
import { meta } from '@/lib/meta';

export const metadata = meta("Compare", "The money moved the same way. What was posted on HSK Chain tells the orders apart.", "/compare");
export const dynamic = 'force-dynamic';

function facts(d: OrderDetail, info: Info) {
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

export default async function Compare({ searchParams }: { searchParams: Promise<{ a?: string; b?: string }> }) {
  const q = await searchParams;
  const [orders, info] = await Promise.all([ledger<Row[]>('/orders'), getInfo()]);
  // Defaults: the newest delivered and the newest undelivered order, real ones first.
  const pick = (...verdicts: string[]) => {
    const of = (orders ?? []).filter((o) => verdicts.includes(o.verdict));
    return (of.find((o) => !o.simulated) ?? of[0])?.id as string | undefined;
  };
  const ids = [q.a ?? pick('COMPLETED'), q.b ?? pick('NOT_POSTED_BY_DEADLINE', 'NON_DELIVERY_PROVEN', 'NON_DELIVERY_SUSPECTED')];
  const [a, b] = await Promise.all(ids.map((id) => (id ? getOrder(id) : null)));
  if (!a || !b) return <Empty>The comparison needs one completed and one non-delivery order.</Empty>;
  const pair = [a, b];
  const v2 = info.ruleVersion >= 2;
  const story: Record<string, string> = {
    POSTED_ONCHAIN: 'Posted, but the buyer reported nothing',
    COMMITTED_PAYLOAD_VERIFIED: 'The buyer signed NOT_DELIVERED; the seller revealed the key',
    COMMITTED_PAYLOAD_MISMATCH: 'The seller posted something else than it committed to',
    POSTED_ONCHAIN_DISPUTED: 'Posted, and the buyer disputes it',
    DELIVERED_ONCHAIN: 'Posted, but the buyer reported nothing',
    BUYER_CLAIM_CONTRADICTED: 'Posted, but the buyer signed NOT_DELIVERED',
  };
  // The newest order of each kind where the chain witness changes the outcome.
  const changed = v2 ? (await Promise.all(Object.keys(story).map((x) => pick(x)).map((id) => (id ? getOrder(id) : null)))).filter((d) => d !== null) : [];
  const f = pair.map((d) => facts(d, info));
  const sameFlow = f[0]!.rapid && f[1]!.rapid && f[0]!.share !== null && f[0]!.share === f[1]!.share && f[0]!.received === f[1]!.received;
  const differ = a.verdict?.verdict !== b.verdict?.verdict;

  const Line = ({ label, cells }: { label: string; cells: ReactNode[] }) => (
    <tr><th scope="row" className="!border-b !border-line align-top">{label}</th>{cells.map((c, i) => <td key={i} className="!align-top">{c}</td>)}</tr>
  );
  const Group = ({ children }: { children: ReactNode }) => <tr className="hover:!bg-transparent"><td colSpan={3} className="!bg-page !py-2 font-bold">{children}</td></tr>;

  return (
    <div className="space-y-5">
      <h1 className="max-w-3xl text-2xl font-bold tracking-tight text-balance">
        {sameFlow && differ ? 'The money moved the same way. The verdicts differ, and ' + (v2 ? 'the delivery record is why.' : 'the receipt is why.') : 'Two orders side by side'}
      </h1>
      <div className="card overflow-x-auto">
        <table className="grid-table min-w-[44rem] table-fixed">
          <colgroup><col className="w-44" /><col /><col /></colgroup>
          <tbody>
            <Line label="Order" cells={pair.map((d) => <div key={d.order.id} className="space-y-1.5"><Link className="link font-semibold" href={`/orders/${encodeURIComponent(d.order.id)}`}>{d.order.seller_id}</Link><div><OrderTags order={d.order} flags={[]} /></div></div>)} />
            <Group>{pair.some((d) => d.order.simulated) ? 'Money movement (SIMULATED)' : 'What the chain shows'}{sameFlow ? ': the same' : ''}</Group>
            <Line label="HSP settlement" cells={pair.map((d) => <>{d.payment.status ?? NA}, tx <Hash value={d.payment.tx_hash} href={txUrl(info.explorers, info.paymentChainId, d.payment.tx_hash)} /></>)} />
            <Line label="Seller received" cells={f.map((x) => <span key={0} className="tabular-nums">{x.received}</span>)} />
            <Line label="Forwarded on" cells={f.map((x) => <span key={0} className="tabular-nums">{x.forwarded}{x.share === null ? '' : ` (${x.share}%)`}{x.delay === null ? '' : `, ${x.delay} s after settlement was seen`}</span>)} />
            <Line label="Rapid outflow" cells={f.map((x) => (x.rapid ? 'yes, context only' : 'no'))} />
            {v2 && <>
              <Group>What the DeliveryBoard shows{differ ? ': different' : ''}</Group>
              <Line label="Committed before payment" cells={pair.map((d) => (d.board.commitment ? (d.board.commitment.simulated ? <SimulatedTag key={0} on /> : <Hash key={0} value={d.board.commitment.commit_tx} href={txUrl(info.explorers, info.board?.chainId ?? null, d.board.commitment.commit_tx)} />) : 'none'))} />
              <Line label="Delivery on chain" cells={pair.map((d) => (d.board.delivery ? (d.board.delivery.simulated ? <SimulatedTag key={0} on /> : <Hash key={0} value={d.board.delivery.deliver_tx} href={txUrl(info.explorers, info.board?.chainId ?? null, d.board.delivery.deliver_tx)} />) : 'none by the deadline'))} />
            </>}
            <Group>What the buyer recorded{differ ? ': different' : ''}</Group>
            {!v2 && <Line label="Delivery attempts" cells={pair.map((d) => d.attempts.length ? <ul key={0}>{d.attempts.map((x) => <li key={x.n}>{x.n}. {x.http_status === 200 && !x.error ? 'valid quote received' : x.error ?? `HTTP ${x.http_status}`}</li>)}</ul> : 'none reported')} />}
            <Line label="Signed receipt" cells={pair.map((d) => d.receipt ? <div key={0}><strong>{d.receipt.outcome}</strong><div>{d.receipt.sig_valid ? '✓ buyer signature verified' : '✕ signature invalid'}</div><div className="text-sm text-muted">signed {time(d.receipt.signed_at)}</div></div> : 'none')} />
            <Group>Verdict</Group>
            <Line label="Decided by rules" cells={pair.map((d) => <div key={0} className="space-y-1 py-1"><VerdictBadge verdict={d.verdict?.verdict} large /><div className="text-sm text-muted">Rule {d.verdict?.rule_fired}</div></div>)} />
          </tbody>
        </table>
      </div>
      {changed.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xl font-bold tracking-tight">What the chain witness changes</h2>
          <div className="card overflow-x-auto">
            <table className="grid-table min-w-[44rem]">
              <thead><tr><th>Order</th><th>What happened</th><th>Rule version 1: receipts only</th><th>Rule version {info.ruleVersion}: chain witness</th></tr></thead>
              <tbody>
                {changed.map((d) => (
                  <tr key={d.order.id}>
                    <td><Link className="link font-semibold" href={`/orders/${encodeURIComponent(d.order.id)}`}>{d.order.seller_id}</Link><div><OrderTags order={d.order} flags={flagsOf(d.verdict?.flags_json).filter((x) => x !== 'RAPID_OUTFLOW')} /></div></td>
                    <td>{story[d.verdict?.verdict]}</td>
                    <td><VerdictBadge verdict={d.v1?.verdict} /></td>
                    <td><VerdictBadge verdict={d.verdict?.verdict} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
