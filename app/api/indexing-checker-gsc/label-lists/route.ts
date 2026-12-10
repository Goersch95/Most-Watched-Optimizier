import { NextRequest, NextResponse } from 'next/server';
import { getAllChecks } from '@/lib/indexing-checker-gsc/db';
import { createList, listLists } from '@/lib/indexing-checker-gsc/label-lists-db';
import { seedBaselineForNewList } from '@/lib/indexing-checker-gsc/label-list-pipeline';

export const dynamic = 'force-dynamic';

export async function GET() {
  const checks = getAllChecks();

  const lists = listLists().map((list) => {
    const rows = checks.filter((r) => r.label_list_id === list.id);
    return {
      ...list,
      rowCount: rows.length,
      liveRowCount: rows.filter((r) => r.status === 'live').length,
    };
  });

  return NextResponse.json({ lists });
}

export async function POST(req: NextRequest) {
  let body: { label?: unknown; name?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Ungültiger Request-Body.' }, { status: 400 });
  }

  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label) {
    return NextResponse.json({ error: 'Bitte ein Label angeben.' }, { status: 400 });
  }

  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : label;

  const list = createList(label, name);

  // Bestehende Videos dieses Labels sofort als "bekannt" vermerken, aber
  // NICHT ins Tracking aufnehmen - die Liste soll ab sofort nur neu
  // erscheinende Videos verfolgen (vom Nutzer bestätigte Entscheidung,
  // vermeidet einen Quota-Spike durch sofortigen Backfill). Ein Fehler hier
  // (z. B. Directus kurz nicht erreichbar) blockiert das Anlegen der Liste
  // nicht - der nächste reguläre Poll-Lauf holt die Baseline einfach nach,
  // dann eben erst ab dem nächsten Zyklus wirklich "neu ab jetzt".
  const seedResult = await seedBaselineForNewList(list.id, label);

  return NextResponse.json({ list, baselineWarning: seedResult.ok ? null : seedResult.error });
}
