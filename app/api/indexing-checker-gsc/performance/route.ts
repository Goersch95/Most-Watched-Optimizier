import { NextRequest, NextResponse } from 'next/server';
import { fetchCmsProduct } from '@/lib/cms-client';
import { resolveIndexedUrlsForLabel } from '@/lib/indexing-checker-gsc/label-performance';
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
type TopPageRow = {
  id: string | null;
  url: string;
  title: string | null;
  webClicks: number;
  discoverClicks: number;
  totalClicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

const TOP_PAGES_LIMIT = 10;

/**
 * Google liefert für manche Zeilen keine vollständigen numerischen Felder
 * (live beobachtet: ein Feld fehlte/war nicht die erwartete Zahl) - ohne
 * dieses Abfangen würde eine fehlende Zahl zu NaN in der Summe führen, was
 * `NextResponse.json()` beim Serialisieren lautlos zu `null` macht
 * (JSON.stringify(NaN) === 'null') und auf der Oberfläche erst beim Aufruf
 * von `.toFixed()` auf `null` als Client-Absturz sichtbar wird. Deshalb hier
 * an der Quelle jede Zahl robust parsen statt erst beim Rendern zu validieren.
 */
function safeNumber(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function weightedAverage(rows: { value: number; weight: number }[]): number {
  const totalWeight = rows.reduce((sum, r) => sum + r.weight, 0);
  if (totalWeight === 0) return 0;
  return rows.reduce((sum, r) => sum + r.value * r.weight, 0) / totalWeight;
}

/** Summiert Page-Zeilen, die zu den bereits für dieses Label getrackten URLs gehören (keys[0] = page). */
function aggregateTotalForLabel(rows: SearchAnalyticsRow[], urlSet: Set<string>, searchType: SearchType): TotalRow {
  const matching = rows.filter((r) => urlSet.has(r.keys[0]));
  const clicks = matching.reduce((s, r) => s + safeNumber(r.clicks), 0);
  const impressions = matching.reduce((s, r) => s + safeNumber(r.impressions), 0);
  const position = weightedAverage(matching.map((r) => ({ value: safeNumber(r.position), weight: safeNumber(r.impressions) })));
  return { searchType, clicks, impressions, ctr: impressions > 0 ? clicks / impressions : 0, position };
}

/** keys[0] = searchAppearance, da `page` wegen der Google-API-Einschränkung hier nicht als zweite Dimension stehen darf. */
function aggregateAppearance(rows: SearchAnalyticsRow[], searchType: SearchType): AppearanceRow[] {
  const byAppearance = new Map<string, { clicks: number; impressions: number; positionWeighted: number }>();

  for (const row of rows) {
    const appearance = row.keys[0];
    if (!appearance) continue;
    const entry = byAppearance.get(appearance) ?? { clicks: 0, impressions: 0, positionWeighted: 0 };
    const clicks = safeNumber(row.clicks);
    const impressions = safeNumber(row.impressions);
    entry.clicks += clicks;
    entry.impressions += impressions;
    entry.positionWeighted += safeNumber(row.position) * impressions;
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
 * Rangliste der einzelnen Videos/URLs eines Labels nach Gesamt-Klicks über
 * ALLE Kanäle (Search + Discover) zusammengezählt - nicht pro Kanal getrennt,
 * da "Top Performer" sich auf das einzelne Video bezieht, nicht auf eine
 * Kanal/Video-Kombination. `keys[0]` = page, da hier (wie bei
 * aggregateTotalForLabel) nur die Dimension `page` abgefragt wird.
 */
function buildTopPages(
  webRows: SearchAnalyticsRow[],
  discoverRows: SearchAnalyticsRow[],
  urlSet: Set<string>,
  urlToId: Map<string, string>
): TopPageRow[] {
  const byUrl = new Map<string, { webClicks: number; discoverClicks: number; impressions: number; positionWeighted: number }>();

  function add(rows: SearchAnalyticsRow[], key: 'webClicks' | 'discoverClicks') {
    for (const row of rows) {
      const url = row.keys[0];
      if (!urlSet.has(url)) continue;

      const entry = byUrl.get(url) ?? { webClicks: 0, discoverClicks: 0, impressions: 0, positionWeighted: 0 };
      const clicks = safeNumber(row.clicks);
      const impressions = safeNumber(row.impressions);
      entry[key] += clicks;
      entry.impressions += impressions;
      entry.positionWeighted += safeNumber(row.position) * impressions;
      byUrl.set(url, entry);
    }
  }

  add(webRows, 'webClicks');
  add(discoverRows, 'discoverClicks');

  return Array.from(byUrl.entries())
    .map(([url, entry]) => {
      const totalClicks = entry.webClicks + entry.discoverClicks;
      return {
        id: urlToId.get(url) ?? null,
        url,
        title: null as string | null,
        webClicks: entry.webClicks,
        discoverClicks: entry.discoverClicks,
        totalClicks,
        impressions: entry.impressions,
        ctr: entry.impressions > 0 ? totalClicks / entry.impressions : 0,
        position: entry.impressions > 0 ? entry.positionWeighted / entry.impressions : 0,
      };
    })
    .sort((a, b) => b.totalClicks - a.totalClicks)
    .slice(0, TOP_PAGES_LIMIT);
}

/**
 * Reichert die (bereits auf Top 10 begrenzte) Rangliste um den CMS-Longtitel
 * (`title_long` über die bestehende Scheduling-API, lib/cms-client.ts) an -
 * dieselbe Quelle, die auch für Excel-Upload-Zeilen und Label-Listen-Zeilen
 * (über fetchIngestMetadata) genutzt wird, unabhängig von deren Herkunft.
 * Bewusst erst NACH der Top-10-Begrenzung aufgerufen, nie für alle getrackten
 * URLs eines Labels - hält die Anzahl zusätzlicher CMS-Aufrufe pro Abfrage
 * konstant klein (max. 10).
 */
async function enrichWithTitles(rows: TopPageRow[]): Promise<TopPageRow[]> {
  const titles = await Promise.all(
    rows.map(async (row) => {
      if (!row.id) return null;
      const cmsProduct = await fetchCmsProduct(row.id);
      return typeof cmsProduct?.title_long === 'string' ? cmsProduct.title_long : null;
    })
  );

  return rows.map((row, i) => ({ ...row, title: titles[i] }));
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

  // Löst live über Directus auf, welche Assets zu diesem Label gehören, und
  // für jedes davon, welche URL Google tatsächlich indexiert/kanonisch führt
  // (dieselbe Logik wie das "URL-Nachschlagen"-Werkzeug) - unabhängig davon,
  // ob das Video jemals im Indexierungs-Checker (Excel-Upload/Label-Liste)
  // getrackt wurde.
  const resolution = await resolveIndexedUrlsForLabel(label);
  if (!resolution.ok) {
    return NextResponse.json({ error: resolution.error }, { status: 502 });
  }

  if (resolution.resolved.length === 0) {
    return NextResponse.json({
      ok: true,
      label,
      startDate,
      endDate,
      trackedUrlCount: 0,
      totalAssetsInLabel: resolution.totalAssetsInLabel,
      assetsSkippedDueToCap: resolution.assetsSkippedDueToCap,
      assetsSkippedOnLookup: resolution.assetsSkippedOnLookup,
      assetsFromCache: resolution.assetsFromCache,
      totals: [] as TotalRow[],
      appearance: [] as AppearanceRow[],
      appearanceScoped: true,
      topPages: [] as TopPageRow[],
    });
  }

  const urls = resolution.resolved.map((r) => r.url);
  const urlToId = new Map(resolution.resolved.map((r) => [r.url, r.id]));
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
  const topPages = await enrichWithTitles(
    buildTopPages(
      (totalResults[0] as { ok: true; rows: SearchAnalyticsRow[] }).rows,
      (totalResults[1] as { ok: true; rows: SearchAnalyticsRow[] }).rows,
      urlSet,
      urlToId
    )
  );

  return NextResponse.json({
    ok: true,
    label,
    startDate,
    endDate,
    trackedUrlCount: urls.length,
    totalAssetsInLabel: resolution.totalAssetsInLabel,
    assetsSkippedDueToCap: resolution.assetsSkippedDueToCap,
    assetsSkippedOnLookup: resolution.assetsSkippedOnLookup,
    assetsFromCache: resolution.assetsFromCache,
    totals,
    appearance,
    appearanceScoped: scopedByFilter,
    topPages,
  });
}
