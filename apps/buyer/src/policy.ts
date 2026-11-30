import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { Terms } from '@dl/shared';

export const policySchema = z.object({
  maxPerOrderUsd: z.number().positive(),
  maxDailyUsd: z.number().positive(),
  allowedSkus: z.array(z.string()),
  maxSlaSeconds: z.number().positive(),
});
export type Policy = z.infer<typeof policySchema>;
export const loadPolicy = (file: string): Policy => policySchema.parse(JSON.parse(readFileSync(file, 'utf8')));

/** Spend per UTC day, keyed by flow so that resuming an order never counts twice. */
export class SpendBook {
  private readonly file: string;
  constructor(file: string) {
    this.file = file;
    mkdirSync(dirname(file), { recursive: true });
  }
  private read(): Record<string, { day: string; usd: number }> {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
  }
  spentToday(exceptFlow: string, now = new Date()): number {
    const day = now.toISOString().slice(0, 10);
    return Object.entries(this.read()).filter(([f, e]) => f !== exceptFlow && e.day === day).reduce((sum, [, e]) => sum + e.usd, 0);
  }
  record(flowId: string, usd: number, now = new Date()): void {
    const all = this.read();
    all[flowId] = { day: now.toISOString().slice(0, 10), usd };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(all, null, 2));
    renameSync(`${this.file}.tmp`, this.file);
  }
}

/** Returns the violated rules; empty means allowed. */
export function checkPolicy(p: Policy, t: Pick<Terms, 'priceUsd' | 'sku' | 'slaSeconds'>, spentTodayUsd: number): string[] {
  const bad: string[] = [];
  if (t.priceUsd > p.maxPerOrderUsd) bad.push(`price ${t.priceUsd} > maxPerOrderUsd ${p.maxPerOrderUsd}`);
  if (spentTodayUsd + t.priceUsd > p.maxDailyUsd) bad.push(`daily ${spentTodayUsd + t.priceUsd} > maxDailyUsd ${p.maxDailyUsd}`);
  if (!p.allowedSkus.includes(t.sku)) bad.push(`sku ${t.sku} not allowed`);
  if (t.slaSeconds > p.maxSlaSeconds) bad.push(`sla ${t.slaSeconds}s > maxSlaSeconds ${p.maxSlaSeconds}s`);
  return bad;
}
