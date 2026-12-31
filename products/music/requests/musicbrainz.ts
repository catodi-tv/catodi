// Finding albums to request (spec.md): MusicBrainz release groups, read defensively. The calls go through the
// server's one MusicBrainz line and backoff (music.enrich's client and gate); searches are cached and kept short.
import type { Logger } from "@catodi/kernel";
import {
  type Clock,
  createMusicBrainzClient,
  type MusicBrainzGate,
  musicBrainzUserAgent,
  type Outcome,
  realClock,
  UA_VERSION,
} from "../enrich/musicbrainz.ts";

export const MB_BASE_URL = "https://musicbrainz.org/ws/2";
/** Below this MusicBrainz search score a hit is noise. */
const MIN_SCORE = 60;
const LOOKUP_TTL_MS = 24 * 3_600_000;

export type ReleaseType = "album" | "ep" | "single" | "soundtrack" | "live" | "compilation" | "other";
export type ReleaseGroup = {
  releaseGroupMbid: string;
  title: string;
  artist: string;
  artistMbid: string | null;
  type: ReleaseType;
  /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. */
  date: string | null;
};

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A MusicBrainz ID in its canonical form, or null: IDs go into URLs. */
export const mbidOf = (v: unknown): string | null => {
  const s = str(v)?.toLowerCase();
  return s && MBID.test(s) ? s : null;
};

function releaseType(primary: unknown, secondary: unknown): ReleaseType {
  const second = arr(secondary).map((s) => String(s).toLowerCase());
  for (const t of ["soundtrack", "live", "compilation"] as const) if (second.includes(t)) return t;
  const p = String(primary ?? "").toLowerCase();
  return p === "album" || p === "single" || p === "ep" ? p : "other";
}

/** "Ada Vale & Bo Lind" from an `artist-credit`, with MusicBrainz' own join phrases. */
function creditName(credit: unknown): string {
  return arr(credit)
    .map((c) => `${str(obj(c).name) ?? str(obj(obj(c).artist).name) ?? ""}${String(obj(c).joinphrase ?? "")}`)
    .join("")
    .trim();
}

/** One release group of a MusicBrainz answer (search hit or lookup), or null without an ID or a title. */
export function parseReleaseGroup(v: unknown): ReleaseGroup | null {
  const g = obj(v);
  const id = mbidOf(g.id);
  const title = str(g.title);
  if (!id || !title) return null;
  const date = str(g["first-release-date"]);
  return {
    releaseGroupMbid: id,
    title,
    artist: creditName(g["artist-credit"]),
    artistMbid: mbidOf(obj(obj(arr(g["artist-credit"])[0]).artist).id),
    type: releaseType(g["primary-type"], g["secondary-types"]),
    date: date && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(date) ? date : null,
  };
}

const fold = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Release-group search hits, best first. MusicBrainz scores "Ok Computer" by Lemaitre & RebMoe as high as Radiohead's
 * "OK Computer" (tour M38): among hits of about the same score an exact title leads, then an album before an EP or
 * single, then the group with more releases (how often it was pressed again: the popularity MusicBrainz has).
 */
export function rankReleaseGroups(q: string, hits: readonly unknown[]): ReleaseGroup[] {
  const want = fold(q);
  return hits
    .flatMap((h) => {
      const score = Number(obj(h).score ?? 100);
      const g = score >= MIN_SCORE ? parseReleaseGroup(h) : null;
      if (!g) return [];
      const releases = Number(obj(h).count ?? arr(obj(h).releases).length) || 0;
      const exact =
        fold(g.title) === want || fold(`${g.artist} ${g.title}`) === want || fold(`${g.title} ${g.artist}`) === want;
      return [{ g, key: [Math.round(score / 10), exact ? 1 : 0, -TYPE_RANK[g.type], releases] }];
    })
    .sort((a, b) => {
      for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return (b.key[i] ?? 0) - (a.key[i] ?? 0);
      return 0;
    })
    .map((x) => x.g);
}

/** Which release group to offer first for a recording: the album it is on, then EPs, singles, the rest. */
const TYPE_RANK: Record<ReleaseType, number> = {
  album: 0,
  ep: 1,
  single: 2,
  soundtrack: 3,
  live: 4,
  compilation: 5,
  other: 6,
};

