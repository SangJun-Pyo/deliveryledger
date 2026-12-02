import data from '@/lib/explanations.json';

type Entry = { name: string; verdict: string; evidenceHash: string; simulated: boolean; model: string; text: string };
/** Written by pnpm explain:export from the frozen bundles of the recorded run, read before it was committed. The site never calls a model. */
const cases = (data as { generatedAt: string; cases: Record<string, Entry> }).cases;

/** Shown only for the verdict it was written for. Markdown emphasis is dropped; the words are as generated. */
export function AiSummary({ id, verdict }: { id: string; verdict: string | null | undefined }) {
  const e = cases[id];
  if (!e || e.verdict !== verdict) return null;
  return (
    <section aria-label="AI summary" className="card max-w-3xl space-y-2 p-5">
      <p className="text-sm font-semibold text-muted">AI summary · not the verdict · generated once, model {e.model}</p>
      {e.text.replace(/\*\*/g, '').split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
    </section>
  );
}
