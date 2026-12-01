import { describe, expect, it } from 'vitest';
import { keccak256, stringToBytes } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  MemoryBoard, canonicalJson, checkPayload, commitTyped, createLane, decryptAsBuyer, decryptWithRevealedKey, decryptWithSharedPoint, decryptionProofValid, encryptFor, hashCanonical, proveDecryption, proveKnowledge, proveShared, proofTyped, signProof, verifyKnowledge, verifyShared, wellFormed, newEphemeralKey, orderIdOf, pubKeyMatches,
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
    expect(ct.slice(0, 4)).toBe('0x02');
    expect(`0x${ct.slice(4, 4 + 130)}`).toBe(publicKeyOf(eph));
    expect((ct.length - 2) / 2).toBe(1 + 65 + 64 + 12 + Buffer.byteLength(canonicalJson(payload)) + 16);
  });
  it('stays closed for others, other orders, edits and other keys', () => {
    expect(() => decryptAsBuyer(ct, id, generatePrivateKey())).toThrow();
    expect(() => decryptAsBuyer(ct, orderIdOf('flow-2'), buyerKey)).toThrow();
    expect(() => decryptAsBuyer(`${ct.slice(0, -2)}${ct.endsWith('00') ? '01' : '00'}` as `0x${string}`, id, buyerKey)).toThrow();
    expect(() => decryptAsBuyer('0x02', id, buyerKey)).toThrow(/format/);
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
  it('confirms an honest delivery', () => expect(check(payload)).toMatchObject({ by: 'seller reveal', valid: true, decrypted: true, commitmentMatch: true, schemaValid: true, reasons: [], payload }));
  it('shows a payload that is not the committed one', () => expect(check({ ...payload, rate: 130, recipientGets: 65000 })).toMatchObject({ commitmentMatch: false, schemaValid: true }));
  it('shows garbage', () => {
    expect(check({ hello: 1 })).toMatchObject({ decrypted: true, commitmentMatch: false, schemaValid: false });
    expect(check('not json')).toMatchObject({ valid: true, decrypted: false, commitmentMatch: false });
  });
  it('shows a ciphertext made for somebody else', () => expect(check(payload, { pub: publicKeyOf(generatePrivateKey()) })).toMatchObject({ valid: true, decrypted: false, commitmentMatch: false }));
  it('refuses a wrong key and a foreign public key', () => {
    expect(check(payload, { eph: newEphemeralKey() })).toMatchObject({ valid: false, commitmentMatch: false });
    expect(check(payload, { buyerPubKey: publicKeyOf(generatePrivateKey()) })).toMatchObject({ commitmentMatch: false });
  });
});

describe('buyer decryption proof', () => {
  const eph = newEphemeralKey();
  const ct = encryptFor(buyerPubKey, id, canonicalJson({ hello: 'garbage' }), eph);
  const s = proveDecryption(ct, id, buyerKey);
  const R = publicKeyOf(eph);
  const base = { orderId: id, ciphertext: ct, buyer: buyer.address, buyerPubKey, commitment: hashCanonical(payload), terms, deliveredAt: now };
  it('holds, and opens the delivery with the exact KDF used for encryption', () => {
    expect(decryptionProofValid(ct, id, buyerPubKey, s)).toBe(true);
    expect(decryptWithSharedPoint(ct, id, s.sharedPoint)).toBe(decryptAsBuyer(ct, id, buyerKey));
    expect(decryptWithSharedPoint(ct, id, s.sharedPoint)).toBe(decryptWithRevealedKey(ct, id, eph, buyerPubKey));
    expect(verifyPublicly({ ...base, shared: s })).toMatchObject({ by: 'buyer proof', valid: true, decrypted: true, commitmentMatch: false, schemaValid: false, payload: { hello: 'garbage' } });
  });
  it('round-trips for many keys', () => {
    for (let n = 0; n < 25; n++) {
      const [b, e] = [generatePrivateKey(), newEphemeralKey()];
      const c = encryptFor(publicKeyOf(b), id, 'x', e);
      const p = proveDecryption(c, id, b);
      expect(decryptionProofValid(c, id, publicKeyOf(b), p)).toBe(true);
      expect(decryptWithSharedPoint(c, id, p.sharedPoint)).toBe('x');
    }
  });
  it('can also confirm an honest delivery', () => {
    const good = encryptFor(buyerPubKey, id, canonicalJson(payload), eph);
    expect(verifyPublicly({ ...base, ciphertext: good, shared: proveDecryption(good, id, buyerKey) })).toMatchObject({ valid: true, commitmentMatch: true, schemaValid: true });
  });
  it('fails for another order', () => {
    const id2 = orderIdOf('flow-2');
    expect(decryptionProofValid(ct, id2, buyerPubKey, s)).toBe(false);
    expect(decryptionProofValid(encryptFor(buyerPubKey, id2, 'x', eph), id2, buyerPubKey, s)).toBe(false);
  });
  it('fails for a tampered or foreign S, proof and key', () => {
    const otherS = proveDecryption(encryptFor(buyerPubKey, id, 'x', newEphemeralKey()), id, buyerKey);
    for (const bad of [{ ...s, sharedPoint: otherS.sharedPoint }, otherS, { ...s, sharedPoint: R }, { ...s, proof: otherS.proof }, { ...s, proof: `0x${'00'.repeat(64)}` as const }, { ...s, proof: '0x12' as const }, { ...s, sharedPoint: `0x04${'11'.repeat(64)}` as const }]) {
      expect(decryptionProofValid(ct, id, buyerPubKey, bad)).toBe(false);
      expect(verifyPublicly({ ...base, shared: bad })).toMatchObject({ valid: false, decrypted: false });
    }
    // -S has the same x coordinate and would give the same key; the proof still pins S itself.
    const y = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn - BigInt(`0x${s.sharedPoint.slice(68)}`);
    expect(decryptionProofValid(ct, id, buyerPubKey, { ...s, sharedPoint: `${s.sharedPoint.slice(0, 68)}${y.toString(16).padStart(64, '0')}` as `0x${string}` })).toBe(false);
    expect(decryptionProofValid(ct, id, publicKeyOf(generatePrivateKey()), s)).toBe(false);
  });
  it('fails when made with the wrong buyer key', () => expect(decryptionProofValid(ct, id, buyerPubKey, proveDecryption(ct, id, generatePrivateKey()))).toBe(false));
  it('a wrong proof does not block a seller reveal, and the other way round', () => {
    const bad = proveShared(generatePrivateKey(), R, id);
    expect(verifyPublicly({ ...base, shared: bad, ephemeralPrivKey: eph })).toMatchObject({ by: 'seller reveal', valid: true });
    expect(verifyPublicly({ ...base, shared: s, ephemeralPrivKey: newEphemeralKey() })).toMatchObject({ by: 'buyer proof', valid: true });
  });
  it('does not carry the buyer key', () => expect(s.sharedPoint + s.proof).not.toContain(buyerKey.slice(2)));
});

