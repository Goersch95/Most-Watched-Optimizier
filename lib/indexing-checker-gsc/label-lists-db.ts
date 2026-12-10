import fs from 'node:fs';
import path from 'node:path';
import { deleteChecksByLabelListId } from './db';

/**
 * Eigene JSON-Speicherdatei für Label-Listen (dynamische, sich laufend aus
 * der Directus-API anreichernde Listen nach CMS-Label) - bewusst getrennt
 * von indexing-checker-gsc.json, gleiches Muster wie die Trennung zwischen
 * Serper- und Search-Console-Checker: ein Bugfix/Datenproblem hier soll die
 * eigentliche Tracking-Tabelle nicht mitreißen.
 */
export type LabelList = {
  id: string;
  label: string;
  name: string;
  createdAt: string;
  enabled: boolean;
  /**
   * Bereits gesehene Directus-Video-IDs - inklusive der beim Anlegen der
   * Liste bereits vorhandenen (werden bewusst NICHT automatisch
   * eingelesen/geprüft, siehe label-list-pipeline.ts: "nur neue Videos ab
   * jetzt", um einen Quota-Spike durch einen sofortigen Backfill zu
   * vermeiden). Eine ID landet hier erst, wenn ingestId() für sie
   * tatsächlich erfolgreich war.
   */
  knownVideoIds: string[];
  lastPolledAt: string | null;
  lastPollError: string | null;
};

type Store = {
  lists: LabelList[];
};

const DB_PATH =
  process.env.INDEXING_GSC_LABEL_LISTS_DB_PATH || path.join(process.cwd(), 'data', 'indexing-checker-gsc-label-lists.json');

let store: Store | null = null;

function load(): Store {
  if (store) return store;

  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

  const empty: Store = { lists: [] };

  if (fs.existsSync(DB_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
      store = { ...empty, ...parsed };
    } catch {
      store = empty;
    }
  } else {
    store = empty;
  }

  return store as Store;
}

function persist(): void {
  if (!store) return;
  fs.writeFileSync(DB_PATH, JSON.stringify(store, null, 2), 'utf-8');
}

export function createList(label: string, name: string): LabelList {
  const s = load();
  const list: LabelList = {
    id: new Date().toISOString(),
    label,
    name,
    createdAt: new Date().toISOString(),
    enabled: true,
    knownVideoIds: [],
    lastPolledAt: null,
    lastPollError: null,
  };
  s.lists.push(list);
  persist();
  return list;
}

export function listLists(): LabelList[] {
  return load().lists;
}

export function getList(id: string): LabelList | null {
  return load().lists.find((l) => l.id === id) ?? null;
}

export function setListEnabled(id: string, enabled: boolean): LabelList | null {
  const s = load();
  const list = s.lists.find((l) => l.id === id);
  if (!list) return null;
  list.enabled = enabled;
  persist();
  return list;
}

/**
 * Löscht eine Label-Liste. Mit purgeRows=true werden zusätzlich alle
 * zugehörigen Zeilen aus dem Tracking-Store (lib/indexing-checker-gsc/db.ts)
 * entfernt - diese eine Querfunktion importiert bewusst von hier aus db.ts
 * (nicht umgekehrt), damit db.ts nichts über Label-Listen wissen muss.
 */
export function deleteList(id: string, opts: { purgeRows: boolean }): { removed: boolean; purgedRows: number } {
  const s = load();
  const index = s.lists.findIndex((l) => l.id === id);
  if (index === -1) return { removed: false, purgedRows: 0 };

  s.lists.splice(index, 1);
  persist();

  const purgedRows = opts.purgeRows ? deleteChecksByLabelListId(id) : 0;
  return { removed: true, purgedRows };
}

export function recordPollResult(id: string, result: { polledAt: string; error: string | null }): void {
  const s = load();
  const list = s.lists.find((l) => l.id === id);
  if (!list) return;
  list.lastPolledAt = result.polledAt;
  list.lastPollError = result.error;
  persist();
}

export function getKnownVideoIds(id: string): string[] {
  return getList(id)?.knownVideoIds ?? [];
}

export function addKnownVideoIds(id: string, ids: string[]): void {
  if (ids.length === 0) return;
  const s = load();
  const list = s.lists.find((l) => l.id === id);
  if (!list) return;
  const known = new Set(list.knownVideoIds);
  for (const videoId of ids) known.add(videoId);
  list.knownVideoIds = Array.from(known);
  persist();
}
