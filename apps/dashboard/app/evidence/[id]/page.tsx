import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Recompute } from '@/components/client';
import { Hash, SimulatedTag, VerdictBadge } from '@/components/ui';
import { getInfo, ledger, type Row } from '@/lib/api';
import { txUrl } from '@/lib/format';
import { meta } from '@/lib/meta';

export const metadata = meta("Evidence", "The frozen evidence bundle of one order. Recompute its hash in your browser.");
export const dynamic = 'force-dynamic';

export default async function EvidencePage({ params }: { params: Promise<{ id: string }> }) {
  const id = decodeURIComponent((await params).id);
  const path = `/cases/${encodeURIComponent(id)}`;
  const [e, onchain, info] = await Promise.all([
    ledger<Row>(`${path}/evidence`),
    ledger<Row>(`${path}/onchain`).catch(() => ({ configured: true, unreachable: true, evidenceHash: null }) as Row),
    getInfo(),
  ]);
  if (!e) notFound();
  const anchor = (e.anchors as Row[])[0];
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-muted"><Link className="link" href={`/orders/${encodeURIComponent(e.flowId)}`}>Order</Link> / evidence</p>
        <h1 className="text-2xl font-bold tracking-tight">Evidence bundle</h1>
        <p className="flex flex-wrap items-center gap-3"><VerdictBadge verdict={e.bundle.verdict} /><SimulatedTag on={e.bundle.simulated} />{!e.frozen && <span className="text-muted">Preview. It is frozen after the deadline, once the money flow has been observed.</span>}</p>
      </div>
      <div className="card p-5">
        <dl className="facts">
          <dt>Case id</dt><dd><Hash value={e.caseId} full /></dd>
          <dt>Evidence hash</dt><dd><Hash value={e.evidenceHash} full /></dd>
          <dt>On-chain hash</dt><dd>{onchain?.evidenceHash ? <Hash value={onchain.evidenceHash} full /> : <span className="text-muted">{onchain?.unreachable ? 'anchor chain unreachable' : onchain?.configured ? 'not anchored' : e.bundle.simulated ? 'simulated cases are not anchored' : 'anchoring is not configured'}</span>}</dd>
          <dt>Anchor transaction</dt><dd><Hash value={anchor?.tx_hash} href={anchor ? txUrl(info.explorers, anchor.chain_id, anchor.tx_hash) : null} full /></dd>
          <dt>Registry</dt><dd><Hash value={info.registry} full /></dd>
        </dl>
        <div className="mt-5"><Recompute bundle={e.bundle} ledgerHash={e.evidenceHash} anchoredHash={onchain?.evidenceHash ?? null} frozen={e.frozen} /></div>
      </div>
      <pre className="card mono overflow-x-auto p-5 leading-relaxed">{JSON.stringify(e.bundle, null, 2)}</pre>
    </div>
  );
}
