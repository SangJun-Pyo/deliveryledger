import { describe, expect, it } from 'vitest';
import { FUND_AMOUNT, planFunding } from '../lib/funding.ts';

const addr = (n: number) => `0x${String(n).padStart(40, '0')}` as const;
const sellers = (...balances: bigint[]) => balances.map((balance, i) => ({ id: `s${i}`, address: addr(i + 1), balance }));
const gas = 21_000n * 10n;
const plan = (balance: bigint, ...b: bigint[]) => planFunding({ buyer: addr(9), balance, maxFeePerGas: 10n, sellers: sellers(...b) }).send.map((s) => s.id);

describe('planFunding', () => {
  it('funds every empty seller with exactly enough', () => expect(plan(3n * (FUND_AMOUNT + gas), 0n, 0n, 0n)).toEqual(['s0', 's1', 's2']));
  it('skips sellers that already hold the amount', () => expect(plan(FUND_AMOUNT + gas, FUND_AMOUNT, 0n, FUND_AMOUNT * 2n)).toEqual(['s1']));
  it('sends nothing on a rerun', () => expect(plan(0n, FUND_AMOUNT, FUND_AMOUNT, FUND_AMOUNT)).toEqual([]));
  it('refuses a partial round', () => expect(() => plan(3n * (FUND_AMOUNT + gas) - 1n, 0n, 0n, 0n)).toThrow(/needs/));
  it('refuses a shared wallet', () => expect(() => planFunding({ buyer: addr(1), balance: FUND_AMOUNT * 9n, maxFeePerGas: 1n, sellers: sellers(0n) })).toThrow(/different/));
});
