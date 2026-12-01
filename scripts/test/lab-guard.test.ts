import { describe, expect, it } from 'vitest';
import { LAB_LIMITS, isLabScenario, labRefusal, labStarted } from '../lib/lab-guard.ts';

const now = Date.parse('2026-12-02T10:00:00Z');
const rich = 10n ** 18n;
const fresh = { lastStart: 0, day: '', count: 0 };

describe('lab guard', () => {
  it('allows the listed scenarios only', () => {
    expect(['T1', 'T2', 'T5'].every(isLabScenario)).toBe(true);
    for (const s of ['T3', 'T4', '', 'toString', '__proto__', null, 1, {}]) expect(isLabScenario(s)).toBe(false);
  });
  it('one run per minute', () => {
    const s = labStarted(fresh, now);
    expect(labRefusal(s, now + 59_999, rich)).toMatch(/per minute/);
    expect(labRefusal(s, now + 60_000, rich)).toBeNull();
  });
  it('a daily limit that resets', () => {
    let s = fresh;
    for (let i = 0; i < LAB_LIMITS.perDay; i++) s = labStarted(s, now + i * 60_000);
    expect(s.count).toBe(30);
    expect(labRefusal(s, now + 3_600_000, rich)).toMatch(/daily limit/);
    expect(labRefusal(s, now + 86_400_000, rich)).toBeNull();
    expect(labStarted(s, now + 86_400_000).count).toBe(1);
  });
  it('a balance floor', () => {
    expect(labRefusal(fresh, now, LAB_LIMITS.floorWei - 1n)).toMatch(/low on testnet gas/);
    expect(labRefusal(fresh, now, LAB_LIMITS.floorWei)).toBeNull();
  });
});
