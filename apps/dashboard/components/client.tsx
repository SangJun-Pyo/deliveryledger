'use client';
import canonicalize from 'canonicalize';
import Link, { useLinkStatus } from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { keccak256, stringToBytes } from 'viem';

function Pending() {
  const { pending } = useLinkStatus();
  return <span aria-hidden className={`nav-pending ${pending ? 'on' : ''}`} />;
}

export function Nav() {
  const path = usePathname();
  return (
    <nav className="flex flex-wrap gap-1 font-semibold">
      {[['/', 'How it works'], ['/lab', 'Lab'], ['/compare', 'Compare'], ['/proof', 'Proof'], ['/orders', 'Orders'], ['/sellers', 'Sellers']].map(([href, label]) => {
        const on = href === '/' ? path === '/' : path.startsWith(href!) || (href === '/orders' && path.startsWith('/evidence'));
        return <Link key={href} href={href!} aria-current={on ? 'page' : undefined} className={`nav-link relative rounded px-3 py-1.5 ${on ? 'bg-ink text-page' : 'text-muted hover:bg-line hover:text-ink'}`}>{label}<span className="absolute right-0.5 top-0.5 leading-none"><Pending /></span></Link>;
      })}
    </nav>
  );
}

export function AutoRefresh({ seconds = 5 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) router.refresh(); }, seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

/** Hashes the bundle in this browser, independently of the ledger. */
export function Recompute({ bundle, ledgerHash, anchoredHash, frozen }: { bundle: unknown; ledgerHash: string; anchoredHash: string | null; frozen: boolean }) {
  const [hash, setHash] = useState<string | null>(null);
  const line = (label: string, want: string | null, none: string) => (
    <p className="flex flex-wrap items-center gap-2">
      <span aria-hidden className={`inline-flex size-5 items-center justify-center rounded-full text-xs font-bold ${!want ? 'bg-neutral text-white' : want === hash ? 'bg-good text-white' : 'bg-critical text-white'}`}>{!want ? '–' : want === hash ? '✓' : '✕'}</span>
      {want ? `${want === hash ? 'Matches' : 'Does not match'} ${label}` : none}
    </p>
  );
  return (
    <div className="space-y-3">
      <button className="btn" onClick={() => setHash(keccak256(stringToBytes(canonicalize(bundle)!)))}>Recompute hash</button>
      {hash && (
        <div className="space-y-2" aria-live="polite">
          <p className="mono">{hash}</p>
          {line('the ledger hash', ledgerHash, '')}
          {line('the on-chain anchor', anchoredHash, frozen ? 'Not anchored on-chain' : 'Preview: not frozen or anchored yet')}
        </div>
      )}
    </div>
  );
}

interface Check { by: string; valid: boolean; decrypted: boolean; payload: unknown; payloadHash: string | null; commitment: string; commitmentMatch: boolean; schemaValid: boolean; reasons: string[]; chainMatches: boolean | null }
/** Runs the public verifier: buyer proof or revealed key + on-chain ciphertext + buyer public key. No private key is involved. */
export function VerifyPublicly({ id, revealed }: { id: string; revealed: boolean }) {
  const [state, setState] = useState<{ check?: Check; error?: string; busy?: boolean }>({});
  const run = async () => {
    setState({ busy: true });
    try {
      const res = await fetch(`/api/verify/${encodeURIComponent(id)}`);
      const body = await res.json();
      setState(res.ok ? { check: body } : { error: body.error });
    } catch {
      setState({ error: 'Could not reach the server. Try again.' });
    }
  };
  const c = state.check;
  const line = (ok: boolean, yes: string, no: string) => (
    <p className="flex items-start gap-2"><span aria-hidden className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${ok ? 'bg-good' : 'bg-critical'}`}>{ok ? '✓' : '✕'}</span>{ok ? yes : no}</p>
  );
  return (
    <div className="space-y-3">
      <button className="btn" onClick={run} disabled={!revealed || state.busy} aria-busy={state.busy}>{state.busy ? 'Verifying…' : 'Verify publicly'}</button>
      {!revealed && <p className="text-sm text-muted">The content is readable by the buyer only. Anyone can verify it once the buyer proves its decryption or the seller reveals the key.</p>}
      {state.error && <p className="text-sm">{state.error}</p>}
      {c && (
        <div className="space-y-2 text-sm" aria-live="polite">
          {c.chainMatches !== null && line(c.chainMatches, 'Ciphertext and commitment match the contract', 'Records differ from the contract')}
          {c.by === 'malformed posting' ? line(false, '', 'The posting is not a delivery ciphertext for this order') : c.by === 'buyer proof'
            ? line(c.valid, 'Buyer proof holds: this is what the ciphertext decrypts to', 'Buyer proof does not hold')
            : line(c.valid, 'Revealed key belongs to this ciphertext', 'Revealed key does not belong to this ciphertext')}
          {line(c.commitmentMatch, 'Payload hash matches the commitment', 'Payload hash does not match the commitment')}
          {line(c.schemaValid, 'Payload fits the terms', 'Payload does not fit the terms')}
          {c.reasons.length > 0 && <p className="text-muted">{c.reasons.join('; ')}</p>}
          {c.decrypted && <pre className="mono max-h-56 overflow-auto rounded border border-line p-3">{JSON.stringify(c.payload, null, 2)}</pre>}
        </div>
      )}
    </div>
  );
}

export function Explain({ id, available }: { id: string; available: boolean }) {
  const [state, setState] = useState<{ text?: string; error?: string; busy?: boolean }>({});
  const run = async () => {
    setState({ busy: true });
    try {
      const res = await fetch(`/api/explain/${encodeURIComponent(id)}`, { method: 'POST' });
      const body = await res.json();
      setState(res.ok ? { text: body.text } : { error: body.error });
    } catch {
      setState({ error: 'Could not reach the server. Try again.' });
    }
  };
  return (
    <div className="space-y-3">
      <button className="btn" onClick={run} disabled={!available || state.busy} aria-busy={state.busy}>{state.busy ? 'Explaining…' : 'Explain case'}</button>
      {!available && <p className="text-sm text-muted">AI explanation is not configured on this ledger.</p>}
      {state.error && <p className="text-sm">{state.error}</p>}
      {state.text && (
        <div className="rounded border border-line p-4" aria-live="polite">
          <p className="mb-2 text-sm font-semibold text-muted">AI-generated explanation. The verdict was decided by fixed rules, not by AI.</p>
          <p className="whitespace-pre-wrap">{state.text}</p>
        </div>
      )}
    </div>
  );
}
