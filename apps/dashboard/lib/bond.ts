import data from './bond.json';

/** Written by pnpm bond (addendum B4): SellerBond and its test token on HSK testnet, and the claims made through it. */
export interface BondClaim { name: string; run: string; flowId: string; orderId: string; buyer: string; seller: string; amount: string; simulatedPayment: boolean; paymentRef: string; coverTx: string; claimTx?: string; claimedAt?: string }
export const bond = data as { chainId: number; token: string; bond: string; board: string; grace: number; deployTxs: Record<string, string>; cases: BondClaim[] };
export const bondClaimOf = (flowId: string): BondClaim | undefined => bond.cases.find((c) => c.flowId === flowId && c.claimTx);
/** The one sentence used wherever the bond is named. */
export const BOND_NOTE = 'Paid by the SellerBond contract from its own read of the DeliveryBoard: nothing posted by the deadline. The bond is a test token (DLBOND) with no value, not a refund of the payment.';
