import { NextRequest, NextResponse } from 'next/server';
import { getAllKnownUrlsForLabel } from '@/lib/indexing-checker-gsc/db';
import {
  buildPageOrFilterGroups,
  MAX_PAGE_FILTER_GROUPS,
  querySearchAnalytics,
  type SearchAnalyticsRow,
} from '@/lib/indexing-checker-gsc/search-analytics-client';

export const dynamic = 'force-dynamic';

type SearchType = 'web' | 'discover';

type TotalRow = { searchType: SearchType; clicks: number; impressions: number; ctr: number; position: number };
type AppearanceRow = {
  searchType: SearchType;
  searchAppearance: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

function weightedAverage(rows: { value: number; weight: number }[]): number {
  const totalWeight = rows.reduce((sum, r) => sum + r.weight, 0);
  if (totalWeight === 0) return 0;
  return rows.reduce((sum, r) => sum + r.value * r.weight, 0) / totalWeight;
}

/** Summiert Page-Zeilen, die zu den bereits für dieses Label getrackten URLs gehören (keys[0] = page). */
function aggregateTotalForLabel(rows: SearchAnalyticsRow[], urlSet: Set<string>, searchType: SearchType): TotalRow {
  const matching = rows.filter((r) => urlSet.has(r.keys[0]));
  const clicks = matching.reduce((s, r) => s + r.clicks, 0);
  const impressions = matching.reduce((s, r) => s + r.impressions, 0);
  const position = weightedAverage(matching.map((r) => ({ value: r.position, weight: r.impressions })));
  return { searchType, clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0, position };
}

/** keys[0] = searchAppearance, da `page` wegen der Google-API-Einschränkung hier nicht als zweite Dimension stehen darf. */
function aggregateAppearance(rows: SearchAnalyticsRow[], searchType: SearchType): AppearanceRow[] {
  const byAppearance = new Map<string, { clicks: number; impressions: number; positionWeighted: number }>();

  for (const row of rows) {
    const appearance = row.keys[0];
    if (!appearance) continue;
    const entry = byAppearance.get(appearance) ?? { clicks: 0, impressions: 0, positionWeighted: 0 };
    entry.clicks += row.clicks;
    entry.impressions += row.impressions;
    entry.positionWeighted += row.position * row.impressions;
    byAppearance.set(appearance, entry);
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
    return NextResponse.json({
      ok: true,
      label,
      startDate,
      endDate,
      trackedUrlCount: 0,
      totals: [] as TotalRow[],
      appearance: [] as AppearanceRow[],
      appearanceScoped: true,
    });
  }
  const urlSet = new Set(urls);
  const scopedByFilter = urls.length <= MAX_PAGE_FILTER_GROUPS;
  const pageFilterGroups = scopedByFilter ? buildPageOrFilterGroups(urls) : undefined;

  const searchTypes: SearchType[] = ['web', 'discover'];

  // Zwei getrennte Abfragen pro Typ, da die API `searchAppearance` NICHT
  // zusammen mit einer anderen Dimension wie `page` gruppieren lässt
  // (live verifizierter Fehler: "Cannot group by search appearance
  // dimension together with another dimension."):
  // 1. Gesamtsummen über die Dimension `page`, clientseitig auf die
  //    getrackten URLs dieses Labels eingeschränkt (zuverlässig, exakt).
  // 2. Aufschlüsselung nach `searchAppearance` allein, nur über
  //    dimensionFilterGroups auf dieselben URLs eingeschränkt - falls die
  //    URL-Anzahl das Sicherheitslimit übersteigt, ungefiltert/site-weit
  //    (klar als solches gekennzeichnet) als bestmöglicher Fallback.
  const [totalResults, appearanceResults] = await Promise.all([
    Promise.all(
      searchTypes.map((searchType) => querySearchAnalytics({ startDate, endDate, dimensions: ['page'], searchType, rowLimit: 25000 }))
    ),
    Promise.all(
      searchTypes.map((searchType) =>
        querySearchAnalytics({
          startDate,
          endDate,
          dimensions: ['searchAppearance'],
          searchType,
          dimensionFilterGroups: pageFilterGroups,
          rowLimit: 25000,
        })
      )
    ),
  ]);

  for (const result of [...totalResults, ...appearanceResults]) {
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: 502 });
    }
  }

  const totals = searchTypes.map((searchType, i) =>
    aggregateTotalForLabel((totalResults[i] as { ok: true; rows: SearchAnalyticsRow[] }).rows, urlSet, searchType)
  );
  const appearance = searchTypes.flatMap((searchType, i) =>
    aggregateAppearance((appearanceResults[i] as { ok: true; rows: SearchAnalyticsRow[] }).rows, searchType)
  );

  return NextResponse.json({
    ok: true,
    label,
    startDate,
    endDate,
    trackedUrlCount: urls.length,
    totals,
    appearance,
    appearanceScoped: scopedByFilter,
  });
}
