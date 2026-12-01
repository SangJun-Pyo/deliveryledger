export const LAB_SCENARIOS = {
  T1: { sellerId: 'vendor-alpha', demoFault: 'none' },
  T2: { sellerId: 'vendor-gamma', demoFault: 'fail' },
  T5: { sellerId: 'vendor-gamma', demoFault: 'garbage' },
} as const;
export type LabScenario = keyof typeof LAB_SCENARIOS;
export const isLabScenario = (s: unknown): s is LabScenario => typeof s === 'string' && Object.hasOwn(LAB_SCENARIOS, s);

export interface LabState { lastStart: number; day: string; count: number }
export const LAB_LIMITS = { minGapMs: 60_000, perDay: 30, floorWei: 30_000_000_000_000_000n };

/** Why a visitor's live run is refused, or null. The limits are global, so nothing about the visitor is needed. */
export function labRefusal(s: LabState, now: number, balanceWei: bigint): string | null {
  const day = new Date(now).toISOString().slice(0, 10);
  if (s.day === day && s.count >= LAB_LIMITS.perDay) return 'The daily limit of live runs is reached. Replays still work.';
  const wait = s.lastStart + LAB_LIMITS.minGapMs - now;
  if (wait > 0) return `One live run per minute. Try again in ${Math.ceil(wait / 1000)} s.`;
  if (balanceWei < LAB_LIMITS.floorWei) return 'The demo wallet is low on testnet gas. Replays still work.';
  return null;
}
export function labStarted(s: LabState, now: number): LabState {
  const day = new Date(now).toISOString().slice(0, 10);
  return { lastStart: now, day, count: s.day === day ? s.count + 1 : 1 };
}
