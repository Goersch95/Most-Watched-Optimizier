import { NextRequest, NextResponse } from 'next/server';
import { getAllKnownUrlsForLabel } from '@/lib/indexing-checker-gsc/db';
import { querySearchAnalytics, type SearchAnalyticsRow } from '@/lib/indexing-checker-gsc/search-analytics-client';

export const dynamic = 'force-dynamic';

type BreakdownRow = {
  searchType: 'web' | 'discover';
  searchAppearance: string | null;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

/**
 * Nur auf expliziten Nutzer-Klick aufgerufen (Button "Aktuelle GSC
 * Performance abfragen" in der neuen Auswertungsansicht) - KEIN Teil des
 * 20-Minuten-Poll-Zyklus, läuft also nie automatisch im Hintergrund.
 */
export async function POST(req: NextRequest) {
  let body: { label?: unknown; startDate?: unknown; endDate?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Ungültiger Request-Body.' }, { status: 400 });
  }

  const label = typeof body.label === 'string' ? body.label.trim() : '';
  const startDate = typeof body.startDate === 'string' ? body.startDate : '';
  const endDate = typeof body.endDate === 'string' ? body.endDate : '';

  if (!label || !startDate || !endDate) {
    return NextResponse.json({ error: 'label, startDate und endDate sind erforderlich (YYYY-MM-DD).' }, { status: 400 });
  }

  const urls = getAllKnownUrlsForLabel(label);
  if (urls.length === 0) {
    return NextResponse.json({ ok: true, label, startDate, endDate, trackedUrlCount: 0, rows: [] satisfies BreakdownRow[] });
  }
  const urlSet = new Set(urls);

  // Keine OR-Filterung auf viele einzelne URLs beim Provider (die API
  // kombiniert mehrere Filter innerhalb einer Gruppe mit UND, nicht ODER) -
  // stattdessen alle Page-Zeilen für den Zeitraum abrufen und clientseitig
  // auf die für dieses Label bereits getrackten URLs einschränken.
  const [webResult, discoverResult] = await Promise.all([
    querySearchAnalytics({ startDate, endDate, dimensions: ['page', 'searchAppearance'], searchType: 'web', rowLimit: 25000 }),
    querySearchAnalytics({ startDate, endDate, dimensions: ['page', 'searchAppearance'], searchType: 'discover', rowLimit: 25000 }),
  ]);

  if (!webResult.ok) {
    return NextResponse.json({ error: webResult.error }, { status: 502 });
  }
  if (!discoverResult.ok) {
    return NextResponse.json({ error: discoverResult.error }, { status: 502 });
  }

  function aggregate(rows: SearchAnalyticsRow[], searchType: 'web' | 'discover'): BreakdownRow[] {
    const byAppearance = new Map<string | null, { clicks: number; impressions: number; positionWeighted: number }>();

    for (const row of rows) {
      const [page, searchAppearance] = row.keys;
      if (!urlSet.has(page)) continue;

      const key = searchAppearance ?? null;
      const entry = byAppearance.get(key) ?? { clicks: 0, impressions: 0, positionWeighted: 0 };
      entry.clicks += row.clicks;
      entry.impressions += row.impressions;
      entry.positionWeighted += row.position * row.impressions;
      byAppearance.set(key, entry);
    }

    return Array.from(byAppearance.entries()).map(([searchAppearance, entry]) => ({
      searchType,
      searchAppearance,
      clicks: entry.clicks,
      impressions: entry.impressions,
      ctr: entry.impressions > 0 ? entry.clicks / entry.impressions : 0,
      position: entry.impressions > 0 ? entry.positionWeighted / entry.impressions : 0,
    }));
  }

  const rows = [...aggregate(webResult.rows, 'web'), ...aggregate(discoverResult.rows, 'discover')];

  return NextResponse.json({ ok: true, label, startDate, endDate, trackedUrlCount: urls.length, rows });
}
