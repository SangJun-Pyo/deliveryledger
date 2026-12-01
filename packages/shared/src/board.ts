import { keccak256, parseAbi, recoverTypedDataAddress, stringToBytes, isAddressEqual, type Address, type Hex, type LocalAccount } from 'viem';
import { z } from 'zod';
import { hashCanonical } from './canonical.ts';
import { decryptWithRevealedKey, pubKeyMatches, revealedKeyMatches } from './ecies.ts';
import { hash32, quoteRequestSchema, timestamp, type Terms } from './schemas.ts';

export const boardAbi = parseAbi([
  'event Committed(bytes32 indexed orderId, address indexed seller, address indexed buyer, bytes32 commitment, uint64 deliverBy)',
  'event Delivered(bytes32 indexed orderId, bytes ciphertext, bytes32 ciphertextHash, uint64 at, bool late)',
  'event KeyRevealed(bytes32 indexed orderId, bytes32 ephemeralPrivKey)',
  'function orders(bytes32) view returns (address seller, address buyer, bytes32 commitment, uint64 deliverBy, uint64 committedAt, uint64 deliveredAt, bytes32 ciphertextHash, bool revealed)',
  'function commit(bytes32 orderId, address seller, address buyer, bytes32 commitment, uint64 deliverBy, bytes sellerSig)',
  'function deliver(bytes32 orderId, bytes ciphertext, bytes sellerSig)',
  'function revealKey(bytes32 orderId, bytes32 ephemeralPrivKey, bytes sellerSig)',
  'error BadSignature()', 'error BadInput()', 'error AlreadyCommitted()', 'error NotCommitted()', 'error AlreadyDelivered()', 'error NotDelivered()', 'error AlreadyRevealed()',
]);

export const orderIdOf = (flowId: string): Hex => keccak256(stringToBytes(flowId));

export interface BoardDomain { chainId: number; address: Address }
export interface CommitMsg { orderId: Hex; seller: Address; buyer: Address; commitment: Hex; deliverBy: number }
export interface DeliverMsg { orderId: Hex; ciphertext: Hex }
export interface RevealMsg { orderId: Hex; ephemeralPrivKey: Hex }

const domainOf = (d: BoardDomain) => ({ name: 'DeliveryBoard', version: '1', chainId: d.chainId, verifyingContract: d.address }) as const;
export const commitTyped = (d: BoardDomain, m: CommitMsg) => ({
  domain: domainOf(d), primaryType: 'Commit' as const,
  types: { Commit: [{ name: 'orderId', type: 'bytes32' }, { name: 'seller', type: 'address' }, { name: 'buyer', type: 'address' }, { name: 'commitment', type: 'bytes32' }, { name: 'deliverBy', type: 'uint64' }] } as const,
  message: { ...m, deliverBy: BigInt(m.deliverBy) },
});
export const deliverTyped = (d: BoardDomain, m: DeliverMsg) => ({
  domain: domainOf(d), primaryType: 'Deliver' as const,
  types: { Deliver: [{ name: 'orderId', type: 'bytes32' }, { name: 'ciphertextHash', type: 'bytes32' }] } as const,
  message: { orderId: m.orderId, ciphertextHash: keccak256(m.ciphertext) },
});
export const revealTyped = (d: BoardDomain, m: RevealMsg) => ({
  domain: domainOf(d), primaryType: 'RevealKey' as const,
  types: { RevealKey: [{ name: 'orderId', type: 'bytes32' }, { name: 'ephemeralPrivKey', type: 'bytes32' }] } as const,
  message: { orderId: m.orderId, ephemeralPrivKey: m.ephemeralPrivKey },
});
export const signCommit = (a: LocalAccount, d: BoardDomain, m: CommitMsg): Promise<Hex> => a.signTypedData(commitTyped(d, m));
export const signDeliver = (a: LocalAccount, d: BoardDomain, m: DeliverMsg): Promise<Hex> => a.signTypedData(deliverTyped(d, m));
export const signReveal = (a: LocalAccount, d: BoardDomain, m: RevealMsg): Promise<Hex> => a.signTypedData(revealTyped(d, m));

type Typed = ReturnType<typeof commitTyped> | ReturnType<typeof deliverTyped> | ReturnType<typeof revealTyped>;
export async function signedBy(signer: Address, typed: Typed, signature: Hex): Promise<boolean> {
  try {
    return isAddressEqual(await recoverTypedDataAddress({ ...(typed as ReturnType<typeof commitTyped>), signature }), signer);
  } catch {
    return false; // malformed signature
  }
}

