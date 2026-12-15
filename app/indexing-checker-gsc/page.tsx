'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AppNav } from '@/components/AppNav';
import { downloadXlsx } from '@/lib/download-xlsx';
import { formatViennaDateTime } from '@/lib/indexing-checker/schedule';

type IndexingStatus = 'pending' | 'live' | 'found';

type IndexingCheckRow = {
  id: string;
  url: string;
  t1_publish: string;
  t1_live_confirmed: string | null;
  t2_indexed: string | null;
  delta_minutes: number | null;
  weekday: string;
  slot: string;
  status: IndexingStatus;
  poll_count: number;
  next_poll_at: string;
  created_at: string;
  inspection_link: string | null;
  label: string | null;
  label_list_id: string | null;
};

type LabelList = {
  id: string;
  label: string;
  name: string;
  createdAt: string;
  enabled: boolean;
  lastPolledAt: string | null;
  lastPollError: string | null;
  rowCount: number;
  liveRowCount: number;
};

const STATUS_LABELS: Record<IndexingStatus, string> = {
  pending: 'Wartet auf Publish',
  live: 'Live, wartet auf Google',
  found: 'Indexiert',
};

const STATUS_STYLES: Record<IndexingStatus, string> = {
  pending: 'bg-slate-800 text-slate-300',
  live: 'border border-amber-800 bg-amber-950/50 text-amber-300',
  found: 'border border-emerald-800 bg-emerald-950/50 text-emerald-300',
};

type LastUpload = {
  filename: string;
  uploadedAt: string;
  ingested: number;
  failed: number;
};

type LastPollRun = {
  at: string;
  checked: number;
  foundNow: number;
  quotaUsed: number;
  quotaUsedThisRun?: number;
  pendingRetried: number;
  pendingIngested: number;
  source?: 'auto' | 'manual';
};

type ArchiveSummary = {
  id: string;
  archivedAt: string;
  filename: string | null;
  count: number;
};

/**
 * Der Coolify Scheduled Task feuert alle 20 Minuten - deutlich darüber (mit
 * Puffer für einen einzelnen langsamen/verspäteten Lauf) gilt der letzte Lauf
 * als überfällig und es wird eine Warnung angezeigt, statt dass ein
 * ausgefallener Task erst bei einem zufälligen Blick auf die Seite auffällt.
 */
const POLL_STALE_THRESHOLD_MINUTES = 25;

function minutesSince(iso: string, nowMs: number): number {
  return (nowMs - new Date(iso).getTime()) / 60_000;
}

/**
 * Parallel-Variante zu /indexing-checker: identische Bedienung, aber T2
 * (Indexiert) läuft über die offizielle Search Console URL Inspection API
 * statt über Serper.dev - komplett eigene Datenhaltung
 * (lib/indexing-checker-gsc/db.ts), damit beide unabhängig voneinander
 * laufen und sich die Ergebnisse vergleichen lassen (siehe README).
 */
