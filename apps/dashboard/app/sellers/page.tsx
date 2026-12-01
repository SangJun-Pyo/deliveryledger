import { Empty, Hash, SimulatedTag } from '@/components/ui';
import { getInfo, ledger, type Row } from '@/lib/api';
import { meta } from '@/lib/meta';

export const metadata = meta("Sellers", "Exceptions per seller and buyer. One exception is not an accusation; a pattern is a reason to look.", "/sellers");
export const dynamic = 'force-dynamic';

export default async function Sellers() {
  const [sellerRows, buyerRows, info] = await Promise.all([ledger<Row[]>('/sellers'), ledger<Row[]>('/buyers'), getInfo()]);
  const sellers = sellerRows ?? [];
  const buyers = info.ruleVersion >= 2 ? buyerRows ?? [] : [];
  const pct = (r: number | null) => (r === null ? 'no decided orders' : `${(r * 100).toFixed(1).replace(/\.0$/, '')}%`);
  return (
    <div className="space-y-5">
      <div className="max-w-3xl">
        <h1 className="text-2xl font-bold tracking-tight">Sellers</h1>
        <p className="text-muted">One exception is not an accusation. A seller is referred to review at 3 or more {info.ruleVersion >= 3 ? 'orders that were not posted by the deadline or do not match the commitment' : info.ruleVersion === 2 ? 'proven or presumed non-deliveries' : 'suspected non-deliveries'} and a rate of 30% or more of decided orders.</p>
      </div>
      {sellers.length === 0 ? <Empty>No sellers are configured.</Empty> : (
        <div className="card overflow-x-auto">
          <table className="grid-table">
            <thead><tr><th>Seller</th><th className="num">Orders</th><th className="num">{info.ruleVersion >= 2 ? 'Posted or completed' : 'Completed'}</th><th className="num">{info.ruleVersion >= 3 ? 'Not posted or mismatch' : 'Non-delivery'}</th><th className="num">Undecided</th><th>Rate</th><th className="num">With rapid outflow</th><th>Status</th></tr></thead>
            <tbody>
              {sellers.map((s) => (
                <tr key={s.sellerId}>
                  <td className="whitespace-nowrap"><div className="font-semibold">{s.sellerId}</div><Hash value={s.address} /></td>
                  <td className="num">{s.orders}{s.open > 0 && <div className="text-sm text-muted">{s.open} open</div>}{s.simulated > 0 && <div className="mt-1 whitespace-nowrap text-xs">{s.simulated} <SimulatedTag on /></div>}</td>
                  <td className="num">{s.completed}</td>
                  <td className="num">{s.nonDelivery}</td>
                  <td className="num">{s.insufficient}</td>
                  <td>
                    <div className="flex items-center gap-3">
                      <span className="w-14 text-right font-semibold tabular-nums">{pct(s.nonDeliveryRate)}</span>
                      {s.nonDeliveryRate !== null && (
                        <span aria-hidden title={`${s.nonDelivery} of ${s.completed + s.nonDelivery + s.insufficient} decided orders`} className="relative h-2 w-16 rounded-r bg-line">
                          <span className="absolute inset-y-0 left-0 rounded-r bg-accent" style={{ width: `${s.nonDeliveryRate * 100}%` }} />
                          <span className="absolute -inset-y-1 w-px bg-ink" style={{ left: '30%' }} />
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="num">{s.nonDeliveryWithOutflow}</td>
                  <td className="min-w-36">
                    {s.escalation ? (
                      <div>
                        <span className="inline-flex items-center gap-2 font-semibold"><span aria-hidden className="inline-flex size-5 items-center justify-center rounded-full bg-warning text-xs font-bold text-black">!</span>Refer to review</span>
                        {s.note && <div className="text-sm text-muted">{s.note}</div>}
                        {s.simulated > 0 && <div className="mt-1 text-sm text-muted">Includes {s.simulated} SIMULATED orders</div>}
                      </div>
                    ) : <span className="text-muted">No flag</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {buyers.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xl font-bold tracking-tight">Buyers</h2>
          <div className="card overflow-x-auto">
            <table className="grid-table">
              <thead><tr><th>Buyer</th><th className="num">Orders</th><th className="num">Claims not supported by the payload</th><th>Status</th></tr></thead>
              <tbody>{buyers.map((b) => <tr key={b.address}><td><Hash value={b.address} /></td><td className="num">{b.orders}</td><td className="num">{b.claimsNotSupported}</td><td>{b.escalation ? 'Refer to review' : <span className="text-muted">No flag</span>}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      )}
      <p className="text-sm text-muted">The marker on each bar is the 30% review threshold.</p>
    </div>
  );
}
