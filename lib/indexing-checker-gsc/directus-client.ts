const DIRECTUS_GRAPHQL_URL = process.env.DIRECTUS_GRAPHQL_URL;
const DIRECTUS_TOKEN = process.env.DIRECTUS_TOKEN;
const PAGE_SIZE = 100;

export function isDirectusConfigured(): boolean {
  return Boolean(DIRECTUS_GRAPHQL_URL && DIRECTUS_TOKEN);
}

export type DirectusVideo = {
  id: string;
  title_stv: string | null;
  short_description: string | null;
  label: string | null;
  duration: number | null;
  published_date: string | null;
  current_sunrise: string | null;
};

const VIDEOS_BY_LABEL_QUERY = `
  query VideosByLabel($label: String!, $limit: Int!, $page: Int!) {
    products(
      filter: { class: { _eq: "video" }, status: { _eq: "published" }, label: { _eq: $label } }
      sort: "-published_date"
      limit: $limit
      page: $page
    ) {
      id
      title_stv
      short_description
      label
      duration
      published_date
      current_sunrise
    }
    total: products_aggregated(
      filter: { class: { _eq: "video" }, status: { _eq: "published" }, label: { _eq: $label } }
    ) {
      countDistinct {
        id
      }
    }
  }
`;

type VideosByLabelResponse = {
  data?: {
    products?: DirectusVideo[];
    total?: { countDistinct?: { id?: number } }[];
  };
  errors?: { message?: string }[];
};

/**
 * Holt alle veröffentlichten Videos eines CMS-Labels über die neue Directus-
 * GraphQL-API (QA-Endpoint aktuell, Prod folgt über denselben
 * DIRECTUS_GRAPHQL_URL-Wert). Paginiert mit limit=100 ab page=1, bis eine
 * Seite weniger als 100 Zeilen liefert.
 *
 * Bewusst KEIN "null bei jedem Fehler"-Stil wie fetchCmsProduct
 * (lib/cms-client.ts): ein {ok:false}-Fehler muss sich von einem echten,
 * gültigen "Label hat 0 Videos"-Ergebnis ({ok:true, videos:[]}) unterscheiden
 * lassen - sonst würde ein vorübergehend nicht erreichbares Directus wie ein
 * leeres Label aussehen, was den Diff-Zustand einer Label-Liste (siehe
 * label-list-pipeline.ts) kaputt machen würde.
 */
export async function fetchVideosByLabel(
  label: string
): Promise<{ ok: true; videos: DirectusVideo[] } | { ok: false; error: string }> {
  if (!DIRECTUS_GRAPHQL_URL || !DIRECTUS_TOKEN) {
    return { ok: false, error: 'Directus-GraphQL-API ist nicht konfiguriert (DIRECTUS_GRAPHQL_URL/DIRECTUS_TOKEN fehlen).' };
  }

  const videos: DirectusVideo[] = [];
  let page = 1;
  let expectedTotal: number | null = null;

  while (true) {
    let res: Response;
    try {
      res = await fetch(DIRECTUS_GRAPHQL_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${DIRECTUS_TOKEN}`,
        },
        body: JSON.stringify({
          query: VIDEOS_BY_LABEL_QUERY,
          variables: { label, limit: PAGE_SIZE, page },
        }),
        cache: 'no-store',
      });
    } catch {
      return { ok: false, error: `Netzwerkfehler beim Abruf von Directus für Label "${label}" (Seite ${page}).` };
    }

    if (!res.ok) {
      return { ok: false, error: `Directus antwortete mit HTTP-Status ${res.status} für Label "${label}" (Seite ${page}).` };
    }

    let json: VideosByLabelResponse;
    try {
      json = await res.json();
    } catch {
      return { ok: false, error: `Directus-Antwort für Label "${label}" (Seite ${page}) war kein gültiges JSON.` };
    }

    if (json.errors?.length) {
      const message = json.errors.map((e) => e.message).filter(Boolean).join('; ') || 'Unbekannter GraphQL-Fehler.';
      return { ok: false, error: `Directus-GraphQL-Fehler für Label "${label}": ${message}` };
    }

    const pageVideos = json.data?.products ?? [];
    if (expectedTotal === null) {
      expectedTotal = json.data?.total?.[0]?.countDistinct?.id ?? null;
    }

    videos.push(...pageVideos);

    if (pageVideos.length < PAGE_SIZE) break;
    page += 1;
  }

  if (expectedTotal !== null && expectedTotal !== videos.length) {
    // Nur eine Plausibilitätswarnung, kein Abbruch - die Pagination-Schleife
    // selbst hängt bewusst nur an der Seitengröße, nicht an diesem Wert.
    console.warn(
      `[directus-client] Label "${label}": products_aggregated.total meldet ${expectedTotal}, paginiert wurden ${videos.length} Zeilen.`
    );
  }

  return { ok: true, videos };
}
