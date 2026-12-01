import Link from 'next/link';
import { Empty, OrderTags, SimulatedTag, VerdictBadge, flagsOf } from '@/components/ui';
import { ledger, type Row } from '@/lib/api';
import { NA, OUTCOMES, STATUSES, short, time } from '@/lib/format';
import { meta } from '@/lib/meta';

export const metadata = meta("Orders", "Agent orders with their verdicts. Each verdict names the fact that was verified, and what was not.", "/orders");
export const dynamic = 'force-dynamic';

export default async function Orders() {
  const orders = (await ledger<Row[]>('/orders')) ?? [];
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Orders</h1>
        <p className="text-muted">HSP says whether it was paid. The DeliveryBoard on HSK Chain says whether something was posted in time, and lets anyone check it against the commitment.</p>
      </div>
      {orders.length === 0 ? <Empty>No orders yet. Run <span className="mono">pnpm demo:hero</span> to record some.</Empty> : (
        <div className="card overflow-x-auto">
          <table className="grid-table">
            <thead><tr><th>Order</th><th>Verdict</th><th>Seller</th><th className="num">USD</th><th>Payment</th><th>Buyer receipt</th><th>Context</th></tr></thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="whitespace-nowrap"><Link className="link mono" href={`/orders/${encodeURIComponent(o.id)}`}>{short(o.id, 10, 4)}</Link><div className="text-sm text-muted">{time(o.created_at)}</div><SimulatedTag on={o.simulated} /></td>
                  <td><VerdictBadge verdict={o.verdict} /></td>
                  <td className="whitespace-nowrap">{o.seller_id}</td>
                  <td className="num">{Number(o.price_usd).toFixed(2)}</td>
                  <td title={o.status ?? undefined}>{o.status ? STATUSES[o.status] ?? o.status : NA}</td>
                  <td title={o.outcome ?? undefined}>{o.outcome ? <>{OUTCOMES[o.outcome] ?? o.outcome}{o.sig_valid ? '' : ' (signature invalid)'}</> : <span className="text-muted">Buyer said nothing</span>}</td>
                  <td><OrderTags order={{ ...o, simulated: 0 }} flags={flagsOf(o.flags_json)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
