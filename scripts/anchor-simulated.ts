// The one exception to "simulated cases are never anchored" (decided 12/2, see CLAUDE.md): anchors the frozen
// evidence bundles of a recorded hero run whose payments were SIMULATED. Only on the human's explicit order.
//   pnpm anchor:simulated                      dry run: checks every bundle, estimates gas and fee, sends nothing
//   pnpm anchor:simulated -- --publish         copies the bundles to evidence/<run>/ (commit and push them yourself)
//   pnpm anchor:simulated -- --go              sends, after the bundles are on origin/main; stop the lab first (same operator wallet)
// Each anchor's uri is the bundle on GitHub at a fixed commit, so anyone can fetch it and recompute the hash.
// Every bundle must say simulated: true; the anchor makes the record permanent, not the payment real.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import Database from 'better-sqlite3';
import { createPublicClient, formatEther, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { publicActionsL2 } from 'viem/op-stack';
import { findRoot, hashCanonical, loadEnv, requireKey } from '@dl/shared';
import { VERDICT_CODE, caseIdOf, registryAbi, viemAnchorChain, type Verdict } from '@dl/ledger';
import { anchorRpc } from './lib/services.ts';

const REPO = 'SangJun-Pyo/deliveryledger';
const ORACLE = '0x420000000000000000000000000000000000000F' as const;

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { run: { type: 'string' }, go: { type: 'boolean', default: false }, publish: { type: 'boolean', default: false } } });
  const root = findRoot();
  const env = loadEnv(root);
  const boards = join(root, 'data', 'board');
  const run = values.run ?? readdirSync(boards).sort().reverse().map((d) => join(boards, d)).find((d) => existsSync(join(d, 'hero.json')));
  if (!run) throw new Error('no recorded hero run in data/board');
  const name = basename(run);
  if (!env.EVIDENCE_REGISTRY_ADDRESS) throw new Error('EVIDENCE_REGISTRY_ADDRESS is not set');
  const { chainId, rpcUrl } = anchorRpc(env);
  const operator = privateKeyToAccount(requireKey('OPERATOR_PRIVATE_KEY'));
  const client = createPublicClient({ transport: http(rpcUrl) }).extend(publicActionsL2());
  if ((await client.getChainId()) !== chainId) throw new Error(`RPC is not chain ${chainId}`);

  const repoDir = join(root, 'evidence', name);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
  let commit: string | null = null;
  if (values.go) {
    git('fetch', '-q', 'origin', 'main');
    commit = git('rev-parse', 'origin/main');
  }

  const hero = JSON.parse(readFileSync(join(run, 'hero.json'), 'utf8')) as Record<string, string>;
  const items = Object.entries(hero).map(([label, flowId]) => {
    const caseId = caseIdOf(flowId) as Hex;
    const file = join(run, 'evidence', `${caseId}.json`);
    if (!existsSync(file)) throw new Error(`${label}: no frozen bundle (${file})`);
    const raw = readFileSync(file, 'utf8');
    const bundle = JSON.parse(raw);
    if (bundle.simulated !== true) throw new Error(`${label}: bundle is not labelled simulated: true; this path is only for SIMULATED cases`);
    const verdict = VERDICT_CODE[bundle.verdict as Verdict];
    if (verdict === undefined) throw new Error(`${label}: unknown verdict ${bundle.verdict}`);
    const path = `evidence/${name}/${caseId}.json`;
    return { label, flowId, caseId, file, raw, path, evidenceHash: hashCanonical(bundle), verdict, ruleVersion: Number(bundle.ruleVersion), verdictName: String(bundle.verdict) };
  });

  if (values.publish) {
    mkdirSync(repoDir, { recursive: true });
    for (const i of items) copyFileSync(i.file, join(root, i.path));
    console.log(`copied ${items.length} bundles to evidence/${name}/; commit and push them, then run with --go`);
    return;
  }

  const gasPrice = await client.getGasPrice();
  let total = 0n;
  const todo: typeof items = [];
  console.log(`run ${name}, registry ${env.EVIDENCE_REGISTRY_ADDRESS} on chain ${chainId}, operator ${operator.address}`);
  for (const i of items) {
    // Same length as the real uri, so the gas estimate holds.
    const uri = `https://raw.githubusercontent.com/${REPO}/${commit ?? '0'.repeat(40)}/${i.path}`;
    const onchain = (await client.readContract({ address: env.EVIDENCE_REGISTRY_ADDRESS, abi: registryAbi, functionName: 'evidenceOf', args: [i.caseId] })) as Hex;
    if (!/^0x0+$/.test(onchain)) {
      if (onchain.toLowerCase() !== i.evidenceHash.toLowerCase()) throw new Error(`${i.label}: a different hash is already anchored`);
      console.log(`${i.label} ${i.verdictName}: already anchored with this hash, skipped`);
      continue;
    }
    const call = { address: env.EVIDENCE_REGISTRY_ADDRESS, abi: registryAbi, functionName: 'anchor', args: [i.caseId, i.evidenceHash, i.verdict, i.ruleVersion, uri], account: operator.address } as const;
    const gas = await client.estimateContractGas(call);
    let l1: bigint | null = null;
    try { l1 = await client.estimateContractL1Fee({ ...call, account: operator, gasPriceOracleAddress: ORACLE, chain: null }); } catch { /* not an OP-stack oracle: L2 fee only */ }
    const fee = gas * gasPrice + (l1 ?? 0n);
    total += fee;
    todo.push(i);
    console.log(`${i.label} ${i.verdictName}: hash ${i.evidenceHash}, gas ~${gas}, fee ~${formatEther(fee)} HSK${l1 === null ? ' (L1 data fee not included)' : ''}`);
  }
  const balance = await client.getBalance({ address: operator.address });
  console.log(`\n${todo.length} to anchor, estimated ${formatEther(total)} HSK in total; operator balance ${formatEther(balance)} HSK. Every bundle says simulated: true.`);
  if (!values.go) {
    console.log('Dry run: nothing was sent. --publish copies the bundles into the repo; --go sends after they are on origin/main.');
    return;
  }
  if (balance < total * 2n) throw new Error('operator balance is below twice the estimate; not sending');

  for (const i of todo) {
    const published = (() => { try { return execFileSync('git', ['show', `${commit}:${i.path}`], { cwd: root, encoding: 'utf8' }); } catch { return null; } })();
    if (published === null || hashCanonical(JSON.parse(published)) !== i.evidenceHash) throw new Error(`${i.label}: ${i.path} is not on origin/main with this content; run --publish, commit and push first`);
  }
  const chain = viemAnchorChain({ rpcUrl, chainId, registry: env.EVIDENCE_REGISTRY_ADDRESS, operator });
  const db = new Database(join(run, 'ledger.db'));
  try {
    for (const i of todo) {
      const uri = `https://raw.githubusercontent.com/${REPO}/${commit}/${i.path}`;
      const tx = await chain.send({ caseId: i.caseId, evidenceHash: i.evidenceHash, verdict: i.verdict, ruleVersion: i.ruleVersion, uri });
      if (!(await chain.confirm(tx))) throw new Error(`${i.label}: anchor tx ${tx} reverted`);
      // Same row as Ledger.addAnchor, so the order page and lab:export show it.
      db.prepare('INSERT OR IGNORE INTO anchors VALUES (?,?,?,?,?,?,?)').run(i.caseId, i.flowId, i.evidenceHash, chainId, tx, uri, new Date().toISOString());
      console.log(`${i.label}: anchored, tx ${tx}`);
    }
  } finally {
    db.close();
  }
  console.log(`\nNext: pnpm lab:export -- --run ${run}, commit, deploy.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