/** `recording/<mbid>?inc=releases+release-groups+artist-credits` → its release groups, official only, best first. */
export function parseRecordingGroups(body: unknown): ReleaseGroup[] {
  const rec = obj(body);
  const seen = new Set<string>();
  return arr(rec.releases)
    .filter((r) => (str(obj(r).status) ?? "Official") === "Official")
    .flatMap((r) => {
      const g = obj(obj(r)["release-group"]);
      const parsed = parseReleaseGroup({ ...g, "artist-credit": g["artist-credit"] ?? rec["artist-credit"] });
      return parsed && !seen.has(parsed.releaseGroupMbid) && seen.add(parsed.releaseGroupMbid) ? [parsed] : [];
    })
    .sort((a, b) => TYPE_RANK[a.type] - TYPE_RANK[b.type] || (a.date ?? "9999").localeCompare(b.date ?? "9999"));
}

/** One track of a release as MusicBrainz lists it. */
export type ListedTrack = {
  disc: number;
  number: number;
  title: string;
  recordingMbid: string;
  durationMs: number | null;
};

/** `release/<mbid>?inc=recordings` → its tracks in order; entries without a recording ID or title are dropped. */
export function parseReleaseTracks(body: unknown): ListedTrack[] {
  return arr(obj(body).media).flatMap((m, mi) => {
    const disc = Number(obj(m).position) || mi + 1;
    return arr(obj(m).tracks).flatMap((t, ti) => {
      const rec = obj(obj(t).recording);
      const recordingMbid = mbidOf(rec.id);
      const title = str(obj(t).title) ?? str(rec.title);
      const len = Number(obj(t).length ?? rec.length);
      return recordingMbid && title
        ? [{ disc, number: Number(obj(t).position) || ti + 1, title, recordingMbid, durationMs: len > 0 ? len : null }]
        : [];
    });
  });
}

/** A recording or an artist (track and artist requests). */
export type Entity = {
  mbid: string;
  name: string;
  /** A recording's artist credit; an artist's own name again. */
  artist: string;
  /** A recording's first release year; null for an artist. */
  year: number | null;
};

/** One recording or artist of a MusicBrainz answer (search hit or lookup), or null. */
export function parseEntity(kind: "recording" | "artist", v: unknown): Entity | null {
  const e = obj(v);
  const mbid = mbidOf(e.id);
  const name = str(kind === "recording" ? e.title : e.name);
  if (!mbid || !name) return null;
  const date = str(e["first-release-date"]);
  return {
    mbid,
    name,
    artist: kind === "recording" ? creditName(e["artist-credit"]) : name,
    year: date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null,
  };
}

