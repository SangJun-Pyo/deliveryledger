import type { Metadata } from 'next';
import { LabClient } from '@/components/lab';
import { replayOf } from '@/lib/replays';
import { EXPLORER, HSK_RPC, LAB_URL } from '@/lib/public';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Lab · DeliveryLedger' };

export default async function LabPage() {
  let info: { freeText: boolean; board: string } | null = null;
  if (LAB_URL) {
    try {
      const res = await fetch(new URL('/info', LAB_URL), { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (res.ok) info = await res.json();
    } catch { /* live runs are shown as off */ }
  }
  const replays = Object.fromEntries(['T1', 'T2', 'T5'].map((s) => [s, replayOf(s)]));
  return <LabClient replays={replays} live={info !== null} liveBoard={info?.board ?? null} freeText={info?.freeText ?? false} rpcUrl={HSK_RPC} explorer={EXPLORER} />;
}
