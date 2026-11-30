import { isAddressEqual, recoverMessageAddress, type Address, type Hex, type LocalAccount } from 'viem';
import { hashCanonical } from './canonical.ts';

/** EIP-191 signature over the 32 raw bytes of keccak256(canonical(payload)). */
export function signCanonical(account: LocalAccount, payload: unknown): Promise<Hex> {
  return account.signMessage({ message: { raw: hashCanonical(payload) } });
}

export async function verifyCanonical(signer: Address, payload: unknown, signature: Hex): Promise<boolean> {
  try {
    const recovered = await recoverMessageAddress({ message: { raw: hashCanonical(payload) }, signature });
    return isAddressEqual(recovered, signer);
  } catch {
    return false; // malformed signature
  }
}
