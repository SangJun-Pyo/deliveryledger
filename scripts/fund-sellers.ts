// Sends 0.01 Sepolia ETH from the buyer to each seller wallet, as gas for the upstream transfer.
// Sepolia only. Shows the plan and waits for "yes". A seller that already holds 0.01 or more is skipped, so a rerun is safe.
//   pnpm fund:sellers
import { createInterface } from 'node:readline/promises';
import { createWalletClient, formatEther, http, publicActions } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { findRoot, loadEnv, redactSecrets, requireKey, type KeyName } from '@dl/shared';
import { FUND_AMOUNT, planFunding } from './lib/funding.ts';

const SELLERS: [string, KeyName][] = [['vendor-alpha', 'SELLER_ALPHA_PRIVATE_KEY'], ['vendor-beta', 'SELLER_BETA_PRIVATE_KEY'], ['vendor-gamma', 'SELLER_GAMMA_PRIVATE_KEY']];

async function main() {
  const env = loadEnv(findRoot());
  if (!env.PAYMENT_RPC_URL) throw new Error('PAYMENT_RPC_URL is not set');
  const account = privateKeyToAccount(requireKey('BUYER_PRIVATE_KEY'));
  const client = createWalletClient({ account, chain: sepolia, transport: http(env.PAYMENT_RPC_URL) }).extend(publicActions);
  const chainId = await client.getChainId();
  if (chainId !== sepolia.id) throw new Error(`PAYMENT_RPC_URL is chain ${chainId}; this script sends on Sepolia (${sepolia.id}) only`);

  // Pending balances and nonces: a transfer still in the mempool counts as done.
  const [balance, latest, pending, fees, sellers] = await Promise.all([
    client.getBalance({ address: account.address }),
    client.getTransactionCount({ address: account.address }),
    client.getTransactionCount({ address: account.address, blockTag: 'pending' }),
    client.estimateFeesPerGas(),
    Promise.all(SELLERS.map(async ([id, key]) => {
      const { address } = privateKeyToAccount(requireKey(key));
      return { id, address, balance: await client.getBalance({ address }) };
    })),
  ]);
  if (pending !== latest) throw new Error('The buyer has a pending transaction; wait until it is mined, then run again');
  const plan = planFunding({ buyer: account.address, balance, maxFeePerGas: fees.maxFeePerGas, sellers });

  console.log(`Sepolia, from buyer ${account.address} (${formatEther(balance)} ETH)`);
  for (const s of sellers) console.log(`  ${s.id.padEnd(13)} ${s.address}  has ${formatEther(s.balance)}  ${plan.send.includes(s) ? `send ${formatEther(FUND_AMOUNT)}` : 'skip'}`);
  if (!plan.send.length) return console.log('Nothing to send.');
  if (!process.stdin.isTTY) throw new Error('Needs an interactive terminal to confirm');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Type "yes" to send: ').finally(() => rl.close());
  if (answer.trim() !== 'yes') return console.log('Nothing was sent.');

  for (const s of plan.send) {
    const hash = await client.sendTransaction({ to: s.address, value: FUND_AMOUNT });
    console.log(`${s.id}: https://sepolia.etherscan.io/tx/${hash}`);
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (receipt.status !== 'success') throw new Error(`transfer to ${s.id} reverted`);
  }
  console.log('Done.');
}

main().catch((e) => {
  console.error(redactSecrets(`fund:sellers stopped: ${e?.shortMessage ?? e?.message ?? e}`));
  process.exitCode = 1;
});
