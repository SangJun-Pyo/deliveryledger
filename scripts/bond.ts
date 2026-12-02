// Seller bond compensation (addendum B4, "not posted by deadline" only) on HSK testnet, with the test token DLBOND.
//   pnpm bond deploy                         DLBond + SellerBond(board, grace), mint, deposit a bond for every seller
//   pnpm bond cover --run DIR --case T2      operator attests the case's payment and reserves 1 DLBOND (prints the payment label)
//   pnpm bond claim --run DIR --case T2      anyone may claim; the contract decides from the board record alone
// Everything lands in apps/dashboard/lib/bond.json (read by the site). Uses the operator wallet: stop the lab first.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { createWalletClient, formatEther, getAddress, http, keccak256, parseEther, publicActions, stringToBytes, type Abi, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { findRoot, loadEnv, orderIdOf, redactSecrets, requireKey } from '@dl/shared';

const GRACE = 30; // the ledger's default GRACE_SEC on the server and in the hero
const BOND_PER_SELLER = parseEther('10');
const COVER = parseEther('1');
const SELLER_KEYS = ['SELLER_ALPHA_PRIVATE_KEY', 'SELLER_BETA_PRIVATE_KEY', 'SELLER_GAMMA_PRIVATE_KEY'] as const;

interface BondFile {
  chainId: number; token: Address; bond: Address; board: Address; grace: number; deployTxs: Record<string, Hex>;
  cases: { name: string; run: string; flowId: string; orderId: Hex; buyer: Address; seller: Address; amount: string; simulatedPayment: boolean; paymentRef: Hex; coverTx: Hex; claimTx?: Hex; claimedAt?: string }[];
}

