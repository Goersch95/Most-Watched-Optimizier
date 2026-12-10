'use client';

import { useEffect, useState } from 'react';
import { AppNav } from '@/components/AppNav';
import { downloadXlsx } from '@/lib/download-xlsx';

type PerformanceRow = {
  searchType: 'web' | 'discover';
  searchAppearance: string | null;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
};

const SEARCH_TYPE_LABELS: Record<'web' | 'discover', string> = {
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
 * Auswertung der Top-Performing-GSC-Daten je Label (Klicks nach
 * Search/Discover, aufgeschlüsselt nach den von Google tatsächlich
 * gelieferten searchAppearance-Werten, z. B. "AI Overviews" sofern Google es
 * für diese Property ausweist). Bewusst NUR auf expliziten Klick auf
 * "Aktuelle GSC Performance abfragen" - läuft nie automatisch im
 * Hintergrund/Poll-Zyklus, anders als der Indexierungs-Check.
 *
 * Beschränkt sich auf URLs, die dieser Checker für das Label bereits
 * getrackt hat (Excel-Upload oder Label-Liste) - keine breitere,
 * site-weite Auswertung unabhängig von der Tracking-Historie.
 */
export default function GscPerformancePage() {
  const [labels, setLabels] = useState<string[]>([]);
  const [label, setLabel] = useState('');
  const [startDate, setStartDate] = useState(daysAgoIso(28));
  const [endDate, setEndDate] = useState(todayIso());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<PerformanceRow[] | null>(null);
  const [trackedUrlCount, setTrackedUrlCount] = useState<number | null>(null);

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
    setRows(null);

    try {
      const res = await fetch('/api/indexing-checker-gsc/performance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label.trim(), startDate, endDate }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? 'Abfrage fehlgeschlagen.');
        return;
      }

      setRows(data.rows ?? []);
      setTrackedUrlCount(data.trackedUrlCount ?? null);
    } catch {
      setError('Abfrage fehlgeschlagen. Bitte erneut versuchen.');
    } finally {
      setLoading(false);
    }
  }

  async function exportXlsx() {
    if (!rows) return;
    const headers = ['Zeitraum-Start', 'Zeitraum-Ende', 'Label', 'Typ', 'Appearance', 'Klicks', 'Impressionen', 'CTR', 'Position'];
    const dataRows = rows.map((r) => [
      startDate,
      endDate,
      label,
      SEARCH_TYPE_LABELS[r.searchType],
      r.searchAppearance ?? '–',
      r.clicks,
      r.impressions,
      Math.round(r.ctr * 10000) / 100,
      Math.round(r.position * 100) / 100,
    ]);

    await downloadXlsx(`gsc-performance-${label.trim()}.xlsx`, [{ name: 'Performance', headers, rows: dataRows }]);
  }

  const totalClicks = rows?.reduce((sum, r) => sum + r.clicks, 0) ?? 0;

  return (
    <main className="max-w-6xl mx-auto px-6 py-10">
      <AppNav />
      <h1 className="mb-1 text-2xl font-bold">GSC-Performance nach Label</h1>
      <p className="mb-8 text-slate-400">
        Klicks/Impressionen aus der Search-Console-Performance-API (Search Analytics), aufgeschlüsselt nach
        Search/Discover und den von Google tatsächlich gemeldeten "searchAppearance"-Werten (z. B. AI Overviews,
        sofern Google das für diese Property ausweist). Beschränkt auf bereits getrackte URLs dieses Labels
        (Excel-Upload oder Label-Liste). Läuft nur auf Klick - keine automatische Hintergrund-Abfrage.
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
        <div className="mb-8 rounded border border-red-800 bg-red-950/50 px-4 py-3 text-sm text-red-300">{error}</div>
      )}

      {rows && (
        <>
          <div className="mb-4 flex items-center justify-between">
            <p className="text-sm text-slate-400">
              {trackedUrlCount != null ? `${trackedUrlCount} getrackte URL(s) für "${label}"` : ''} · {totalClicks}{' '}
              Klicks gesamt im Zeitraum
            </p>
            <button
              type="button"
              onClick={exportXlsx}
              disabled={rows.length === 0}
              className="rounded border border-slate-700 px-3 py-1.5 text-sm hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Excel-Export
            </button>
          </div>

          {rows.length === 0 ? (
            <p className="text-sm text-slate-400">Keine Daten für diesen Zeitraum/dieses Label.</p>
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
                  {[...rows]
                    .sort((a, b) => b.clicks - a.clicks)
                    .map((r, i) => (
                      <tr key={i} className="border-t border-slate-800">
                        <td className="px-3 py-2">{SEARCH_TYPE_LABELS[r.searchType]}</td>
                        <td className="px-3 py-2 text-slate-400">{r.searchAppearance ?? '–'}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.clicks}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.impressions}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{(r.ctr * 100).toFixed(2)}%</td>
                        <td className="px-3 py-2 text-right tabular-nums">{r.position.toFixed(1)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </main>
  );
}
