import canonicalize from 'canonicalize';
import { keccak256, stringToBytes, type Hex } from 'viem';

/** RFC 8785 canonical JSON. */
export function canonicalJson(value: unknown): string {
  const out = canonicalize(value);
  if (out === undefined) throw new Error('Value is not representable as JSON');
  return out;
}

/** keccak256 over the UTF-8 bytes of the RFC 8785 form. */
export function hashCanonical(value: unknown): Hex {
  return keccak256(stringToBytes(canonicalJson(value)));
}
