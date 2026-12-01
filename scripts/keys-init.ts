// Fills EMPTY testnet private keys in .env with fresh ones. Prints addresses only; never replaces an existing key.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { findRoot, type KeyName } from '@dl/shared';

const NAMES: KeyName[] = ['BUYER_PRIVATE_KEY', 'SELLER_ALPHA_PRIVATE_KEY', 'SELLER_BETA_PRIVATE_KEY', 'SELLER_GAMMA_PRIVATE_KEY', 'OPERATOR_PRIVATE_KEY'];
const file = join(findRoot(), '.env');
if (!existsSync(file)) throw new Error('.env not found: copy .env.example first');
let text = readFileSync(file, 'utf8');
const rows: { key: string; state: string; address: string }[] = [];
for (const name of NAMES) {
  const line = text.match(new RegExp(`^${name}=([^\r\n]*)`, 'm'));
  const value = line?.[1]!.replace(/(^|\s)#.*$/, '').trim() ?? '';
  if (value) {
    const hex = value.startsWith('0x') ? value : `0x${value}`;
    rows.push({ key: name, state: 'kept', address: /^0x[0-9a-fA-F]{64}$/.test(hex) ? privateKeyToAccount(hex as `0x${string}`).address : 'not a valid key' });
    continue;
  }
  const key = generatePrivateKey();
  const entry = `${name}=${key}  # TESTNET ONLY`;
  text = line ? text.replace(line[0], () => entry) : `${text.replace(/\n?$/, '\n')}${entry}\n`;
  rows.push({ key: name, state: 'created', address: privateKeyToAccount(key).address });
}
if (rows.some((r) => r.state === 'created')) {
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}
for (const r of rows) console.log(`${r.key.padEnd(26)} ${r.state.padEnd(8)} ${r.address}`);