async function main() {
  const { positionals, values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), allowPositionals: true, options: { run: { type: 'string' }, case: { type: 'string', default: 'T2' } } });
  const cmd = positionals[0];
  const root = findRoot();
  const env = loadEnv(root);
  if (env.ANCHOR_CHAIN !== 'hsk-testnet') throw new Error('the bond demo runs on HSK testnet only');
  if (!env.DELIVERY_BOARD_ADDRESS) throw new Error('DELIVERY_BOARD_ADDRESS is not set');
  const account = privateKeyToAccount(requireKey('OPERATOR_PRIVATE_KEY'));
  const chain = { id: 133, name: 'hsk-testnet', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [env.HSK_TESTNET_RPC] } } };
  const client = createWalletClient({ account, chain, transport: http(env.HSK_TESTNET_RPC) }).extend(publicActions);
  if ((await client.getChainId()) !== 133) throw new Error('HSK_TESTNET_RPC is not chain 133');
  const art = (name: string) => JSON.parse(readFileSync(join(root, 'contracts', 'out', 'SellerBond.sol', `${name}.json`), 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
  const file = join(root, 'apps', 'dashboard', 'lib', 'bond.json');
  const sent = async (label: string, hash: Hex) => {
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`${label} reverted: ${hash}`);
    console.log(`${label}: ${hash}`);
    return r;
  };

  if (cmd === 'deploy') {
    if (existsSync(file)) throw new Error('apps/dashboard/lib/bond.json exists: already deployed');
    console.log(`operator ${account.address}, ${formatEther(await client.getBalance({ address: account.address }))} HSK`);
    const token = art('DLBond');
    const bond = art('SellerBond');
    const t1 = await client.deployContract({ abi: token.abi, bytecode: token.bytecode.object });
    const tokenAddr = getAddress((await sent('DLBond deployed', t1)).contractAddress!);
    const t2 = await client.deployContract({ abi: bond.abi, bytecode: bond.bytecode.object, args: [tokenAddr, env.DELIVERY_BOARD_ADDRESS, GRACE] });
    const bondAddr = getAddress((await sent('SellerBond deployed', t2)).contractAddress!);
    const total = BOND_PER_SELLER * BigInt(SELLER_KEYS.length);
    const t3 = await client.writeContract({ address: tokenAddr, abi: token.abi, functionName: 'mint', args: [account.address, total] });
    await sent('minted DLBOND to the operator', t3);
    const t4 = await client.writeContract({ address: tokenAddr, abi: token.abi, functionName: 'approve', args: [bondAddr, total] });
    await sent('approved', t4);
    const deployTxs: Record<string, Hex> = { DLBond: t1, SellerBond: t2, mint: t3, approve: t4 };
    for (const k of SELLER_KEYS) {
      const seller = privateKeyToAccount(requireKey(k)).address;
      const h = await client.writeContract({ address: bondAddr, abi: bond.abi, functionName: 'depositFor', args: [seller, BOND_PER_SELLER] });
      await sent(`bond for ${seller}`, h);
      deployTxs[`deposit ${k.split('_')[1]!.toLowerCase()}`] = h;
    }
    const out: BondFile = { chainId: 133, token: tokenAddr, bond: bondAddr, board: getAddress(env.DELIVERY_BOARD_ADDRESS), grace: GRACE, deployTxs, cases: [] };
    writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
    return console.log(`Wrote ${file}`);
  }

  if (cmd !== 'cover' && cmd !== 'claim') throw new Error('usage: pnpm bond deploy | cover --run DIR --case T2 | claim --run DIR --case T2');
  if (!values.run) throw new Error('--run DIR is required');
  const state = JSON.parse(readFileSync(file, 'utf8')) as BondFile;
  const bondAbi = art('SellerBond').abi;
  const flowId = (JSON.parse(readFileSync(join(values.run, 'hero.json'), 'utf8')) as Record<string, string>)[values.case];
  if (!flowId) throw new Error(`${values.case} is not in ${values.run}/hero.json`);
  const orderId = orderIdOf(flowId);
  const boardAbi = [{ type: 'function', name: 'orders', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'address' }, { type: 'address' }, { type: 'bytes32' }, { type: 'uint64' }, { type: 'uint64' }, { type: 'uint64' }, { type: 'bytes32' }, { type: 'bool' }] }] as const;
  const [seller, buyer, , deliverBy, committedAt, deliveredAt] = await client.readContract({ address: state.board, abi: boardAbi, functionName: 'orders', args: [orderId] });
  if (!committedAt) throw new Error('no commitment on the board for this case');
  console.log(`${values.case} ${flowId}: seller ${seller}, buyer ${buyer}, deliverBy ${new Date(Number(deliverBy) * 1000).toISOString()}, delivered ${deliveredAt ? new Date(Number(deliveredAt) * 1000).toISOString() : 'no'}`);

  if (cmd === 'cover') {
    if (state.cases.some((c) => c.flowId === flowId)) throw new Error('already covered');
    // What the operator attests: the payment the ledger recorded for this order, with its label.
    const db = new Database(join(values.run, 'ledger.db'), { readonly: true });
    const p = db.prepare('SELECT p.status, p.tx_hash, o.simulated FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.id = ?').get(flowId) as { status: string | null; tx_hash: string | null; simulated: number } | undefined;
    db.close();
    if (!p || !['payment-safe', 'payment-finalized'].includes(p.status ?? '')) throw new Error(`payment of ${flowId} is not settled (${p?.status ?? 'none'})`);
    const simulatedPayment = p.simulated === 1;
    const paymentRef = keccak256(stringToBytes(`${flowId}|${simulatedPayment ? 'SIMULATED' : p.tx_hash}`));
    console.log(`payment: ${p.status}, ${simulatedPayment ? 'SIMULATED' : `real ${p.tx_hash}`}`);
    const h = await client.writeContract({ address: state.bond, abi: bondAbi, functionName: 'registerCoverage', args: [orderId, COVER, paymentRef] });
    await sent('coverage registered', h);
    state.cases.push({ name: values.case, run: values.run.replace(/\\/g, '/').split('/').pop()!, flowId, orderId, buyer, seller, amount: formatEther(COVER), simulatedPayment, paymentRef, coverTx: h });
  } else {
    const c = state.cases.find((x) => x.flowId === flowId);
    if (!c) throw new Error('not covered');
    if (c.claimTx) throw new Error('already claimed');
    const due = (Number(deliverBy) + state.grace + 1) * 1000;
    if (Date.now() < due) throw new Error(`deadline not passed yet; claim after ${new Date(due).toISOString()}`);
    const h = await client.writeContract({ address: state.bond, abi: bondAbi, functionName: 'claim', args: [orderId] });
    const r = await sent('claimed', h);
    c.claimTx = h;
    c.claimedAt = new Date(Number((await client.getBlock({ blockNumber: r.blockNumber })).timestamp) * 1000).toISOString();
  }
  writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
  console.log(`Updated ${file}`);
}

main().catch((e) => {
  console.error(redactSecrets(`bond stopped: ${e?.shortMessage ?? e?.message ?? e}`));
  process.exitCode = 1;
});
