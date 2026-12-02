import { describe, expect, it } from 'vitest';
import { feeOf, latencyOf, median } from '../lib/measure.ts';

describe('measure', () => {
  it('adds the L1 data fee', () => {
    expect(feeOf({ gasUsed: '0x10', effectiveGasPrice: '0x2', l1Fee: '0x5' })).toEqual({ gas: 16n, wei: 37n });
    expect(feeOf({ gasUsed: '0x10', effectiveGasPrice: '0x2' }).wei).toBe(32n);
  });
  it('splits an order into segments and leaves unknown ones empty', () => {
    const t = (s: number) => new Date(s * 1000).toISOString();
    expect(latencyOf({ createdAt: t(0), committedAt: t(3), settledAt: t(5), postedAt: t(9), readAt: t(10) })).toEqual({ commit: 3, settle: 2, post: 4, decrypt: 1, hsp: null });
    // Real HSP: from submit_payment to payment-safe seen, without the approvals before it.
    expect(latencyOf({ createdAt: t(0), committedAt: t(3), submittedAt: t(40), settledAt: t(200), postedAt: t(203), readAt: t(205) }).hsp).toBe(160);
    expect(latencyOf({ createdAt: t(0), committedAt: t(3), settledAt: t(5), postedAt: null, readAt: null })).toEqual({ commit: 3, settle: 2, post: null, decrypt: null, hsp: null });
  });
  it('median ignores missing values', () => {
    expect(median([null, 3, 1])).toBe(2);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([null])).toBeNull();
  });
});
