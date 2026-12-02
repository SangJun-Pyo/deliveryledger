// Read-only: health + tool list + get_chain_config. Creates no orders. Makes one attempt and never retries.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRoot, loadEnv, redactSecrets } from '@dl/shared';
import { McpHspClient, jsonlLogger, requireUsableChain } from '@dl/hsp';

async function main() {
  const root = findRoot();
  const env = loadEnv(root);
  if (env.HSP_MODE !== 'mcp') throw new Error('hsp:check talks to the real HSP; set HSP_MODE=mcp');
  const data = join(root, 'data');
  mkdirSync(data, { recursive: true });
  const client = new McpHspClient({ url: env.HSP_MCP_URL, merchantName: env.MERCHANT_NAME, pay: { chainId: env.HSP_PAY_CHAIN_ID, symbol: env.HSP_PAY_TOKEN }, log: jsonlLogger(join(data, 'hsp-log.jsonl')), rawDir: join(data, 'hsp-raw') });
  try {
    console.log('health:', JSON.stringify(await client.health()));
    const tools = await client.toolSchemas();
    writeFileSync(join(data, 'hsp-tools.json'), JSON.stringify(tools, null, 2));
    console.log(`tools (${tools.length}): ${tools.map((t) => t.name).join(', ')}`);
    const config = await client.getChainConfig();
    writeFileSync(join(data, 'chain-config.json'), JSON.stringify({ savedAt: new Date().toISOString(), ...config }, null, 2));
    console.log('get_chain_config:', JSON.stringify(config.raw, null, 2));
    console.log('usable:', JSON.stringify(requireUsableChain(config)));
    console.log('Saved data/hsp-tools.json and data/chain-config.json');
  } finally {
    await client.close();
  }
}

main().catch((e) => {
  const cause = e?.cause?.code ? ` (${e.cause.code})` : '';
  console.error(redactSecrets(`hsp:check failed: ${e?.message ?? e}${cause}`));
  console.error('If the IP allowlist is not confirmed yet, stop here; do not rerun in a loop.');
  process.exitCode = 1;
});
