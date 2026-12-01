import { describe, expect, it } from 'vitest';
import { decide, decideV2, dueOf, isTerminal, sellerStats, type RuleInputV2, type Verdict } from '../src/index.ts';

const S = Date.parse('2026-12-02T00:00:00Z');
const at = (sec: number) => S + sec * 1000;
// Committed 30 s before settlement, deliverBy 120 s after it, grace 30: deadline at 150 s.
const base: RuleInputV2 = {
  now: at(200), status: 'payment-safe', settledAt: S, slaSeconds: 60, graceSec: 30, outflowWindowSec: 600,
  receivedRaw: 1_000_000n, transfers: [{ amountRaw: 800_000n, at: at(20) }], failedAttempts: 0, heartbeats: [],
  commitment: { committedAt: at(-30), deliverBy: at(120) }, delivery: { at: at(10) }, reveal: null, receipt: null,
  chainSeenUntil: at(200), revealWindowSec: 300, clockSkewMs: 15_000,
};
type R = NonNullable<RuleInputV2['receipt']>;
const receipt = (outcome: R['outcome'], over: Partial<R> = {}): R => ({ outcome, sigValid: true, termsMatch: true, signedAt: at(160), receivedAt: at(160), commitmentMatched: outcome === 'DELIVERED', ...over });
const run = (over: Partial<RuleInputV2>) => decideV2({ ...base, ...over });
const verdict = (over: Partial<RuleInputV2>) => run(over).verdict;
const revealed = (over = {}) => ({ keyMatches: true, commitmentMatch: true, schemaValid: true, ...over });

describe('hero scenarios: one money flow, five verdicts', () => {
  const T1 = run({ receipt: receipt('DELIVERED', { signedAt: at(12) }) });
  const T2 = run({ delivery: null, receipt: receipt('NOT_DELIVERED') });
  const T3 = run({});
  const T4 = run({ receipt: receipt('NOT_DELIVERED') });
  const T5 = run({ receipt: receipt('INVALID_DELIVERY'), reveal: revealed({ commitmentMatch: false, schemaValid: false }) });
  it.each([[T1, 'COMPLETED'], [T2, 'NON_DELIVERY_PROVEN'], [T3, 'DELIVERED_ONCHAIN'], [T4, 'BUYER_CLAIM_CONTRADICTED'], [T5, 'INVALID_DELIVERY_PROVEN']])('%#', (d, v) => {
    expect(d).toMatchObject({ verdict: v, flags: ['RAPID_OUTFLOW'] });
    expect(isTerminal(d.verdict)).toBe(true);
  });
  it('identical fund flow and receipt, different board events, different verdicts', () => {
    const r = receipt('NOT_DELIVERED');
    expect(new Set([verdict({ receipt: r }), verdict({ receipt: r, delivery: null }), verdict({ receipt: r, commitment: null }), verdict({ receipt: r, reveal: revealed() })]).size).toBe(4);
  });
  it('rule version 1 blames the seller in T4 and cannot decide T3', () => {
    const v1 = (over: Partial<RuleInputV2>) => decide({ ...base, ...over }).verdict;
    expect(v1({ receipt: receipt('NOT_DELIVERED') })).toBe('NON_DELIVERY_SUSPECTED');
    expect(v1({})).toBe('INSUFFICIENT_EVIDENCE');
  });
});

