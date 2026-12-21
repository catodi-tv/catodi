// Charts and "created for you" (spec.md): ListenBrainz' community Top 100, an artist's top tracks, and the
// playlists ListenBrainz makes for a connected profile, matched to the library on every read (a fresh scan counts
// at once; the kids filter of who asks applies). Answers are kept in `music_discover_cache` so the screens work
// while ListenBrainz is down.

import type { Logger } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, eq, notInArray, sql } from "drizzle-orm";
import type { Card, MusicSources, TopOf, Viewer } from "../taste/sources.ts";
import type { Accounts } from "./accounts.ts";
import { matchRecordings, normalize, type Recording, recordingQuery } from "./match.ts";
import { musicDiscoverCache } from "./schema.ts";
import type { ListenBrainz } from "./services.ts";

const HOUR = 3_600_000;
/** ListenBrainz recomputes sitewide stats about daily. */
export const TOP_TTL_MS = 6 * HOUR;
export const ARTIST_TTL_MS = 7 * 24 * HOUR;
export const LIST_TTL_MS = 6 * HOUR;
/** After a failed refresh nobody asks again for this long; the cache is shown meanwhile. */
export const RETRY_MS = 10 * 60_000;
const TOP_TRACKS = 20;
/** Asked for the Top 100: some fold into another version, the list still fills. */
const TOP_FETCH = 150;
const MAX_PLAYLISTS = 10;

export type ChartRange = "week" | "month" | "year" | "all";
/** ListenBrainz' names of our ranges; its plain `week` is the last complete one, ours is the current one. */
const LB_RANGE: Record<ChartRange, string> = {
  week: "this_week",
  month: "this_month",
  year: "this_year",
  all: "all_time",
};

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const int = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);
const MBID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
const mbidOf = (v: unknown) => str(v)?.match(MBID)?.[1]?.toLowerCase() ?? null;

/** `stats/sitewide/recordings` → recordings, best first; null when the answer is not what we expect. */
export function parseSitewide(body: unknown): Recording[] | null {
  const list = obj(obj(body).payload).recordings;
  if (!Array.isArray(list)) return null;
  return list.flatMap((r) => {
    const title = str(r?.track_name);
    const artist = str(r?.artist_name);
    return title && artist
      ? [{ title, artist, recordingMbid: str(r.recording_mbid), listens: int(r.listen_count) }]
      : [];
  });
}

/** `popularity/top-recordings-for-artist/<mbid>` → recordings, best first. */
export function parseArtistTop(body: unknown): Recording[] | null {
  if (!Array.isArray(body)) return null;
  return body.flatMap((r) => {
    const title = str(r?.recording_name);
    return title
      ? [
          {
            title,
            artist: str(r?.artist_name) ?? "",
            recordingMbid: str(r.recording_mbid),
            listens: int(r.total_listen_count),
          },
        ]
      : [];
  });
}

type Head = { id: string; title: string; description: string | null; createdAt: string | null };

/** `user/<name>/playlists/createdfor`: the newest playlist of each kind (`source_patch`), newest first. */
export function parsePlaylistList(body: unknown): Head[] {
  const list = Array.isArray(obj(body).playlists) ? (obj(body).playlists as unknown[]) : [];
  const heads = list.flatMap((entry) => {
    const p = obj(obj(entry).playlist);
    const id = mbidOf(p.identifier);
    const title = str(p.title);
    if (!id || !title) return [];
    const ext = obj(obj(p.extension)["https://musicbrainz.org/doc/jspf#playlist"]);
    const kind = str(obj(obj(ext.additional_metadata).algorithm_metadata).source_patch) ?? id;
    const date = Date.parse(str(p.date) ?? "");
    const description =
      str(p.annotation)
        ?.replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim() || null;
    return [
      {
        kind,
        head: { id, title, description, createdAt: Number.isFinite(date) ? new Date(date).toISOString() : null },
      },
    ];
  });
  heads.sort((a, b) => (b.head.createdAt ?? "").localeCompare(a.head.createdAt ?? ""));
  const kinds = new Set<string>();
  const out: Head[] = [];
  for (const { kind, head } of heads) {
    if (kinds.has(kind) || out.length >= MAX_PLAYLISTS) continue;
    kinds.add(kind);
    out.push(head);
  }
  return out;
}

