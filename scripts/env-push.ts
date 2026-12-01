// Copies the testnet settings to the server's .env over scp. Lists names only; values are never printed.
//   pnpm env:push                     show the list, send nothing
//   pnpm env:push -- --go             send (server stays on HSP_MODE=mock)
//   pnpm env:push -- --go --mode mcp  send with real HSP; only after the allowlist is approved
// Needs DEPLOY_HOST (user@host) and DEPLOY_KEY (path) in the local .env; DEPLOY_DIR defaults to "deliveryledger".
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { findRoot, redactSecrets } from '@dl/shared';
import { buildServerEnv, isSecret } from './lib/server-env.ts';

function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { go: { type: 'boolean', default: false }, mode: { type: 'string', default: 'mock' } } });
  if (values.mode !== 'mock' && values.mode !== 'mcp') throw new Error('--mode takes mock or mcp');
  const local = parseEnv(readFileSync(join(findRoot(), '.env'), 'utf8')) as Record<string, string>;
  const { DEPLOY_HOST: host, DEPLOY_KEY: key, DEPLOY_DIR: dir = 'deliveryledger' } = local;
  if (!host || !/^[\w.-]+@[\w.-]+$/.test(host)) throw new Error('DEPLOY_HOST must be user@host');
  if (!key) throw new Error('DEPLOY_KEY is not set');
  if (!/^[\w.-]+$/.test(dir)) throw new Error('DEPLOY_DIR must be one directory name');
  const env = buildServerEnv(local, values.mode);

  console.log(`Secrets to send (${values.mode} mode):\n  ${env.sent.filter(isSecret).join('\n  ')}`);
  console.log(`Settings to send:\n  ${env.sent.filter((n) => !isSecret(n)).join('\n  ')}`);
  console.log(`Empty, not sent:\n  ${env.empty.join('\n  ') || 'none'}`);
  console.log(`Never sent:\n  ${env.withheld.join('\n  ') || 'none'}`);
  if (!values.go) return console.log('\nNothing was sent. Add -- --go to send.');

  const ssh = ['-i', key, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes'];
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cmd} failed: ${redactSecrets((r.stderr || r.error?.message || '').trim(), local)}`);
    return r.stdout;
  };
  const tmp = mkdtempSync(join(tmpdir(), 'dl-env-'));
  try {
    const file = join(tmp, 'server.env');
    writeFileSync(file, env.text, { mode: 0o600 });
    // The target exists with mode 600 before any secret is written into it.
    run('ssh', [...ssh, host, `umask 077 && mkdir -p ${dir} && rm -f ${dir}/.env.new && install -m 600 /dev/null ${dir}/.env.new`]);
    run('scp', [...ssh, '-q', file, `${host}:${dir}/.env.new`]);
    const out = run('ssh', [...ssh, host, `cd ${dir} && chmod 600 .env.new && mv .env.new .env && stat -c %a .env && cut -d= -f1 .env`]).trim().split(/\r?\n/);
    if (out[0] !== '600') throw new Error(`server .env has mode ${out[0]}, expected 600`);
    if (out.slice(1).join() !== env.sent.join()) throw new Error('server .env does not list the expected names');
    console.log(`\nSent ${env.sent.length} values; server .env is mode 600.`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  main();
} catch (e) {
  console.error(`env:push stopped: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
}