describe('precedence', () => {
  it('payment first', () => {
    expect(verdict({ status: 'payment-failed', reveal: revealed() })).toBe('PAYMENT_FAILED');
    expect(verdict({ settledAt: null })).toBe('PENDING_PAYMENT');
  });
  it('1: no commitment, or one made after the payment', () => {
    expect(verdict({ commitment: null, delivery: null })).toBe('NO_COMMITMENT');
    expect(verdict({ commitment: { committedAt: at(16), deliverBy: at(120) } })).toBe('NO_COMMITMENT');
    expect(verdict({ commitment: { committedAt: at(10), deliverBy: at(120) } })).toBe('DELIVERED_ONCHAIN'); // within clock tolerance
  });
  it('1: not before the chain was read up to the payment', () => expect(verdict({ commitment: null, delivery: null, chainSeenUntil: at(-1) })).toBe('AWAITING_DELIVERY'));
  it('2/3: the deadline itself still counts', () => {
    expect(verdict({ delivery: null, now: at(150) })).toBe('AWAITING_DELIVERY');
    expect(verdict({ delivery: null, now: at(151) })).toBe('NON_DELIVERY_PROVEN');
  });
  it('3: absence is never claimed for blocks that were not read', () => {
    expect(verdict({ delivery: null, chainSeenUntil: at(150) })).toBe('AWAITING_DELIVERY');
    expect(verdict({ delivery: null, chainSeenUntil: at(151) })).toBe('NON_DELIVERY_PROVEN');
  });
  it('3: independent of what the buyer says', () => {
    for (const r of [null, receipt('DELIVERED'), receipt('NOT_DELIVERED'), receipt('INVALID_DELIVERY')]) expect(verdict({ delivery: null, receipt: r })).toBe('NON_DELIVERY_PROVEN');
  });
  it('3: a seller paid late still gets the full SLA', () => {
    expect(dueOf({ settledAt: at(100), slaSeconds: 60, deliverBy: at(120) })).toBe(at(160));
    const late = { settledAt: at(100), delivery: null, chainSeenUntil: at(300) };
    expect(verdict({ ...late, now: at(190) })).toBe('AWAITING_DELIVERY');
    expect(verdict({ ...late, now: at(191) })).toBe('NON_DELIVERY_PROVEN');
  });
  it('late: flagged within grace, counts as none afterwards', () => {
    expect(run({ delivery: { at: at(121) } })).toMatchObject({ verdict: 'DELIVERED_ONCHAIN', flags: ['RAPID_OUTFLOW', 'LATE_DELIVERY'] });
    expect(run({ delivery: { at: at(120) } }).flags).toEqual(['RAPID_OUTFLOW']);
    expect(run({ delivery: { at: at(151) } })).toMatchObject({ verdict: 'NON_DELIVERY_PROVEN', flags: ['RAPID_OUTFLOW', 'LATE_DELIVERY'] });
  });
  it('4: a reveal outranks any receipt', () => {
    for (const r of [null, receipt('DELIVERED'), receipt('NOT_DELIVERED'), receipt('INVALID_DELIVERY')]) {
      expect(verdict({ receipt: r, reveal: revealed() })).toBe('DELIVERY_VALID_PROVEN');
      expect(verdict({ receipt: r, reveal: revealed({ commitmentMatch: false }) })).toBe('INVALID_DELIVERY_PROVEN');
      expect(verdict({ receipt: r, reveal: revealed({ schemaValid: false }) })).toBe('INVALID_DELIVERY_PROVEN');
    }
  });
  it('4: a wrong key counts as no reveal', () => {
    const r = receipt('INVALID_DELIVERY');
    expect(verdict({ receipt: r, reveal: revealed({ keyMatches: false }) })).toBe('DISPUTE_AWAITING_REVEAL');
    expect(verdict({ receipt: r, reveal: revealed({ keyMatches: false }), now: at(461) })).toBe('INVALID_DELIVERY_PRESUMED');
  });
  it('5: the reveal window runs from arrival, so backdating a receipt does not shorten it', () => {
    const r = receipt('INVALID_DELIVERY', { signedAt: at(60), receivedAt: at(160) });
    expect(verdict({ receipt: r, now: at(460) })).toBe('DISPUTE_AWAITING_REVEAL');
    expect(verdict({ receipt: r, now: at(461) })).toBe('INVALID_DELIVERY_PRESUMED');
    expect(isTerminal('DISPUTE_AWAITING_REVEAL')).toBe(false);
  });
  it('5/6: a complaint older than the delivery is not held against anyone', () => {
    for (const o of ['NOT_DELIVERED', 'INVALID_DELIVERY'] as const) {
      expect(verdict({ delivery: { at: at(140) }, receipt: receipt(o, { signedAt: at(100) }) })).toBe('DELIVERED_ONCHAIN');
      expect(verdict({ delivery: { at: at(140) }, receipt: receipt(o, { signedAt: at(155) }) })).toBe('DELIVERED_ONCHAIN'); // within clock tolerance
    }
  });
  it('7: DELIVERED without the commitment is not completed', () => expect(verdict({ receipt: receipt('DELIVERED', { commitmentMatched: false }) })).toBe('INSUFFICIENT_EVIDENCE'));
  it('8: forged receipts or receipts for other terms count as none', () => {
    for (const o of ['DELIVERED', 'NOT_DELIVERED', 'INVALID_DELIVERY'] as const) {
      expect(verdict({ receipt: receipt(o, { sigValid: false }) })).toBe('DELIVERED_ONCHAIN');
      expect(verdict({ receipt: receipt(o, { termsMatch: false }) })).toBe('DELIVERED_ONCHAIN');
    }
  });
});

describe('seller statistics count proven or presumed outcomes only', () => {
  const rows = (...v: Verdict[]) => v.map((verdict) => ({ verdict, flags: ['RAPID_OUTFLOW'], simulated: false }));
  it('escalates on proven and presumed', () => expect(sellerStats('s', rows('NON_DELIVERY_PROVEN', 'INVALID_DELIVERY_PROVEN', 'INVALID_DELIVERY_PRESUMED', 'COMPLETED'))).toMatchObject({ nonDelivery: 3, completed: 1, escalation: 'REFER_TO_REVIEW' }));
  it('never on contradicted claims, gaps or open disputes', () => {
    expect(sellerStats('s', rows('BUYER_CLAIM_CONTRADICTED', 'BUYER_CLAIM_CONTRADICTED', 'BUYER_CLAIM_CONTRADICTED', 'DELIVERED_ONCHAIN', 'DISPUTE_AWAITING_REVEAL', 'NO_COMMITMENT'))).toMatchObject({ nonDelivery: 0, completed: 4, open: 1, insufficient: 1, escalation: null });
  });
});
