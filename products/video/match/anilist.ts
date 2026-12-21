// AniList (D17), public GraphQL without a key (docs.anilist.co): the episode counts of an anime's TV seasons, found by
// name and followed through SEQUEL relations. At most one request per second (AniList documents 90 a minute).
export const ANILIST_URL = "https://graphql.anilist.co";
const GAP_MS = 1000;
const HOPS = 20;

const FIELDS = "id format episodes relations { edges { relationType node { id format episodes } } }";
const BY_NAME = `query ($search: String) { Media(search: $search, type: ANIME, format_in: [TV]) { ${FIELDS} } }`;
const BY_ID = `query ($id: Int) { Media(id: $id, type: ANIME) { ${FIELDS} } }`;

type Media = {
  id: number;
  format: string | null;
  episodes: number | null;
  relations: { edges: { relationType: string; node: { id: number; format: string | null } }[] };
};

export type AniList = ReturnType<typeof createAniList>;

export function createAniList(
  opts: {
    fetch?: (req: Request) => Promise<Response>;
    url?: string;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
) {
  const doFetch = opts.fetch ?? ((r: Request) => fetch(r));
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  let last = Number.NEGATIVE_INFINITY;

  async function media(query: string, variables: Record<string, unknown>): Promise<Media | null> {
    const wait = last + GAP_MS - now();
    if (wait > 0) await sleep(wait);
    last = now();
    const res = await doFetch(
      new Request(opts.url ?? ANILIST_URL, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ query, variables }),
      }),
    ).catch(() => null);
    if (!res?.ok) return null;
    return ((await res.json()) as { data?: { Media?: Media | null } }).data?.Media ?? null;
  }

  return {
    /**
     * Episode counts of the anime's TV seasons in order, from the first name AniList finds; null when it finds none
     * or a finished season has no count. An airing last season counts as open-ended (Infinity).
     * ponytail: starts at the entry the search returns; walk PREQUEL first if searches ever land on a later season.
     */
    async seasons(...names: string[]): Promise<number[] | null> {
      let cur: Media | null = null;
      for (const n of names) if (!cur && n.trim()) cur = await media(BY_NAME, { search: n });
      const counts: (number | null)[] = [];
      for (let hop = 0; cur && hop < HOPS; hop++) {
        if (cur.format === "TV") counts.push(cur.episodes);
        const next = cur.relations.edges.find((e) => e.relationType === "SEQUEL")?.node;
        cur = next ? await media(BY_ID, { id: next.id }) : null;
      }
      if (!counts.length || counts.slice(0, -1).some((c) => !c)) return null;
      return counts.map((c) => c || Number.POSITIVE_INFINITY);
    },
  };
}
