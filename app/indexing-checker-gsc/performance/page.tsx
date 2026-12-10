'use client';

import { useEffect, useState } from 'react';
import { AppNav } from '@/components/AppNav';
import { downloadXlsx } from '@/lib/download-xlsx';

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

const SEARCH_TYPE_LABELS: Record<SearchType, string> = {
  web: 'Search',
  discover: 'Discover',
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * Auswertung der Top-Performing-GSC-Daten je Label. Zwei getrennte
 * Abschnitte, weil die Search-Analytics-API "searchAppearance" NICHT
 * zusammen mit einer anderen Dimension wie "page" gruppieren lässt (live
 * verifizierter Fehler: "Cannot group by search appearance dimension
 * together with another dimension.") - die Gesamtsummen (exakt nach Label
 * gefiltert) und die Appearance-Aufschlüsselung (z. B. AI Overviews, sofern
 * Google das für diese Property ausweist) kommen deshalb aus zwei separaten
 * Abfragen. Bewusst NUR auf expliziten Klick auf "Aktuelle GSC Performance
 * abfragen" - läuft nie automatisch im Hintergrund/Poll-Zyklus.
 *
 * Löst live auf (kein Rückgriff auf bereits getrackte Zeilen): zuerst über
 * die Directus-API, welche Assets zu diesem Label gehören, dann für jedes
 * Asset über dieselbe Logik wie das "URL-Nachschlagen"-Werkzeug, welche URL
 * Google tatsächlich indexiert/kanonisch führt. Funktioniert damit für jedes
 * Label, unabhängig davon, ob es im Indexierungs-Checker jemals getrackt
 * wurde - aus Quota-Gründen auf die neuesten 20 Assets pro Label begrenzt
 * (siehe MAX_ASSETS_PER_QUERY in lib/indexing-checker-gsc/label-performance.ts).
 */
export default function GscPerformancePage() {
  const [labels, setLabels] = useState<string[]>([]);
  const [label, setLabel] = useState('');
  const [startDate, setStartDate] = useState(daysAgoIso(28));
  const [endDate, setEndDate] = useState(todayIso());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totals, setTotals] = useState<TotalRow[] | null>(null);
  const [appearance, setAppearance] = useState<AppearanceRow[]>([]);
  const [appearanceScoped, setAppearanceScoped] = useState(true);
  const [topPages, setTopPages] = useState<TopPageRow[]>([]);
  const [trackedUrlCount, setTrackedUrlCount] = useState<number | null>(null);
  const [totalAssetsInLabel, setTotalAssetsInLabel] = useState<number | null>(null);
  const [assetsSkippedDueToCap, setAssetsSkippedDueToCap] = useState(0);
  const [assetsSkippedOnLookup, setAssetsSkippedOnLookup] = useState(0);
  const [assetsFromCache, setAssetsFromCache] = useState(0);

  useEffect(() => {
    fetch('/api/indexing-checker-gsc/results', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        const checks: { label: string | null }[] = data.checks ?? [];
        const distinct = Array.from(new Set(checks.map((r) => r.label).filter((l): l is string => Boolean(l)))).sort();
        setLabels(distinct);
      })
      .catch(() => {});
  }, []);

  async function handleQuery(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim() || !startDate || !endDate) return;

    setLoading(true);
    setError(null);
    setTotals(null);
    setAppearance([]);
    setTopPages([]);

    try {
      const res = await fetch('/api/indexing-checker-gsc/performance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label.trim(), startDate, endDate }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? 'Fehler bei der Search-Analytics-Abfrage.');
        return;
      }

      setTotals(data.totals ?? []);
      setAppearance(data.appearance ?? []);
      setAppearanceScoped(data.appearanceScoped ?? true);
      setTopPages(data.topPages ?? []);
      setTrackedUrlCount(data.trackedUrlCount ?? null);
      setTotalAssetsInLabel(data.totalAssetsInLabel ?? null);
      setAssetsSkippedDueToCap(data.assetsSkippedDueToCap ?? 0);
      setAssetsSkippedOnLookup(data.assetsSkippedOnLookup ?? 0);
      setAssetsFromCache(data.assetsFromCache ?? 0);
    } catch {
      setError('Abfrage fehlgeschlagen. Bitte erneut versuchen.');
    } finally {
      setLoading(false);
    }
  }

  async function exportXlsx() {
    if (!totals) return;
    const topHeaders = ['ID', 'Titel', 'URL', 'Search-Klicks', 'Discover-Klicks', 'Gesamt-Klicks', 'Impressionen', 'CTR', 'Position'];
    const topRows = topPages.map((r) => [
      r.id ?? '–',
      r.title ?? '–',
      r.url,
      r.webClicks,
      r.discoverClicks,
      r.totalClicks,
      r.impressions,
      Math.round((r.ctr ?? 0) * 10000) / 100,
      Math.round((r.position ?? 0) * 100) / 100,
    ]);

    const headers = ['Zeitraum-Start', 'Zeitraum-Ende', 'Label', 'Abschnitt', 'Typ', 'Appearance', 'Klicks', 'Impressionen', 'CTR', 'Position'];
    const totalRows = totals.map((r) => [
      startDate,
      endDate,
      label,
      'Gesamt',
      SEARCH_TYPE_LABELS[r.searchType],
      '–',
      r.clicks,
      r.impressions,
      Math.round(r.ctr * 10000) / 100,
      Math.round(r.position * 100) / 100,
    ]);
    const appearanceRows = appearance.map((r) => [
      startDate,
      endDate,
      label,
      'Appearance',
      SEARCH_TYPE_LABELS[r.searchType],
      r.searchAppearance,
      r.clicks,
      r.impressions,
      Math.round(r.ctr * 10000) / 100,
      Math.round(r.position * 100) / 100,
    ]);

    await downloadXlsx(`gsc-performance-${label.trim()}.xlsx`, [
      { name: 'Top 10 Videos', headers: topHeaders, rows: topRows },
      { name: 'Performance', headers, rows: [...totalRows, ...appearanceRows] },
    ]);
  }

  const totalClicks = totals?.reduce((sum, r) => sum + r.clicks, 0) ?? 0;

  return (
    <main className="max-w-6xl mx-auto px-6 py-10">
      <AppNav />
      <h1 className="mb-1 text-2xl font-bold">GSC-Performance nach Label</h1>
      <p className="mb-8 text-slate-400">
        Top-10-Rangliste der einzelnen Videos eines Labels nach Gesamt-Klicks über alle Kanäle hinweg (Search +
        Discover zusammengezählt), dazu Gesamtsummen nach Search/Discover sowie separat eine Aufschlüsselung nach
        den von Google tatsächlich gemeldeten "searchAppearance"-Werten (z. B. AI Overviews, sofern Google das für
        diese Property ausweist). Fragt live über Directus ab, welche Assets zu diesem Label gehören, und löst für
        jedes davon die tatsächlich von Google indexierte URL auf - unabhängig davon, ob das Video im
        Indexierungs-Checker jemals getrackt wurde. Läuft nur auf Klick - keine automatische Hintergrund-Abfrage.
      </p>

      <form onSubmit={handleQuery} className="mb-8 flex flex-wrap items-end gap-3 rounded border border-slate-800 bg-slate-900/50 p-4">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-slate-500">Label</label>
          <input
            type="text"
            list="known-labels"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder='z. B. "Der Wegscheider"'
            className="min-w-[220px] rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-200"
          />
          <datalist id="known-labels">
            {labels.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-slate-500">Von</label>
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-200"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-slate-500">Bis</label>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-200"
          />
        </div>
        <button
          type="submit"
          disabled={loading || !label.trim()}
          className="rounded bg-red-600 px-4 py-1.5 text-sm text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? 'Fragt ab…' : 'Aktuelle GSC Performance abfragen'}
        </button>
      </form>

      {error && (
        <div className="mb-8 rounded border border-red-800 bg-red-950/50 px-4 py-3 text-sm text-red-300">
          Fehler bei der Search-Analytics-Abfrage: {error}
        </div>
      )}

      {totals && (
        <>
          <div className="mb-4 flex items-center justify-between">
            <div className="text-sm text-slate-400">
              <p>
                {totalAssetsInLabel != null ? `${totalAssetsInLabel} Asset(s) im Label "${label}"` : ''}
                {trackedUrlCount != null ? `, ${trackedUrlCount} davon bei Google aufgelöst` : ''}
                {assetsFromCache > 0 ? ` (${assetsFromCache} davon aus dem Cache, keine neue Anfrage)` : ''} ·{' '}
                {totalClicks} Klicks gesamt im Zeitraum
              </p>
              {(assetsSkippedDueToCap > 0 || assetsSkippedOnLookup > 0) && (
                <p className="text-xs text-slate-500">
                  {assetsSkippedDueToCap > 0 &&
                    `${assetsSkippedDueToCap} wegen der Obergrenze (max. 20 Assets/Abfrage) übersprungen. `}
                  {assetsSkippedOnLookup > 0 &&
                    `${assetsSkippedOnLookup} Asset(s) konnten nicht aufgelöst werden (z. B. Tages-Quota erreicht, Asset nicht live/geoblockt).`}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={exportXlsx}
              disabled={totals.length === 0}
              className="rounded border border-slate-700 px-3 py-1.5 text-sm hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Excel-Export
            </button>
          </div>

          {trackedUrlCount === 0 ? (
            <p className="text-sm text-slate-400">
              {totalAssetsInLabel ? (
                <>
                  {totalAssetsInLabel} Asset(s) im Label gefunden, aber keines davon konnte bei Google aufgelöst
                  werden (z. B. Tages-Quota erreicht oder alle geoblockt/nicht live).
                </>
              ) : (
                <>Kein Asset mit diesem Label bei Directus gefunden - Label-Name genau prüfen.</>
              )}
            </p>
          ) : (
            <>
              <section className="mb-8">
                <h2 className="mb-2 text-sm font-semibold text-slate-300">Top {Math.min(10, topPages.length)} Videos</h2>
                <p className="mb-2 text-xs text-slate-500">
                  Nach Gesamt-Klicks über alle Kanäle (Search + Discover zusammengezählt) gerankt, nicht pro Kanal getrennt.
                </p>
                {topPages.length === 0 ? (
                  <p className="text-sm text-slate-400">Keine Klick-Daten für diesen Zeitraum.</p>
                ) : (
                  <div className="overflow-x-auto rounded border border-slate-800">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-900 text-slate-400">
                        <tr>
                          <th className="px-3 py-2 text-left font-medium">#</th>
                          <th className="px-3 py-2 text-left font-medium">Video</th>
                          <th className="px-3 py-2 text-right font-medium">Search</th>
                          <th className="px-3 py-2 text-right font-medium">Discover</th>
                          <th className="px-3 py-2 text-right font-medium">Gesamt-Klicks</th>
                          <th className="px-3 py-2 text-right font-medium">Impressionen</th>
                          <th className="px-3 py-2 text-right font-medium">CTR</th>
                          <th className="px-3 py-2 text-right font-medium">Ø Position</th>
                        </tr>
                      </thead>
                      <tbody>
                        {topPages.map((r, i) => (
                          <tr key={r.url} className="border-t border-slate-800">
                            <td className="px-3 py-2 text-slate-500">{i + 1}</td>
                            <td className="px-3 py-2">
                              <a
                                href={r.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline decoration-slate-600 hover:decoration-slate-300"
                              >
                                {r.title ?? r.id ?? r.url}
                              </a>
                              {r.title && r.id && <div className="text-xs text-slate-500">{r.id}</div>}
                            </td>
                            <td className="px-3 py-2 text-right tabular-nums">{r.webClicks}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{r.discoverClicks}</td>
                            <td className="px-3 py-2 text-right tabular-nums font-medium">{r.totalClicks}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{r.impressions}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{((r.ctr ?? 0) * 100).toFixed(2)}%</td>
                            <td className="px-3 py-2 text-right tabular-nums">{(r.position ?? 0).toFixed(1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="mb-8">
                <h2 className="mb-2 text-sm font-semibold text-slate-300">Gesamt nach Typ</h2>
                <div className="overflow-x-auto rounded border border-slate-800">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-900 text-slate-400">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium">Typ</th>
                        <th className="px-3 py-2 text-right font-medium">Klicks</th>
                        <th className="px-3 py-2 text-right font-medium">Impressionen</th>
                        <th className="px-3 py-2 text-right font-medium">CTR</th>
                        <th className="px-3 py-2 text-right font-medium">Ø Position</th>
                      </tr>
                    </thead>
                    <tbody>
                      {totals.map((r) => (
                        <tr key={r.searchType} className="border-t border-slate-800">
                          <td className="px-3 py-2">{SEARCH_TYPE_LABELS[r.searchType]}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{r.clicks}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{r.impressions}</td>
                          <td className="px-3 py-2 text-right tabular-nums">{((r.ctr ?? 0) * 100).toFixed(2)}%</td>
                          <td className="px-3 py-2 text-right tabular-nums">{(r.position ?? 0).toFixed(1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section>
                <h2 className="mb-2 text-sm font-semibold text-slate-300">Aufschlüsselung nach Appearance</h2>
                <p className="mb-2 text-xs text-slate-500">
                  {appearanceScoped
                    ? 'Beschränkt auf die für dieses Label aufgelösten URLs.'
                    : `Zu viele aufgelöste URLs für eine gezielte Filterung (> ${trackedUrlCount} URLs) - zeigt stattdessen die site-weiten Werte über alle Seiten, nicht nur dieses Label.`}
                </p>
                {appearance.length === 0 ? (
                  <p className="text-sm text-slate-400">Keine Appearance-Daten für diesen Zeitraum.</p>
                ) : (
                  <div className="overflow-x-auto rounded border border-slate-800">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-900 text-slate-400">
                        <tr>
                          <th className="px-3 py-2 text-left font-medium">Typ</th>
                          <th className="px-3 py-2 text-left font-medium">Appearance</th>
                          <th className="px-3 py-2 text-right font-medium">Klicks</th>
                          <th className="px-3 py-2 text-right font-medium">Impressionen</th>
                          <th className="px-3 py-2 text-right font-medium">CTR</th>
                          <th className="px-3 py-2 text-right font-medium">Ø Position</th>
                        </tr>
                      </thead>
                      <tbody>
                        {[...appearance]
                          .sort((a, b) => b.clicks - a.clicks)
                          .map((r, i) => (
                            <tr key={i} className="border-t border-slate-800">
                              <td className="px-3 py-2">{SEARCH_TYPE_LABELS[r.searchType]}</td>
                              <td className="px-3 py-2 text-slate-400">{r.searchAppearance}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{r.clicks}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{r.impressions}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{((r.ctr ?? 0) * 100).toFixed(2)}%</td>
                              <td className="px-3 py-2 text-right tabular-nums">{(r.position ?? 0).toFixed(1)}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
    </main>
  );
}