/** `playlist/<mbid>`: its tracks in order. `identifier` is a string or a list of recording URLs. */
export function parsePlaylistTracks(body: unknown): Recording[] | null {
  const tracks = obj(obj(body).playlist).track;
  if (!Array.isArray(tracks)) return null;
  return tracks.flatMap((t) => {
    const o = obj(t);
    const title = str(o.title);
    if (!title) return [];
    const idents = Array.isArray(o.identifier) ? o.identifier : [o.identifier];
    const recordingMbid = idents.map((i) => (/\/recording\//.test(String(i)) ? mbidOf(i) : null)).find(Boolean);
    return [{ title, artist: str(o.creator) ?? "", recordingMbid: recordingMbid ?? null, listens: null }];
  });
}

/** One song, whatever its recording: ListenBrainz counts a single and its album version apart. */
const songKey = (r: { title: string; artist: string }) => `${normalize(r.artist)}\x1f${normalize(r.title)}`;

export type ChartEntry = {
  rank: number;
  title: string;
  artist: string;
  recordingMbid: string | null;
  listens: number | null;
  track: Card | null;
};

/**
 * Each song once: a later version folds into the best-ranked one, listens added, a local match kept. Then ranked
 * again by those summed listens, so the order follows the counts shown (entries without counts after, in their order).
 */
export function mergeVersions(entries: readonly ChartEntry[]): ChartEntry[] {
  const first = new Map<string, ChartEntry>();
  for (const e of entries) {
    const kept = first.get(songKey(e));
    if (!kept) first.set(songKey(e), { ...e });
    else {
      if (e.listens !== null) kept.listens = (kept.listens ?? 0) + e.listens;
      kept.track ??= e.track;
    }
  }
  return [...first.values()]
    .sort((a, b) => (b.listens ?? -1) - (a.listens ?? -1))
    .map((e, i) => ({ ...e, rank: i + 1 }));
}

export function createCharts(deps: {
  db: Db;
  log: Logger;
  sources: () => MusicSources;
  listenbrainz: ListenBrainz;
  accounts: Accounts;
  now?: () => number;
}) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  const failedAt = new Map<string, number>();
  const inFlight = new Map<string, Promise<void>>();
  const where = (owner: string, key: string) =>
    and(eq(musicDiscoverCache.owner, owner), eq(musicDiscoverCache.key, key));

  async function read<T>(owner: string, key: string) {
    const [row] = await d.select().from(musicDiscoverCache).where(where(owner, key));
    return row ? { body: row.body as T, fetchedAt: row.fetchedAt.getTime() } : null;
  }
  async function write(owner: string, key: string, body: unknown, fetchedAt = now()) {
    const set = { body, fetchedAt: new Date(fetchedAt) };
    await d
      .insert(musicDiscoverCache)
      .values({ owner, key, ...set })
      .onConflictDoUpdate({ target: [musicDiscoverCache.owner, musicDiscoverCache.key], set });
  }

  /** In line once per key; a failure is remembered so nobody asks again for `RETRY_MS`. */
  function refresh(key: string, run: () => Promise<boolean>): Promise<void> {
    const running = inFlight.get(key);
    if (running) return running;
    const p = run()
      .then((ok) => (ok ? failedAt.delete(key) : failedAt.set(key, now())))
      .catch((err) => {
        failedAt.set(key, now());
        deps.log("warn", "discover refresh failed", { key: key.split(":")[0], err: (err as Error)?.name });
      })
      .then(() => undefined)
      .finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
  }

  /** Fresh: as is. Expired: as is while it refreshes in the background. Nothing yet: waits once. */
  async function cached(key: string, ttl: number, load: () => Promise<Recording[] | null>) {
    let row = await read<{ recordings: Recording[] }>("", key);
    if (!row || now() - row.fetchedAt >= ttl) {
      const failed = failedAt.get(key);
      if (failed === undefined || now() - failed >= RETRY_MS) {
        const run = refresh(key, async () => {
          const recordings = await load();
          if (recordings) await write("", key, { recordings });
          return !!recordings;
        });
        if (!row) {
          await run;
          row = await read("", key);
        }
      }
    }
    return {
      recordings: row?.body.recordings ?? [],
      fetchedAt: row ? new Date(row.fetchedAt).toISOString() : null,
      stale: failedAt.has(key),
    };
  }

  /** The first candidate the profile may see and may hear, per recording; null where none. */
  async function visible(v: Viewer, candidates: string[][]): Promise<(Card | null)[]> {
    const cards = new Map(
      (await deps.sources().cards("track", [...new Set(candidates.flat())], v)).map((c) => [c.id, c]),
    );
    return candidates.map((ids) => ids.map((id) => cards.get(id)).find((c) => c) ?? null);
  }

  /** The household's most played tracks of the artist (Beliebt), as cards the profile may see. */
  async function popular(v: Viewer, of: TopOf, count = TOP_TRACKS) {
    // ponytail: asks for twice as many as it shows, so hidden ones (kids, other libraries) rarely leave it short.
    const top = await deps.sources().topPlayed(of, count * 2);
    return (await deps.sources().cards("track", top, v)).slice(0, count);
  }

  return {
    async top(v: Viewer, range: ChartRange) {
      const got = await cached(`charts:top:${range}`, TOP_TTL_MS, async () =>
        parseSitewide(
          await deps.listenbrainz.get("stats/sitewide/recordings", {
            range: LB_RANGE[range],
            count: String(TOP_FETCH),
          }),
        ),
      );
      const recordings = got.recordings.slice(0, TOP_FETCH);
      const facts = await deps.sources().find(recordingQuery(recordings), v);
      const tracks = await visible(v, matchRecordings(facts, recordings));
      const entries = mergeVersions(recordings.map((r, i) => ({ rank: i + 1, ...r, track: tracks[i] ?? null }))).slice(
        0,
        100,
      );
      return { range, entries, fetchedAt: got.fetchedAt, stale: got.stale };
    },

    popular,

    /** The artist's hits the library has (community popularity), what it lacks, else the household's own top. */
    async artist(v: Viewer, artistId: string, opts: { local?: boolean } = {}) {
      const local = () => popular(v, { artist: artistId });
      if (opts.local) return { tracks: await local(), source: "local" as const, missing: [] };
      const facts = await deps.sources().find({ artist: artistId }, v);
      const own = facts.filter((t) => t.main.includes(artistId) || t.featured.includes(artistId));
      const at = own.find((t) => t.main.includes(artistId));
      const mbid = at?.artistMbids[at.main.indexOf(artistId)] ?? null;
      if (!mbid) return { tracks: await local(), source: "local" as const, missing: [] };
      const got = await cached(`charts:artist:${artistId}`, ARTIST_TTL_MS, async () =>
        parseArtistTop(await deps.listenbrainz.get(`popularity/top-recordings-for-artist/${encodeURIComponent(mbid)}`)),
      );
      const matches = matchRecordings(own, got.recordings, artistId);
      const seen = new Set<string>();
      const tracks = (await visible(v, matches)).filter((c): c is Card => !!c && !seen.has(c.id) && !!seen.add(c.id));
      // What the library lacks: each song once, none that it has in another version (requestable later).
      const songs = new Set(got.recordings.filter((_, i) => matches[i]?.length).map(songKey));
      const missing: Omit<Recording, "listens">[] = [];
      got.recordings.forEach((r, i) => {
        if (matches[i]?.length || songs.has(songKey(r))) return;
        songs.add(songKey(r));
        missing.push({ title: r.title, artist: r.artist, recordingMbid: r.recordingMbid });
      });
      const lacks = missing.slice(0, TOP_TRACKS);
      if (tracks.length) return { tracks: tracks.slice(0, TOP_TRACKS), source: "community" as const, missing: lacks };
      return { tracks: await local(), source: "local" as const, missing: lacks };
    },

    /** The ListenBrainz playlists made for this profile, each with its matches; [] when not connected. */
    async forYou(v: Viewer) {
      const account = v.kids ? null : await deps.accounts.token(v.profileId, "listenbrainz");
      if (!account?.username) return { connected: false, playlists: [] };
      const list = await read<Head[]>(v.profileId, "foryou:list");
      const key = `foryou:${v.profileId}`;
      if (!list || now() - list.fetchedAt >= LIST_TTL_MS) {
        const run = refresh(key, async () => {
          const body = await deps.listenbrainz.get(
            `user/${encodeURIComponent(account.username ?? "")}/playlists/createdfor`,
            { count: "25" },
            account.secret,
          );
          if (body === null) return false;
          const heads: Head[] = [];
          let partial = false;
          for (const head of parsePlaylistList(body)) {
            if (!(await read(v.profileId, `foryou:${head.id}`))) {
              const tracks = parsePlaylistTracks(
                await deps.listenbrainz.get(`playlist/${head.id}`, undefined, account.secret),
              );
              // Not readable now: left out until the next refresh rather than shown empty.
              if (!tracks) {
                partial = true;
                continue;
              }
              await write(v.profileId, `foryou:${head.id}`, tracks);
            }
            heads.push(head);
          }
          // A playlist left out is asked for again after RETRY_MS, not after the whole TTL.
          await write(v.profileId, "foryou:list", heads, partial ? now() - LIST_TTL_MS + RETRY_MS : now());
          // Playlists ListenBrainz no longer lists (last week's) go.
          await d
            .delete(musicDiscoverCache)
            .where(
              and(
                eq(musicDiscoverCache.owner, v.profileId),
                sql`${musicDiscoverCache.key} like 'foryou:%'`,
                notInArray(musicDiscoverCache.key, ["foryou:list", ...heads.map((h) => `foryou:${h.id}`)]),
              ),
            );
          return true;
        });
        if (!list) await run;
      }
      const heads = (await read<Head[]>(v.profileId, "foryou:list"))?.body ?? [];
      const lists: { head: Head; raw: Recording[] }[] = [];
      for (const head of heads) {
        const raw = (await read<Recording[]>(v.profileId, `foryou:${head.id}`))?.body;
        if (raw) lists.push({ head, raw });
      }
      const facts = await deps.sources().find(recordingQuery(lists.flatMap((l) => l.raw)), v);
      const playlists = [];
      for (const { head, raw } of lists) {
        const matches = matchRecordings(facts, raw);
        const cards = await visible(v, matches);
        playlists.push({
          ...head,
          tracks: cards.filter((c): c is Card => !!c),
          missing: raw
            .filter((_, i) => !matches[i]?.length)
            .map((r) => ({ title: r.title, artist: r.artist, recordingMbid: r.recordingMbid })),
        });
      }
      return { connected: true, playlists, stale: failedAt.has(key) };
    },

    /** Resolves once no refresh is running (tests). */
    idle: () => Promise.all(inFlight.values()).then(() => undefined),
  };
}

export type Charts = ReturnType<typeof createCharts>;
