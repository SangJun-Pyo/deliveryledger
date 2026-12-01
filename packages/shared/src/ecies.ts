import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { bytesToHex, concatHex, hexToBytes, isAddressEqual, type Address, type Hex } from 'viem';
import { publicKeyToAddress } from 'viem/accounts';
import { proveKnowledge, proveShared, verifyKnowledge, verifyShared, xOf, type SharedProof } from './dleq.ts';

/**
 * Delivery ciphertext, format 2. Reproducible with any secp256k1 + HKDF + AES-GCM library:
 *
 *   0x02 | R: ephemeral public key (65 bytes, uncompressed) | proof of knowledge of its secret (64) | nonce (12) | AES-256-GCM ciphertext | tag (16)
 *
 *   shared = x coordinate of ECDH(ephemeral private key, buyer public key), 32 bytes
 *   key    = HKDF-SHA256(ikm = shared, salt = empty, info = utf8("DeliveryBoard/2") | orderId, 32 bytes)
 *   aad    = orderId (32 bytes)
 *   plaintext = UTF-8 canonical JSON (RFC 8785) of the payload
 */
const VERSION = 2;
const POK = 66;
const NONCE = POK + 64;
const BODY = NONCE + 12;
const INFO = new TextEncoder().encode('DeliveryBoard/2');

const pubOf = (priv: Uint8Array) => {
  const e = createECDH('secp256k1');
  e.setPrivateKey(priv);
  return e;
};
const keyFor = (shared: Uint8Array, orderId: Hex) => new Uint8Array(hkdfSync('sha256', shared, new Uint8Array(0), Buffer.concat([INFO, hexToBytes(orderId)]), 32));
const ecdh = (priv: Hex, pub: Hex): Uint8Array => pubOf(hexToBytes(priv)).computeSecret(hexToBytes(pub));

export function newEphemeralKey(): Hex {
  const e = createECDH('secp256k1');
  e.generateKeys();
  return `0x${e.getPrivateKey('hex').padStart(64, '0')}`;
}
export const publicKeyOf = (priv: Hex): Hex => bytesToHex(pubOf(hexToBytes(priv)).getPublicKey());
/** True when the uncompressed public key belongs to the address. */
export function pubKeyMatches(pub: Hex, address: Address): boolean {
  try {
    return /^0x04[0-9a-fA-F]{128}$/.test(pub) && isAddressEqual(publicKeyToAddress(pub), address);
  } catch {
    return false;
  }
}

export function encryptFor(buyerPubKey: Hex, orderId: Hex, plaintext: string, ephemeralPrivKey: Hex): Hex {
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFor(ecdh(ephemeralPrivKey, buyerPubKey), orderId), nonce);
  c.setAAD(hexToBytes(orderId));
  const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return concatHex([`0x0${VERSION}`, publicKeyOf(ephemeralPrivKey), proveKnowledge(ephemeralPrivKey, orderId), bytesToHex(nonce), bytesToHex(body), bytesToHex(c.getAuthTag())]);
}

function parts(ciphertext: Hex) {
  const b = hexToBytes(ciphertext);
  if (b.length < BODY + 16 || b[0] !== VERSION) throw new Error('not a format 2 ciphertext');
  return { eph: bytesToHex(b.subarray(1, POK)), pok: bytesToHex(b.subarray(POK, NONCE)), nonce: b.subarray(NONCE, BODY), body: b.subarray(BODY, b.length - 16), tag: b.subarray(b.length - 16) };
}
/** Anyone can check this from the ciphertext alone. A posting that fails cannot be a committed payload for this order. */
export function wellFormed(ciphertext: Hex, orderId: Hex): boolean {
  try {
    const p = parts(ciphertext);
    return verifyKnowledge(p.eph, orderId, p.pok);
  } catch {
    return false;
  }
}
function open(ciphertext: Hex, orderId: Hex, shared: Uint8Array): string {
  const p = parts(ciphertext);
  const d = createDecipheriv('aes-256-gcm', keyFor(shared, orderId), p.nonce);
  d.setAAD(hexToBytes(orderId));
  d.setAuthTag(p.tag);
  return Buffer.concat([d.update(p.body), d.final()]).toString('utf8');
}

/** The buyer's way in. Throws when the text was not encrypted to this buyer and order. */
export const decryptAsBuyer = (ciphertext: Hex, orderId: Hex, buyerPrivKey: Hex): string => open(ciphertext, orderId, ecdh(buyerPrivKey, parts(ciphertext).eph));
/** Anyone's way in, once the seller has published the ephemeral key. */
export const decryptWithRevealedKey = (ciphertext: Hex, orderId: Hex, ephemeralPrivKey: Hex, buyerPubKey: Hex): string => open(ciphertext, orderId, ecdh(ephemeralPrivKey, buyerPubKey));
/** Anyone's way in, once the buyer has published the shared point. Check the proof first. */
export const decryptWithSharedPoint = (ciphertext: Hex, orderId: Hex, sharedPoint: Hex): string => open(ciphertext, orderId, xOf(sharedPoint));

/** Whether a revealed key is the one this ciphertext was made with. */
export function revealedKeyMatches(ciphertext: Hex, ephemeralPrivKey: Hex): boolean {
  try {
    return parts(ciphertext).eph === publicKeyOf(ephemeralPrivKey);
  } catch {
    return false;
  }
}
/** Refuses malformed postings: their R could be tied to another delivery, which the shared point would open. */
export function proveDecryption(ciphertext: Hex, orderId: Hex, buyerPrivKey: Hex): SharedProof {
  if (!wellFormed(ciphertext, orderId)) throw new Error('malformed posting: no proof is needed, and none is made');
  return proveShared(buyerPrivKey, parts(ciphertext).eph, orderId);
}
export function decryptionProofValid(ciphertext: Hex, orderId: Hex, buyerPubKey: Hex, s: SharedProof): boolean {
  return wellFormed(ciphertext, orderId) && verifyShared(buyerPubKey, parts(ciphertext).eph, orderId, s);
}
