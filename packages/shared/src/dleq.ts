import { secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex, concatHex, hexToBytes, keccak256, numberToHex, stringToHex, type Hex } from 'viem';

/**
 * Two small proofs on secp256k1 (Fiat-Shamir with keccak256, 64 bytes: challenge | response).
 *
 *   proveKnowledge: "I know r with R = r*G", bound to one order. The seller attaches it to every delivery.
 *   proveShared:    Chaum-Pedersen, log_G(B) = log_R(S). The buyer shows that S is its ECDH point without showing b.
 *
 * The first one protects the second: a buyer that published b*R for an R the seller does not know the secret of
 * (copied or shifted from another delivery) would open that other delivery too.
 */
const P = secp256k1.ProjectivePoint;
type Point = InstanceType<typeof P>;
const N = secp256k1.CURVE.n;
const mod = (x: bigint) => ((x % N) + N) % N;
const enc = (p: Point): Hex => bytesToHex(p.toRawBytes(false));
const scalar = (h: Hex) => BigInt(h);
const random = () => scalar(bytesToHex(secp256k1.utils.randomPrivateKey()));

/** Uncompressed (65 bytes), on the curve, not infinity; null otherwise. */
function point(h: Hex): Point | null {
  if (!/^0x04[0-9a-fA-F]{128}$/.test(h)) return null;
  try {
    const p = P.fromHex(h.slice(2));
    p.assertValidity();
    return p;
  } catch {
    return null;
  }
}
export const isPoint = (h: Hex): boolean => point(h) !== null;

const challenge = (domain: string, parts: Hex[]): bigint => mod(scalar(keccak256(concatHex([stringToHex(domain), ...parts]))));
const pack = (c: bigint, z: bigint): Hex => concatHex([numberToHex(c, { size: 32 }), numberToHex(z, { size: 32 })]);
function unpack(proof: Hex): { c: bigint; z: bigint } | null {
  if (!/^0x[0-9a-fA-F]{128}$/.test(proof)) return null;
  const c = scalar(`0x${proof.slice(2, 66)}`);
  const z = scalar(`0x${proof.slice(66)}`);
  return c > 0n && c < N && z > 0n && z < N ? { c, z } : null;
}
/** z*X - c*Y; null when it is the point at infinity. */
function combine(X: Point, z: bigint, Y: Point, c: bigint): Point | null {
  const p = X.multiply(z).subtract(Y.multiply(c));
  return p.equals(P.ZERO) ? null : p;
}

const KNOW = 'DeliveryBoard/EPHEMERAL/1';
export function proveKnowledge(priv: Hex, orderId: Hex): Hex {
  const r = scalar(priv);
  const R = P.BASE.multiply(r);
  const k = random();
  const c = challenge(KNOW, [orderId, enc(R), enc(P.BASE.multiply(k))]);
  return pack(c, mod(k + c * r));
}
export function verifyKnowledge(pub: Hex, orderId: Hex, proof: Hex): boolean {
  const R = point(pub);
  const p = unpack(proof);
  if (!R || !p) return false;
  const A = combine(P.BASE, p.z, R, p.c);
  return A !== null && challenge(KNOW, [orderId, enc(R), enc(A)]) === p.c;
}

const SHARED = 'DeliveryBoard/DLEQ/1';
export interface SharedProof { sharedPoint: Hex; proof: Hex }
/** The buyer's proof. `ephemeralPub` must come from a delivery whose proof of knowledge was checked. */
export function proveShared(buyerPriv: Hex, ephemeralPub: Hex, orderId: Hex): SharedProof {
  const R = point(ephemeralPub);
  if (!R) throw new Error('not a point');
  const b = scalar(buyerPriv);
  const B = P.BASE.multiply(b);
  const S = R.multiply(b);
  const k = random();
  const c = challenge(SHARED, [orderId, enc(B), enc(R), enc(S), enc(P.BASE.multiply(k)), enc(R.multiply(k))]);
  return { sharedPoint: enc(S), proof: pack(c, mod(k + c * b)) };
}
export function verifyShared(buyerPub: Hex, ephemeralPub: Hex, orderId: Hex, s: SharedProof): boolean {
  const [B, R, S] = [point(buyerPub), point(ephemeralPub), point(s.sharedPoint)];
  const p = unpack(s.proof);
  if (!B || !R || !S || !p) return false;
  const A1 = combine(P.BASE, p.z, B, p.c);
  const A2 = combine(R, p.z, S, p.c);
  return A1 !== null && A2 !== null && challenge(SHARED, [orderId, enc(B), enc(R), enc(S), enc(A1), enc(A2)]) === p.c;
}
export const xOf = (p: Hex): Uint8Array => hexToBytes(`0x${p.slice(4, 68)}`);
