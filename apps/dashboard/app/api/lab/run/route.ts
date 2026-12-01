import { LAB_URL } from '@/lib/public';

export async function POST(req: Request) {
  if (!LAB_URL) return Response.json({ error: 'Live runs are off. Replays work.' }, { status: 503 });
  const text = await req.text();
  if (text.length > 1024) return Response.json({ error: 'too large' }, { status: 413 });
  let body: { scenario?: unknown; text?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: 'invalid request' }, { status: 400 });
  }
  // Only these two fields are passed on.
  const clean = { ...(typeof body.scenario === 'string' ? { scenario: body.scenario } : {}), ...(typeof body.text === 'string' ? { text: body.text } : {}) };
  try {
    const res = await fetch(new URL('/run', LAB_URL), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(clean), signal: AbortSignal.timeout(30_000) });
    return Response.json(await res.json(), { status: res.status });
  } catch {
    return Response.json({ error: 'The lab is not reachable just now. Replays still work.' }, { status: 502 });
  }
}
