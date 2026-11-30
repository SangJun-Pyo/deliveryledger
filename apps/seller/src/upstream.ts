import { createWalletClient, decodeEventLog, erc20Abi, http, isAddressEqual, publicActions, type Address, type Hex, type LocalAccount } from 'viem';
import { SETTLED, type PaymentStatus } from '@dl/hsp';

export interface ForwardInput { payment: PaymentStatus; priceUsd: number; seller: LocalAccount }
export interface ForwardResult { txHash: Hex | null; amountRaw: string; receivedRaw: string; to: string; token: string; simulated: boolean }

export interface UpstreamForwarder {
  forward(i: ForwardInput): Promise<ForwardResult>;
}

const bps = (share: number) => BigInt(Math.round(share * 10_000));

/** Mock mode: records the intent, moves nothing, invents no hash. */
export class SimulatedForwarder implements UpstreamForwarder {
  private readonly share: number;
  constructor(share: number) {
    this.share = share;
  }
  async forward(i: ForwardInput): Promise<ForwardResult> {
    const received = BigInt(Math.round(i.priceUsd * 1e6));
    return {
      txHash: null, simulated: true, to: 'simulated-upstream', token: 'simulated-token',
      receivedRaw: String(received), amountRaw: String((received * bps(this.share)) / 10_000n),
    };
  }
}

export interface Erc20ForwarderOptions { rpcUrl: string; chainId: number; token: Address; upstream: Address; share: number }

/** Forwards a share of what the settlement tx actually delivered on-chain; never guesses the amount. */
export class Erc20Forwarder implements UpstreamForwarder {
  private readonly o: Erc20ForwarderOptions;
  constructor(o: Erc20ForwarderOptions) {
    this.o = o;
  }

  async forward({ payment, seller }: ForwardInput): Promise<ForwardResult> {
    const { o } = this;
    if (!payment.status || !SETTLED.has(payment.status)) throw new Error('payment is not settled');
    if (!payment.txHash || !/^0x[0-9a-fA-F]{64}$/.test(payment.txHash)) throw new Error('settlement tx hash unavailable');
    const chain = {
      id: o.chainId, name: `chain-${o.chainId}`,
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [o.rpcUrl] } },
    };
    const client = createWalletClient({ account: seller, chain, transport: http(o.rpcUrl) }).extend(publicActions);
    if ((await client.getChainId()) !== o.chainId) throw new Error('PAYMENT_RPC_URL is on a different chain than get_chain_config');
    const receipt = await client.waitForTransactionReceipt({ hash: payment.txHash as Hex, timeout: 60_000 });
    if (receipt.status !== 'success') throw new Error('settlement tx reverted');
    let received = 0n;
    for (const log of receipt.logs) {
      if (!isAddressEqual(log.address, o.token)) continue;
      try {
        const ev = decodeEventLog({ abi: erc20Abi, eventName: 'Transfer', data: log.data, topics: log.topics });
        if (isAddressEqual(ev.args.to, seller.address)) received += ev.args.value;
      } catch { /* another event of the token */ }
    }
    if (received === 0n) throw new Error('settlement tx moved no token to the seller wallet');
    const amount = (received * bps(o.share)) / 10_000n;
    const txHash = await client.writeContract({ address: o.token, abi: erc20Abi, functionName: 'transfer', args: [o.upstream, amount] });
    return { txHash, amountRaw: String(amount), receivedRaw: String(received), to: o.upstream, token: o.token, simulated: false };
  }
}
