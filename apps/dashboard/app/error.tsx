'use client';

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <div className="card space-y-3 px-6 py-10">
      <h1 className="text-xl font-bold">The ledger is not answering</h1>
      <p className="text-muted">Recorded data is safe. Check that the ledger service is running, then try again.</p>
      <button className="btn" onClick={reset}>Try again</button>
    </div>
  );
}
