import { FlowDiagram } from '@/components/brand';

const STEPS = [
  ['Commit', 'The seller puts a fingerprint of its exact answer on HSK Chain.'],
  ['Pay', 'The buyer agent pays through HSP, only with that commitment in place.'],
  ['Post', 'The seller posts the answer on HSK Chain, encrypted to the buyer.'],
  ['Prove', 'If it is something else, the buyer proves it. Anyone can check.'],
] as const;

/** The four-step overview, shared by the Lab start screen and How it works. `side` puts the steps next to the picture on wide screens. */
export function BigPicture({ heading: H = 'h2', side = false }: { heading?: 'h2' | 'h3'; side?: boolean }) {
  return (
    <div className={side ? 'grid items-center gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : 'space-y-6'}>
      <div className="card p-4 sm:p-7"><FlowDiagram /></div>
      <ol className={`grid gap-3 sm:grid-cols-2 ${side ? 'lg:grid-cols-1' : ''}`}>
        {STEPS.map(([t, d], i) => (
          <li key={t} className="card flex gap-4 p-5"><span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-lg font-bold text-page">{i + 1}</span><div><H className="text-lg font-bold">{t}</H><p>{d}</p></div></li>
        ))}
      </ol>
    </div>
  );
}
