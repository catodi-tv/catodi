// Similar artists (spec.md): who the same people listen to, from ListenBrainz' listening sessions, kept per
// MusicBrainz artist and matched to the library on every read. The artist page shows them; radio and mixes stay near
// the seed with them, which genre tags alone cannot (a fifth of a library may have none).
import type { Db } from "@catodi/kernel/db";
import { and, eq, inArray, like } from "drizzle-orm";
import { norm } from "../scan/names.ts";
import type { Card, MusicSources, Viewer } from "../taste/sources.ts";
import type { Cache } from "./cache.ts";
import type { Vec } from "./pick.ts";
import { musicDiscoverCache } from "./schema.ts";

const DAY = 86_400_000;
export const SIMILAR_JOB = "music.similar";
export const SIMILAR_TTL_MS = 30 * DAY;
/** How many of each kind a page shows: what the library has, and what it lacks. */
const SHOWN = 20;
/** A radio waits this long for an artist nobody asked about before, then goes by tags alone. */
const RADIO_WAIT_MS = 2000;
/** The nearest this many of an artist's neighbours bring their own neighbours along. */
const HOP_FROM = 10;

/** `score` 0..1 of the closest one's, best first. */
export type Similar = { mbid: string; name: string; score: number };

const MBID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** MusicBrainz' stand-ins are nobody: "[unknown]", "[no artist]" and "Various Artists". */
const VARIOUS = "89ad4ac3-39f7-470e-963a-56509c546377";
const nobody = (id: string, name: string) => id === VARIOUS || /^\[.*\]$/.test(name);

/** ListenBrainz' answer → similar artists, best first, without the artist itself; null when it is not what we expect. */
export function parseSimilar(body: unknown, mbid: string): Similar[] | null {
  if (!Array.isArray(body)) return null;
  const rows = body.flatMap((r) => {
    const id = String(r?.artist_mbid ?? "").toLowerCase();
    const name = typeof r?.name === "string" ? r.name.trim() : "";
    const score = Number(r?.score);
    return MBID.test(id) && id !== mbid && name && !nobody(id, name) && score > 0 ? [{ mbid: id, name, score }] : [];
  });
  rows.sort((a, b) => b.score - a.score);
  const top = rows[0]?.score ?? 1;
  return rows.map((r) => ({ ...r, score: Math.round((r.score / top) * 100) / 100 }));
}

