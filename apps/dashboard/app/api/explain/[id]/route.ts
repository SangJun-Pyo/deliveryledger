import { LEDGER_URL } from '@/lib/api';

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = decodeURIComponent((await params).id);
  try {
    const res = await fetch(new URL(`/cases/${encodeURIComponent(id)}/explain`, LEDGER_URL), { method: 'POST', signal: AbortSignal.timeout(90_000) });
    return Response.json(await res.json(), { status: res.status });
  } catch {
    return Response.json({ error: 'AI explanation unavailable' }, { status: 502 });
  }
}
