import { describe, expect, it } from 'vitest';
import { decide, decideV2, decideV3, isTerminal, sellerStats, type Opening, type RuleInputV3, type Verdict } from '../src/index.ts';

const S = Date.parse('2026-12-02T00:00:00Z');
const at = (sec: number) => S + sec * 1000;
// Committed 30 s before settlement, deliverBy 120 s after it, grace 30: deadline at 150 s.
const base: RuleInputV3 = {
  now: at(200), status: 'payment-safe', settledAt: S, slaSeconds: 60, graceSec: 30, outflowWindowSec: 600,
  receivedRaw: 1_000_000n, transfers: [{ amountRaw: 800_000n, at: at(20) }], failedAttempts: 0, heartbeats: [],
  commitment: { committedAt: at(-30), deliverBy: at(120) }, delivery: { at: at(10) }, opening: null, receipt: null,
  chainSeenUntil: at(200), clockSkewMs: 15_000,
};
type R = NonNullable<RuleInputV3['receipt']>;
const receipt = (outcome: R['outcome'], over: Partial<R> = {}): R => ({ outcome, sigValid: true, termsMatch: true, signedAt: at(160), receivedAt: at(160), commitmentMatched: outcome === 'DELIVERED', ...over });
const opened = (over: Partial<Opening> = {}): Opening => ({ by: 'buyer proof', commitmentMatch: true, schemaValid: true, ...over });
const run = (over: Partial<RuleInputV3>) => decideV3({ ...base, ...over });
const verdict = (over: Partial<RuleInputV3>) => run(over).verdict;
const OUTCOMES = ['DELIVERED', 'NOT_DELIVERED', 'INVALID_DELIVERY'] as const;

describe('hero scenarios v3', () => {
  it.each([
    ['T1', { receipt: receipt('DELIVERED', { signedAt: at(12) }) }, 'COMPLETED', []],
    ['T2', { delivery: null, receipt: receipt('NOT_DELIVERED') }, 'NOT_POSTED_BY_DEADLINE', []],
    ['T3', {}, 'POSTED_ONCHAIN', []],
    ['T4', { receipt: receipt('NOT_DELIVERED'), opening: opened({ by: 'seller reveal' }) }, 'COMMITTED_PAYLOAD_VERIFIED', ['BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD']],
    ['T5', { receipt: receipt('INVALID_DELIVERY'), opening: opened({ commitmentMatch: false }) }, 'COMMITTED_PAYLOAD_MISMATCH', []],
  ] as [string, Partial<RuleInputV3>, Verdict, string[]][])('%s', (_n, over, v, flags) => {
    expect(run(over)).toMatchObject({ verdict: v, flags: ['RAPID_OUTFLOW', ...flags] });
    expect(isTerminal(v)).toBe(true);
  });
  it('identical fund flow and receipt, different board facts, different verdicts', () => {
    const r = receipt('NOT_DELIVERED');
    const all = [{}, { delivery: null }, { commitment: null }, { opening: opened() }, { opening: opened({ schemaValid: false }) }].map((o) => verdict({ ...o, receipt: r }));
    expect(new Set(all).size).toBe(5);
  });
  it('older rule versions stay available for comparison', () => {
    expect(decide({ ...base, receipt: receipt('NOT_DELIVERED') }).verdict).toBe('NON_DELIVERY_SUSPECTED');
    expect(decideV2({ ...base, reveal: null, revealWindowSec: 300, receipt: receipt('NOT_DELIVERED') }).verdict).toBe('BUYER_CLAIM_CONTRADICTED');
  });
});

