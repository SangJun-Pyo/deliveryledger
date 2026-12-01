import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { bytesToHex, concatHex, hexToBytes, isAddressEqual, type Address, type Hex } from 'viem';
import { publicKeyToAddress } from 'viem/accounts';

/**
 * Delivery ciphertext, format 1. Reproducible with any secp256k1 + HKDF + AES-GCM library:
 *
 *   0x01 | ephemeral public key (65 bytes, uncompressed) | nonce (12) | AES-256-GCM ciphertext | tag (16)
 *
 *   shared = x coordinate of ECDH(ephemeral private key, buyer public key), 32 bytes
 *   key    = HKDF-SHA256(ikm = shared, salt = empty, info = utf8("DeliveryBoard/1") | orderId, 32 bytes)
 *   aad    = orderId (32 bytes)
 *   plaintext = UTF-8 canonical JSON (RFC 8785) of the payload
 */
const VERSION = 1;
const HEADER = 1 + 65 + 12;
const INFO = new TextEncoder().encode('DeliveryBoard/1');

const pubOf = (priv: Uint8Array) => {
  const e = createECDH('secp256k1');
  e.setPrivateKey(priv);
  return e;
};
function keyFor(priv: Uint8Array, pub: Uint8Array, orderId: Hex): Uint8Array {
  const shared = pubOf(priv).computeSecret(pub);
  return new Uint8Array(hkdfSync('sha256', shared, new Uint8Array(0), Buffer.concat([INFO, hexToBytes(orderId)]), 32));
}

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
  const priv = hexToBytes(ephemeralPrivKey);
  const nonce = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFor(priv, hexToBytes(buyerPubKey), orderId), nonce);
  c.setAAD(hexToBytes(orderId));
  const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return concatHex([`0x0${VERSION}`, bytesToHex(pubOf(priv).getPublicKey()), bytesToHex(nonce), bytesToHex(body), bytesToHex(c.getAuthTag())]);
}

function parts(ciphertext: Hex) {
  const b = hexToBytes(ciphertext);
  if (b.length < HEADER + 16 || b[0] !== VERSION) throw new Error('not a format 1 ciphertext');
  return { eph: b.subarray(1, 66), nonce: b.subarray(66, HEADER), body: b.subarray(HEADER, b.length - 16), tag: b.subarray(b.length - 16) };
}
function open(ciphertext: Hex, orderId: Hex, priv: Uint8Array, pub: Uint8Array): string {
  const p = parts(ciphertext);
  const d = createDecipheriv('aes-256-gcm', keyFor(priv, pub, orderId), p.nonce);
  d.setAAD(hexToBytes(orderId));
  d.setAuthTag(p.tag);
  return Buffer.concat([d.update(p.body), d.final()]).toString('utf8');
}
/** The buyer's way in. Throws when the text was not encrypted to this buyer and order. */
export const decryptAsBuyer = (ciphertext: Hex, orderId: Hex, buyerPrivKey: Hex): string => open(ciphertext, orderId, hexToBytes(buyerPrivKey), parts(ciphertext).eph);
/** Anyone's way in, once the seller has published the ephemeral key. */
export const decryptWithRevealedKey = (ciphertext: Hex, orderId: Hex, ephemeralPrivKey: Hex, buyerPubKey: Hex): string => open(ciphertext, orderId, hexToBytes(ephemeralPrivKey), hexToBytes(buyerPubKey));
/** Whether a revealed key is the one this ciphertext was made with. */
export function revealedKeyMatches(ciphertext: Hex, ephemeralPrivKey: Hex): boolean {
  try {
    return bytesToHex(parts(ciphertext).eph) === publicKeyOf(ephemeralPrivKey);
  } catch {
    return false;
  }
}
