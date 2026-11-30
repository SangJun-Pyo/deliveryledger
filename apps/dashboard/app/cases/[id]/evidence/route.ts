import { ledger, type Row } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** Public target of the anchored `uri`: the bundle itself, ready to be hashed. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = decodeURIComponent((await params).id);
  try {
    const e = await ledger<Row>(`/cases/${encodeURIComponent(id)}/evidence`);
    return e?.frozen ? Response.json(e.bundle) : Response.json({ error: 'no frozen evidence for this case' }, { status: 404 });
  } catch {
    return Response.json({ error: 'ledger unreachable' }, { status: 502 });
  }
}
