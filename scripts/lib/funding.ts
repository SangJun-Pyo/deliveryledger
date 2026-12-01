import { formatEther, parseEther, type Address } from 'viem';

export const FUND_AMOUNT = parseEther('0.01');
export interface FundTarget { id: string; address: Address; balance: bigint }

/** Pure: who gets funded. Throws instead of sending a partial round. */
export function planFunding(i: { buyer: Address; balance: bigint; maxFeePerGas: bigint; sellers: FundTarget[] }): { send: FundTarget[] } {
  const wallets = [i.buyer, ...i.sellers.map((s) => s.address)].map((a) => a.toLowerCase());
  if (new Set(wallets).size !== wallets.length) throw new Error('Buyer and sellers need different wallets');
  const send = i.sellers.filter((s) => s.balance < FUND_AMOUNT);
  const need = BigInt(send.length) * (FUND_AMOUNT + 21_000n * i.maxFeePerGas);
  if (i.balance < need) throw new Error(`Buyer holds ${formatEther(i.balance)} ETH; this needs ${formatEther(need)} ETH including gas`);
  return { send };
}