export interface BoardOrder { seller: Address; buyer: Address; commitment: Hex; deliverBy: number; committedAt: number; deliveredAt: number; ciphertextHash: Hex; revealed: boolean }
interface Seen { orderId: Hex; tx: Hex | null; /** Block time, unix seconds. */ at: number }
export type BoardEvent =
  | (Seen & { kind: 'committed'; seller: Address; buyer: Address; commitment: Hex; deliverBy: number })
  | (Seen & { kind: 'delivered'; ciphertext: Hex; ciphertextHash: Hex; late: boolean })
  | (Seen & { kind: 'revealed'; ephemeralPrivKey: Hex });

export interface BoardReader extends BoardDomain {
  /** True for the in-memory board used offline. */
  readonly simulated: boolean;
  head(): Promise<number>;
  order(orderId: Hex): Promise<BoardOrder | null>;
  delivered(orderId: Hex, fromBlock: number): Promise<Extract<BoardEvent, { kind: 'delivered' }> | null>;
  /** Events up to a block that is unlikely to change, and the time of that block. */
  scan(fromBlock: number | null): Promise<{ events: BoardEvent[]; next: number; seenUntil: number }>;
}
export interface BoardRelay extends BoardReader {
  commit(m: CommitMsg, sig: Hex): Promise<BoardEvent>;
  deliver(m: DeliverMsg, sig: Hex): Promise<BoardEvent>;
  reveal(m: RevealMsg, sig: Hex): Promise<BoardEvent>;
}

/** What the seller commits to before payment. Bound to one order by the signed on-chain commitment; the nonce keeps it unguessable. */
export const boardPayloadSchema = quoteRequestSchema.extend({
  sku: z.string().min(1), sellerId: z.string().min(1), requestHash: hash32,
  rate: z.number().positive(), recipientGets: z.number().positive(),
  quotedAt: timestamp, validUntil: timestamp, source: z.string(), nonce: hash32,
});
export type BoardPayload = z.infer<typeof boardPayloadSchema>;

/** Every reason the payload is not what the terms promised. Uses public inputs only; whether the rate is a good one is not checked. */
export function checkPayload(payload: unknown, terms: Pick<Terms, 'sku' | 'sellerId' | 'requestHash'>, deliveredAtMs: number): string[] {
  const parsed = boardPayloadSchema.safeParse(payload);
  if (!parsed.success) return [`malformed: ${parsed.error.issues.map((i) => i.path.join('.') || 'body').join(', ')}`];
  const p = parsed.data;
  const bad: string[] = [];
  if (p.sku !== terms.sku) bad.push('sku mismatch');
  if (p.sellerId !== terms.sellerId) bad.push('seller mismatch');
  if (p.requestHash !== terms.requestHash || hashCanonical({ from: p.from, to: p.to, amount: p.amount }) !== terms.requestHash) bad.push('request mismatch');
  if (Math.abs(p.recipientGets - p.amount * p.rate) > 0.011) bad.push('recipientGets is not amount x rate');
  if (Date.parse(p.validUntil) <= deliveredAtMs) bad.push('quote expired on delivery');
  return bad;
}

export interface PublicCheck { keyMatches: boolean; decrypted: boolean; payload: unknown; payloadHash: Hex | null; commitmentMatch: boolean; schemaValid: boolean; reasons: string[] }
/** Opens a delivery with a revealed key and checks it against the pre-payment commitment. No private key of anyone is needed. */
export function verifyPublicly(i: { orderId: Hex; ciphertext: Hex; ephemeralPrivKey: Hex; buyer: Address; buyerPubKey: Hex; commitment: Hex; terms: Pick<Terms, 'sku' | 'sellerId' | 'requestHash'>; deliveredAt: number }): PublicCheck {
  const out: PublicCheck = { keyMatches: revealedKeyMatches(i.ciphertext, i.ephemeralPrivKey), decrypted: false, payload: null, payloadHash: null, commitmentMatch: false, schemaValid: false, reasons: [] };
  if (!pubKeyMatches(i.buyerPubKey, i.buyer)) return { ...out, reasons: ['buyer public key does not belong to the buyer address'] };
  if (!out.keyMatches) return { ...out, reasons: ['the revealed key is not the one this ciphertext was made with'] };
  try {
    out.payload = JSON.parse(decryptWithRevealedKey(i.ciphertext, i.orderId, i.ephemeralPrivKey, i.buyerPubKey));
    out.decrypted = true;
  } catch {
    return { ...out, reasons: ['the ciphertext does not decrypt to JSON for this buyer'] };
  }
  out.payloadHash = hashCanonical(out.payload);
  out.commitmentMatch = out.payloadHash === i.commitment.toLowerCase();
  out.reasons = [...(out.commitmentMatch ? [] : ['payload hash is not the committed one']), ...checkPayload(out.payload, i.terms, i.deliveredAt * 1000)];
  out.schemaValid = checkPayload(out.payload, i.terms, i.deliveredAt * 1000).length === 0;
  return out;
}
