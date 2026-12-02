import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Explain, VerifyPublicly } from '@/components/client';
import { VerifyOnchain } from '@/components/verify-onchain';
import { HSK_RPC, PUBLIC_MODE } from '@/lib/public';
import { meta } from '@/lib/meta';
import { AiSummary } from '@/components/ai-summary';
import { BOND_NOTE, bondClaimOf } from '@/lib/bond';
import { Hash, OrderTags, SimulatedTag, VerdictBadge, flagsOf } from '@/components/ui';
import { getInfo, getOrder, type Row } from '@/lib/api';
import { GLOSSARY, NA, OUTCOMES, STATUSES, VERDICTS, amount, sharePct, time, txUrl } from '@/lib/format';

export const metadata = meta('Order', 'One order: commitment before payment, settlement, encrypted delivery, and a verdict that names the fact that was verified.');
export const dynamic = 'force-dynamic';

interface Step { at: string | null; who: string; title: string; body?: ReactNode }

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const id = decodeURIComponent((await params).id);
  const [d, info] = await Promise.all([getOrder(id), getInfo()]);
  if (!d) notFound();
  const { order: o, payment: p, receipt: r, verdict: v } = d;
  const terms = JSON.parse(o.terms_json);
  const events = d.events.map((e): Row => ({ ...e, payload: JSON.parse(e.payload_json) as Row }));
  const of = (source: string, type: string) => events.filter((e) => e.source === source && e.type === type);
  const payTx = txUrl(info.explorers, info.paymentChainId, p.tx_hash);
  const steps: Step[] = [];
  const board = d.board;
  const boardTx = (tx: string | null, simulated: unknown) => (simulated ? <span className="flex items-center gap-2"><SimulatedTag on /> no transaction</span> : <Hash value={tx} href={txUrl(info.explorers, info.board?.chainId ?? null, tx)} />);
  if (board.commitment) steps.push({ at: board.commitment.committed_at, who: 'HSK Chain', title: 'Seller committed to the payload', body: boardTx(board.commitment.commit_tx, board.commitment.simulated) });
  if (board.delivery) steps.push({ at: board.delivery.delivered_at, who: 'HSK Chain', title: `Encrypted delivery posted${board.delivery.late ? ' (after deliverBy)' : ''}`, body: boardTx(board.delivery.deliver_tx, board.delivery.simulated) });
  if (board.reveal) steps.push({ at: board.reveal.revealed_at, who: 'HSK Chain', title: 'Seller revealed the delivery key', body: boardTx(board.reveal.reveal_tx, board.reveal.simulated) });
  if (board.proof) steps.push({ at: board.proof.proved_at, who: 'HSK Chain', title: 'Buyer proved what the ciphertext decrypts to', body: boardTx(board.proof.proof_tx, board.proof.simulated) });
  const before = board.commitment && p.settled_at ? Math.round((Date.parse(p.settled_at) - Date.parse(board.commitment.committed_at)) / 1000) : null;

  steps.push({
    at: o.created_at, who: 'Seller', title: 'Terms published and HSP order created',
    body: <dl className="facts">
      <dt>Service</dt><dd>{terms.sku}, {terms.priceUsd.toFixed(2)} USD, delivery within {terms.slaSeconds} s</dd>
      <dt>Terms hash</dt><dd><Hash value={o.terms_hash} /></dd>
      <dt>flow_id</dt><dd><Hash value={o.flow_id} full /></dd>
      <dt>payment_request_id</dt><dd><Hash value={o.payment_request_id} full /></dd>
    </dl>,
  });
  for (const e of of('buyer', 'POLICY_DECISION')) steps.push({ at: e.at, who: 'Buyer', title: e.payload.data.approved ? 'Budget policy passed' : `Budget policy refused: ${e.payload.data.violations.join('; ')}` });
  for (const e of of('buyer', 'APPROVAL')) steps.push({ at: e.at, who: 'Buyer', title: `${e.payload.data.approved ? 'Approved' : 'Declined'} before ${e.payload.data.stage} (${e.payload.data.mode})` });
  for (const e of of('buyer', 'SIGNED')) steps.push({ at: e.at, who: 'Buyer', title: 'Payment authorization signed', body: <Hash value={e.payload.data.signature} /> });
  for (const e of of('buyer', 'PAYMENT_SUBMITTED')) steps.push({ at: e.at, who: 'Buyer', title: 'Submitted to HSP' });
  for (const e of of('buyer', 'DEMO_FALSE_CLAIM')) steps.push({ at: e.at, who: 'Buyer', title: 'Buyer told to deny the delivery (demo-induced)' });
  for (const e of of('buyer', 'BOARD_DELIVERY_READ')) steps.push({ at: e.at, who: 'Buyer', title: e.payload.data.commitmentMatched && !e.payload.data.reasons.length ? 'Buyer decrypted the delivery: matches the commitment' : `Buyer decrypted the delivery: ${e.payload.data.reasons.join('; ')}` });
  for (const e of of('buyer', 'REPORTING_OFF')) steps.push({ at: e.at, who: 'Buyer', title: 'Buyer reporting switched off (demo-induced)', body: <span className="text-muted">No heartbeats, attempts or receipt reach the ledger for this order.</span> });
  for (const e of of('ledger', 'PAYMENT_STATUS')) {
    const settled = e.payload.to === 'payment-safe' || e.payload.to === 'payment-finalized';
    steps.push({
      at: e.at, who: 'HSP', title: `${STATUSES[e.payload.to] ?? e.payload.to} (${e.payload.to})`,
      body: settled || e.payload.reason ? <dl className="facts">
        {settled && <><dt>Transaction</dt><dd><Hash value={e.payload.txHash} href={txUrl(info.explorers, info.paymentChainId, e.payload.txHash)} /></dd>
          <dt>Attribution verified</dt><dd>{e.payload.attributionVerified === null ? NA : e.payload.attributionVerified ? 'yes' : 'no'}</dd></>}
        {e.payload.reason && <><dt>Reason</dt><dd>{e.payload.reason}</dd></>}
      </dl> : undefined,
    });
  }
  for (const t of d.transfers) {
    const pct = sharePct([t.amount_raw], p.received_raw);
    steps.push({
      at: t.block_time, who: t.simulated ? 'Seller' : 'On-chain', title: `Upstream transfer of ${amount(t.amount_raw, info.decimals)}${pct === null ? '' : ` (${pct}% of what was received)`}`,
      body: t.simulated ? <span className="flex items-center gap-2"><SimulatedTag on /> no transaction</span> : <Hash value={t.tx_hash} href={txUrl(info.explorers, info.paymentChainId, t.tx_hash)} />,
    });
  }
  for (const a of d.attempts) steps.push({ at: a.at, who: 'Buyer', title: `Delivery attempt ${a.n}: ${a.http_status === 200 && !a.error ? 'valid quote received' : a.error ?? `HTTP ${a.http_status}`}`, body: <span className="text-muted">{Math.round(a.latency_ms)} ms</span> });
  for (const e of of('seller', 'DELIVERY_SERVED')) steps.push({ at: e.at, who: 'Seller', title: 'Seller reports that it served the quote', body: <span className="text-muted">The seller&apos;s claim. It does not decide the verdict.</span> });
  if (r) steps.push({
    at: r.signed_at, who: 'Buyer', title: `Receipt. ${OUTCOMES[r.outcome] ?? r.outcome}`,
    body: <dl className="facts">
      <dt>Buyer signature</dt><dd>{r.sig_valid ? '✓ verified' : '✕ invalid'}</dd>
      <dt>Terms</dt><dd>{r.terms_match ? '✓ match the order' : '✕ do not match'}</dd>
      <dt>Payload hash</dt><dd><Hash value={r.delivered_payload_hash} /></dd>
    </dl>,
  });
  for (const e of of('ledger', 'VERDICT')) if (!['PENDING_PAYMENT', 'AWAITING_DELIVERY'].includes(e.payload.to) && e.payload.from !== e.payload.to) {
    steps.push({ at: e.at, who: 'Ledger', title: VERDICTS[e.payload.to]?.label ?? e.payload.to, body: <span className="text-muted">Rule {e.payload.rule}</span> });
  }
  for (const a of d.anchors) steps.push({ at: a.anchored_at, who: 'HSK Chain', title: `Evidence hash anchored (chain ${a.chain_id})${o.simulated ? ' · SIMULATED payment, real anchor' : ''}`, body: <Hash value={a.tx_hash} href={txUrl(info.explorers, a.chain_id, a.tx_hash)} /> });
  const claim = bondClaimOf(id);
  if (claim) steps.push({ at: claim.claimedAt ?? null, who: 'HSK Chain', title: `Seller bond compensation: ${claim.amount} DLBOND to the buyer`, body: <><span className="text-muted">{BOND_NOTE}</span> <Hash value={claim.claimTx!} href={txUrl(info.explorers, 133, claim.claimTx!)} /></> });
  steps.sort((a, b) => Date.parse(a.at ?? '') - Date.parse(b.at ?? ''));

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-muted"><Link className="link" href="/orders">Orders</Link> / {o.seller_id}</p>
        <h1><VerdictBadge verdict={v?.verdict} large /></h1>
        <p>{VERDICTS[v?.verdict]?.hint} {v && <span className="text-muted">Rule {v.rule_fired}.</span>}</p>
        {GLOSSARY[v?.verdict] && (
          <dl className="facts max-w-3xl text-sm">
            <dt>Proven</dt><dd>{GLOSSARY[v?.verdict]!.proven}</dd>
            <dt>Not proven</dt><dd>{GLOSSARY[v?.verdict]!.notProven}</dd>
          </dl>
        )}
        {!o.simulated && p.tx_hash && <p className="font-semibold">Real HSP payment (HSP QA, Sepolia USDC): HSP {p.status ?? NA} (last HSP response), transfer confirmed on Sepolia <Hash value={p.tx_hash} href={payTx} /></p>}
        {d.v1 && v && d.v1.verdict !== v.verdict && <p>Rule version 1, without the chain witness, would have said <b>{VERDICTS[d.v1.verdict]?.label ?? d.v1.verdict}</b> <span className="mono text-muted">({d.v1.verdict})</span>.</p>}
        <AiSummary id={id} verdict={v?.verdict} />
        <OrderTags order={o} flags={flagsOf(v?.flags_json)} />
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <ol className="card divide-y divide-line">
          {steps.map((s, i) => (
            <li key={i} className="grid gap-x-5 gap-y-1 px-5 py-3.5 sm:grid-cols-[8.5rem_1fr]">
              <div className="text-sm text-muted"><div className="tabular-nums">{time(s.at)}</div><div className="font-semibold">{s.who}</div></div>
              <div className="min-w-0"><div className="font-semibold">{s.title}</div>{s.body && <div className="mt-1 text-sm">{s.body}</div>}</div>
            </li>
          ))}
        </ol>
        <aside className="space-y-5">
          {info.board && (
            <div className="card space-y-3 p-5">
              <h2 className="font-bold">Chain witness</h2>
              {board.commitment && (board.commitment.simulated ? <p><SimulatedTag on /></p> : <p className="text-sm text-muted">{o.simulated ? 'The payment is SIMULATED. These board transactions are real, on HSK Chain testnet.' : 'HSK Chain testnet.'}</p>)}
              <dl className="space-y-2 text-sm">
                <div><dt className="font-semibold">Commitment</dt><dd>{board.commitment ? <>{boardTx(board.commitment.commit_tx, board.commitment.simulated)}<div className="text-muted">{time(board.commitment.committed_at)}{before !== null && (before >= 0 ? `, ${before} s before the payment settled` : `, ${-before} s after the payment settled`)}</div></> : 'none'}</dd></div>
                <div><dt className="font-semibold">Deliver by</dt><dd>{time(board.commitment?.deliver_by)}</dd></div>
                <div><dt className="font-semibold">Delivery</dt><dd>{board.delivery ? <>{boardTx(board.delivery.deliver_tx, board.delivery.simulated)}<div className="text-muted">{time(board.delivery.delivered_at)}, {board.delivery.late ? 'late' : 'on time'}</div></> : ['NON_DELIVERY_PROVEN', 'NOT_POSTED_BY_DEADLINE'].includes(v?.verdict) ? 'none by the deadline' : 'none yet'}</dd></div>
                <div><dt className="font-semibold">Buyer decryption proof</dt><dd>{board.proof ? <>{boardTx(board.proof.proof_tx, board.proof.simulated)}{!board.proof.proof_valid && <div>does not hold</div>}</> : 'none'}</dd></div>
                <div><dt className="font-semibold">Seller key reveal</dt><dd>{board.reveal ? boardTx(board.reveal.reveal_tx, board.reveal.simulated) : 'none'}</dd></div>
                {d.v1 && <div><dt className="font-semibold">Without the chain witness (rule version 1)</dt><dd>{VERDICTS[d.v1.verdict]?.label ?? d.v1.verdict}</dd></div>}
              </dl>
              {board.delivery && !board.delivery.simulated && board.commitment?.commit_tx && terms.buyerPubKey ? (
                <VerifyOnchain input={{ rpcUrl: HSK_RPC, chainId: info.board.chainId, board: info.board.address, flowId: o.flow_id, terms: { sku: terms.sku, sellerId: terms.sellerId, requestHash: terms.requestHash, buyerPubKey: terms.buyerPubKey }, txs: { commit: board.commitment.commit_tx, delivery: board.delivery.deliver_tx, proof: board.proof?.proof_tx, reveal: board.reveal?.reveal_tx } }} />
              ) : board.delivery && <VerifyPublicly id={id} revealed={!!board.reveal || !!board.proof || v?.verdict === 'COMMITTED_PAYLOAD_MISMATCH'} />}
            </div>
          )}
          <div className="card space-y-3 p-5">
            <h2 className="font-bold">Evidence</h2>
            <dl className="space-y-2 text-sm">
              <div><dt className="font-semibold">Live verdict (rule v{v?.rule_version ?? info.ruleVersion})</dt><dd>{VERDICTS[v?.verdict]?.label ?? NA}</dd></div>
              <div><dt className="font-semibold">Frozen bundle{d.frozen && ` (rule v${d.frozen.ruleVersion}, ${time(d.frozen.at)})`}</dt><dd>{d.frozen ? <>{VERDICTS[d.frozen.verdict]?.label ?? d.frozen.verdict}{d.frozen.verdict !== v?.verdict && <div className="text-muted">The live verdict changed after freezing.</div>}</> : 'not frozen yet'}</dd></div>
            </dl>
            <p className="text-sm text-muted">Settlement: <Hash value={p.tx_hash} href={payTx} /></p>
            <p className="text-sm text-muted">Anchor: {d.anchors.length ? <><Hash value={d.anchors[0]!.tx_hash} href={txUrl(info.explorers, d.anchors[0]!.chain_id, d.anchors[0]!.tx_hash)} />{o.simulated ? ' (SIMULATED payment, real anchor)' : ''}</> : o.simulated ? 'simulated cases are not anchored' : 'not anchored yet'}</p>
            {PUBLIC_MODE ? <a className="link" href={`/cases/${encodeURIComponent(id)}/evidence`}>Open the evidence bundle (JSON)</a> : <Link className="link" href={`/evidence/${encodeURIComponent(id)}`}>Open the evidence bundle</Link>}
          </div>
          {!PUBLIC_MODE && <div className="card p-5"><Explain id={id} available={info.explain} /></div>}
        </aside>
      </div>
    </div>
  );
}
