/** What is real and what is not, in one line. */
export function StatusBanner({ real }: { real: boolean }) {
  return (
    <div role="note" className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-lg border-2 border-warning bg-surface px-4 py-3 font-semibold">
      {real ? <><span>T1 and T5 replays: real HSP payments (HSP QA, Sepolia USDC)</span><span>T2 to T4 replays and live runs: payments SIMULATED</span></> : <><span>Payments simulated</span></>}
      <span className="text-accent">HSK Chain records real</span>
    </div>
  );
}
