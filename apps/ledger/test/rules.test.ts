import { describe, expect, it } from 'vitest';
import { decide, observed, rapidOutflow, sellerStats, type RuleInput, type Verdict } from '../src/rules.ts';

const S = Date.parse('2026-12-02T00:00:00Z');
const at = (sec: number) => S + sec * 1000;
const DEADLINE = 90; // sla 60 + grace 30
const beats = (from: number, to: number, step = 10) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => at(from + i * step));
/** Identical money movement for every fixture: 1.0 received, 0.8 forwarded 20 s later. */
const TRANSFERS = [{ amountRaw: 800_000n, at: at(20) }];
const base: RuleInput = {
  now: at(DEADLINE + 1), status: 'payment-safe', settledAt: S, slaSeconds: 60, graceSec: 30, outflowWindowSec: 600,
  receivedRaw: 1_000_000n, transfers: TRANSFERS, receipt: null, failedAttempts: 0, heartbeats: beats(0, DEADLINE),
};
const receipt = (outcome: 'DELIVERED' | 'NOT_DELIVERED' | 'INVALID_DELIVERY', over = {}) => ({ outcome, sigValid: true, termsMatch: true, signedAt: at(10), ...over });
const verdict = (over: Partial<RuleInput>) => decide({ ...base, ...over }).verdict;

describe('hero fixtures: same transfers, different verdicts', () => {
  const T1 = decide({ ...base, receipt: receipt('DELIVERED') });
  const T2 = decide({ ...base, receipt: receipt('NOT_DELIVERED', { signedAt: at(61) }), failedAttempts: 3 });
  const T3 = decide({ ...base, heartbeats: [] });
  it('T1', () => expect(T1).toMatchObject({ verdict: 'COMPLETED', flags: ['RAPID_OUTFLOW'] }));
  it('T2', () => expect(T2).toMatchObject({ verdict: 'NON_DELIVERY_SUSPECTED', flags: ['RAPID_OUTFLOW'], rule: expect.stringMatching(/^5a/) }));
  it('T3', () => expect(T3).toMatchObject({ verdict: 'INSUFFICIENT_EVIDENCE', flags: ['RAPID_OUTFLOW'], rule: expect.stringMatching(/^6/) }));
});

describe('precedence', () => {
  it('1: a failed payment wins over everything', () => {
    expect(verdict({ status: 'payment-failed', receipt: receipt('DELIVERED') })).toBe('PAYMENT_FAILED');
    expect(verdict({ status: 'payment-failed', settledAt: null })).toBe('PAYMENT_FAILED');
  });
  it('2: unsettled', () => {
    expect(verdict({ status: null, settledAt: null })).toBe('PENDING_PAYMENT');
    expect(verdict({ status: 'payment-included', settledAt: null, receipt: receipt('DELIVERED') })).toBe('PENDING_PAYMENT');
  });
  it('3: a valid DELIVERED receipt completes at once, up to and including the deadline', () => {
    expect(verdict({ now: at(11), receipt: receipt('DELIVERED') })).toBe('COMPLETED');
    expect(verdict({ receipt: receipt('DELIVERED', { signedAt: at(DEADLINE) }) })).toBe('COMPLETED');
    expect(verdict({ receipt: receipt('DELIVERED', { signedAt: at(DEADLINE) + 1 }) })).toBe('INSUFFICIENT_EVIDENCE');
  });
  it('3: wrong terms or a bad signature do not complete', () => {
    expect(verdict({ receipt: receipt('DELIVERED', { termsMatch: false }) })).toBe('INSUFFICIENT_EVIDENCE');
    expect(verdict({ receipt: receipt('DELIVERED', { sigValid: false }), heartbeats: [] })).toBe('INSUFFICIENT_EVIDENCE');
  });
  it('4: waits until the deadline has passed, even with a negative receipt', () => {
    expect(verdict({ now: at(DEADLINE) })).toBe('AWAITING_DELIVERY');
    expect(verdict({ now: at(DEADLINE), receipt: receipt('NOT_DELIVERED') })).toBe('AWAITING_DELIVERY');
    expect(verdict({ now: at(DEADLINE) + 1, receipt: receipt('NOT_DELIVERED') })).toBe('NON_DELIVERY_SUSPECTED');
  });
  it('5a: signed negative receipts need no heartbeats; unsigned ones do not count', () => {
    expect(verdict({ receipt: receipt('INVALID_DELIVERY'), heartbeats: [] })).toBe('NON_DELIVERY_SUSPECTED');
    expect(verdict({ receipt: receipt('NOT_DELIVERED', { sigValid: false }), heartbeats: [] })).toBe('INSUFFICIENT_EVIDENCE');
  });
  it('5b: needs no receipt, full observation and a failed attempt', () => {
    expect(decide({ ...base, failedAttempts: 1 })).toMatchObject({ verdict: 'NON_DELIVERY_SUSPECTED', rule: expect.stringMatching(/^5b/) });
    expect(verdict({ failedAttempts: 0 })).toBe('INSUFFICIENT_EVIDENCE');
    expect(verdict({ failedAttempts: 1, heartbeats: beats(0, 40) })).toBe('INSUFFICIENT_EVIDENCE');
    expect(verdict({ failedAttempts: 1, receipt: receipt('DELIVERED', { signedAt: at(200) }) })).toBe('INSUFFICIENT_EVIDENCE');
  });
  it('5b: a forged receipt cannot hide non-delivery', () => {
    expect(verdict({ failedAttempts: 1, receipt: receipt('DELIVERED', { sigValid: false }) })).toBe('NON_DELIVERY_SUSPECTED');
  });
  it('outflow never changes a verdict', () => {
    for (const r of [null, receipt('DELIVERED'), receipt('NOT_DELIVERED')]) {
      expect(verdict({ receipt: r, transfers: [] })).toBe(verdict({ receipt: r }));
    }
  });
});

