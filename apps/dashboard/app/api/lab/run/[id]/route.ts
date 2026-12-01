import { LAB_URL } from '@/lib/public';

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!LAB_URL || !/^[0-9a-f-]{36}$/.test(id)) return Response.json({ error: 'unknown run' }, { status: 404 });
  try {
    const res = await fetch(new URL(`/run/${id}`, LAB_URL), { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    return Response.json(await res.json(), { status: res.status });
  } catch {
    return Response.json({ error: 'The lab is not reachable just now.' }, { status: 502 });
  }
}
