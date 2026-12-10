import { NextRequest, NextResponse } from 'next/server';
import { deleteList, getList, setListEnabled } from '@/lib/indexing-checker-gsc/label-lists-db';

export const dynamic = 'force-dynamic';

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  let body: { enabled?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Ungültiger Request-Body.' }, { status: 400 });
  }

  if (typeof body.enabled !== 'boolean') {
    return NextResponse.json({ error: 'Feld "enabled" (boolean) fehlt.' }, { status: 400 });
  }

  const list = setListEnabled(params.id, body.enabled);
  if (!list) {
    return NextResponse.json({ error: 'Label-Liste nicht gefunden.' }, { status: 404 });
  }

  return NextResponse.json({ list });
}

/**
 * Endgültiges Löschen - standardmäßig mit purgeRows=true (die separate
 * Pause/Fortsetzen-Aktion über PATCH ist der datenerhaltende Weg; DELETE ist
 * bewusst die destruktive, bestätigungspflichtige Aktion, siehe
 * handleDeleteUpload-Muster im Frontend).
 */
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const existing = getList(params.id);
  if (!existing) {
    return NextResponse.json({ error: 'Label-Liste nicht gefunden.' }, { status: 404 });
  }

  const { purgedRows } = deleteList(params.id, { purgeRows: true });
  return NextResponse.json({ ok: true, purgedRows });
}