/** User text as a Lucene query: every special character escaped and AND/OR/NOT lower-cased, so it is only words. */
export const luceneEscape = (q: string) =>
  q.replace(/[+\-&|!(){}[\]^"~*?:\\/]/g, "\\$&").replace(/\b(?:AND|OR|NOT)\b/g, (w) => w.toLowerCase());

export type MusicBrainz = ReturnType<typeof createMusicBrainz>;

/** A person waits for a search: past this the answer is what the cache has (or nothing), not a spinner. The call itself
 * goes on (`search`), so asking again finds what a slow MusicBrainz answered meanwhile. */
export const SEARCH_BUDGET_MS = 3000;
/** A lookup (a request being made, Tidarr naming one) may wait longer. */
const LOOKUP_BUDGET_MS = 15_000;
/** A search answer is fresh this long, and kept for a failed MusicBrainz this long. */
const SEARCH_TTL_MS = 3_600_000;
const SEARCH_STALE_MS = 24 * 3_600_000;
/** Entries per cache: the oldest goes first. */
const CACHE_MAX = 500;

/** A bounded map: setting a key past `CACHE_MAX` drops the oldest. */
function bounded<V>() {
  const m = new Map<string, V>();
  return {
    get: (k: string) => m.get(k),
    set(k: string, v: V) {
      m.delete(k);
      m.set(k, v);
      if (m.size > CACHE_MAX) m.delete(m.keys().next().value as string);
    },
  };
}

export function createMusicBrainz(opts: {
  log: Logger;
  fetch?: typeof fetch;
  baseUrl?: string;
  clock?: Clock;
  /** The server's MusicBrainz gate (`serverMusicBrainzGate`), shared with music.enrich; one of its own without. */
  gate?: MusicBrainzGate;
  /** Asked per call (the public URL may be set or changed after start). */
  userAgent?: () => string;
  searchBudgetMs?: number;
}) {
  const clock = opts.clock ?? realClock;
  const searchBudget = opts.searchBudgetMs ?? SEARCH_BUDGET_MS;
  const client = createMusicBrainzClient({
    fetch: opts.fetch,
    clock,
    baseUrl: (opts.baseUrl ?? MB_BASE_URL).replace(/\/ws\/2\/?$/, ""),
    userAgent: opts.userAgent ?? (() => musicBrainzUserAgent(UA_VERSION, "")),
    // Requests are asked for by a person; the enrich switch is about the background lookups.
    enabled: () => true,
    gate: opts.gate,
    urgent: true,
  });
  const groups = bounded<{ until: number; group: ReleaseGroup | null }>();
  const entities = bounded<{ until: number; entity: Entity | null }>();
  const trackLists = bounded<{ until: number; tracks: ListedTrack[] }>();
  const searches = bounded<{ at: number; hits: unknown }>();
  /** Searches on their way, by key; `late`: nobody waits for it now, so any newer call takes its place in the line. */
  const asking = new Map<string, { answer: Promise<unknown>; stop: AbortController; late: boolean }>();

  /** GET `/<path>` as JSON within `LOOKUP_BUDGET_MS` (waiting in line counts). undefined: MusicBrainz could not be asked in
   * time; null: it does not know it. */
  async function get(
    path: string,
    query: Record<string, string>,
    stop?: AbortSignal,
  ): Promise<unknown | null | undefined> {
    for (const a of asking.values()) if (a.late) a.stop.abort();
    const timeout = AbortSignal.timeout(LOOKUP_BUDGET_MS);
    const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
    const late = new Promise<Outcome>((r) =>
      signal.addEventListener("abort", () => r({ error: "unreachable" }), { once: true }),
    );
    const out = await Promise.race([client.request(path, query, signal), late]);
    if (out.error === "not_found") return null;
    if (out.error && !stop?.aborted) {
      opts.log("warn", "musicbrainz unreachable", {
        path: path.split("/")[0],
        err: signal.aborted ? "timeout" : out.error,
      });
    }
    return out.error ? undefined : out.data;
  }

  /** A search, from the cache when fresh; a failed or late MusicBrainz gets the last answer of the day. The cache
   * keeps what `parse` made of the answer (a few hits), not MusicBrainz' whole body. The same search asked again
   * while its call is on the way waits for that one. */
  async function search<T>(
    path: string,
    q: string,
    limit: number,
    parse: (body: unknown) => T,
  ): Promise<T | undefined> {
    const query = { query: luceneEscape(q.trim().toLowerCase().replace(/\s+/g, " ")), limit: String(limit) };
    const key = `${path}?${new URLSearchParams(query)}`;
    const hit = searches.get(key) as { at: number; hits: T } | undefined;
    if (hit && clock.now() - hit.at < SEARCH_TTL_MS) return hit.hits;
    let ask = asking.get(key);
    if (!ask) {
      const stop = new AbortController();
      const answer = get(path, query, stop.signal).then((body) => {
        asking.delete(key);
        if (body === undefined) return undefined;
        const hits = parse(body);
        searches.set(key, { at: clock.now(), hits });
        return hits;
      });
      ask = { answer, stop, late: false };
      asking.set(key, ask);
    }
    const mine = ask;
    mine.late = false;
    const budget = Promise.withResolvers<undefined>();
    const timer = setTimeout(() => {
      mine.late = true;
      budget.resolve(undefined);
    }, searchBudget);
    const hits = (await Promise.race([mine.answer, budget.promise])) as T | undefined;
    clearTimeout(timer);
    return hits ?? (hit && clock.now() - hit.at < SEARCH_STALE_MS ? hit.hits : undefined);
  }

  return {
    async search(q: string, limit: number): Promise<ReleaseGroup[] | undefined> {
      return search("release-group", q, limit, (body) => rankReleaseGroups(q, arr(obj(body)["release-groups"])));
    },
    /** One release group; null when unknown, undefined when MusicBrainz cannot be asked. Answers are kept a day. */
    async lookup(mbid: string): Promise<ReleaseGroup | null | undefined> {
      const hit = groups.get(mbid);
      if (hit && clock.now() < hit.until) return hit.group;
      const body = await get(`release-group/${mbid}`, { inc: "artist-credits" });
      if (body === undefined) return undefined;
      const group = parseReleaseGroup(body);
      groups.set(mbid, { until: clock.now() + LOOKUP_TTL_MS, group });
      return group;
    },
    /** Recordings or artists for a search; undefined when MusicBrainz cannot be asked. */
    async searchEntities(kind: "recording" | "artist", q: string, limit: number): Promise<Entity[] | undefined> {
      return search(kind, q, limit, (body) =>
        arr(obj(body)[kind === "recording" ? "recordings" : "artists"])
          .filter((x) => Number(obj(x).score ?? 100) >= MIN_SCORE)
          .flatMap((x) => parseEntity(kind, x) ?? []),
      );
    },
    /** One recording or artist with its Tidal link; null when unknown, undefined when MusicBrainz cannot be asked. */
    async entity(kind: "recording" | "artist", mbid: string): Promise<Entity | null | undefined> {
      const key = `${kind}:${mbid}`;
      const hit = entities.get(key);
      if (hit && clock.now() < hit.until) return hit.entity;
      const body = await get(`${kind}/${mbid}`, kind === "recording" ? { inc: "artist-credits" } : {});
      if (body === undefined) return undefined;
      const entity = parseEntity(kind, body);
      entities.set(key, { until: clock.now() + LOOKUP_TTL_MS, entity });
      return entity;
    },
    /** An artist's studio albums (official, no live or compilation), oldest first; undefined when MB cannot be asked. */
    async artistAlbums(mbid: string): Promise<ReleaseGroup[] | undefined> {
      const body = await get("release-group", { artist: mbid, type: "album", inc: "artist-credits", limit: "100" });
      if (body === undefined) return undefined;
      return arr(obj(body)["release-groups"])
        .flatMap((g) => parseReleaseGroup(g) ?? [])
        .filter((g) => g.type === "album")
        .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.title.localeCompare(b.title));
    },
    /**
     * The tracks the album should have: the release it was tagged with, else the first official release of its
     * release group. undefined: MusicBrainz could not be asked; [] : it knows no tracks.
     */
    async albumTracks(a: {
      releaseMbid: string | null;
      releaseGroupMbid: string | null;
    }): Promise<ListedTrack[] | undefined> {
      let release = a.releaseMbid ? mbidOf(a.releaseMbid) : null;
      if (!release && a.releaseGroupMbid && mbidOf(a.releaseGroupMbid)) {
        const rg = await get(`release-group/${a.releaseGroupMbid}`, { inc: "releases" });
        if (rg === undefined) return undefined;
        const official = arr(obj(rg).releases).filter((r) => (str(obj(r).status) ?? "Official") === "Official");
        release = mbidOf(obj(official[0] ?? arr(obj(rg).releases)[0]).id);
      }
      if (!release) return [];
      const key = `tracks:${release}`;
      const hit = trackLists.get(key);
      if (hit && clock.now() < hit.until) return hit.tracks;
      const body = await get(`release/${release}`, { inc: "recordings" });
      if (body === undefined) return undefined;
      const tracks = parseReleaseTracks(body);
      trackLists.set(key, { until: clock.now() + LOOKUP_TTL_MS, tracks });
      return tracks;
    },
    async recording(mbid: string): Promise<ReleaseGroup[] | undefined> {
      const body = await get(`recording/${mbid}`, { inc: "releases+release-groups+artist-credits" });
      return body === undefined ? undefined : parseRecordingGroups(body);
    },
  };
}
