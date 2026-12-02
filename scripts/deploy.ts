// Ships the committed HEAD to the server, only after the local typecheck (incl. the dashboard) and the dashboard
// production build pass. Then checks the public paths, and that internal ones stay closed.
//   pnpm deploy:server              checks, build, send, restart, verify
//   pnpm deploy:server -- --check   local checks and build only, nothing sent
// Needs DEPLOY_HOST (user@host), DEPLOY_KEY (path) and PUBLIC_HOST in the local .env. Data volumes are never touched.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { findRoot, redactSecrets } from '@dl/shared';

const OPEN = ['/', '/lab', '/proof', '/orders', '/compare', '/sellers'];
const CLOSED = ['/api/verify', '/ingest/buyer-event', '/info', '/relay'];

async function main() {
  const { values } = parseArgs({ args: process.argv.slice(2).filter((a) => a !== '--'), options: { check: { type: 'boolean', default: false } } });
  const root = findRoot();
  const local = parseEnv(readFileSync(join(root, '.env'), 'utf8')) as Record<string, string>;
  const { DEPLOY_HOST: host, DEPLOY_KEY: key, DEPLOY_DIR: dir = 'deliveryledger', PUBLIC_HOST: site } = local;
  if (!host || !/^[\w.-]+@[\w.-]+$/.test(host)) throw new Error('DEPLOY_HOST must be user@host');
  if (!key) throw new Error('DEPLOY_KEY is not set');
  if (!/^[\w.-]+$/.test(dir)) throw new Error('DEPLOY_DIR must be one directory name');
  if (!site) throw new Error('PUBLIC_HOST is not set');

  const step = (label: string, cmd: string, args: string[]) => {
    console.log(`\n== ${label}`);
    const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
    if (r.status !== 0) throw new Error(`${label} failed; nothing was sent to the server`);
  };
  // What goes out is HEAD, so uncommitted changes would be checked here but not shipped.
  const dirty = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  if (dirty) throw new Error(`uncommitted changes; commit first (HEAD is what ships):\n${dirty}`);
  const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  step('typecheck (services, scripts, dashboard)', 'corepack', ['pnpm', '-s', 'typecheck']);
  step('dashboard production build', 'corepack', ['pnpm', '--filter', '@dl/dashboard', 'build']);
  if (values.check) return console.log(`\nChecks passed for ${head}; nothing sent (--check).`);

  console.log(`\n== sending ${head} to the server, rebuilding images, restarting changed services`);
  const remote = [
    `cd ${dir}`, 'old=$(sha1sum Caddyfile 2>/dev/null)', 'tar xf -', 'new=$(sha1sum Caddyfile)',
    'sudo docker compose build -q', 'sudo docker compose up -d',
    'if [ "$old" != "$new" ]; then sudo docker compose up -d --force-recreate caddy; fi',
    'sudo docker compose ps --format "{{.Service}} {{.Status}}"',
  ].join(' && ');
  await new Promise<void>((resolve, reject) => {
    const archive = spawn('git', ['archive', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
    const ssh = spawn('ssh', ['-i', key, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes', host, remote], { stdio: ['pipe', 'inherit', 'pipe'] });
    let err = '';
    ssh.stderr.on('data', (d) => { err += d; });
    archive.stdout.pipe(ssh.stdin);
    ssh.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`server step failed: ${redactSecrets(err.trim().split('\n').slice(-6).join('\n'), local)}`))));
  });

  console.log('\n== public check');
  await new Promise((r) => setTimeout(r, 8000));
  const bad: string[] = [];
  for (const [paths, want] of [[OPEN, 200], [CLOSED, 404]] as const) {
    for (const p of paths) {
      const status = await fetch(`https://${site}${p}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) }).then((r) => r.status, () => 0);
      console.log(`${status === want ? 'ok ' : 'BAD'} ${p} ${status}`);
      if (status !== want) bad.push(`${p} ${status} (want ${want})`);
    }
  }
  if (bad.length) throw new Error(`deployed ${head}, but: ${bad.join(', ')}`);
  console.log(`\nDeployed ${head}.`);
}

main().catch((e) => {
  console.error(`deploy:server stopped: ${e instanceof Error ? e.message : e}`);
  process.exitCode = 1;
});