describe('observed', () => {
  it('limits gaps at both edges and in the middle', () => {
    expect(observed([at(30), at(60)], at(0), at(90))).toBe(true);
    expect(observed([at(31), at(60)], at(0), at(90))).toBe(false);
    expect(observed([at(30), at(59)], at(0), at(90))).toBe(false);
    expect(observed([at(60), at(30), at(-5), at(95)], at(0), at(90))).toBe(true);
    expect(observed([], at(0), at(90))).toBe(false);
  });
});

describe('RAPID_OUTFLOW', () => {
  const flag = (over: Partial<RuleInput>) => rapidOutflow({ ...base, ...over });
  it('needs 70% inside the window, summed over transfers', () => {
    expect(flag({ transfers: [{ amountRaw: 700_000n, at: at(1) }] })).toBe(true);
    expect(flag({ transfers: [{ amountRaw: 699_999n, at: at(1) }] })).toBe(false);
    expect(flag({ transfers: [{ amountRaw: 400_000n, at: at(1) }, { amountRaw: 300_000n, at: at(600) }] })).toBe(true);
    expect(flag({ transfers: [{ amountRaw: 800_000n, at: at(601) }] })).toBe(false);
    expect(flag({ transfers: [{ amountRaw: 800_000n, at: at(-20) }] })).toBe(true);
    expect(flag({ transfers: [{ amountRaw: 800_000n, at: at(-61) }] })).toBe(false);
  });
  it('is off when the received amount is unknown', () => expect(flag({ receivedRaw: null })).toBe(false));
});

describe('sellerStats', () => {
  const rows = (n: number, verdict: Verdict, flags: string[] = []) => Array.from({ length: n }, () => ({ verdict, flags, simulated: false }));
  it('escalates only with 3+ cases and a 30% rate', () => {
    expect(sellerStats('s', [...rows(3, 'NON_DELIVERY_SUSPECTED'), ...rows(7, 'COMPLETED')]).escalation).toBe('REFER_TO_REVIEW');
    expect(sellerStats('s', [...rows(3, 'NON_DELIVERY_SUSPECTED'), ...rows(8, 'COMPLETED')]).escalation).toBeNull();
    expect(sellerStats('s', rows(2, 'NON_DELIVERY_SUSPECTED')).escalation).toBeNull();
    expect(sellerStats('s', []).nonDeliveryRate).toBeNull();
  });
  it('adds the AML note only on an escalation with 2+ rapid outflows', () => {
    const f = ['RAPID_OUTFLOW'];
    expect(sellerStats('s', [...rows(2, 'NON_DELIVERY_SUSPECTED', f), ...rows(1, 'NON_DELIVERY_SUSPECTED')]).note).toMatch(/AML review/);
    expect(sellerStats('s', [...rows(1, 'NON_DELIVERY_SUSPECTED', f), ...rows(2, 'NON_DELIVERY_SUSPECTED')]).note).toBeNull();
    expect(sellerStats('s', rows(2, 'NON_DELIVERY_SUSPECTED', f)).note).toBeNull();
  });
  it('open and failed payments do not dilute the rate', () => {
    const s = sellerStats('s', [...rows(3, 'NON_DELIVERY_SUSPECTED'), ...rows(50, 'PENDING_PAYMENT'), ...rows(50, 'PAYMENT_FAILED')]);
    expect(s).toMatchObject({ nonDeliveryRate: 1, open: 50, paymentFailed: 50 });
  });
});
