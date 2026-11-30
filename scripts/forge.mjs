// Runs the project-local forge binary. (The npm wrapper's postinstall only works in a POSIX shell.)
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const wrapper = createRequire(require.resolve('@foundry-rs/forge/package.json'));
const arch = process.arch === 'x64' ? 'amd64' : process.arch;
const dir = dirname(wrapper.resolve(`@foundry-rs/forge-${process.platform}-${arch}/package.json`));
const bin = join(dir, 'bin', process.platform === 'win32' ? 'forge.exe' : 'forge');
const r = spawnSync(bin, process.argv.slice(2), { stdio: 'inherit' });
if (r.error) console.error(r.error.message);
process.exit(r.status ?? 1);
