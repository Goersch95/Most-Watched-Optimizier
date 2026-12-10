import { fetchVideosByLabel } from './directus-client';
import * as labelListsDb from './label-lists-db';
import { ingestId } from './pipeline';

/**
 * Wird direkt beim Anlegen einer neuen Liste aufgerufen: markiert alle zu
 * diesem Zeitpunkt bereits existierenden Videos des Labels als "bekannt",
 * OHNE sie über ingestId() ins Tracking aufzunehmen. So verfolgt die Liste
 * ab sofort wirklich nur neu erscheinende Videos (vom Nutzer bestätigte
 * Entscheidung) - ohne diesen Schritt würde der allererste pollLabelLists()-
 * Lauf den gesamten bestehenden Bestand als "neu" interpretieren und auf
 * einen Schlag ins Tracking aufnehmen (Quota-Spike-Risiko, siehe
 * pipeline.ts/DAILY_GSC_QUOTA-Kommentar).
 */
export async function seedBaselineForNewList(listId: string, label: string): Promise<{ ok: boolean; error?: string }> {
  const result = await fetchVideosByLabel(label);
  if (!result.ok) {
    return { ok: false, error: result.error };
  }

  labelListsDb.addKnownVideoIds(listId, result.videos.map((v) => v.id));
  return { ok: true };
}

/**
 * Fragt jede aktive Label-Liste gegen die Directus-API ab und nimmt neu
 * entdeckte Videos über die bestehende ingestId()-Logik ins Tracking auf
 * (keine Dopplung der Ingestion-Logik). Wird aus dem bestehenden
 * /api/indexing-checker-gsc/poll-Endpoint aufgerufen, also vom selben
 * Coolify Scheduled Task getrieben wie der GSC-Check selbst - keine eigene
 * Cron nötig.
 */
export async function pollLabelLists(): Promise<{
  listsPolled: number;
  newIngested: number;
  errors: { listId: string; label: string; error: string }[];
}> {
  const lists = labelListsDb.listLists().filter((l) => l.enabled);
  let newIngested = 0;
  const errors: { listId: string; label: string; error: string }[] = [];

  for (const list of lists) {
    const result = await fetchVideosByLabel(list.label);
    const polledAt = new Date().toISOString();

    if (!result.ok) {
      // Ein vorübergehend nicht erreichbares Directus darf knownVideoIds
      // nicht verändern - sonst würde "API down" wie "Label hat jetzt 0
      // Videos" aussehen und beim nächsten erfolgreichen Poll fälschlich
      // alle Videos als "neu" interpretiert werden.
      labelListsDb.recordPollResult(list.id, { polledAt, error: result.error });
      errors.push({ listId: list.id, label: list.label, error: result.error });
      continue;
    }

    const known = new Set(labelListsDb.getKnownVideoIds(list.id));
    const newVideos = result.videos.filter((v) => !known.has(v.id));
    const successfullyIngested: string[] = [];

    for (const video of newVideos) {
      const ingestResult = await ingestId(video.id, { labelListId: list.id });
      if (ingestResult.ok) {
        newIngested += 1;
        successfullyIngested.push(video.id);
      }
      // Ein (noch) fehlschlagender Ingest (z. B. CMS noch nicht bereit) wird
      // im nächsten Poll einfach erneut versucht, da die ID erst bei Erfolg
      // zu knownVideoIds hinzugefügt wird - gleiches Muster wie
      // retryPendingIngestions() in pipeline.ts.
    }

    labelListsDb.addKnownVideoIds(list.id, successfullyIngested);
    labelListsDb.recordPollResult(list.id, { polledAt, error: null });
  }

  return { listsPolled: lists.length, newIngested, errors };
}
