import { describe, expect, it } from 'vitest';
import { keccak256, stringToBytes } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  MemoryBoard, canonicalJson, checkPayload, commitTyped, createLane, decryptAsBuyer, decryptWithRevealedKey, encryptFor, hashCanonical, newEphemeralKey, orderIdOf, pubKeyMatches,
  publicKeyOf, revealedKeyMatches, signCommit, signDeliver, signReveal, signedBy, verifyPublicly, type BoardPayload,
} from '../src/index.ts';

const buyerKey = generatePrivateKey();
const buyer = privateKeyToAccount(buyerKey);
const buyerPubKey = publicKeyOf(buyerKey);
const seller = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const id = orderIdOf('flow-1');
const now = Math.floor(Date.now() / 1000);
const terms = { sku: 'fx-quote:USD-KES', sellerId: 's1', requestHash: hashCanonical({ from: 'USD', to: 'KES', amount: 500 }) };
const payload: BoardPayload = {
  from: 'USD', to: 'KES', amount: 500, ...terms, rate: 129.4, recipientGets: 64700, quotedAt: new Date(now * 1000).toISOString(),
  validUntil: new Date((now + 3600) * 1000).toISOString(), source: 't', nonce: `0x${'ab'.repeat(32)}`,
};

describe('ciphertext', () => {
  const eph = newEphemeralKey();
  const ct = encryptFor(buyerPubKey, id, canonicalJson(payload), eph);
  it('opens for the buyer, and for anyone with the revealed key', () => {
    expect(JSON.parse(decryptAsBuyer(ct, id, buyerKey))).toEqual(payload);
    expect(JSON.parse(decryptWithRevealedKey(ct, id, eph, buyerPubKey))).toEqual(payload);
    expect(revealedKeyMatches(ct, eph)).toBe(true);
  });
  it('has the documented layout', () => {
    expect(ct.slice(0, 4)).toBe('0x01');
    expect(`0x${ct.slice(4, 4 + 130)}`).toBe(publicKeyOf(eph));
    expect((ct.length - 2) / 2).toBe(1 + 65 + 12 + Buffer.byteLength(canonicalJson(payload)) + 16);
  });
  it('stays closed for others, other orders, edits and other keys', () => {
    expect(() => decryptAsBuyer(ct, id, generatePrivateKey())).toThrow();
    expect(() => decryptAsBuyer(ct, orderIdOf('flow-2'), buyerKey)).toThrow();
    expect(() => decryptAsBuyer(`${ct.slice(0, -2)}${ct.endsWith('00') ? '01' : '00'}` as `0x${string}`, id, buyerKey)).toThrow();
    expect(() => decryptAsBuyer('0x01', id, buyerKey)).toThrow(/format/);
    expect(revealedKeyMatches(ct, newEphemeralKey())).toBe(false);
    expect(revealedKeyMatches('0x', eph)).toBe(false);
  });
  it('checks that a public key belongs to an address', () => {
    expect(pubKeyMatches(buyerPubKey, buyer.address)).toBe(true);
    expect(pubKeyMatches(buyerPubKey, other.address)).toBe(false);
    expect(pubKeyMatches('0x1234', buyer.address)).toBe(false);
  });
});

describe('payload check', () => {
  it('accepts the committed kind of payload', () => expect(checkPayload(payload, terms, now * 1000)).toEqual([]));
  it.each([
    ['malformed', { rate: -1 }], ['sku', { sku: 'x' }], ['seller', { sellerId: 's2' }], ['request', { amount: 5 }], ['request', { requestHash: hashCanonical(1) }],
    ['recipientGets', { recipientGets: 1 }], ['expired', { validUntil: new Date(now * 1000).toISOString() }],
  ])('rejects: %s', (word, over) => expect(checkPayload({ ...payload, ...over }, terms, now * 1000).join()).toContain(word));
});