describe('precedence', () => {
  it('payment, then commitment', () => {
    expect(verdict({ status: 'payment-failed', opening: opened() })).toBe('PAYMENT_FAILED');
    expect(verdict({ settledAt: null })).toBe('PENDING_PAYMENT');
    expect(verdict({ commitment: null, opening: opened() })).toBe('NO_COMMITMENT');
    expect(verdict({ commitment: { committedAt: at(16), deliverBy: at(120) } })).toBe('NO_COMMITMENT');
    expect(verdict({ commitment: null, delivery: null, chainSeenUntil: at(-1) })).toBe('AWAITING_DELIVERY');
  });
  it('1: deadline and blocks read, whatever the buyer says', () => {
    expect(verdict({ delivery: null, now: at(150) })).toBe('AWAITING_DELIVERY');
    expect(verdict({ delivery: null, chainSeenUntil: at(150) })).toBe('AWAITING_DELIVERY');
    for (const r of [null, ...OUTCOMES.map((o) => receipt(o))]) expect(verdict({ delivery: null, now: at(151), chainSeenUntil: at(151), receipt: r })).toBe('NOT_POSTED_BY_DEADLINE');
  });
  it('1: a seller paid late still gets the full SLA', () => {
    const late = { settledAt: at(100), delivery: null, chainSeenUntil: at(300) };
    expect(verdict({ ...late, now: at(190) })).toBe('AWAITING_DELIVERY');
    expect(verdict({ ...late, now: at(191) })).toBe('NOT_POSTED_BY_DEADLINE');
  });
  it('1: a post after the deadline does not count, even when opened; within grace it is flagged', () => {
    expect(run({ delivery: { at: at(151) }, opening: opened() })).toMatchObject({ verdict: 'NOT_POSTED_BY_DEADLINE', flags: ['RAPID_OUTFLOW', 'LATE_POST'] });
    expect(run({ delivery: { at: at(121) } })).toMatchObject({ verdict: 'POSTED_ONCHAIN', flags: ['RAPID_OUTFLOW', 'LATE_POST'] });
    expect(run({ delivery: { at: at(120) } }).flags).toEqual(['RAPID_OUTFLOW']);
  });
  it('2: an opening outranks any receipt, from either side', () => {
    for (const by of ['seller reveal', 'buyer proof'] as const) for (const r of [null, ...OUTCOMES.map((o) => receipt(o))]) {
      expect(verdict({ receipt: r, opening: opened({ by }) })).toBe('COMMITTED_PAYLOAD_VERIFIED');
      expect(verdict({ receipt: r, opening: opened({ by, commitmentMatch: false }) })).toBe('COMMITTED_PAYLOAD_MISMATCH');
      expect(verdict({ receipt: r, opening: opened({ by, schemaValid: false }) })).toBe('COMMITTED_PAYLOAD_MISMATCH');
    }
  });
  it('2: the claim flag needs a complaint about this post and a verified payload', () => {
    const flag = 'BUYER_CLAIM_NOT_SUPPORTED_BY_PAYLOAD';
    for (const o of ['NOT_DELIVERED', 'INVALID_DELIVERY'] as const) expect(run({ receipt: receipt(o), opening: opened() }).flags).toContain(flag);
    expect(run({ receipt: receipt('DELIVERED'), opening: opened() }).flags).not.toContain(flag);
    expect(run({ receipt: receipt('NOT_DELIVERED'), opening: opened({ commitmentMatch: false }) }).flags).not.toContain(flag);
    expect(run({ receipt: receipt('NOT_DELIVERED', { signedAt: at(5) }), opening: opened() }).flags).not.toContain(flag);
    expect(run({ receipt: receipt('NOT_DELIVERED') }).flags).not.toContain(flag);
  });
  it('3: an unopened complaint is disputed and stays so; time alone decides nothing', () => {
    for (const o of ['NOT_DELIVERED', 'INVALID_DELIVERY'] as const) for (const now of [200, 100_000]) expect(verdict({ receipt: receipt(o), now: at(now) })).toBe('POSTED_ONCHAIN_DISPUTED');
  });
  it('3: complaints older than the post, or within clock tolerance, are ignored', () => {
    for (const signedAt of [at(100), at(155)]) expect(verdict({ delivery: { at: at(140) }, receipt: receipt('NOT_DELIVERED', { signedAt }) })).toBe('POSTED_ONCHAIN');
  });
  it('4/5: only a receipt that confirms the commitment completes', () => {
    expect(verdict({ receipt: receipt('DELIVERED') })).toBe('COMPLETED');
    expect(verdict({ receipt: receipt('DELIVERED', { commitmentMatched: false }) })).toBe('POSTED_ONCHAIN');
  });
  it('5: forged receipts and receipts for other terms count as none', () => {
    for (const o of OUTCOMES) for (const over of [{ sigValid: false }, { termsMatch: false }]) expect(verdict({ receipt: receipt(o, over) })).toBe('POSTED_ONCHAIN');
  });
});

describe('seller statistics v3', () => {
  const rows = (...v: Verdict[]) => v.map((verdict) => ({ verdict, flags: [], simulated: false }));
  it('counts only NOT_POSTED_BY_DEADLINE and COMMITTED_PAYLOAD_MISMATCH', () => {
    expect(sellerStats('s', rows('NOT_POSTED_BY_DEADLINE', 'COMMITTED_PAYLOAD_MISMATCH', 'COMMITTED_PAYLOAD_MISMATCH', 'COMPLETED'))).toMatchObject({ nonDelivery: 3, escalation: 'REFER_TO_REVIEW' });
    expect(sellerStats('s', rows('POSTED_ONCHAIN_DISPUTED', 'POSTED_ONCHAIN_DISPUTED', 'POSTED_ONCHAIN_DISPUTED', 'POSTED_ONCHAIN', 'COMMITTED_PAYLOAD_VERIFIED'))).toMatchObject({ nonDelivery: 0, completed: 2, insufficient: 3, escalation: null });
  });
});
