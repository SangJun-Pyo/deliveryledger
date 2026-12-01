/** Only these names may leave this machine. UPSTREAM_PRIVATE_KEY is recovery-only and must never be listed here. */
export const SERVER_ENV = [
  'HSP_MODE', 'HSP_MCP_URL', 'MERCHANT_NAME', 'APPROVAL_MODE', 'PAY_ONCE_MAX_RAW',
  'BUYER_PRIVATE_KEY', 'SELLER_ALPHA_PRIVATE_KEY', 'SELLER_BETA_PRIVATE_KEY', 'SELLER_GAMMA_PRIVATE_KEY', 'OPERATOR_PRIVATE_KEY',
  'UPSTREAM_WALLET', 'UPSTREAM_SHARE', 'PAYMENT_RPC_URL',
  'HSK_TESTNET_RPC', 'HSK_MAINNET_RPC', 'HSK_TESTNET_EXPLORER', 'ANCHOR_CHAIN', 'EVIDENCE_REGISTRY_ADDRESS', 'DELIVERY_BOARD_ADDRESS', 'PUBLIC_URL', 'PUBLIC_HOST',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'INGEST_TOKEN',
  'SLA_SECONDS', 'GRACE_SEC', 'OUTFLOW_WINDOW_SEC', 'RULE_VERSION', 'REVEAL_WINDOW_SEC', 'PAYMENT_WINDOW_SEC', 'FAULT_MODE', 'SELLER_ALPHA_FAULT_RATE', 'SELLER_BETA_FAULT_RATE', 'SELLER_GAMMA_FAULT_RATE',
];
export const isSecret = (name: string) => /(PRIVATE_KEY|API_KEY|TOKEN)$/.test(name);

export interface ServerEnv { text: string; sent: string[]; empty: string[]; withheld: string[] }

/** Errors name variables, never values. HSP_MODE comes from the caller, so a local edit cannot switch the server to real HSP. */
export function buildServerEnv(local: Record<string, string | undefined>, mode: 'mock' | 'mcp'): ServerEnv {
  const source: Record<string, string | undefined> = { ...local, HSP_MODE: mode };
  const value = (n: string) => source[n]?.trim() ?? '';
  const sent = SERVER_ENV.filter((n) => value(n));
  // Compose interpolates $ and treats quotes, # and spaces specially: refuse instead of sending something that parses differently.
  const odd = sent.filter((n) => /[$"'`#\s\\]/.test(value(n)));
  if (odd.length) throw new Error(`Unsupported characters in: ${odd.join(', ')}`);
  const missing = ['BUYER_PRIVATE_KEY', 'SELLER_ALPHA_PRIVATE_KEY', 'SELLER_BETA_PRIVATE_KEY', 'SELLER_GAMMA_PRIVATE_KEY', 'INGEST_TOKEN'].filter((n) => !sent.includes(n));
  if (missing.length) throw new Error(`Not set in .env: ${missing.join(', ')}`);
  return {
    text: sent.map((n) => `${n}=${value(n)}\n`).join(''), sent,
    empty: SERVER_ENV.filter((n) => !value(n)), withheld: Object.keys(local).filter((n) => !SERVER_ENV.includes(n)),
  };
}
