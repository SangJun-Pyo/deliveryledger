// HSK mainnet (chain 177), prepared but not used until the human orders it. Does not touch .env, the server or the lab.
//   pnpm mainnet                                   plan: operator balance, gas price, estimated HSK per deployment and anchor; sends nothing
//   pnpm mainnet deploy --contract registry --go   deploys EvidenceRegistry (or board, bond) and records it in data/mainnet.json
//   pnpm mainnet anchor --run data/ec2 [--publish | --go]   anchors the frozen bundles of the REAL HSP cases (T1, T5) only
// RPC: HSK_MAINNET_RPC or https://mainnet.hsk.xyz. Every send needs --go and an operator balance of at least twice the estimate.
// Anchor uri: the bundle on GitHub at a fixed commit (--publish copies it into evidence/<run>/; commit and push before --go).
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { createWalletClient, encodeDeployData, encodeFunctionData, formatEther, formatGwei, getAddress, http, publicActions, zeroAddress, type Abi, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { publicActionsL2 } from 'viem/op-stack';
import { findRoot, hashCanonical, loadEnv, redactSecrets, requireKey } from '@dl/shared';
import { VERDICT_CODE, caseIdOf, registryAbi, type Verdict } from '@dl/ledger';

const CHAIN_ID = 177;
const EXPLORER = 'https://hsk.blockscout.com';
const REPO = 'SangJun-Pyo/deliveryledger';
const ORACLE = '0x420000000000000000000000000000000000000F' as const;
const GRACE = 30;
type Kind = 'registry' | 'board' | 'bond';
type Deployed = Partial<Record<'EvidenceRegistry' | 'DeliveryBoard' | 'DLBond' | 'SellerBond', { address: Address; tx: Hex }>> & { anchors?: Record<string, { caseId: Hex; evidenceHash: Hex; tx: Hex; uri: string }> };

async function main() {
  const { positionals, values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'), allowPositionals: true,
    options: { contract: { type: 'string' }, run: { type: 'string', default: 'data/ec2' }, go: { type: 'boolean', default: false }, publish: { type: 'boolean', default: false } },
  });
  const cmd = positionals[0] ?? 'plan';
  const root = findRoot();
  const env = loadEnv(root);
  const rpcUrl = env.HSK_MAINNET_RPC ?? 'https://mainnet.hsk.xyz';
  const operator = privateKeyToAccount(requireKey('OPERATOR_PRIVATE_KEY'));
  const chain = { id: CHAIN_ID, name: 'hsk-mainnet', nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 }, rpcUrls: { default: { http: [rpcUrl] } } };
  const client = createWalletClient({ account: operator, chain, transport: http(rpcUrl) }).extend(publicActions).extend(publicActionsL2());
  if ((await client.getChainId()) !== CHAIN_ID) throw new Error(`${rpcUrl} is not chain ${CHAIN_ID}`);
  const file = join(root, 'data', 'mainnet.json');
  const state: Deployed = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const save = () => writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
  const art = (sol: string, name: string) => {
    const f = join(root, 'contracts', 'out', `${sol}.sol`, `${name}.json`);
    if (!existsSync(f)) throw new Error('Run pnpm build:contracts first');
    return JSON.parse(readFileSync(f, 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
  };
  const gasPrice = await client.getGasPrice();
  const balance = await client.getBalance({ address: operator.address });

  /** L2 execution plus the L1 data fee of one transaction. */
  const feeOf = async (tx: { to?: Address; data: Hex }, gasOverride?: bigint) => {
    // gasOverride: the target contract does not exist on mainnet yet, so the gas measured on HSK testnet is used.
    const gas = gasOverride ?? await client.estimateGas({ account: operator.address, ...tx });
    let l1 = 0n;
    try { l1 = await client.estimateL1Fee({ account: operator, to: tx.to ?? zeroAddress, data: tx.data, gasPriceOracleAddress: ORACLE, chain: null }); } catch { /* not available: L2 fee only */ }
    return { gas, fee: gas * gasPrice + l1, l1 };
  };

  // The real cases of the run (bundle says simulated: false) and their anchor calls.
  const anchorsOf = (run: string, commit: string) => {
    const hero = JSON.parse(readFileSync(join(run, 'hero.json'), 'utf8')) as Record<string, string>;
    return Object.entries(hero).map(([label, flowId]) => {
      const caseId = caseIdOf(flowId) as Hex;
      const bundleFile = join(run, 'evidence', `${caseId}.json`);
      if (!existsSync(bundleFile)) throw new Error(`${label}: no frozen bundle ${bundleFile}`);
      const bundle = JSON.parse(readFileSync(bundleFile, 'utf8'));
      if (bundle.simulated !== false) throw new Error(`${label}: bundle is not a real HSP case (simulated must be false); mainnet takes real cases only`);
      const verdict = VERDICT_CODE[bundle.verdict as Verdict];
      if (verdict === undefined) throw new Error(`${label}: unknown verdict ${bundle.verdict}`);
      const path = `evidence/${basename(run)}/${caseId}.json`;
      return { label, flowId, caseId, bundleFile, path, evidenceHash: hashCanonical(bundle) as Hex, verdict, ruleVersion: Number(bundle.ruleVersion), verdictName: String(bundle.verdict), uri: `https://raw.githubusercontent.com/${REPO}/${commit}/${path}` };
    });
  };

  if (cmd === 'plan') {
    console.log(`HSK mainnet ${CHAIN_ID} via ${rpcUrl}\noperator ${operator.address}: ${formatEther(balance)} HSK\ngas price ${formatGwei(gasPrice)} gwei\n`);
    const rows: [string, { gas: bigint; fee: bigint; l1: bigint }][] = [];
    const reg = art('EvidenceRegistry', 'EvidenceRegistry');
    rows.push(['deploy EvidenceRegistry', await feeOf({ data: reg.bytecode.object })]);
    const board = art('DeliveryBoard', 'DeliveryBoard');
    rows.push(['deploy DeliveryBoard', await feeOf({ data: board.bytecode.object })]);
    const tok = art('SellerBond', 'DLBond');
    rows.push(['deploy DLBond (test token)', await feeOf({ data: tok.bytecode.object })]);
    const bond = art('SellerBond', 'SellerBond');
    rows.push(['deploy SellerBond', await feeOf({ data: encodeDeployData({ abi: bond.abi, bytecode: bond.bytecode.object, args: [zeroAddress, zeroAddress, GRACE] }) })]);
    // Anchors: until the registry exists on mainnet, the gas measured on HSK testnet (~73k, rounded up to 80k).
    for (const a of anchorsOf(values.run, '0'.repeat(40))) {
      const data = encodeFunctionData({ abi: registryAbi, functionName: 'anchor', args: [a.caseId, a.evidenceHash, a.verdict, a.ruleVersion, a.uri] });
      rows.push([`anchor ${a.label} ${a.verdictName}`, await feeOf({ to: state.EvidenceRegistry?.address ?? zeroAddress, data }, state.EvidenceRegistry ? undefined : 80_000n)]);
    }
    for (const [label, r] of rows) console.log(`${label.padEnd(34)} gas ${String(r.gas).padStart(8)}  ~${formatEther(r.fee)} HSK${r.l1 ? ` (incl. L1 ${formatEther(r.l1)})` : ''}`);
    const sum = (labels: (l: string) => boolean) => rows.filter(([l]) => labels(l)).reduce((s, [, r]) => s + r.fee, 0n);
    const anchorsOnly = sum((l) => l.includes('EvidenceRegistry') || l.startsWith('anchor'));
    const all = sum(() => true);
    console.log(`\nRegistry + real T1/T5 anchors (the plan for mainnet): ~${formatEther(anchorsOnly)} HSK; with the 2x safety check: ${formatEther(anchorsOnly * 2n)} HSK`);
    console.log(`Everything above (registry, board, bond, anchors): ~${formatEther(all)} HSK; 2x: ${formatEther(all * 2n)} HSK`);
    console.log(`Gas price moves; rerun before sending. Nothing was sent.`);
    return;
  }

  if (cmd === 'deploy') {
    const kind = values.contract as Kind;
    if (!['registry', 'board', 'bond'].includes(kind)) throw new Error('--contract registry | board | bond');
    const plan: { name: 'EvidenceRegistry' | 'DeliveryBoard' | 'DLBond' | 'SellerBond'; data: () => Hex }[] = kind === 'registry'
      ? [{ name: 'EvidenceRegistry', data: () => art('EvidenceRegistry', 'EvidenceRegistry').bytecode.object }]
      : kind === 'board' ? [{ name: 'DeliveryBoard', data: () => art('DeliveryBoard', 'DeliveryBoard').bytecode.object }]
      : [{ name: 'DLBond', data: () => art('SellerBond', 'DLBond').bytecode.object }, { name: 'SellerBond', data: () => {
          if (!state.DLBond || !state.DeliveryBoard) throw new Error('SellerBond needs DLBond and DeliveryBoard on mainnet first');
          const b = art('SellerBond', 'SellerBond');
          return encodeDeployData({ abi: b.abi, bytecode: b.bytecode.object, args: [state.DLBond.address, state.DeliveryBoard.address, GRACE] });
        } }];
    for (const p of plan) {
      if (state[p.name]) { console.log(`${p.name} already at ${state[p.name]!.address}`); continue; }
      if (p.name === 'SellerBond' && !state.DeliveryBoard) throw new Error('deploy the board first');
      const data = p.name === 'SellerBond' && !state.DLBond ? '0x' as Hex : p.data();
      const est = data === '0x' ? null : await feeOf({ data });
      console.log(`${p.name}: ~${est ? formatEther(est.fee) : '?'} HSK; operator ${formatEther(balance)} HSK`);
      if (!values.go) { console.log('Dry run: add --go to deploy.'); continue; }
      if (!est || balance < est.fee * 2n) throw new Error('operator balance is below twice the estimate; not sending');
      const hash = await client.sendTransaction({ data, chain });
      const r = await client.waitForTransactionReceipt({ hash });
      if (r.status !== 'success' || !r.contractAddress) throw new Error(`${p.name} deployment reverted: ${hash}`);
      state[p.name] = { address: getAddress(r.contractAddress), tx: hash };
      save();
      console.log(`${p.name} ${state[p.name]!.address}  ${EXPLORER}/tx/${hash}`);
    }
    return;
  }

  if (cmd === 'anchor') {
    const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
    if (values.publish) {
      const items = anchorsOf(values.run, '0'.repeat(40));
      mkdirSync(join(root, 'evidence', basename(values.run)), { recursive: true });
      for (const i of items) copyFileSync(i.bundleFile, join(root, i.path));
      return console.log(`copied ${items.length} real bundles to evidence/${basename(values.run)}/; commit and push, then --go`);
    }
    if (!state.EvidenceRegistry) throw new Error('no EvidenceRegistry on mainnet yet (pnpm mainnet deploy --contract registry --go)');
    let commit = '0'.repeat(40);
    if (values.go) { git('fetch', '-q', 'origin', 'main'); commit = git('rev-parse', 'origin/main'); }
    const items = anchorsOf(values.run, commit);
    let total = 0n;
    for (const i of items) {
      const onchain = (await client.readContract({ address: state.EvidenceRegistry.address, abi: registryAbi, functionName: 'evidenceOf', args: [i.caseId] })) as Hex;
      if (!/^0x0+$/.test(onchain)) throw new Error(`${i.label}: already anchored on mainnet (${onchain})`);
      const est = await feeOf({ to: state.EvidenceRegistry.address, data: encodeFunctionData({ abi: registryAbi, functionName: 'anchor', args: [i.caseId, i.evidenceHash, i.verdict, i.ruleVersion, i.uri] }) });
      total += est.fee;
      console.log(`${i.label} ${i.verdictName}: hash ${i.evidenceHash}, ~${formatEther(est.fee)} HSK`);
    }
    console.log(`total ~${formatEther(total)} HSK; operator ${formatEther(balance)} HSK`);
    if (!values.go) return console.log('Dry run: --publish, commit and push, then --go.');
    if (balance < total * 2n) throw new Error('operator balance is below twice the estimate; not sending');
    for (const i of items) {
      const published = (() => { try { return execFileSync('git', ['show', `${commit}:${i.path}`], { cwd: root, encoding: 'utf8' }); } catch { return null; } })();
      if (published === null || hashCanonical(JSON.parse(published)) !== i.evidenceHash) throw new Error(`${i.label}: ${i.path} is not on origin/main with this content; --publish, commit and push first`);
    }
    const db = new Database(join(values.run, 'ledger.db'));
    try {
      state.anchors ??= {};
      for (const i of items) {
        const hash = await client.writeContract({ address: state.EvidenceRegistry.address, abi: registryAbi, functionName: 'anchor', args: [i.caseId, i.evidenceHash, i.verdict, i.ruleVersion, i.uri], chain });
        const r = await client.waitForTransactionReceipt({ hash });
        if (r.status !== 'success') throw new Error(`${i.label}: anchor reverted ${hash}`);
        db.prepare('INSERT OR IGNORE INTO anchors VALUES (?,?,?,?,?,?,?)').run(i.caseId, i.flowId, i.evidenceHash, CHAIN_ID, hash, i.uri, new Date().toISOString());
        state.anchors[i.label] = { caseId: i.caseId, evidenceHash: i.evidenceHash, tx: hash, uri: i.uri };
        save();
        console.log(`${i.label}: anchored on mainnet ${EXPLORER}/tx/${hash}`);
      }
    } finally {
      db.close();
    }
    return;
  }
  throw new Error('usage: pnpm mainnet [plan] | deploy --contract registry|board|bond [--go] | anchor --run data/ec2 [--publish|--go]');
}

main().catch((e) => {
  console.error(redactSecrets(`mainnet stopped: ${e?.shortMessage ?? e?.message ?? e}`));
  process.exitCode = 1;
});
