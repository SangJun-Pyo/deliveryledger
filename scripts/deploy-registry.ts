// Deploys EvidenceRegistry to ANCHOR_CHAIN. Mainnet needs an explicit --mainnet. Run `pnpm build:contracts` first.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWalletClient, formatEther, http, publicActions, type Abi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { findRoot, loadEnv, redactSecrets, requireKey } from '@dl/shared';
import { anchorRpc } from './lib/services.ts';

async function main() {
  const root = findRoot();
  const env = loadEnv(root);
  const mainnetFlag = process.argv.includes('--mainnet');
  if ((env.ANCHOR_CHAIN === 'hsk-mainnet') !== mainnetFlag) {
    throw new Error(mainnetFlag ? '--mainnet given but ANCHOR_CHAIN is hsk-testnet' : 'ANCHOR_CHAIN is hsk-mainnet: pass --mainnet to confirm');
  }
  if (env.EVIDENCE_REGISTRY_ADDRESS) throw new Error(`EVIDENCE_REGISTRY_ADDRESS is already set (${env.EVIDENCE_REGISTRY_ADDRESS}); clear it to deploy another`);
  const file = join(root, 'contracts', 'out', 'EvidenceRegistry.sol', 'EvidenceRegistry.json');
  if (!existsSync(file)) throw new Error('Run pnpm build:contracts first');
  const artifact = JSON.parse(readFileSync(file, 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
  const { chainId, rpcUrl } = anchorRpc(env);
  const account = privateKeyToAccount(requireKey('OPERATOR_PRIVATE_KEY'));
  const chain = { id: chainId, name: env.ANCHOR_CHAIN, nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } };
  const client = createWalletClient({ account, chain, transport: http(rpcUrl) }).extend(publicActions);
  const actual = await client.getChainId();
  if (actual !== chainId) throw new Error(`RPC reports chain ${actual}, expected ${chainId}`);
  console.log(`operator ${account.address}, balance ${formatEther(await client.getBalance({ address: account.address }))} HSK, chain ${chainId}`);
  const hash = await client.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object });
  console.log(`deploy tx ${hash}`);
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('deployment reverted');
  console.log(`EVIDENCE_REGISTRY_ADDRESS=${receipt.contractAddress}`);
}

main().catch((e) => {
  console.error(redactSecrets(`deploy:registry stopped: ${e?.shortMessage ?? e?.message ?? e}`));
  process.exitCode = 1;
});
