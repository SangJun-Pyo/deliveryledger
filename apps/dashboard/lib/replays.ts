import all from '@/replays';
import type { PublicCase, Replay } from './case';

const replays = all as unknown as Replay[];
/** Newest first; a run with real payments always goes before a simulated one. */
export function replayOf(scenario: string): { replay: Replay; case: PublicCase } | null {
  const having = replays.filter((x) => x.cases[scenario]).sort((a, b) => Number(a.cases[scenario]!.simulatedPayment) - Number(b.cases[scenario]!.simulatedPayment) || b.recordedAt.localeCompare(a.recordedAt));
  return having[0] ? { replay: having[0], case: having[0].cases[scenario]! } : null;
}
export const allReplays = (): Replay[] => replays;
