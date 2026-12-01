/**
 * Public verifier that runs in the visitor's browser. It reads the transactions from the chain itself and does not ask our
 * server for anything: receipts -> events -> proof -> key -> plaintext -> hash against the pre-payment commitment.
 * Written separately from packages/shared on purpose; scripts/test/browser-verify.test.ts checks that both agree.
 */
import { secp256k1 } from '@noble/curves/secp256k1';
import canonicalize from 'canonicalize';
import { bytesToHex, concatHex, hexToBytes, keccak256, parseAbi, parseEventLogs, stringToBytes, stringToHex, type Hex, type Log } from 'viem';
import { publicKeyToAddress } from 'viem/utils';

const abi = parseAbi([
  'event Committed(bytes32 indexed orderId, address indexed seller, address indexed buyer, bytes32 commitment, uint64 deliverBy)',
  'event Delivered(bytes32 indexed orderId, bytes ciphertext, bytes32 ciphertextHash, uint64 at, bool late)',
  'event KeyRevealed(bytes32 indexed orderId, bytes32 ephemeralPrivKey)',
  'event DecryptionProof(bytes32 indexed orderId, bytes sharedPoint, bytes proof)',
]);
const P = secp256k1.ProjectivePoint;
const N = secp256k1.CURVE.n;
type Point = InstanceType<typeof P>;

function point(h: Hex): Point | null {
  if (!/^0x04[0-9a-f]{128}$/i.test(h)) return null;
  try {
    const p = P.fromHex(h.slice(2));
    p.assertValidity();
    return p;
  } catch {
    return null;
  }
}
const enc = (p: Point): Hex => bytesToHex(p.toRawBytes(false));
function response(proof: Hex): [bigint, bigint] | null {
  if (!/^0x[0-9a-f]{128}$/i.test(proof)) return null;
  const c = BigInt(`0x${proof.slice(2, 66)}`);
  const z = BigInt(`0x${proof.slice(66)}`);
  return c > 0n && c < N && z > 0n && z < N ? [c, z] : null;
}
const challenge = (domain: string, parts: Hex[]) => BigInt(keccak256(concatHex([stringToHex(domain), ...parts]))) % N;
const back = (X: Point, z: bigint, Y: Point, c: bigint) => {
  const p = X.multiply(z).subtract(Y.multiply(c));
  return p.equals(P.ZERO) ? null : p;
};

function split(ct: Hex) {
  const b = hexToBytes(ct);
  if (b.length < 158 || b[0] !== 2) return null;
  return { R: bytesToHex(b.subarray(1, 66)), pok: bytesToHex(b.subarray(66, 130)), nonce: b.slice(130, 142), sealed: b.slice(142) };
}
function knowsKey(R: Hex, orderId: Hex, pok: Hex): boolean {
  const p = point(R);
  const s = response(pok);
  if (!p || !s) return false;
  const A = back(P.BASE, s[1], p, s[0]);
  return A !== null && challenge('DeliveryBoard/EPHEMERAL/1', [orderId, enc(p), enc(A)]) === s[0];
}
function sharedPointProven(Bh: Hex, Rh: Hex, Sh: Hex, orderId: Hex, proof: Hex): boolean {
  const [B, R, S, s] = [point(Bh), point(Rh), point(Sh), response(proof)];
  if (!B || !R || !S || !s) return false;
  const A1 = back(P.BASE, s[1], B, s[0]);
  const A2 = back(R, s[1], S, s[0]);
  return A1 !== null && A2 !== null && challenge('DeliveryBoard/DLEQ/1', [orderId, enc(B), enc(R), enc(S), enc(A1), enc(A2)]) === s[0];
}
async function decrypt(x: Uint8Array, orderId: Hex, nonce: Uint8Array, sealed: Uint8Array): Promise<string> {
  const id = hexToBytes(orderId);
  const buf = (u: Uint8Array) => new Uint8Array(u).buffer as ArrayBuffer;
  const ikm = await crypto.subtle.importKey('raw', buf(x), 'HKDF', false, ['deriveBits']);
  const info = new Uint8Array([...stringToBytes('DeliveryBoard/2'), ...id]);
  const key = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new ArrayBuffer(0), info: buf(info) }, ikm, 256), 'AES-GCM', false, ['decrypt']);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf(nonce), additionalData: buf(id) }, key, buf(sealed)));
}

export interface VerifyTerms { sku: string; sellerId: string; requestHash: string; buyerPubKey: string }
export interface VerifyInput { rpcUrl: string; chainId: number; board: string; flowId: string; terms: VerifyTerms; txs: { commit: string; delivery: string; proof?: string | null; reveal?: string | null } }
export interface VerifyEvents {
  committed: { orderId: Hex; buyer: Hex; commitment: Hex }; delivered: { orderId: Hex; ciphertext: Hex; ciphertextHash: Hex; at: bigint };
  proof: { orderId: Hex; sharedPoint: Hex; proof: Hex } | null; reveal: { orderId: Hex; ephemeralPrivKey: Hex } | null;
}
export interface Line { ok: boolean; text: string }
export interface VerifyResult { lines: Line[]; payload: unknown; match: boolean | null }

