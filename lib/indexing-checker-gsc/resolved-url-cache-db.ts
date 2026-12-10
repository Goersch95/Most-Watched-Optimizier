import fs from 'node:fs';
import path from 'node:path';

/**
 * Dauerhafter Cache: Asset-ID -> einmal erfolgreich über Search Console
 * aufgelöste URL. Gleiches Prinzip wie der "found"-Status im eigentlichen
 * Indexierungs-Checker (lib/indexing-checker-gsc/db.ts) - einmal erfolgreich
 * aufgelöst, wird nie wieder automatisch neu geprüft, da sich die
 * kanonische/indexierte URL eines bereits bestätigten Assets praktisch nicht
 * mehr ändert. Verhindert, dass wiederholte Performance-Abfragen für dasselbe
 * Label (oder überschneidende Label) dieselben Assets immer wieder gegen die
 * geteilte Search-Console-Tages-Quota verbrauchen (lib/indexing-checker-gsc/
 * label-performance.ts). Nur ERFOLGREICHE Auflösungen werden gecacht - ein
 * (noch) nicht auflösbares Asset (nicht live, noch nicht indexiert,
 * Tages-Limit erreicht) wird beim nächsten Mal erneut versucht, da sich das
 * durchaus noch ändern kann.
 */
type CacheEntry = { url: string; resolvedAt: string };
type Store = Record<string, CacheEntry>;

const DB_PATH =
  process.env.INDEXING_GSC_RESOLVED_URL_CACHE_PATH ||
  path.join(process.cwd(), 'data', 'indexing-checker-gsc-resolved-url-cache.json');

let store: Store | null = null;

function load(): Store {
  if (store) return store;

  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

  if (fs.existsSync(DB_PATH)) {
    try {
      store = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
    } catch {
      store = {};
    }
  } else {
    store = {};
  }

  return store as Store;
}

function persist(): void {
  if (!store) return;
  fs.writeFileSync(DB_PATH, JSON.stringify(store, null, 2), 'utf-8');
}

export function getCachedUrl(assetId: string): string | null {
  return load()[assetId]?.url ?? null;
}

export function setCachedUrl(assetId: string, url: string): void {
  const s = load();
  s[assetId] = { url, resolvedAt: new Date().toISOString() };
  persist();
}
