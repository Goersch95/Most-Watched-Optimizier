import { fetchVideosByLabel, isDirectusConfigured } from './directus-client';
import { lookupIndexedUrl } from './pipeline';
import { getCachedUrl, setCachedUrl } from './resolved-url-cache-db';

const BATCH_SIZE = 10;

/**
 * Harte Obergrenze, wie viele Assets eines Labels pro Performance-Abfrage
 * live über die Search Console aufgelöst werden. Jedes Asset verbraucht eine
 * echte GSC-URL-Inspection-Anfrage aus demselben geteilten Tages-Kontingent
 * (DAILY_GSC_QUOTA in pipeline.ts) wie der automatische Indexierungs-Check -
 * ohne diese Grenze könnte ein einziger Klick auf ein großes Label (z. B.
 * ein Format mit hunderten Episoden) das Tageskontingent für den Rest des
 * Tages leeren. Die Directus-Query liefert die Videos bereits absteigend
 * nach `published_date` sortiert, daher behält ein Cut-off hier die
 * NEUESTEN Videos - für eine "Top Performer"-Ansicht ohnehin die
 * relevanteren.
 */
const MAX_ASSETS_PER_QUERY = 20;

export type ResolvedLabelVideo = { id: string; url: string };

/**
 * Löst für ein Label live auf: 1) welche Assets liegen laut Directus in
 * diesem Label, 2) welche URL führt Google für jedes Asset tatsächlich als
 * indexiert/kanonisch (über die bestehende lookupIndexedUrl() - identische
 * Logik wie das "URL-Nachschlagen"-Werkzeug: Live-Check, Geoblock-Erkennung,
 * Canonical-Resolve, echte Search-Console-Abfrage). Ersetzt die vorherige
 * Abhängigkeit von bereits getrackten Zeilen (Excel-Upload/Label-Liste) -
 * funktioniert jetzt für JEDES Label, unabhängig davon, ob es im
 * Indexierungs-Checker jemals getrackt wurde.
 */
export async function resolveIndexedUrlsForLabel(label: string): Promise<{
  ok: boolean;
  error?: string;
  resolved: ResolvedLabelVideo[];
  totalAssetsInLabel: number;
  assetsSkippedDueToCap: number;
  assetsSkippedOnLookup: number;
  assetsFromCache: number;
}> {
  if (!isDirectusConfigured()) {
    return {
      ok: false,
      error: 'Directus-GraphQL-API ist nicht konfiguriert (DIRECTUS_GRAPHQL_URL/DIRECTUS_TOKEN fehlen).',
      resolved: [],
      totalAssetsInLabel: 0,
      assetsSkippedDueToCap: 0,
      assetsSkippedOnLookup: 0,
      assetsFromCache: 0,
    };
  }

  const videosResult = await fetchVideosByLabel(label);
  if (!videosResult.ok) {
    return {
      ok: false,
      error: videosResult.error,
      resolved: [],
      totalAssetsInLabel: 0,
      assetsSkippedDueToCap: 0,
      assetsSkippedOnLookup: 0,
      assetsFromCache: 0,
    };
  }

  const totalAssetsInLabel = videosResult.videos.length;
  const capped = videosResult.videos.slice(0, MAX_ASSETS_PER_QUERY);
  const assetsSkippedDueToCap = totalAssetsInLabel - capped.length;

  const resolved: ResolvedLabelVideo[] = [];
  let assetsSkippedOnLookup = 0;
  let assetsFromCache = 0;

  // Bereits einmal erfolgreich aufgelöste Assets werden NICHT erneut gegen
  // Search Console abgefragt - gleiches Prinzip wie der "found"-Status im
  // eigentlichen Indexierungs-Checker (siehe resolved-url-cache-db.ts). Nur
  // Assets ohne Cache-Treffer verbrauchen noch echte GSC-Quota.
  const toLookup = capped.filter((video) => {
    const cachedUrl = getCachedUrl(video.id);
    if (cachedUrl) {
      resolved.push({ id: video.id, url: cachedUrl });
      assetsFromCache += 1;
      return false;
    }
    return true;
  });

  for (let i = 0; i < toLookup.length; i += BATCH_SIZE) {
    const batch = toLookup.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(batch.map((v) => lookupIndexedUrl(v.id)));

    for (let j = 0; j < results.length; j++) {
      const result = results[j];
      const video = batch[j];

      if (!result.ok || !result.requestedUrl) {
        assetsSkippedOnLookup += 1;
        continue;
      }

      // googleCanonical ist Googles tatsächlich geführte kanonische URL
      // (verlässlicher als unser eigener Canonical-Scrape) - requestedUrl als
      // Fallback, falls Google die URL noch nicht kennt (dann liefert die
      // Search-Analytics-Abfrage dafür ohnehin keine Klicks).
      const url = result.googleCanonical ?? result.requestedUrl;
      resolved.push({ id: video.id, url });
      setCachedUrl(video.id, url);
    }
  }

  return { ok: true, resolved, totalAssetsInLabel, assetsSkippedDueToCap, assetsSkippedOnLookup, assetsFromCache };
}
