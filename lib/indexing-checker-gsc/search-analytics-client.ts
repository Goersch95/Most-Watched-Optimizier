import { getSearchConsoleClient } from './search-console-client';

/**
 * Search Console Search-Analytics-("Performance")-API -
 * webmasters/v3/sites/{siteUrl}/searchAnalytics/query. Andere API-Oberfläche
 * als die URL Inspection API (search-console-client.ts), gleicher
 * Service-Account/Scope (webmasters.readonly), siehe getSearchConsoleClient.
 *
 * ACHTUNG: dieser Endpoint-Pfad ist aus dieser Entwicklungsumgebung NICHT
 * live gegen Googles Doku/API verifizierbar (developers.google.com nicht
 * erreichbar) - vor dem produktiven Einsatz auf echter Infrastruktur
 * (QA/Prod) real testen.
 */
const QUERY_URL_TEMPLATE = (siteUrl: string) =>
  `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`;

export type SearchAnalyticsRow = {
  keys: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

export type SearchAnalyticsQueryParams = {
  startDate: string;
  endDate: string;
  dimensions: string[];
  /** Es gibt KEIN searchType "ai" - AI-Auftritte laufen (falls überhaupt verfügbar) über die searchAppearance-Dimension. */
  searchType?: 'web' | 'discover' | 'googleNews' | 'image' | 'video';
  dimensionFilterGroups?: { filters: { dimension: string; operator: string; expression: string }[] }[];
  rowLimit?: number;
};

/**
 * Live gegen die echte API verifiziert (Fehlertext): "Cannot group by search
 * appearance dimension together with another dimension." - `searchAppearance`
 * darf NICHT zusammen mit einer anderen Dimension (z. B. `page`) in
 * `dimensions` stehen. Eine Page-Einschränkung ist deshalb nur noch über
 * `dimensionFilterGroups` möglich, nicht mehr über `page` als zusätzliche
 * Ausgabe-Dimension.
 *
 * Für "nur diese URLs" braucht es EIN Filter PRO Gruppe (laut Google-Doku:
 * Filter innerhalb einer Gruppe werden UND-verknüpft, mehrere Gruppen
 * dagegen ODER-verknüpft) - eine Gruppe mit vielen Filtern auf derselben
 * Dimension würde nie zutreffen (eine Zeile kann nicht gleichzeitig zwei
 * verschiedene `page`-Werte haben). Ob es eine harte Obergrenze für die
 * Anzahl der Filtergruppen gibt, ist aus dieser Umgebung nicht gegen die
 * Doku verifizierbar - MAX_PAGE_FILTER_GROUPS ist ein konservativer,
 * selbst gesetzter Sicherheitswert.
 */
export const MAX_PAGE_FILTER_GROUPS = 200;

export function buildPageOrFilterGroups(
  urls: string[]
): { filters: { dimension: string; operator: string; expression: string }[] }[] {
  return urls.map((url) => ({ filters: [{ dimension: 'page', operator: 'equals', expression: url }] }));
}

export async function querySearchAnalytics(
  params: SearchAnalyticsQueryParams
): Promise<{ ok: true; rows: SearchAnalyticsRow[] } | { ok: false; error: string }> {
  const client = getSearchConsoleClient();
  const siteUrl = process.env.GSC_SITE_URL;

  if (!client || !siteUrl) {
    return { ok: false, error: 'Search Console ist nicht konfiguriert (GSC_SERVICE_ACCOUNT_EMAIL/_PRIVATE_KEY/GSC_SITE_URL fehlen).' };
  }

  try {
    const res = await client.request<{ rows?: SearchAnalyticsRow[] }>({
      url: QUERY_URL_TEMPLATE(siteUrl),
      method: 'POST',
      data: {
        startDate: params.startDate,
        endDate: params.endDate,
        dimensions: params.dimensions,
        type: params.searchType,
        dimensionFilterGroups: params.dimensionFilterGroups,
        rowLimit: params.rowLimit ?? 1000,
      },
    });

    return { ok: true, rows: res.data?.rows ?? [] };
  } catch (err) {
    return { ok: false, error: `Fehler bei der Search-Analytics-Abfrage: ${err instanceof Error ? err.message : String(err)}` };
  }
}