export default function IndexingCheckerGscPage() {
  const [rows, setRows] = useState<IndexingCheckRow[]>([]);
  const [lastUpload, setLastUpload] = useState<LastUpload | null>(null);
  const [lastPollRun, setLastPollRun] = useState<LastPollRun | null>(null);
  const [pollRunHistory, setPollRunHistory] = useState<LastPollRun[]>([]);
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  const [archives, setArchives] = useState<ArchiveSummary[]>([]);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [isViewer, setIsViewer] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploadSummary, setUploadSummary] = useState<string | null>(null);
  const [recheckSummary, setRecheckSummary] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  async function handleLogout() {
    await fetch('/api/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  }

  async function loadResults() {
    setLoading(true);
    try {
      const res = await fetch('/api/indexing-checker-gsc/results', { cache: 'no-store' });
      const data = await res.json();
      setRows(data.checks ?? []);
      setLastUpload(data.lastUpload ?? null);
      setLastPollRun(data.lastPollRun ?? null);
      setPollRunHistory(data.pollRunHistory ?? []);
      setPendingIds(data.pendingIds ?? []);
      setArchives(data.archives ?? []);
    } finally {
      setLoading(false);
    }
  }

  async function handleDeleteUpload() {
    if (!confirm('Gespeicherte Datei wirklich löschen? Die bereits erfassten Videos/Ergebnisse bleiben erhalten.')) {
      return;
    }

    setDeleting(true);
    try {
      await fetch('/api/indexing-checker-gsc/last-upload', { method: 'DELETE' });
      setLastUpload(null);
    } finally {
      setDeleting(false);
    }
  }

  useEffect(() => {
    loadResults();
  }, []);

  useEffect(() => {
    fetch('/api/session')
      .then((res) => res.json())
      .then((data) => setIsViewer(data.role === 'viewer_gsc'))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const interval = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(interval);
  }, []);

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setError(null);
    setUploadSummary(null);

    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch('/api/indexing-checker-gsc/upload', { method: 'POST', body: formData });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? 'Fehler beim Verarbeiten der Excel-Datei.');
        return;
      }

      const failedCount = data.failed?.length ?? 0;
      setUploadSummary(
        `${data.ingested} ID(s) aufgenommen${
          failedCount ? `, ${failedCount} noch nicht bereit - wird automatisch weiterverfolgt.` : '.'
        }`
      );
      await loadResults();
    } catch {
      setError('Upload fehlgeschlagen. Bitte erneut versuchen.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleRecheckNow() {
    setRechecking(true);
    setError(null);
    setRecheckSummary(null);

    try {
      const res = await fetch('/api/indexing-checker-gsc/recheck-now', { method: 'POST' });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? 'Neu-Prüfen fehlgeschlagen.');
        return;
      }

      setRecheckSummary(
        `${data.urlsResynced ?? 0} URL(s) aktualisiert · ${data.reset} Zeile(n) sofort fällig gemacht · ${data.checked} geprüft, ${data.foundNow} neu gefunden.`
      );
      await loadResults();
    } catch {
      setError('Neu-Prüfen fehlgeschlagen. Bitte erneut versuchen.');
    } finally {
      setRechecking(false);
    }
  }

  async function exportXlsx() {
    const headers = ['ID', 'Label', 'URL', 'Wochentag', 'Slot', 'T1 (Publish)', 'T2 (Indexiert)', 'Delta (Min)', 'Status'];
    const dataRows = rows.map((r) => [
      r.id,
      r.label ?? '',
      r.url,
      r.weekday,
      r.slot,
      r.t1_publish,
      r.t2_indexed ?? '',
      r.delta_minutes ?? '',
      STATUS_LABELS[r.status],
    ]);

    await downloadXlsx('indexierungs-check-search-console.xlsx', [{ name: 'Ergebnisse', headers, rows: dataRows }]);
  }

  const foundRows = rows.filter((r) => r.status === 'found' && r.delta_minutes != null);
  const averagesBySlot = groupAverage(foundRows, (r) => r.slot);
  const averagesByWeekday = groupAverage(foundRows, (r) => r.weekday);

  return (
    <main className="max-w-6xl mx-auto px-6 py-10">
      <AppNav />
      <div className="flex items-start justify-between gap-4 mb-1">
        <h1 className="text-2xl font-bold">Google-Indexierungs-Checker (Search Console)</h1>
        <button
          type="button"
          onClick={handleLogout}
          className="text-sm text-slate-400 hover:text-slate-200 transition-colors whitespace-nowrap"
        >
          Abmelden
        </button>
      </div>
      <p className="text-slate-400 mb-8">
        Parallel-Version des Indexierungs-Checkers: identische Messung (T1 = Publish-Zeitpunkt aus dem CMS, T2 =
        erster Google-Treffer), aber T2 läuft hier über die offizielle Search Console URL Inspection API statt über
        Serper.dev - eigene, unabhängige Datenhaltung, zum direkten Vergleich mit dem Serper-basierten Checker.
      </p>

      {lastPollRun && minutesSince(lastPollRun.at, nowTick) > POLL_STALE_THRESHOLD_MINUTES && (
        <div className="mb-8 rounded border border-red-800 bg-red-950/50 px-4 py-3 text-sm text-red-300">
          ⚠ Automatischer Check überfällig: letzter Lauf vor{' '}
          {Math.round(minutesSince(lastPollRun.at, nowTick))} Minuten ({formatViennaDateTime(lastPollRun.at)} Uhr),
          erwartet wird ein Lauf alle 20 Minuten. Vermutlich läuft der Coolify Scheduled Task gerade nicht.
        </div>
      )}

      {!isViewer && <UrlLookupTool />}

      {!isViewer && (
        <div className="mb-8 rounded border border-dashed border-slate-700 p-6 text-center">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx"
            onChange={handleUpload}
            className="block w-full text-sm text-slate-300 file:mr-4 file:rounded file:border-0 file:bg-red-600 file:px-4 file:py-2 file:text-white hover:file:bg-red-500 file:cursor-pointer"
          />
          <p className="mt-3 text-xs text-slate-500">
            Excel (.xlsx) mit einer Spalte "ID" (z. B. der Dashboard-Export "AssetListExport") oder einfach eine ID
            pro Zeile in Spalte A. Dieselbe Datei wie beim Serper-basierten Checker kann hier separat hochgeladen
            werden, um die Ergebnisse zu vergleichen.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Ein neuer Upload archiviert automatisch die aktuellen Ergebnisse (weiterhin einsehbar unter "Archiv"
            unten) und startet eine neue Tracking-Runde nur mit den IDs aus der neuen Datei.
          </p>
          {uploading && <p className="mt-3 text-sm text-slate-400">Wird verarbeitet…</p>}
          {uploadSummary && <p className="mt-3 text-sm text-emerald-400">{uploadSummary}</p>}
        </div>
      )}

      {error && (
        <div className="mb-8 rounded border border-red-800 bg-red-950/50 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}

      <div className="mb-8 space-y-2 rounded border border-slate-800 bg-slate-900/50 px-4 py-3 text-sm">
        {lastUpload ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-slate-300">
              Letzter Upload: <span className="font-medium text-slate-100">{lastUpload.filename}</span> ·{' '}
              {formatViennaDateTime(lastUpload.uploadedAt)} Uhr · {lastUpload.ingested} ID(s) übernommen
              {lastUpload.failed > 0 ? `, ${lastUpload.failed} noch nicht bereit` : ''}
            </p>
            <div className="flex gap-3">
              {!isViewer && (
                <a
                  href="/api/indexing-checker-gsc/last-upload"
                  className="text-sm text-slate-400 underline decoration-slate-600 hover:text-slate-200 hover:decoration-slate-300"
                >
                  Datei herunterladen
                </a>
              )}
              {!isViewer && (
                <button
                  type="button"
                  onClick={handleDeleteUpload}
                  disabled={deleting}
                  className="text-sm text-red-400 underline decoration-red-800 hover:text-red-300 hover:decoration-red-600 disabled:opacity-50"
                >
                  Löschen
                </button>
              )}
            </div>
          </div>
        ) : (
          <p className="text-slate-400">Noch keine Datei hochgeladen.</p>
        )}

        <p className="text-slate-500">
          Letzter automatischer Check-Lauf:{' '}
          {lastPollRun ? (
            <>
              {formatViennaDateTime(lastPollRun.at)} Uhr · {lastPollRun.checked} geprüft, {lastPollRun.foundNow} neu
              gefunden
              {lastPollRun.pendingRetried > 0
                ? ` · ${lastPollRun.pendingRetried} noch nicht bereite ID(s) erneut versucht, davon ${lastPollRun.pendingIngested} neu aufgenommen`
                : ''}
            </>
          ) : (
            'noch nicht gelaufen'
          )}
        </p>

        {pendingIds.length > 0 && (
          <p className="text-slate-500">
            Wird noch automatisch nachverfolgt ({pendingIds.length}): {pendingIds.join(', ')}
          </p>
        )}
        {recheckSummary && <p className="text-emerald-400">{recheckSummary}</p>}
      </div>

      <PollRunHistorySection history={pollRunHistory} />

      {!isViewer && <LabelListsSection rows={rows} />}

      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Ergebnisse ({rows.length})</h2>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={loadResults}
            className="rounded border border-slate-700 px-3 py-1.5 text-sm hover:bg-slate-900"
          >
            Aktualisieren
          </button>
          {!isViewer && (
            <button
              type="button"
              onClick={handleRecheckNow}
              disabled={rechecking}
              title="Setzt alle offenen Zeilen sofort auf fällig und prüft direkt neu, statt bis zu 24h zu warten."
              className="rounded border border-slate-700 px-3 py-1.5 text-sm hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {rechecking ? 'Prüft…' : 'Offene sofort neu prüfen'}
            </button>
          )}
          <button
            type="button"
            onClick={exportXlsx}
            disabled={rows.length === 0}
            className="rounded bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Excel-Export
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-slate-400 text-sm">Lädt…</p>
      ) : rows.length === 0 ? (
        <p className="text-slate-400 text-sm">Noch keine Videos erfasst.</p>
      ) : (
        <ResultsTable rows={rows} isViewer={isViewer} />
      )}

      {foundRows.length > 0 && (
        <div className="mb-8 grid gap-8 lg:grid-cols-2">
          <AverageTable title="Ø Latenz pro Slot" data={averagesBySlot} />
          <AverageTable title="Ø Latenz pro Wochentag" data={averagesByWeekday} />
        </div>
      )}

      {!isViewer && <ArchiveSection archives={archives} isViewer={isViewer} />}
    </main>
  );
}