export function createSimilar(deps: {
  db: Db;
  cache: Cache;
  sources: () => MusicSources;
  /** The raw answer for an artist; null when it could not be had (or the household keeps the server to itself). */
  ask(mbid: string): Promise<unknown | null>;
  /** The household's "nothing leaves the server" switch (`enrich.enabled`). */
  enabled(): boolean;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const keyOf = (mbid: string) => `similar:${mbid}`;

  /** Asked once, then from the cache; [] when nobody knows. */
  async function of(mbid: string): Promise<Similar[]> {
    if (!deps.enabled()) return (await deps.cache.read<Similar[]>("", keyOf(mbid)))?.body ?? [];
    const got = await deps.cache.cached(keyOf(mbid), SIMILAR_TTL_MS, async () =>
      parseSimilar(await deps.ask(mbid), mbid),
    );
    return got.body ?? [];
  }

  /** Only what is kept already, for many artists in one read. */
  async function kept(mbids: readonly string[]): Promise<Map<string, Similar[]>> {
    if (!mbids.length) return new Map();
    const rows = await deps.db.db
      .select({ key: musicDiscoverCache.key, body: musicDiscoverCache.body })
      .from(musicDiscoverCache)
      .where(and(eq(musicDiscoverCache.owner, ""), inArray(musicDiscoverCache.key, mbids.map(keyOf))));
    return new Map(rows.map((r) => [r.key.slice("similar:".length), r.body as Similar[]]));
  }

  /** The library's artists behind each of these, by MusicBrainz ID: by that ID, else by name for one that has none.
   * Absent: the library lacks it. `mbids`: the port's. */
  async function here(list: readonly Similar[], mbids: ReadonlyMap<string, string>): Promise<Map<string, string[]>> {
    const byMbid = Map.groupBy(mbids.keys(), (id) => mbids.get(id) as string);
    const unknown = list.filter((s) => !byMbid.has(s.mbid));
    const named = await deps.sources().named(unknown.map((s) => s.name));
    return new Map(
      list.flatMap((s) => {
        const ids = byMbid.get(s.mbid) ?? (named.get(norm(s.name)) ?? []).filter((id) => !mbids.has(id));
        return ids.length ? [[s.mbid, ids] as const] : [];
      }),
    );
  }

  return {
    of,
    kept,
    here,

    /** For an artist's page: similar artists the profile may see, and those the library lacks (`missing`, to request). */
    async page(v: Viewer, artistId: string): Promise<{ artists: Card[]; missing: { mbid: string; name: string }[] }> {
      const mbids = await deps.sources().mbids();
      const mbid = mbids.get(artistId);
      const list = mbid ? await of(mbid) : [];
      const have = await here(list, mbids);
      const own = list.flatMap((s) => have.get(s.mbid) ?? []);
      return {
        artists: (await deps.sources().cards("artist", own, v)).slice(0, SHOWN),
        missing: v.kids
          ? []
          : list
              .filter((s) => !have.has(s.mbid))
              .slice(0, SHOWN)
              .map(({ mbid, name }) => ({ mbid, name })),
      };
    },

    /**
     * The library's artists near each of these, 0..1, for radio and mixes: similar ones 0.5 to 0.9, the closest ones'
     * own neighbours up to 0.45 (a small library has few direct ones). An artist nobody asked about yet is asked now.
     */
    async near(artistIds: readonly string[]): Promise<Map<string, Vec>> {
      const out = new Map<string, Vec>();
      const mbids = await deps.sources().mbids();
      const byMbid = Map.groupBy(mbids.keys(), (id) => mbids.get(id) as string);
      const inLibrary = (l: readonly Similar[] | undefined) => (l ?? []).filter((s) => byMbid.has(s.mbid));
      const seeds = artistIds.flatMap((id) => mbids.get(id) ?? []);
      const first = await kept(seeds);
      // One artist only: a mix asks for thirty, which the job has kept or will.
      const [only] = seeds;
      if (only && seeds.length === 1 && !first.has(only))
        first.set(
          only,
          await Promise.race([of(only), new Promise<Similar[]>((r) => setTimeout(r, RADIO_WAIT_MS, []))]),
        );
      const hops = new Map(seeds.map((m) => [m, inLibrary(first.get(m)).slice(0, HOP_FROM)]));
      const second = await kept([...new Set([...hops.values()].flat().map((s) => s.mbid))]);
      for (const id of artistIds) {
        const mbid = mbids.get(id);
        if (!mbid) continue;
        const near: Vec = new Map();
        const put = (s: Similar, n: number) => {
          for (const a of byMbid.get(s.mbid) ?? []) if (a !== id && (near.get(a) ?? 0) < n) near.set(a, n);
        };
        for (const s of inLibrary(first.get(mbid))) put(s, 0.5 + 0.4 * s.score);
        for (const via of hops.get(mbid) ?? [])
          for (const s of inLibrary(second.get(via.mbid))) put(s, 0.2 + 0.25 * via.score * s.score);
        out.set(id, near);
      }
      return out;
    },

    /** The job: asks about the library's artists nobody asked about yet (or not for 30 days), most tracks first. */
    async fill(signal: AbortSignal, forMs: number) {
      if (!deps.enabled()) return;
      const until = now() + forMs;
      const rows = await deps.db.db
        .select({ key: musicDiscoverCache.key, at: musicDiscoverCache.fetchedAt })
        .from(musicDiscoverCache)
        .where(and(eq(musicDiscoverCache.owner, ""), like(musicDiscoverCache.key, "similar:%")));
      const fresh = new Set(rows.filter((r) => now() - r.at.getTime() < SIMILAR_TTL_MS).map((r) => r.key));
      for (const mbid of new Set((await deps.sources().mbids()).values())) {
        if (signal.aborted || now() >= until || !deps.enabled()) return;
        if (fresh.has(keyOf(mbid))) continue;
        await deps.cache.refresh(keyOf(mbid), async () => {
          const list = parseSimilar(await deps.ask(mbid), mbid);
          if (list) await deps.cache.write("", keyOf(mbid), list);
          return !!list;
        });
        // Down or busy: the next run goes on, instead of asking for a thousand artists in vain.
        if (deps.cache.stale(keyOf(mbid))) return;
      }
    },
  };
}
export type SimilarArtists = ReturnType<typeof createSimilar>;
