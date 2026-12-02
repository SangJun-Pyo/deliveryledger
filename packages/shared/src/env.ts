import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { address } from './schemas.ts';

export function findRoot(start = process.cwd()): string {
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    if (dirname(dir) === dir) throw new Error('Repo root (pnpm-workspace.yaml) not found');
  }
}

const envSchema = z.object({
  HSP_MODE: z.enum(['mcp', 'mock']).default('mcp'),
  HSP_MCP_URL: z.url().default('https://mcp-qa.hashkeymerchant.com/'),
  MERCHANT_NAME: z.literal('FinVibe').default('FinVibe'),
  APPROVAL_MODE: z.enum(['manual', 'policy']).default('manual'),
  PAY_ONCE_MAX_RAW: z.string().regex(/^\d+$/).default('1500000'),
  PAYMENT_RPC_URL: z.url().optional(),
  // get_chain_config lists every enabled network and token: pay with exactly this one (Circle faucet USDC on Sepolia).
  HSP_PAY_CHAIN_ID: z.coerce.number().int().positive().default(11155111),
  HSP_PAY_TOKEN: z.string().min(1).default('USDC'),
  UPSTREAM_WALLET: address.optional(),
  UPSTREAM_SHARE: z.coerce.number().gt(0).max(1).default(0.8),
  SLA_SECONDS: z.coerce.number().int().positive().default(60),
  GRACE_SEC: z.coerce.number().int().nonnegative().default(30),
  OUTFLOW_WINDOW_SEC: z.coerce.number().int().positive().default(600),
  LEDGER_URL: z.url().default('http://localhost:4000'),
  SELLER_URL: z.url().default('http://localhost:4100'),
  INGEST_TOKEN: z.string().min(16).optional(),
  SELLER_ALPHA_FAULT_RATE: z.coerce.number().min(0).max(1).default(0),
  SELLER_BETA_FAULT_RATE: z.coerce.number().min(0).max(1).default(0.1),
  SELLER_GAMMA_FAULT_RATE: z.coerce.number().min(0).max(1).default(0.5),
  FAULT_MODE: z.enum(['none', 'fail', 'timeout']).default('fail'),
  ANCHOR_CHAIN: z.enum(['hsk-testnet', 'hsk-mainnet']).default('hsk-testnet'),
  HSK_TESTNET_RPC: z.url().default('https://testnet.hsk.xyz'),
  HSK_MAINNET_RPC: z.url().optional(),
  HSK_TESTNET_EXPLORER: z.url().optional(),
  EVIDENCE_REGISTRY_ADDRESS: address.optional(),
  DELIVERY_BOARD_ADDRESS: address.optional(),
  RULE_VERSION: z.enum(['1', '2', '3']).default('3').transform(Number),
  REVEAL_WINDOW_SEC: z.coerce.number().int().positive().default(300),
  PAYMENT_WINDOW_SEC: z.coerce.number().int().positive().optional(),
  PUBLIC_URL: z.url().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default('claude-opus-5-5'),
});
export type Env = z.infer<typeof envSchema>;

/** Loads <root>/.env (existing process env wins). Empty values count as unset. */
export function loadEnv(root = findRoot()): Env {
  const file = join(root, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
  const cleaned = Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const parsed = envSchema.safeParse(cleaned);
  // Names only: a value could be a secret pasted into the wrong variable.
  if (!parsed.success) {
    throw new Error(`Invalid environment variable(s): ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  }
  return parsed.data;
}

export type KeyName =
  | 'BUYER_PRIVATE_KEY'
  | 'SELLER_ALPHA_PRIVATE_KEY'
  | 'SELLER_BETA_PRIVATE_KEY'
  | 'SELLER_GAMMA_PRIVATE_KEY'
  | 'OPERATOR_PRIVATE_KEY';

/** Returns a testnet key. Errors never contain the value. */
export function requireKey(name: KeyName): `0x${string}` {
  const raw = process.env[name]?.trim();
  if (!raw) throw new Error(`${name} is not set in .env (testnet keys only)`);
  const key = raw.startsWith('0x') ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${name} is not a 32-byte hex private key`);
  return key as `0x${string}`;
}

/** Replaces any configured private key or API key that slipped into a string. */
export function redactSecrets(text: string, env: Record<string, string | undefined> = process.env): string {
  let out = text;
  for (const [name, value] of Object.entries(env)) {
    if (!/(PRIVATE_KEY|API_KEY|INGEST_TOKEN)$/.test(name) || !value || value.trim().length < 16) continue;
    const bare = value.trim().replace(/^0x/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(bare, 'gi'), `[redacted:${name}]`);
  }
  return out;
}