type LookupResult = {
  requestedUrl: string;
  indexed: boolean;
  googleCanonical: string | null;
  coverageState: string | null;
  inspectionLink: string | null;
};

/**
 * Eigenständiges Nachschlage-Werkzeug, unabhängig von der Excel-Tracking-
 * Runde: nur eine ID eingeben, liefert live von der echten Search-Console-
 * API, welche URL Google für diese ID tatsächlich als kanonisch/indexiert
 * führt - nützlich z. B. um für neue, noch nicht standardisierte Formate
 * herauszufinden, welchen Slug Google hinter der ID ansetzt, ohne dafür
 * eine ganze Tracking-Runde starten zu müssen.
 */
function UrlLookupTool() {
  const [id, setId] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LookupResult | null>(null);

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    if (!id.trim()) return;

    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const res = await fetch('/api/indexing-checker-gsc/lookup-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: id.trim() }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? 'Nachschlagen fehlgeschlagen.');
        return;
      }

      setResult(data);
    } catch {
      setError('Nachschlagen fehlgeschlagen. Bitte erneut versuchen.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mb-8 rounded border border-slate-800 bg-slate-900/50 p-4">
      <h2 className="mb-1 text-sm font-semibold text-slate-200">URL-Nachschlagen</h2>
      <p className="mb-3 text-xs text-slate-500">
        Nur eine ID eingeben - liefert live, welche URL Google für diese ID tatsächlich als kanonisch/indexiert führt
        (auch für Formate außerhalb des üblichen Trackings, ohne eine Excel-Runde zu starten).
      </p>
      <form onSubmit={handleLookup} className="flex flex-wrap gap-2">
        <input
          type="text"
          value={id}
          onChange={(e) => setId(e.target.value)}
          placeholder="z. B. AAVTRKVHHN59ABMHBQ3Z"
          className="min-w-[220px] flex-1 rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-200"
        />
        <button
          type="submit"
          disabled={loading || !id.trim()}
          className="rounded bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading ? 'Prüft…' : 'Nachschlagen'}
        </button>
      </form>

      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}

      {result && (
        <div className="mt-3 space-y-1 text-sm">
          <p className="text-slate-500">
            Geprüfte URL: <span className="text-slate-300">{result.requestedUrl}</span>
          </p>
          {result.indexed && result.googleCanonical ? (
            <p className="text-emerald-400">
              Von Google indexiert unter:{' '}
              <a
                href={result.googleCanonical}
                target="_blank"
                rel="noopener noreferrer"
                className="underline decoration-emerald-700 hover:decoration-emerald-400"
              >
                {result.googleCanonical}
              </a>
            </p>
          ) : (
            <p className="text-amber-400">
              Noch nicht indexiert{result.coverageState ? ` (Status: ${result.coverageState})` : ''}.
            </p>
          )}
          {result.inspectionLink && (
            <a
              href={result.inspectionLink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block rounded border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              In Search Console öffnen
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Verwaltung dynamischer Label-Listen (neue Directus-GraphQL-API): jede
 * aktive Liste wird vom selben 20-Minuten-Poll-Zyklus wie der reguläre
 * GSC-Check nach neu erschienenen Videos dieses Labels abgefragt (siehe
 * lib/indexing-checker-gsc/label-list-pipeline.ts) - ganz ohne manuellen
 * Excel-Upload. Pausieren stoppt nur das weitere Nachladen, bestehende
 * Zeilen laufen normal weiter; "Endgültig löschen" ist bewusst eine
 * separate, bestätigungspflichtige Aktion, die auch die Zeilen entfernt.
 */
function LabelListsSection({ rows }: { rows: IndexingCheckRow[] }) {
  const [lists, setLists] = useState<LabelList[]>([]);
  const [loading, setLoading] = useState(true);
  const [label, setLabel] = useState('');
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [baselineWarning, setBaselineWarning] = useState<string | null>(null);
  const [baselineOk, setBaselineOk] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch('/api/indexing-checker-gsc/label-lists', { cache: 'no-store' });
      const data = await res.json();
      setLists(data.lists ?? []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!label.trim()) return;

    setCreating(true);
    setError(null);
    setBaselineWarning(null);
    setBaselineOk(false);

    try {
      const res = await fetch('/api/indexing-checker-gsc/label-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label.trim(), name: name.trim() || undefined }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? 'Anlegen fehlgeschlagen.');
        return;
      }

      // baselineWarning ist gesetzt, wenn die Directus-Abfrage beim Anlegen
      // (Markieren der bereits bestehenden Videos als "bekannt") fehlgeschlagen
      // ist - z. B. weil DIRECTUS_GRAPHQL_URL/DIRECTUS_TOKEN fehlen oder die
      // Directus-API gerade nicht erreichbar ist. Die Liste wird trotzdem
      // angelegt (der nächste reguläre Poll holt die Baseline einfach nach),
      // aber ohne diese Anzeige würde man das erst nach dem nächsten
      // 20-Minuten-Poll in der Spalte "Letzter Poll" bemerken.
      if (data.baselineWarning) {
        setBaselineWarning(data.baselineWarning);
      } else {
        setBaselineOk(true);
      }

      setLabel('');
      setName('');
      await load();
    } catch {
      setError('Anlegen fehlgeschlagen. Bitte erneut versuchen.');
    } finally {
      setCreating(false);
    }
  }

  async function handleToggle(list: LabelList) {
    setBusyId(list.id);
    try {
      await fetch(`/api/indexing-checker-gsc/label-lists/${list.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !list.enabled }),
      });
      await load();
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(list: LabelList) {
    if (
      !confirm(
        `Label-Liste "${list.name}" wirklich endgültig löschen? Dabei werden auch alle ${list.rowCount} bereits erfassten Zeilen dieser Liste gelöscht. Zum bloßen Stoppen reicht Pausieren.`
      )
    ) {
      return;
    }

    setBusyId(list.id);
    try {
      await fetch(`/api/indexing-checker-gsc/label-lists/${list.id}`, { method: 'DELETE' });
      await load();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <details className="mb-8 rounded border border-slate-800">
      <summary className="cursor-pointer px-4 py-3 text-sm text-slate-300">
        Label-Listen ({lists.length}) - dynamische, sich laufend aus Directus anreichernde Listen
      </summary>
      <div className="px-4 pb-4">
        <p className="mb-3 text-xs text-slate-500">
          Verfolgt automatisch jedes neu erscheinende Video eines CMS-Labels (neue Directus-API) - bereits zum
          Anlegezeitpunkt existierende Videos werden bewusst NICHT eingelesen, um die geteilte Search-Console-Tages-
          Quota nicht durch einen Backfill-Spike zu belasten.
        </p>

        <form onSubmit={handleCreate} className="mb-4 flex flex-wrap gap-2">
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder='Label, z. B. "Der Wegscheider"'
            className="min-w-[200px] flex-1 rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-200"
          />
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Anzeigename (optional)"
            className="min-w-[160px] flex-1 rounded border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-200"
          />
          <button
            type="submit"
            disabled={creating || !label.trim()}
            className="rounded bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {creating ? 'Legt an…' : 'Liste anlegen'}
          </button>
        </form>

        {error && <p className="mb-3 text-sm text-red-400">{error}</p>}
        {baselineWarning && (
          <p className="mb-3 text-sm text-amber-400">
            Liste wurde angelegt, aber die erste Directus-Abfrage (Markieren der bereits bestehenden Videos) ist
            fehlgeschlagen: {baselineWarning} Der nächste automatische Poll-Lauf versucht es erneut.
          </p>
        )}
        {baselineOk && (
          <p className="mb-3 text-sm text-emerald-400">
            Liste angelegt - die erste Directus-Abfrage war erfolgreich (bestehende Videos wurden als "bekannt"
            markiert).
          </p>
        )}

        {loading ? (
          <p className="text-sm text-slate-400">Lädt…</p>
        ) : lists.length === 0 ? (
          <p className="text-sm text-slate-400">Noch keine Label-Liste angelegt.</p>
        ) : (
          <div className="overflow-x-auto rounded border border-slate-800">
            <table className="w-full text-sm">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">Name</th>
                  <th className="px-3 py-2 text-left font-medium">Label</th>
                  <th className="px-3 py-2 text-left font-medium">Status</th>
                  <th className="px-3 py-2 text-left font-medium">Letzter Poll</th>
                  <th className="px-3 py-2 text-right font-medium">Zeilen</th>
                  <th className="px-3 py-2 text-right font-medium" title="Davon aktuell 'live' - zählt gegen die geteilte Search-Console-Tages-Quota">
                    davon live
                  </th>
                  <th className="px-3 py-2 text-left font-medium">Aktionen</th>
                </tr>
              </thead>
              <tbody>
                {lists.map((l) => {
                  const listRows = rows.filter((r) => r.label_list_id === l.id);
                  const isExpanded = expandedId === l.id;
                  return (
                    <Fragment key={l.id}>
                      <tr className="border-t border-slate-800">
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : l.id)}
                            className="text-left underline decoration-slate-600 hover:decoration-slate-300 disabled:no-underline disabled:cursor-default"
                            disabled={listRows.length === 0}
                          >
                            {isExpanded ? '▾' : '▸'} {l.name}
                          </button>
                        </td>
                        <td className="px-3 py-2 text-slate-400">{l.label}</td>
                        <td className="px-3 py-2">
                          {l.enabled ? (
                            <span className="rounded border border-emerald-800 bg-emerald-950/50 px-2 py-0.5 text-xs text-emerald-300">
                              Aktiv
                            </span>
                          ) : (
                            <span className="rounded border border-slate-700 px-2 py-0.5 text-xs text-slate-400">Pausiert</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-500">
                          {l.lastPolledAt ? (
                            <>
                              {formatViennaDateTime(l.lastPolledAt)} Uhr
                              {l.lastPollError ? <span className="ml-1 text-red-400" title={l.lastPollError}>⚠</span> : null}
                            </>
                          ) : (
                            'noch nicht gelaufen'
                          )}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">{l.rowCount}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{l.liveRowCount}</td>
                        <td className="px-3 py-2">
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => handleToggle(l)}
                              disabled={busyId === l.id}
                              className="rounded border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                            >
                              {l.enabled ? 'Pausieren' : 'Fortsetzen'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDelete(l)}
                              disabled={busyId === l.id}
                              className="rounded border border-red-800 px-2 py-1 text-xs text-red-400 hover:bg-red-950/50 disabled:opacity-50"
                            >
                              Endgültig löschen
                            </button>
                          </div>
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="border-t border-slate-800 bg-slate-950/50">
                          <td colSpan={7} className="p-3">
                            <ResultsTable rows={listRows} isViewer={false} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  );
}

function ResultsTable({
  rows,
  archiveId,
  onRowUpdated,
  isViewer,
}: {
  rows: IndexingCheckRow[];
  /** Nur für Zeilen aus dem Archiv gesetzt - schaltet die Search-Console-Zelle von einem statischen Link auf den On-Demand-Neuprüfungs-Button um. */
  archiveId?: string;
  onRowUpdated?: (row: IndexingCheckRow) => void;
  isViewer?: boolean;
}) {
  return (
    <div className="mb-8 overflow-x-auto rounded border border-slate-800">
      <table className="w-full text-sm">
        <thead className="bg-slate-900 text-slate-400">
          <tr>
            <th className="px-3 py-2 text-left font-medium">ID</th>
            <th className="px-3 py-2 text-left font-medium">Label</th>
            <th className="px-3 py-2 text-left font-medium">Wochentag</th>
            <th className="px-3 py-2 text-left font-medium">Slot</th>
            <th className="px-3 py-2 text-left font-medium">T1 (Publish)</th>
            <th className="px-3 py-2 text-left font-medium">T2 (Indexiert)</th>
            <th className="px-3 py-2 text-right font-medium">Delta</th>
            <th className="px-3 py-2 text-left font-medium">Status</th>
            <th className="px-3 py-2 text-left font-medium">Search Console</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-t border-slate-800 hover:bg-slate-900/50">
              <td className="px-3 py-2">
                <a
                  href={row.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline decoration-slate-600 hover:decoration-slate-300"
                >
                  {row.id}
                </a>
              </td>
              <td className="px-3 py-2 text-slate-400">{row.label ?? '–'}</td>
              <td className="px-3 py-2">{row.weekday}</td>
              <td className="px-3 py-2">{row.slot}</td>
              <td className="px-3 py-2">{formatViennaDateTime(row.t1_publish)}</td>
              <td className="px-3 py-2">{row.t2_indexed ? formatViennaDateTime(row.t2_indexed) : '–'}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                {row.delta_minutes != null ? formatDelta(row.delta_minutes) : '–'}
              </td>
              <td className="px-3 py-2">
                <span className={`rounded px-2 py-1 text-xs ${STATUS_STYLES[row.status]}`}>
                  {STATUS_LABELS[row.status]}
                </span>
              </td>
              <td className="px-3 py-2">
                {archiveId ? (
                  row.status === 'pending' || isViewer ? (
                    '–'
                  ) : (
                    <ArchivedSearchConsoleButton archiveId={archiveId} row={row} onUpdated={onRowUpdated} />
                  )
                ) : row.inspection_link && !isViewer ? (
                  <a
                    href={row.inspection_link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    Prüfen / Indexierung beantragen
                  </a>
                ) : (
                  '–'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Archivierte Zeilen werden nie automatisch weiterverfolgt, ihr
 * inspection_link kann daher beliebig alt/überholt sein. Statt den
 * gespeicherten Link zu öffnen, macht dieser Button auf Klick einen echten,
 * frischen Search-Console-Call, aktualisiert die archivierte Zeile in place
 * (Status springt auf "Indexiert", falls inzwischen soweit) und öffnet erst
 * danach den jetzt aktuellen Such-Console-Stand in einem neuen Tab.
 */
function ArchivedSearchConsoleButton({
  archiveId,
  row,
  onUpdated,
}: {
  archiveId: string;
  row: IndexingCheckRow;
  onUpdated?: (row: IndexingCheckRow) => void;
}) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setChecking(true);
    setError(null);

    try {
      const res = await fetch(`/api/indexing-checker-gsc/archive/${archiveId}/recheck`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? 'Neu-Prüfen fehlgeschlagen.');
        return;
      }

      onUpdated?.(data.row);
      if (data.row.inspection_link) {
        window.open(data.row.inspection_link, '_blank', 'noopener,noreferrer');
      }
    } catch {
      setError('Neu-Prüfen fehlgeschlagen.');
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={handleClick}
        disabled={checking}
        className="rounded border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {checking ? 'Prüft…' : 'Jetzt prüfen & öffnen'}
      </button>
      {error && <span className="text-xs text-red-400">{error}</span>}
    </div>
  );
}

function ArchiveSection({ archives, isViewer }: { archives: ArchiveSummary[]; isViewer: boolean }) {
  if (archives.length === 0) return null;

  return (
    <section className="mb-8">
      <h2 className="mb-4 text-lg font-semibold">Archiv ({archives.length})</h2>
      <div className="space-y-2">
        {archives.map((a) => (
          <ArchiveEntry key={a.id} archive={a} isViewer={isViewer} />
        ))}
      </div>
    </section>
  );
}

function ArchiveEntry({ archive, isViewer }: { archive: ArchiveSummary; isViewer: boolean }) {
  const [rows, setRows] = useState<IndexingCheckRow[] | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleToggle(e: React.SyntheticEvent<HTMLDetailsElement>) {
    if (!e.currentTarget.open || rows !== null) return;

    setLoading(true);
    try {
      const res = await fetch(`/api/indexing-checker-gsc/archive/${archive.id}`, { cache: 'no-store' });
      const data = await res.json();
      setRows(data.checks ?? []);
    } finally {
      setLoading(false);
    }
  }

  function handleRowUpdated(updated: IndexingCheckRow) {
    setRows((prev) => prev?.map((r) => (r.id === updated.id ? updated : r)) ?? prev);
  }

  return (
    <details className="rounded border border-slate-800" onToggle={handleToggle}>
      <summary className="cursor-pointer px-4 py-3 text-sm text-slate-300">
        {formatViennaDateTime(archive.archivedAt)} Uhr
        {archive.filename ? ` · ${archive.filename}` : ''} · {archive.count} Video(s)
      </summary>
      <div className="px-4 pb-4">
        {loading ? (
          <p className="text-sm text-slate-400">Lädt…</p>
        ) : rows && rows.length > 0 ? (
          <ResultsTable rows={rows} archiveId={archive.id} onRowUpdated={handleRowUpdated} isViewer={isViewer} />
        ) : (
          <p className="text-sm text-slate-400">Keine Einträge.</p>
        )}
      </div>
    </details>
  );
}

/**
 * Unterscheidet in der Lauf-Historie optisch zwischen dem Coolify Scheduled
 * Task (automatisch) und einem Klick auf "Offene sofort neu prüfen"
 * (manuell) - beide rufen intern dieselbe runPollingPass()-Funktion auf und
 * wären sonst nicht unterscheidbar. Alteinträge von vor Einführung dieses
 * Felds zeigen keine Badge (Quelle unbekannt).
 */
function PollRunSourceBadge({ source }: { source?: 'auto' | 'manual' }) {
  if (!source) return null;

  return source === 'manual' ? (
    <span className="rounded border border-amber-800 bg-amber-950/50 px-1.5 py-0.5 text-xs text-amber-300">
      Manuell
    </span>
  ) : (
    <span className="rounded border border-slate-700 px-1.5 py-0.5 text-xs text-slate-500">Automatisch</span>
  );
}

/**
 * Nachweis-Log der bisherigen automatischen Poll-Läufe (siehe
 * pollRunHistory in lib/indexing-checker-gsc/db.ts) - eingeklappt, damit die
 * Seite im Normalfall übersichtlich bleibt, aber bei Bedarf lückenlos
 * nachvollziehbar ist, ob der Scheduled Task wirklich alle 20 Minuten lief.
 */
function PollRunHistorySection({ history }: { history: LastPollRun[] }) {
  if (history.length === 0) return null;

  return (
    <details className="mb-8 rounded border border-slate-800">
      <summary className="cursor-pointer px-4 py-3 text-sm text-slate-300">
        Lauf-Historie ({history.length}) - Nachweis der automatischen Checks
      </summary>
      <div className="max-h-96 overflow-y-auto px-4 pb-4">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-slate-950 text-slate-400">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Zeitpunkt</th>
              <th className="px-3 py-2 text-right font-medium">Neu aufgenommen</th>
              <th
                className="px-3 py-2 text-right font-medium"
                title="Echte Search-Console-Anfragen in genau diesem automatischen Lauf - manuelle 'Jetzt prüfen & öffnen'-Klicks im Archiv zählen bewusst nicht mit"
              >
                SC-Anfragen (Lauf)
              </th>
              <th className="px-3 py-2 text-right font-medium">Neu indexiert</th>
              <th className="px-3 py-2 text-right font-medium">Quota (heute gesamt)</th>
            </tr>
          </thead>
          <tbody>
            {history.map((run, i) => (
              <tr
                key={run.at + i}
                className={`border-t border-slate-800 ${run.source === 'manual' ? 'bg-amber-950/20' : ''}`}
              >
                <td className="px-3 py-2">
                  {formatViennaDateTime(run.at)} Uhr <PollRunSourceBadge source={run.source} />
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{run.pendingIngested}</td>
                <td className="px-3 py-2 text-right tabular-nums">{run.quotaUsedThisRun ?? '–'}</td>
                <td className="px-3 py-2 text-right tabular-nums">{run.foundNow}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-500">{run.quotaUsed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function groupAverage(
  rows: IndexingCheckRow[],
  keyFn: (row: IndexingCheckRow) => string
): { key: string; avgMinutes: number; count: number }[] {
  const groups = new Map<string, number[]>();

  for (const row of rows) {
    const key = keyFn(row);
    const values = groups.get(key) ?? [];
    values.push(row.delta_minutes as number);
    groups.set(key, values);
  }

  return Array.from(groups.entries())
    .map(([key, values]) => ({
      key,
      avgMinutes: values.reduce((a, b) => a + b, 0) / values.length,
      count: values.length,
    }))
    .sort((a, b) => a.avgMinutes - b.avgMinutes);
}

function AverageTable({
  title,
  data,
}: {
  title: string;
  data: { key: string; avgMinutes: number; count: number }[];
}) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-slate-300">{title}</h3>
      <div className="overflow-x-auto rounded border border-slate-800">
        <table className="w-full text-sm">
          <thead className="bg-slate-900 text-slate-400">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Gruppe</th>
              <th className="px-3 py-2 text-right font-medium">Ø Delta</th>
              <th className="px-3 py-2 text-right font-medium">n</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.key} className="border-t border-slate-800">
                <td className="px-3 py-2">{d.key}</td>
                <td className="px-3 py-2 text-right tabular-nums">{formatDelta(d.avgMinutes)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-500">{d.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function formatDelta(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const mins = Math.round(minutes % 60);
  return hours > 0 ? `${hours}h ${mins}min` : `${mins}min`;
}
