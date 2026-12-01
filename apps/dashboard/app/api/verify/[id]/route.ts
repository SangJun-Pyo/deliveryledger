import { LEDGER_URL } from '@/lib/api';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = decodeURIComponent((await params).id);
  try {
    const res = await fetch(new URL(`/cases/${encodeURIComponent(id)}/verify`, LEDGER_URL), { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    return Response.json(await res.json(), { status: res.status });
  } catch {
    return Response.json({ error: 'Verifier unavailable' }, { status: 502 });
  }
}