describe('proof of knowledge of the ephemeral key', () => {
  const eph = newEphemeralKey();
  const R = publicKeyOf(eph);
  const ct = encryptFor(buyerPubKey, id, 'secret of order 1', eph);
  const put = (c: string, at: number, v: string) => `0x${c.slice(2, 2 + at * 2)}${v.slice(2)}${c.slice(2 + at * 2 + v.length - 2)}` as `0x${string}`;
  it('is bound to key and order', () => {
    expect(wellFormed(ct, id)).toBe(true);
    expect(verifyKnowledge(R, orderIdOf('flow-2'), proveKnowledge(eph, id))).toBe(false);
    expect(verifyKnowledge(publicKeyOf(newEphemeralKey()), id, proveKnowledge(eph, id))).toBe(false);
  });
  it('a buyer makes no proof for an R copied from another delivery, so that delivery stays closed', () => {
    const id2 = orderIdOf('attack');
    const own = encryptFor(buyerPubKey, id2, 'garbage', newEphemeralKey());
    const copied = put(own, 1, R); // R of order 1, without knowing its secret
    const replayed = put(copied, 66, `0x${ct.slice(2 + 66 * 2, 2 + 130 * 2)}`); // with the proof of order 1
    for (const c of [copied, replayed]) {
      expect(wellFormed(c, id2)).toBe(false);
      expect(() => proveDecryption(c, id2, buyerKey)).toThrow(/malformed/);
      expect(verifyPublicly({ orderId: id2, ciphertext: c, buyer: buyer.address, buyerPubKey, commitment: hashCanonical(payload), terms, deliveredAt: now })).toMatchObject({ by: 'malformed posting', valid: true, commitmentMatch: false });
    }
  });
  it.each(['0x', '0x02', '0x1234', `0x02${'00'.repeat(200)}`])('malformed: %s', (c) => {
    expect(wellFormed(c as `0x${string}`, id)).toBe(false);
    expect(() => proveDecryption(c as `0x${string}`, id, buyerKey)).toThrow(/malformed/);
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
    const m = { orderId: id, ...proveDecryption(ciphertext, id, buyerKey) };
    await expect(b.prove(m, await signProof(seller, b, m))).rejects.toThrow('BadSignature');
    const proofSig = await signProof(buyer, b, m);
    expect(await signedBy(buyer.address, proofTyped(b, { ...m, orderId: orderIdOf('x') }), proofSig)).toBe(false);
    await b.prove(m, proofSig);
    await expect(b.prove(m, proofSig)).rejects.toThrow('AlreadyProven');
    expect((await b.scan(null)).events.map((e) => e.kind)).toEqual(['committed', 'delivered', 'revealed', 'proved']);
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
