import { HspSchemaError, type ChainConfig, type Hex, type Protocol } from './types.ts';

/** Payments are testnet-only (spec §3): Sepolia, HSK testnet, Base Sepolia, Arbitrum Sepolia. */
export const TESTNET_CHAIN_IDS = new Set([11155111, 133, 84532, 421614]);

export interface UsableChain { network: string; chainId: number; tokenAddress: Hex; coin?: string; decimals?: number; paymentProtocol: Protocol }

/** Refuses to guess: a missing or ambiguous value stops the payment. */
export function requireUsableChain(c: ChainConfig): UsableChain {
  const { network, chainId, tokenAddress, paymentProtocol, coin, decimals } = c;
  if (network === undefined || chainId === undefined || tokenAddress === undefined || paymentProtocol === undefined) {
    const missing = Object.entries({ network, chainId, tokenAddress, paymentProtocol }).filter(([, v]) => v === undefined).map(([k]) => k);
    const several = c.ambiguous.length ? ` (several values for ${c.ambiguous.join(', ')})` : '';
    throw new HspSchemaError(
      `get_chain_config: could not determine ${missing.join(', ')}${several}. Inspect data/chain-config.json and adapt parseChainConfig.`,
    );
  }
  if (!TESTNET_CHAIN_IDS.has(chainId)) throw new HspSchemaError(`Chain ${chainId} is not an allowed testnet`);
  return { network, chainId, tokenAddress, paymentProtocol, coin, decimals };
}

export interface CartInput {
  orderId: string;
  chain: UsableChain;
  payTo: Hex;
  priceUsd: number;
  description: string;
  expiresAt: Date;
}

/**
 * Fitted to the live create_order description (12/2): supported_methods is the string https://www.x402.org/, x402Version 2,
 * network / chain_id / contract_address / coin from get_chain_config, pay_to is overwritten by the separate pay_to argument,
 * details.id becomes payment_request_id. merchant_authorization is deliberately absent (server side).
 */
export function buildCartMandate(i: CartInput): Record<string, unknown> {
  const amount = { currency: 'USD', value: i.priceUsd.toFixed(2) };
  if (Number(amount.value) !== i.priceUsd) throw new Error('priceUsd must have at most two decimals');
  return {
    contents: {
      id: i.orderId,
      user_cart_confirmation_required: true,
      cart_expiry: i.expiresAt.toISOString(),
      payment_request: {
        method_data: [{
          supported_methods: 'https://www.x402.org/',
          data: {
            x402Version: 2,
            network: i.chain.network,
            chain_id: i.chain.chainId,
            contract_address: i.chain.tokenAddress,
            pay_to: i.payTo,
            ...(i.chain.coin ? { coin: i.chain.coin } : {}),
          },
        }],
        details: {
          id: i.orderId,
          display_items: [{ label: i.description, amount }],
          total: { label: 'Total', amount },
        },
      },
    },
  };
}
