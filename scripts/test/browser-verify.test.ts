import { describe, expect, it } from 'vitest';
import { keccak256 } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { canonicalJson, encryptFor, hashCanonical, newEphemeralKey, orderIdOf, proveDecryption, publicKeyOf, verifyPublicly, type BoardPayload } from '@dl/shared';
import { checkEvents } from '../../apps/dashboard/lib/verify.ts';

const key = generatePrivateKey();
const buyer = privateKeyToAccount(key).address;
const buyerPubKey = publicKeyOf(key);
const flowId = 'flow-1';
const id = orderIdOf(flowId);
const now = Math.floor(Date.now() / 1000);
const terms = { sku: 'fx-quote:USD-KES', sellerId: 's1', requestHash: hashCanonical({ from: 'USD', to: 'KES', amount: 500 }), buyerPubKey };
const payload: BoardPayload = {
  from: 'USD', to: 'KES', amount: 500, sku: terms.sku, sellerId: 's1', requestHash: terms.requestHash, rate: 129.4, recipientGets: 64700,
  quotedAt: new Date(now * 1000).toISOString(), validUntil: new Date((now + 3600) * 1000).toISOString(), source: 't', nonce: `0x${'ab'.repeat(32)}`,
};
const commitment = hashCanonical(payload);

function world(content: unknown, o: { proofKey?: `0x${string}`; by?: 'proof' | 'reveal' | 'none'; flow?: string; revealKey?: `0x${string}`; mangle?: (c: `0x${string}`) => `0x${string}` } = {}) {
  const eph = newEphemeralKey();
  const sealed = encryptFor(buyerPubKey, id, typeof content === 'string' ? content : canonicalJson(content), eph);
  const ciphertext = o.mangle ? o.mangle(sealed) : sealed;
  const by = o.by ?? 'proof';
  const shared = by === 'proof' ? proveDecryption(sealed, id, o.proofKey ?? key) : undefined;
  const reveal = by === 'reveal' ? (o.revealKey ?? eph) : undefined;
  const events = {
    committed: { orderId: id, buyer, commitment }, delivered: { orderId: id, ciphertext, ciphertextHash: keccak256(ciphertext), at: BigInt(now) },
    proof: shared ? { orderId: id, ...shared } : null, reveal: reveal ? { orderId: id, ephemeralPrivKey: reveal } : null,
  };
  const server = verifyPublicly({ orderId: id, ciphertext, buyer, buyerPubKey, commitment, terms, deliveredAt: now, ...(shared ? { shared } : {}), ...(reveal ? { ephemeralPrivKey: reveal } : {}) });
  return { events, server };
}
const browser = (events: any, over = {}) => checkEvents({ flowId, terms, ...over }, events);

describe('browser verifier agrees with the server verifier', () => {
  it.each([
    ['honest, proof', payload, {}], ['honest, reveal', payload, { by: 'reveal' as const }], ['garbage, proof', { note: 'x' }, {}], ['garbage, reveal', { note: 'x' }, { by: 'reveal' as const }],
    ['other rate', { ...payload, rate: 130, recipientGets: 65000 }, {}], ['bad total', { ...payload, recipientGets: 1 }, {}], ['not json', 'hello', {}],
  ])('%s', async (_n, content, o) => {
    const { events, server } = world(content, o);
    const r = await browser(events);
    expect(server.valid).toBe(true);
    expect(r.match).toBe(server.commitmentMatch && server.schemaValid);
    expect(r.payload).toEqual(server.payload);
  });
  it.each([
    ['wrong proof key', { proofKey: generatePrivateKey() }], ['wrong revealed key', { by: 'reveal' as const, revealKey: newEphemeralKey() }], ['nothing opened', { by: 'none' as const }],
  ])('decides nothing: %s', async (_n, o) => {
    const { events, server } = world(payload, o);
    expect(server.valid).toBe(false);
    expect(await browser(events)).toMatchObject({ match: null, payload: null });
  });
  it('malformed posting', async () => {
    const { events, server } = world(payload, { mangle: (c) => `0x02${'00'.repeat(1)}${c.slice(6)}` });
    expect(server.by).toBe('malformed posting');
    expect((await browser(events)).match).toBe(false);
  });
  it('another order or another buyer', async () => {
    const { events } = world(payload);
    expect((await browser(events, { flowId: 'flow-2' })).match).toBeNull();
    expect((await browser(events, { terms: { ...terms, buyerPubKey: publicKeyOf(generatePrivateKey()) } })).match).toBeNull();
    expect((await browser(events, { terms: { ...terms, buyerPubKey: '0x12' } })).match).toBeNull();
  });
});
