// Erc20Forwarder against a stub JSON-RPC server (no chain involved).
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, erc20Abi, parseTransaction, recoverTransactionAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { parseStatus } from '@dl/hsp';
import { Erc20Forwarder } from '../src/index.ts';

const seller = privateKeyToAccount(generatePrivateKey());
const token = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238';
const upstream = privateKeyToAccount(generatePrivateKey()).address;
const payer = privateKeyToAccount(generatePrivateKey()).address;
const tx = `0x${'c'.repeat(64)}` as Hex;
const zero = `0x${'0'.repeat(64)}`;

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = undefined;
});

const log = (address: string, to: Hex, value: bigint) => ({
  address, data: encodeAbiParameters([{ type: 'uint256' }], [value]),
  topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from: payer, to } }),
  blockNumber: '0x10', blockHash: zero, transactionHash: tx, transactionIndex: '0x0', logIndex: '0x0', removed: false,
});

async function rpc(logs: unknown[], o: { status?: string; chainId?: string } = {}) {
  const sent: Hex[] = [];
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const one = (m: { id: number; method: string; params: any[] }) => {
        const r: Record<string, unknown> = {
          eth_chainId: o.chainId ?? '0xaa36a7', eth_blockNumber: '0x20', eth_getTransactionCount: '0x5', eth_estimateGas: '0xea60',
          eth_maxPriorityFeePerGas: '0x3b9aca00', eth_gasPrice: '0x3b9aca00', eth_call: `${zero.slice(0, -1)}1`,
          eth_getBlockByNumber: { number: '0x20', baseFeePerGas: '0x3b9aca00', timestamp: '0x1', transactions: [], gasLimit: '0x1c9c380', gasUsed: '0x0' },
          eth_getTransactionReceipt: {
            transactionHash: tx, blockHash: zero, blockNumber: '0x10', status: o.status ?? '0x1', logs, from: payer, to: token, type: '0x2',
            transactionIndex: '0x0', gasUsed: '0x1', cumulativeGasUsed: '0x1', effectiveGasPrice: '0x1', contractAddress: null, logsBloom: '0x',
          },
        };
        if (m.method === 'eth_sendRawTransaction') { sent.push(m.params[0]); return { jsonrpc: '2.0', id: m.id, result: `0x${'d'.repeat(64)}` }; }
        return m.method in r ? { jsonrpc: '2.0', id: m.id, result: r[m.method] } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `no ${m.method}` } };
      };
      const msg = JSON.parse(raw);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(Array.isArray(msg) ? msg.map(one) : one(msg)));
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const rpcUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { sent, f: new Erc20Forwarder({ rpcUrl, chainId: 11155111, token, upstream, share: 0.8 }) };
}
const paid = (t: string | undefined = tx, status = 'payment-safe') => parseStatus({ payment: { status, tx_signature: t } }, false);

describe('Erc20Forwarder', () => {
  it('signs a transfer of 80% of what the seller actually received', async () => {
    const { f, sent } = await rpc([log(token, seller.address, 1_000_001n), log(token, payer, 7n), log(payer, seller.address, 9_000_000n)]);
    const r = await f.forward({ payment: paid(), priceUsd: 1, seller });
    expect(r).toMatchObject({ txHash: `0x${'d'.repeat(64)}`, receivedRaw: '1000001', amountRaw: '800000', simulated: false });
    const t = parseTransaction(sent[0] as `0x02${string}`);
    expect(t).toMatchObject({ chainId: 11155111, to: token.toLowerCase(), nonce: 5 });
    expect(decodeFunctionData({ abi: erc20Abi, data: t.data! })).toEqual({ functionName: 'transfer', args: [upstream, 800_000n] });
    expect(await recoverTransactionAddress({ serializedTransaction: sent[0] as `0x02${string}` })).toBe(seller.address);
  });
  it.each<[string, () => ReturnType<typeof rpc>, ReturnType<typeof paid>]>([
    ['nothing received', () => rpc([log(token, payer, 5n)]), paid()],
    ['reverted', () => rpc([log(token, seller.address, 5n)], { status: '0x0' }), paid()],
    ['wrong chain', () => rpc([log(token, seller.address, 5n)], { chainId: '0x1' }), paid()],
    ['no tx hash', () => rpc([]), paid('')],
    ['not settled', () => rpc([]), paid(tx, 'payment-included')],
  ])('sends nothing: %s', async (_n, make, payment) => {
    const { f, sent } = await make();
    await expect(f.forward({ payment, priceUsd: 1, seller })).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});
