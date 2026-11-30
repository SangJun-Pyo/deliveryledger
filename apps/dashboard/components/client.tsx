'use client';
import canonicalize from 'canonicalize';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { keccak256, stringToBytes } from 'viem';

export function Nav() {
  const path = usePathname();
  return (
    <nav className="flex flex-wrap gap-1 font-semibold">
      {[['/', 'Orders'], ['/compare', 'Compare'], ['/sellers', 'Sellers']].map(([href, label]) => {
        const on = href === '/' ? path === '/' || path.startsWith('/orders') || path.startsWith('/evidence') : path.startsWith(href!);
        return <Link key={href} href={href!} aria-current={on ? 'page' : undefined} className={`rounded px-3 py-1.5 ${on ? 'bg-ink text-page' : 'text-muted hover:text-ink'}`}>{label}</Link>;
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
      <button className="btn" onClick={run} disabled={!available || state.busy}>{state.busy ? 'Explaining…' : 'Explain case'}</button>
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
