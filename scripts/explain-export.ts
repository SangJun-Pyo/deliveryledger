// AI summaries for the public order pages, generated once from the frozen bundles of a recorded run and committed.
// The public site never calls a model; the summary never decides or changes a verdict.
//   pnpm explain:export [-- --run data/board/<time>] [--only T5]   -> apps/dashboard/lib/explanations.json (read every text before committing)
// With --only, the named cases are added to the existing file and the others are kept as they are.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { findRoot, hashCanonical, loadEnv, redactSecrets } from '@dl/shared';
import { caseIdOf, explainOnce, stableBundle } from '@dl/ledger';

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { run: { type: 'string' }, only: { type: 'string' } } });
  const root = findRoot();
  const env = loadEnv(root);
  if (!env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set');
  const boards = join(root, 'data', 'board');
  const run = values.run ?? readdirSync(boards).sort().reverse().map((d) => join(boards, d)).find((d) => existsSync(join(d, 'hero.json')));
  if (!run) throw new Error('no recorded hero run in data/board');
  const hero = JSON.parse(readFileSync(join(run, 'hero.json'), 'utf8')) as Record<string, string>;
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 60_000, maxRetries: 1 });
  const out = join(root, 'apps', 'dashboard', 'lib', 'explanations.json');
  type Case = { name: string; verdict: string; evidenceHash: string; simulated: boolean; model: string; text: string; run?: string };
  const only = values.only?.split(',').map((x) => x.trim());
  const cases: Record<string, Case> = only && existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as { cases: Record<string, Case> }).cases : {};
  for (const [name, flowId] of Object.entries(hero)) {
    if (only && !only.includes(name)) continue;
    const bundle = JSON.parse(readFileSync(join(run, 'evidence', `${caseIdOf(flowId)}.json`), 'utf8'));
    const r = await explainOnce(client, env.ANTHROPIC_MODEL, stableBundle(bundle));
    cases[flowId] = { name, verdict: String(bundle.verdict), evidenceHash: hashCanonical(bundle), simulated: bundle.simulated === true, model: r.model, text: r.text, run: basename(run) };
    console.log(`\n### ${name} ${bundle.verdict} (${r.model})\n${r.text}`);
  }
  writeFileSync(out, `${JSON.stringify({ generatedAt: new Date().toISOString(), run: basename(run), requested: env.ANTHROPIC_MODEL, cases }, null, 2)}\n`);
  console.log(`\nWrote ${out}. Read every text above before committing.`);
}

main().catch((e) => {
  console.error(redactSecrets(`explain:export stopped: ${e instanceof Error ? e.message : e}`));
  process.exit(1);
});
