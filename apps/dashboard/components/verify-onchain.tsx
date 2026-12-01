'use client';
import { useState } from 'react';
import { verifyOnchain, type VerifyInput, type VerifyResult } from '@/lib/verify';

/** Verifies in this browser from chain records only. */
export function VerifyOnchain({ input, onResult }: { input: VerifyInput | null; onResult?: (r: VerifyResult) => void }) {
  const [state, setState] = useState<{ busy?: boolean; error?: string; result?: VerifyResult }>({});
  const opened = !!input && !!(input.txs.proof || input.txs.reveal);
  const run = async () => {
    setState({ busy: true });
    try {
      const result = await verifyOnchain(input!);
      setState({ result });
      onResult?.(result);
    } catch (e) {
      setState({ error: `The chain could not be read: ${e instanceof Error ? e.message : 'unknown error'}. Try again.` });
    }
  };
  const r = state.result;
  return (
    <div className="space-y-3">
      <button className="btn btn-strong solid" onClick={run} disabled={!opened || state.busy} aria-busy={state.busy}>{state.busy ? 'Reading the chain…' : 'Verify publicly'}</button>
      {!opened && <p className="text-muted">Only the buyer can read this delivery. It is opened for everyone when the buyer proves its decryption or the seller reveals the key.</p>}
      {opened && !r && !state.error && <p className="text-muted">Runs in your browser. It reads the transactions from HSK Chain, not from us, and needs no private key.</p>}
      {state.error && <p className="text-sm" role="alert">{state.error}</p>}
      {r && (
        <div className="space-y-2" aria-live="polite">
          {r.lines.map((l) => <p key={l.text} className="flex items-start gap-2"><span aria-hidden className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full text-sm font-bold text-white ${l.ok ? 'bg-good' : 'bg-critical'}`}>{l.ok ? '✓' : '✕'}</span>{l.text}</p>)}
          {r.payload !== null && <pre className="mono max-h-56 overflow-auto rounded border border-line p-3 whitespace-pre-wrap">{JSON.stringify(r.payload, null, 2)}</pre>}
        </div>
      )}
    </div>
  );
}
