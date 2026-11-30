import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { redactSecrets } from '@dl/shared';

export type LogFn = (entry: { kind: string; simulated: boolean; [k: string]: unknown }) => void;

export function jsonlLogger(file: string): LogFn {
  mkdirSync(dirname(file), { recursive: true });
  return (entry) => appendFileSync(file, redactSecrets(JSON.stringify({ at: new Date().toISOString(), ...entry })) + '\n');
}