function schemaProblems(p: any, t: VerifyTerms, deliveredMs: number): string[] {
  const bad: string[] = [];
  const num = (v: unknown) => typeof v === 'number' && v > 0;
  if (typeof p !== 'object' || p === null) return ['not an object'];
  const missing = ['from', 'to', 'amount', 'sku', 'sellerId', 'requestHash', 'rate', 'recipientGets', 'quotedAt', 'validUntil', 'source', 'nonce'].filter((k) => p[k] === undefined);
  if (missing.length) return [`missing: ${missing.join(', ')}`];
  if (!num(p.amount) || !num(p.rate) || !num(p.recipientGets)) bad.push('numbers are not positive');
  if (p.sku !== t.sku || p.sellerId !== t.sellerId) bad.push('another product or seller');
  if (p.requestHash !== t.requestHash || keccak256(stringToBytes(canonicalize({ from: p.from, to: p.to, amount: p.amount })!)) !== t.requestHash) bad.push('another request');
  if (Math.abs(p.recipientGets - p.amount * p.rate) > 0.011) bad.push('recipientGets is not amount x rate');
  if (!(Date.parse(p.validUntil) > deliveredMs)) bad.push('expired on delivery');
  return bad;
}

/** All checks on events that were already read from the chain. */
export async function checkEvents(i: { flowId: string; terms: VerifyTerms }, e: VerifyEvents): Promise<VerifyResult> {
  const orderId = keccak256(stringToBytes(i.flowId));
  const lines: Line[] = [];
  const add = (ok: boolean, yes: string, no: string) => { lines.push({ ok, text: ok ? yes : no }); return ok; };
  const out = (match: boolean | null, payload: unknown = null): VerifyResult => ({ lines, payload, match });
  const ids = [e.committed, e.delivered, ...(e.proof ? [e.proof] : []), ...(e.reveal ? [e.reveal] : [])];
  if (!add(ids.every((x) => x.orderId === orderId) && keccak256(e.delivered.ciphertext) === e.delivered.ciphertextHash, 'Commitment and ciphertext read from HSK Chain belong to this order', 'The chain records do not belong to this order')) return out(null);
  let buyerOk = false;
  try { buyerOk = publicKeyToAddress(i.terms.buyerPubKey as Hex).toLowerCase() === e.committed.buyer.toLowerCase(); } catch { /* malformed key */ }
  if (!add(buyerOk, 'Buyer public key belongs to the buyer in the commitment', 'Buyer public key does not belong to the buyer')) return out(null);
  const c = split(e.delivered.ciphertext);
  if (!c || !knowsKey(c.R, orderId, c.pok)) {
    add(false, '', 'The posting is malformed: nobody can open it');
    return out(false);
  }
  add(true, 'Seller proved knowledge of its one-time key for this order', '');
  let x: Uint8Array | null = null;
  if (e.proof && sharedPointProven(i.terms.buyerPubKey as Hex, c.R, e.proof.sharedPoint, orderId, e.proof.proof)) {
    x = hexToBytes(e.proof.sharedPoint).slice(1, 33);
    add(true, 'Buyer proof holds: this is what the ciphertext decrypts to', '');
  } else if (e.reveal && bytesToHex(secp256k1.getPublicKey(hexToBytes(e.reveal.ephemeralPrivKey), false)) === c.R) {
    x = secp256k1.getSharedSecret(hexToBytes(e.reveal.ephemeralPrivKey), hexToBytes(i.terms.buyerPubKey as Hex), false).slice(1, 33);
    add(true, 'The key revealed by the seller belongs to this ciphertext', '');
  } else {
    add(false, '', e.proof || e.reveal ? 'The proof or revealed key does not hold' : 'Nobody has opened this delivery publicly');
    return out(null);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(await decrypt(x, orderId, c.nonce, c.sealed));
  } catch {
    add(false, '', 'It does not decrypt to JSON for this buyer');
    return out(false);
  }
  const match = add(keccak256(stringToBytes(canonicalize(payload)!)) === e.committed.commitment, 'Payload hash matches the commitment made before payment', 'Payload hash does not match the commitment made before payment');
  const problems = schemaProblems(payload, i.terms, Number(e.delivered.at) * 1000);
  const fits = add(problems.length === 0, 'Payload fits the terms', `Payload does not fit the terms (${problems.join('; ')})`);
  return out(match && fits, payload);
}

async function receipts(rpcUrl: string, hashes: string[]): Promise<{ status: string; logs: Log[] }[]> {
  const call = async (method: string, params: unknown[]) => {
    const res = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return ((await res.json()) as { result: any }).result;
  };
  return Promise.all(hashes.map(async (h) => {
    const r = await call('eth_getTransactionReceipt', [h]);
    if (!r || r.status !== '0x1') throw new Error('a transaction is missing on the chain');
    return r;
  }));
}

export async function verifyOnchain(i: VerifyInput): Promise<VerifyResult> {
  const hashes = [i.txs.commit, i.txs.delivery, i.txs.proof, i.txs.reveal].filter((h): h is string => !!h);
  const logs = (await receipts(i.rpcUrl, hashes)).flatMap((r) => r.logs).filter((l) => l.address.toLowerCase() === i.board.toLowerCase());
  const events = parseEventLogs({ abi, logs, strict: true });
  const find = <T extends (typeof events)[number]['eventName']>(n: T) => (events.find((e) => e.eventName === n)?.args ?? null) as any;
  const [committed, delivered] = [find('Committed'), find('Delivered')];
  if (!committed || !delivered) throw new Error('the contract events are missing on the chain');
  return checkEvents(i, { committed, delivered, proof: find('DecryptionProof'), reveal: find('KeyRevealed') });
}
