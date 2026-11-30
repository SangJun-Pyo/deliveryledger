import { isAddressEqual, parseAbiItem, parseEventLogs, type Address, type Hex, type PublicClient } from 'viem';
import type { Ledger } from './ledger.ts';

const TRANSFER = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');

export interface WatcherOptions {
  ledger: Ledger;
  client: Pick<PublicClient, 'getBlockNumber' | 'getLogs' | 'getBlock' | 'getTransactionReceipt'>;
  chainId: number;
  token: Address;
  sellers: Address[];
  /** Blocks to look back on first start. */
  lookback?: bigint;
  maxRange?: bigint;
  /** Stay this far behind the head: public RPC nodes lag, and the head may reorg. */
  confirmations?: bigint;
}

/** Reads ERC-20 Transfers leaving the seller wallets. The cursor survives restarts; failures are retried on the next tick. */
export class ChainWatcher {
  private readonly o: WatcherOptions;
  private running = false;
  constructor(o: WatcherOptions) {
    this.o = o;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const { ledger, client, token, sellers, chainId } = this.o;
      const key = `watch:${chainId}:${token.toLowerCase()}`;
      const head = (await client.getBlockNumber({ cacheTime: 0 })) - (this.o.confirmations ?? 2n);
      if (head < 0n) return;
      const saved = ledger.getMeta(key);
      const lookback = this.o.lookback ?? 50n;
      let from = saved !== null ? BigInt(saved) + 1n : head > lookback ? head - lookback : 0n;
      while (from <= head) {
        const limit = from + (this.o.maxRange ?? 500n) - 1n;
        const to = limit < head ? limit : head;
        const logs = await client.getLogs({ address: token, event: TRANSFER, args: { from: sellers }, fromBlock: from, toBlock: to, strict: true });
        for (const log of logs) {
          const block = await client.getBlock({ blockNumber: log.blockNumber });
          ledger.addTransfer({
            id: `${log.transactionHash}:${log.logIndex}`, from: log.args.from, to: log.args.to, token, amountRaw: String(log.args.value),
            txHash: log.transactionHash, blockTime: new Date(Number(block.timestamp) * 1000).toISOString(), simulated: false,
          });
        }
        ledger.setMeta(key, String(to));
        from = to + 1n;
      }
      for (const o of ledger.needReceived()) {
        if (!/^0x[0-9a-fA-F]{64}$/.test(o.tx)) continue;
        const receipt = await client.getTransactionReceipt({ hash: o.tx as Hex });
        const credits = parseEventLogs({ abi: [TRANSFER], logs: receipt.logs }).filter((l) => isAddressEqual(l.address, token) && isAddressEqual(l.args.to, o.payTo as Address));
        if (receipt.status === 'success' && credits.length) ledger.setReceived(o.id, credits.reduce((sum, l) => sum + l.args.value, 0n));
      }
    } finally {
      this.running = false;
    }
  }
}