describe('public verifier', () => {
  const check = (content: unknown, over: { eph?: `0x${string}`; buyerPubKey?: `0x${string}`; pub?: `0x${string}` } = {}) => {
    const eph = newEphemeralKey();
    const ciphertext = encryptFor(over.pub ?? buyerPubKey, id, typeof content === 'string' ? content : canonicalJson(content), eph);
    return verifyPublicly({ orderId: id, ciphertext, ephemeralPrivKey: over.eph ?? eph, buyer: buyer.address, buyerPubKey: over.buyerPubKey ?? buyerPubKey, commitment: hashCanonical(payload), terms, deliveredAt: now });
  };
  it('confirms an honest delivery', () => expect(check(payload)).toMatchObject({ keyMatches: true, decrypted: true, commitmentMatch: true, schemaValid: true, reasons: [], payload }));
  it('shows a payload that is not the committed one', () => expect(check({ ...payload, rate: 130, recipientGets: 65000 })).toMatchObject({ commitmentMatch: false, schemaValid: true }));
  it('shows garbage', () => {
    expect(check({ hello: 1 })).toMatchObject({ decrypted: true, commitmentMatch: false, schemaValid: false });
    expect(check('not json')).toMatchObject({ keyMatches: true, decrypted: false, commitmentMatch: false });
  });
  it('shows a ciphertext made for somebody else', () => expect(check(payload, { pub: publicKeyOf(generatePrivateKey()) })).toMatchObject({ keyMatches: true, decrypted: false, commitmentMatch: false }));
  it('refuses a wrong key and a foreign public key', () => {
    expect(check(payload, { eph: newEphemeralKey() })).toMatchObject({ keyMatches: false, commitmentMatch: false });
    expect(check(payload, { buyerPubKey: publicKeyOf(generatePrivateKey()) })).toMatchObject({ commitmentMatch: false });
  });
});

describe('offline board follows the contract rules', () => {
  const msg = { orderId: id, seller: seller.address, buyer: buyer.address, commitment: hashCanonical(payload), deliverBy: now + 100 };
  it('needs the seller signature, in order, once', async () => {
    let clock = now * 1000;
    const b = new MemoryBoard(() => clock);
    const ciphertext = encryptFor(buyerPubKey, id, 'x', newEphemeralKey());
    const deliverSig = await signDeliver(seller, b, { orderId: id, ciphertext });
    await expect(b.deliver({ orderId: id, ciphertext }, deliverSig)).rejects.toThrow('NotCommitted');
    await expect(b.commit(msg, await signCommit(other, b, msg))).rejects.toThrow('BadSignature');
    const sig = await signCommit(seller, b, msg);
    await b.commit(msg, sig);
    await expect(b.commit(msg, sig)).rejects.toThrow('AlreadyCommitted');
    const eph = newEphemeralKey();
    const revealSig = await signReveal(seller, b, { orderId: id, ephemeralPrivKey: eph });
    await expect(b.reveal({ orderId: id, ephemeralPrivKey: eph }, revealSig)).rejects.toThrow('NotDelivered');
    clock += 101_000;
    expect(await b.deliver({ orderId: id, ciphertext }, deliverSig)).toMatchObject({ late: true, ciphertextHash: keccak256(ciphertext), tx: null });
    await expect(b.deliver({ orderId: id, ciphertext }, deliverSig)).rejects.toThrow('AlreadyDelivered');
    await b.reveal({ orderId: id, ephemeralPrivKey: eph }, revealSig);
    await expect(b.reveal({ orderId: id, ephemeralPrivKey: eph }, revealSig)).rejects.toThrow('AlreadyRevealed');
    expect((await b.scan(null)).events.map((e) => e.kind)).toEqual(['committed', 'delivered', 'revealed']);
  });
  it('signatures are bound to chain, contract and fields', async () => {
    const d = { chainId: 133, address: other.address };
    const sig = await signCommit(seller, d, msg);
    expect(await signedBy(seller.address, commitTyped(d, msg), sig)).toBe(true);
    for (const x of [commitTyped({ ...d, chainId: 177 }, msg), commitTyped({ ...d, address: buyer.address }, msg), commitTyped(d, { ...msg, deliverBy: 1 })]) expect(await signedBy(seller.address, x, sig)).toBe(false);
    expect(await signedBy(seller.address, commitTyped(d, msg), '0x12')).toBe(false);
  });
  it('orderId is keccak256 of the flow id', () => expect(id).toBe(keccak256(stringToBytes('flow-1'))));
});

describe('lane', () => {
  it('keeps order and survives failures', async () => {
    const lane = createLane();
    const seen: number[] = [];
    const a = lane(async () => { await new Promise((r) => setTimeout(r, 20)); seen.push(1); });
    const b = lane(async () => { seen.push(2); throw new Error('x'); });
    const c = lane(async () => { seen.push(3); });
    await Promise.all([a, expect(b).rejects.toThrow('x'), c]);
    expect(seen).toEqual([1, 2, 3]);
  });
});
