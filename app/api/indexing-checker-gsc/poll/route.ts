import { NextRequest, NextResponse } from 'next/server';
import { pollLabelLists } from '@/lib/indexing-checker-gsc/label-list-pipeline';
import { runPollingPass } from '@/lib/indexing-checker-gsc/pipeline';

/**
 * Eigener Coolify Scheduled Task + eigenes Secret, unabhängig vom
 * Serper-Checker (INDEXING_POLL_SECRET) - beide Checker laufen komplett
 * parallel und unabhängig voneinander.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.INDEXING_GSC_POLL_SECRET;
  const authHeader = req.headers.get('authorization');

  if (!secret || authHeader !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Nicht autorisiert.' }, { status: 401 });
  }

  try {
    // Erst Directus nach neuen Videos je aktiver Label-Liste abfragen, damit
    // frisch entdeckte IDs noch im selben Durchlauf eine Chance auf einen
    // Live-Check durch runPollingPass bekommen (gleiche Reihenfolge-Logik
    // wie retryPendingIngestions() vor den fälligen Checks).
    const labelListResult = await pollLabelLists();
    const result = await runPollingPass('auto');
    return NextResponse.json({ ...result, labelLists: labelListResult });
  } catch (err) {
    return NextResponse.json(
      { error: `Unerwarteter Fehler beim Polling: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 }
    );
  }
}
