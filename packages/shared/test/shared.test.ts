import { describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { canonicalJson, hashCanonical, redactSecrets, requireKey, signCanonical, verifyCanonical } from '../src/index.ts';

describe('canonical JSON', () => {
  it('sorts keys recursively and uses RFC 8785 numbers', () => {
    expect(canonicalJson({ b: 1.0, a: { d: 1e21, c: 'é' } })).toBe('{"a":{"c":"é","d":1e+21},"b":1}');
  });
  it('is order independent and value sensitive', () => {
    expect(hashCanonical({ a: 1, b: 2 })).toBe(hashCanonical({ b: 2, a: 1 }));
    expect(hashCanonical({ a: 1 })).not.toBe(hashCanonical({ a: 2 }));
  });
  it('rejects values JSON cannot hold', () => {
    expect(() => canonicalJson(undefined)).toThrow();
    expect(() => canonicalJson({ a: NaN })).toThrow();
  });
});

describe('signatures', () => {
  it('verifies only the right signer and payload', async () => {
    const a = privateKeyToAccount(generatePrivateKey());
    const b = privateKeyToAccount(generatePrivateKey());
    const sig = await signCanonical(a, { x: 1 });
    expect(await verifyCanonical(a.address, { x: 1 }, sig)).toBe(true);
    expect(await verifyCanonical(b.address, { x: 1 }, sig)).toBe(false);
    expect(await verifyCanonical(a.address, { x: 2 }, sig)).toBe(false);
    expect(await verifyCanonical(a.address, { x: 1 }, '0x1234')).toBe(false);
  });
});

describe('secrets', () => {
  it('redacts keys with or without prefix', () => {
    const key = generatePrivateKey();
    const out = redactSecrets(`a ${key} b ${key.slice(2).toUpperCase()}`, { BUYER_PRIVATE_KEY: key });
    expect(out.toLowerCase()).not.toContain(key.slice(2));
  });
  it('does not echo a malformed key', () => {
    process.env.BUYER_PRIVATE_KEY = 'super-secret-typo';
    try {
      requireKey('BUYER_PRIVATE_KEY');
      expect.unreachable();
    } catch (e) {
      expect(String(e)).toContain('BUYER_PRIVATE_KEY');
      expect(String(e)).not.toContain('super-secret');
    } finally {
      delete process.env.BUYER_PRIVATE_KEY;
    }
  });
});
