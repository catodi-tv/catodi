// The user-state merge (merge-spec.md): a person's watch state, lists, favourites and playlists from another server,
// read from a neutral "user-state file" into a Catodi that is already in use. Additive only, repeatable: the
// `state_merge` ledger remembers every fact a file brought, so a second run changes nothing and a later one applies
// only what is new or changed at the source, never over a newer change made here. Both servers run it; each takes its
// own section (`video` where `play_state` exists, `music` where `music_taste` does) and leaves the other.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { plainEmail } from "@catodi/identity";
import { newId } from "@catodi/ids";
import { openDb, type Sql } from "@catodi/kernel/db";
import type { TransactionSql } from "postgres";
import { z } from "zod";
import { BundleError } from "./bundle.ts";

export const STATE_FORMAT = "catodi-user-state";

const Ref = z.array(z.string().trim().min(1).max(4096)).min(1).max(10);
const At = z.iso.datetime({ offset: true });
const Playlist = z.object({
  key: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(60),
  entries: z.array(z.object({ ref: Ref })).max(5000),
});
const TasteKind = z.enum(["track", "album", "artist"]);

const VideoPlay = z.object({
  ref: Ref,
  watched: z.boolean().default(false),
  watchedAt: At.optional(),
  playCount: z.int().min(0).max(100_000).default(0),
  positionSeconds: z.number().min(0).max(1_000_000).default(0),
  updatedAt: At,
});
const MusicPlay = z.object({ ref: Ref, playCount: z.int().min(1).max(100_000), lastPlayedAt: At });

export const StateFile = z.object({
  format: z.literal(STATE_FORMAT),
  version: z.literal(1),
  source: z.string().trim().min(1).max(100),
  exportedAt: At.optional(),
  people: z
    .array(
      z.object({
        key: z.string().min(1).max(200),
        name: z.string().trim().min(1).max(40),
        email: z.string().trim().max(254).nullish(),
        language: z
          .string()
          .regex(/^[a-z]{2,3}$/)
          .optional(),
        video: z
          .object({
            plays: z.array(VideoPlay).default([]),
            myList: z.array(z.object({ ref: Ref, addedAt: At.optional() })).default([]),
            playlists: z.array(Playlist).default([]),
          })
          .optional(),
        music: z
          .object({
            plays: z.array(MusicPlay).default([]),
            favourites: z.array(z.object({ kind: TasteKind, ref: Ref, at: At.optional() })).default([]),
            ratings: z
              .array(z.object({ kind: TasteKind, ref: Ref, rating: z.int().min(0).max(5), at: At }))
              .default([]),
            follows: z.array(z.object({ ref: Ref, at: At.optional() })).default([]),
            playlists: z.array(Playlist).default([]),
          })
          .optional(),
      }),
    )
    .max(1000),
});
export type StateFile = z.infer<typeof StateFile>;

/** Old folder → new folder, for `path:` refs (`--map /old=/new`). */
export type PathMap = { from: string; to: string }[];

export type Counts = { new: number; unchanged: number; catodiNewer: number; unresolved: number };
export type MergeReport = {
  dryRun: boolean;
  source: string;
  /** How each person of the file was found: `earlier` (a previous run), `email`, `name`, `created`, or `removed`
   * (a previous run's person was deleted here since: their facts are left out). */
  people: { key: string; name: string; person: string | null; match: string }[];
  /** People of the file with no way to sign in yet: an admin gives them a sign-in link (`user_recovery_link`). */
  needSignIn: { name: string; person: string }[];
  /** Per kind (`video.play`, `music.favourite`, …): new or changed and written, unchanged since the last run, left
   * because Catodi holds it already or a newer change, waiting for its title or track. */
  kinds: Record<string, Counts>;
  /** Sections of the file this server does not hold (Catodi has no `music`, Catodi Music no `video`). */
  skipped: string[];
};

/** Checks `value` against the user-state format, or says where it is wrong. */
export function readStateFile(value: unknown): StateFile {
  const r = StateFile.safeParse(value);
  if (r.success) return r.data;
  const i = r.error.issues[0];
  throw new BundleError(
    `this is not a Catodi user-state file (${STATE_FORMAT} version 1): ${i?.path.join(".") || "(top)"}: ${i?.message}`,
    "state-invalid",
  );
}

type Tx = TransactionSql;
/** What a My list entry for a TMDB subject shows until the title arrives (video.lists, composed by the server). */
export type Wanted = { name: string | null; year: number | null; posterUrl: string | null };
export type Describe = (language: string, subject: string) => Promise<Wanted>;
type Ctx = {
  tx: Tx;
  source: string;
  personKey: string;
  personId: string;
  profileId: string;
  now: Date;
  describe?: Describe;
};
type Fact = Record<string, unknown> & { ref: string[] };
type Handler = {
  /** A set-like fact (an entry, a favourite, a follow): written once, never again, so a removal here stays. */
  once?: boolean;
  resolve(c: Ctx, f: Fact): Promise<string | null>;
  /** True when it wrote something; false when Catodi already holds it or a newer change. */
  apply(c: Ctx, target: string, f: Fact, before: Fact | null, key: string): Promise<boolean>;
};

const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 16);
const DAY = 24 * 3600_000;
// core/kernel's Drizzle client passes timestamps through as text both ways: we send ISO text and read text back.
const iso = (d: Date | null) => d?.toISOString() ?? null;
const date = (t: string | Date | null) => (t === null ? null : new Date(t));
/** video.state keeps finished plays this long. */
const EVENTS_KEPT_MS = 2 * 365 * DAY;
/** video.state saves no resume under this. */
const STARTED_MS = 60_000;

const normRef = (r: string) => (r.startsWith("path:") ? r : r.toLowerCase());
/** `/old/` and `/old` map alike; `/` (trimmed to "") is the root and maps every path. */
const trimSlash = (p: string) => p.replace(/\/+$/, "");
export function mapPath(path: string, map: PathMap): string {
  const m = map
    .map((x) => ({ from: trimSlash(x.from), to: trimSlash(x.to) }))
    .sort((a, b) => b.from.length - a.from.length)
    .find((x) => path === x.from || path.startsWith(`${x.from}/`));
  return m ? `${m.to}${path.slice(m.from.length)}` || "/" : path;
}
const mapRef = (ref: string[], map: PathMap) =>
  ref.map((r) => (r.startsWith("path:") ? `path:${mapPath(r.slice(5), map)}` : normRef(r)));

const one = async (q: Promise<readonly Record<string, unknown>[]>) => ((await q)[0]?.id as string | undefined) ?? null;
async function first(refs: string[], find: (r: string) => Promise<string | null>) {
  for (const r of refs) {
    const hit = await find(r);
    if (hit) return hit;
  }
  return null;
}

// --- Video: titles and items by provider key or file path ---------------------------------------------------------

const EPISODE = /^(.+):s(\d+)e(\d+)$/;

/** A title by `tmdb:movie:N`, `tmdb:tv:N`, `tvdb:series:N`, `tvdb:movie:N` or `imdb:ttN`: the catalogue's own
 * `id_key` first, then the IDs the enrich stored (`external_id`). Only titles in the catalogue now. */
async function titleByKey(tx: Tx, key: string): Promise<string | null> {
  const hit = await one(tx`SELECT t.id FROM id_key k JOIN title t ON t.id = k.id WHERE k.kind = 'ti' AND k.key = ${key}
    ORDER BY t.id LIMIT 1`);
  if (hit) return hit;
  const m = /^(tmdb|tvdb):(movie|tv|series):(\d+)$/.exec(key) ?? /^(imdb):()(tt\d+)$/.exec(key);
  if (!m) return null;
  const [, src, kind, n] = m;
  const value = src === "tmdb" ? `${kind}:${n}` : (n as string);
  const titleKind = kind === "movie" ? "movie" : kind ? "series" : null;
  return one(tx`SELECT t.id FROM external_id e JOIN title t ON t.id = e.owner
    WHERE e.source = ${src as string} AND e.value = ${value}
      AND (${titleKind}::text IS NULL OR t.kind::text = ${titleKind}) ORDER BY t.id LIMIT 1`);
}

const fileItem = (tx: Tx, path: string) =>
  one(tx`SELECT item_id AS id FROM media_file WHERE path = ${path} AND trashed_at IS NULL AND item_id IS NOT NULL
    LIMIT 1`);

/** A movie's item or an episode. */
async function itemOf(tx: Tx, r: string): Promise<string | null> {
  if (r.startsWith("path:")) return fileItem(tx, r.slice(5));
  const tmdbEpisode = /^tmdb:episode:(\d+)$/.exec(r)?.[1];
  if (tmdbEpisode)
    return (
      (await one(tx`SELECT i.id FROM id_key k JOIN item i ON i.id = k.id WHERE k.kind = 'it' AND k.key = ${r}
        LIMIT 1`)) ??
      one(tx`SELECT i.id FROM external_id e JOIN item i ON i.id = e.owner
        WHERE e.source = 'tmdb' AND e.value = ${tmdbEpisode} AND i.kind = 'episode' LIMIT 1`)
    );
  const ep = EPISODE.exec(r);
  if (ep) {
    const title = await titleByKey(tx, ep[1] as string);
    return title
      ? one(tx`SELECT i.id FROM item i JOIN season s ON s.id = i.season_id
          WHERE i.title_id = ${title} AND i.kind = 'episode' AND s.number = ${Number(ep[2])}
            AND i.number = ${Number(ep[3])} ORDER BY i.virtual NULLS FIRST, i.id LIMIT 1`)
      : null;
  }
  const title = await titleByKey(tx, r);
  return title ? one(tx`SELECT id FROM item WHERE title_id = ${title} AND kind = 'movie' ORDER BY id LIMIT 1`) : null;
}

/** The title a ref names; an episode or a file names its show or film. */
async function titleOf(tx: Tx, r: string): Promise<string | null> {
  if (r.startsWith("path:") || EPISODE.test(r) || r.startsWith("tmdb:episode:")) {
    const it = await itemOf(tx, r);
    return it ? one(tx`SELECT title_id AS id FROM item WHERE id = ${it}`) : null;
  }
  return titleByKey(tx, r);
}

type PlayRow = {
  position_ms: number;
  watched: boolean;
  play_count: number;
  finished_at: string | null;
  updated_at: string;
};

const videoPlay: Handler = {
  resolve: (c, f) => first(f.ref, (r) => itemOf(c.tx, r)),
  async apply(c, item, fact, before) {
    const f = fact as unknown as z.infer<typeof VideoPlay>;
    const at = new Date(f.updatedAt);
    const done = f.watched ? new Date(f.watchedAt ?? f.updatedAt) : null;
    const pos = f.positionSeconds * 1000 < STARTED_MS ? 0 : Math.round(f.positionSeconds * 1000);
    const added = Math.max(0, f.playCount - ((before?.playCount as number | undefined) ?? 0));
    const [row] = await c.tx<PlayRow[]>`SELECT position_ms, watched, play_count, finished_at, updated_at
      FROM play_state WHERE profile_id = ${c.profileId} AND item_id = ${item} FOR UPDATE`;
    const cur = row && { ...row, finished_at: date(row.finished_at), updated_at: date(row.updated_at) as Date };
    let wrote = false;
    if (!cur) {
      await c.tx`INSERT INTO play_state (profile_id, item_id, position_ms, watched, play_count, finished_at, updated_at)
        VALUES (${c.profileId}, ${item}, ${pos}, ${f.watched}, ${f.playCount}, ${iso(done)}::timestamptz, ${iso(at)}::timestamptz)`;
      wrote = true;
    } else {
      // Catodi has unfinished progress made after the source's finish: someone watches it again here. That resume
      // stays (a watched item offers none), the finish and the plays are still recorded.
      const again = !cur.watched && cur.position_ms > 0 && done !== null && cur.updated_at > done;
      // The newer position wins; a source report under a minute (or a finish kept out by `again`) never wipes a resume.
      const newer = at > cur.updated_at && (pos > 0 || (f.watched && !again));
      const next = {
        position_ms: newer ? pos : cur.position_ms,
        watched: cur.watched || (f.watched && !again),
        play_count: cur.play_count + added,
        finished_at: done && (!cur.finished_at || done > cur.finished_at) ? done : cur.finished_at,
        updated_at: newer ? at : cur.updated_at,
      };
      if (
        next.position_ms !== cur.position_ms ||
        next.watched !== cur.watched ||
        next.play_count !== cur.play_count ||
        next.finished_at?.getTime() !== cur.finished_at?.getTime() ||
        next.updated_at.getTime() !== cur.updated_at.getTime()
      ) {
        await c.tx`UPDATE play_state SET position_ms = ${next.position_ms}, watched = ${next.watched},
          play_count = ${next.play_count}, finished_at = ${iso(next.finished_at)}::timestamptz,
          updated_at = ${iso(next.updated_at)}::timestamptz WHERE profile_id = ${c.profileId} AND item_id = ${item}`;
        wrote = true;
      }
    }
    // One history row for the last finish (merge-spec.md "History"), unless it is there or older than history keeps.
    if (done && done.getTime() > c.now.getTime() - EVENTS_KEPT_MS) {
      const ev = await c.tx`INSERT INTO play_event (profile_id, item_id, at)
        SELECT ${c.profileId}, ${item}, ${iso(done)}::timestamptz WHERE NOT EXISTS (SELECT 1 FROM play_event
          WHERE profile_id = ${c.profileId} AND item_id = ${item} AND at = ${iso(done)}::timestamptz) RETURNING 1`;
      wrote ||= ev.length > 0;
    }
    return wrote;
  },
};

/** video.lists' MAX_ENTRIES: a full list takes no more. */
const MAX_ENTRIES = 1000;
/** At the end, unless the list holds `forms` (the ref and its other forms) already or is full. */
const NO_WANTED: Wanted = { name: null, year: null, posterUrl: null };
const appendEntry = async (tx: Tx, list: string, ref: string, at: Date, forms = [ref], w = NO_WANTED) =>
  (
    await tx`INSERT INTO list_entry (list_id, ref, position, added_at, name, year, poster_url)
      SELECT ${list}, ${ref}, coalesce(max(position), 0) + 1024, ${iso(at)}::timestamptz, ${w.name}, ${w.year}, ${w.posterUrl}
      FROM list_entry WHERE list_id = ${list}
      HAVING count(*) < ${MAX_ENTRIES} AND NOT (bool_or(ref = ANY(${forms}::text[])) IS TRUE)
      ON CONFLICT DO NOTHING RETURNING 1`
  ).length > 0;

const TMDB_SUBJECT = /^tmdb:(movie|tv):\d+$/;
/** video.lists' `forms` (plus `id_key`): a title and its TMDB subject are the same entry. */
async function titleForms(tx: Tx, ref: string): Promise<string[]> {
  const subject = TMDB_SUBJECT.test(ref);
  const rows = subject
    ? await tx<{ v: string }[]>`SELECT owner AS v FROM external_id
        WHERE source = 'tmdb' AND value = ${ref.slice(5)} AND owner LIKE 'ti_%'
        UNION SELECT id FROM id_key WHERE kind = 'ti' AND key = ${ref}`
    : await tx<{ v: string }[]>`SELECT 'tmdb:' || value AS v FROM external_id WHERE owner = ${ref} AND source = 'tmdb'
        UNION SELECT key FROM id_key WHERE kind = 'ti' AND id = ${ref} AND key LIKE 'tmdb:%'`;
  return [ref, ...rows.map((r) => r.v)];
}

const videoMyList: Handler = {
  once: true,
  // A film or show not in the library yet goes in as its TMDB subject, as Catodi's own My list does (video.lists).
  resolve: async (c, f) =>
    (await first(f.ref, (r) => titleOf(c.tx, r))) ?? f.ref.find((r) => TMDB_SUBJECT.test(r)) ?? null,
  async apply(c, ref, f) {
    let list = await one(c.tx`SELECT id FROM list WHERE profile_id = ${c.profileId} AND kind = 'watchlist'`);
    if (!list) {
      list = newId("ls", c.now.getTime());
      await c.tx`INSERT INTO list (id, profile_id, kind, name, created_at, updated_at)
        VALUES (${list}, ${c.profileId}, 'watchlist', NULL, ${iso(c.now)}::timestamptz, ${iso(c.now)}::timestamptz)`;
    }
    const forms = await titleForms(c.tx, ref);
    let wanted = NO_WANTED;
    // A subject shows its TMDB name, year and poster, as one added here does; without TMDB (or when it fails), its ref.
    if (TMDB_SUBJECT.test(ref) && c.describe) {
      const [p] = await c.tx<{ language: string }[]>`SELECT language FROM person WHERE id = ${c.personId}`;
      wanted = await c.describe(p?.language ?? "en", ref).catch(() => NO_WANTED);
    }
    return appendEntry(c.tx, list, ref, f.addedAt ? new Date(f.addedAt as string) : c.now, forms, wanted);
  },
};

/** The playlist a previous step of this person made here, if it still exists. */
const madeList = (c: Ctx, kind: string, key: string, table: "list" | "music_playlist") =>
  one(c.tx`SELECT m.target AS id FROM state_merge m JOIN ${c.tx(table)} l ON l.id = m.target
    WHERE m.source = ${c.source} AND m.person = ${c.personKey} AND m.kind = ${kind} AND m.key = ${key}`);

const videoPlaylist: Handler = {
  once: true,
  async resolve(c, f) {
    const id = newId("ls", c.now.getTime());
    await c.tx`INSERT INTO list (id, profile_id, kind, name, created_at, updated_at)
      VALUES (${id}, ${c.profileId}, 'playlist', ${f.name as string}, ${iso(c.now)}::timestamptz, ${iso(c.now)}::timestamptz)`;
    return id;
  },
  apply: async () => true,
};

const videoEntry: Handler = {
  once: true,
  resolve: (c, f) => first(f.ref, (r) => itemOf(c.tx, r)),
  async apply(c, item, f) {
    // A playlist deleted here stays deleted.
    const list = await madeList(c, "video.playlist", f.playlist as string, "list");
    return list ? appendEntry(c.tx, list, item, c.now) : false;
  },
};

// --- Music: tracks, albums and artists by MusicBrainz ID, file path or name ----------------------------------------

const trackOf = (tx: Tx, r: string) =>
  r.startsWith("mbid:")
    ? one(tx`SELECT id FROM track WHERE mbid = ${r.slice(5)} ORDER BY id LIMIT 1`)
    : r.startsWith("path:")
      ? one(tx`SELECT t.id FROM track t JOIN media_file f ON f.id = t.file_id WHERE f.path = ${r.slice(5)} LIMIT 1`)
      : Promise.resolve(null);
const albumOf = (tx: Tx, r: string) =>
  r.startsWith("mbid:")
    ? one(tx`SELECT id FROM album WHERE mbid = ${r.slice(5)} ORDER BY id LIMIT 1`)
    : r.startsWith("path:")
      ? one(tx`SELECT t.album_id AS id FROM track t JOIN media_file f ON f.id = t.file_id WHERE f.path = ${r.slice(5)}
          LIMIT 1`)
      : Promise.resolve(null);
async function artistOf(tx: Tx, r: string) {
  if (r.startsWith("mbid:")) return one(tx`SELECT id FROM artist WHERE mbid = ${r.slice(5)} ORDER BY id LIMIT 1`);
  if (!r.startsWith("name:")) return null;
  // A name counts only when exactly one artist has it.
  const rows = await tx`SELECT id FROM artist WHERE lower(name) = ${r.slice(5)} LIMIT 2`;
  return rows.length === 1 ? (rows[0]?.id as string) : null;
}
const BY_KIND = { track: trackOf, album: albumOf, artist: artistOf } as const;
const ofKind = (c: Ctx, f: Fact) => first(f.ref, (r) => BY_KIND[f.kind as keyof typeof BY_KIND](c.tx, r));

const musicPlay: Handler = {
  resolve: (c, f) => first(f.ref, (r) => trackOf(c.tx, r)),
  // One listen per play counted at the source, all at its last play; IDs numbered per fact, so a higher count later
  // adds only the new ones. The `import:` prefix keeps them from the scrobbler (music.taste `playsAfter`).
  async apply(c, track, f, _before, key) {
    const prefix = `import:${digest([c.source, c.personKey, key])}:`;
    const rows =
      await c.tx`INSERT INTO music_play (person_id, id, profile_id, track_id, started_at, played_ms, completed)
      SELECT ${c.personId}, ${prefix} || n::text, ${c.profileId}, ${track}, ${iso(new Date(f.lastPlayedAt as string))}::timestamptz,
        (SELECT duration_ms FROM track WHERE id = ${track}), true
      FROM generate_series(1, ${f.playCount as number}::int) n ON CONFLICT DO NOTHING RETURNING 1`;
    return rows.length > 0;
  },
};

type TasteRow = { favourite: boolean; pref_at: string | null; rating_at: string | null };
async function tasteOf(c: Ctx, kind: string, ref: string) {
  const [r] = await c.tx<TasteRow[]>`SELECT favourite, pref_at, rating_at FROM music_taste
    WHERE profile_id = ${c.profileId} AND kind = ${kind} AND ref_id = ${ref}`;
  return r && { favourite: r.favourite, prefAt: date(r.pref_at), ratingAt: date(r.rating_at) };
}

const musicFavourite: Handler = {
  once: true,
  resolve: ofKind,
  // As music.taste's offline rule: a favourite made here, or an unfavourite or dislike made after it, wins.
  async apply(c, ref, f) {
    const at = f.at ? new Date(f.at as string) : c.now;
    const cur = await tasteOf(c, f.kind as string, ref);
    if (cur?.favourite || (cur?.prefAt && cur.prefAt >= at)) return false;
    await c.tx`INSERT INTO music_taste (profile_id, kind, ref_id, favourite, favourited_at, disliked, updated_at, pref_at)
      VALUES (${c.profileId}, ${f.kind as string}, ${ref}, true, ${iso(at)}::timestamptz, false, ${iso(at)}::timestamptz, ${iso(at)}::timestamptz)
      ON CONFLICT (profile_id, kind, ref_id) DO UPDATE SET favourite = true, favourited_at = ${iso(at)}::timestamptz, disliked = false,
        pref_at = ${iso(at)}::timestamptz, updated_at = greatest(music_taste.updated_at, ${iso(at)}::timestamptz)`;
    return true;
  },
};

const musicRating: Handler = {
  resolve: ofKind,
  async apply(c, ref, f) {
    const at = new Date(f.at as string);
    const cur = await tasteOf(c, f.kind as string, ref);
    if (cur?.ratingAt && cur.ratingAt >= at) return false;
    await c.tx`INSERT INTO music_taste (profile_id, kind, ref_id, rating, rating_at, updated_at)
      VALUES (${c.profileId}, ${f.kind as string}, ${ref}, ${f.rating as number}, ${iso(at)}::timestamptz, ${iso(at)}::timestamptz)
      ON CONFLICT (profile_id, kind, ref_id) DO UPDATE SET rating = ${f.rating as number}, rating_at = ${iso(at)}::timestamptz,
        updated_at = greatest(music_taste.updated_at, ${iso(at)}::timestamptz)`;
    return true;
  },
};

const musicFollow: Handler = {
  once: true,
  resolve: (c, f) => first(f.ref, (r) => artistOf(c.tx, r)),
  apply: async (c, artist, f) =>
    (
      await c.tx`INSERT INTO music_follow (profile_id, artist_id, followed_at)
        VALUES (${c.profileId}, ${artist}, ${iso(f.at ? new Date(f.at as string) : c.now)}::timestamptz) ON CONFLICT DO NOTHING RETURNING 1`
    ).length > 0,
};

const musicPlaylist: Handler = {
  once: true,
  async resolve(c, f) {
    const id = newId("ls", c.now.getTime());
    await c.tx`INSERT INTO music_playlist (id, owner_id, name, kind, created_at, updated_at)
      VALUES (${id}, ${c.profileId}, ${f.name as string}, 'plain', ${iso(c.now)}::timestamptz, ${iso(c.now)}::timestamptz)`;
    return id;
  },
  apply: async () => true,
};

const musicEntry: Handler = {
  once: true,
  resolve: (c, f) => first(f.ref, (r) => trackOf(c.tx, r)),
  async apply(c, track, f) {
    const list = await madeList(c, "music.playlist", f.playlist as string, "music_playlist");
    if (!list) return false;
    // ponytail: no 5 000-item cap check (music.playlists MAX_ITEMS); an exporter's playlist that big is the source's.
    await c.tx`INSERT INTO music_playlist_item (id, playlist_id, track_id, position, added_by, added_at)
      SELECT ${`${list}-${randomUUID()}`}, ${list}, ${track}, coalesce(max(position) + 1, 0), ${c.profileId}, ${iso(c.now)}::timestamptz
      FROM music_playlist_item WHERE playlist_id = ${list}`;
    await c.tx`UPDATE music_playlist SET updated_at = ${iso(c.now)}::timestamptz WHERE id = ${list}`;
    return true;
  },
};

const HANDLERS: Record<string, Handler> = {
  "video.play": videoPlay,
  "video.myList": videoMyList,
  "video.playlist": videoPlaylist,
  "video.entry": videoEntry,
  "music.play": musicPlay,
  "music.favourite": musicFavourite,
  "music.rating": musicRating,
  "music.follow": musicFollow,
  "music.playlist": musicPlaylist,
  "music.entry": musicEntry,
};

// --- The engine ------------------------------------------------------------------------------------------------------

type Led = { hash: string; target: string | null; fact: Fact };

/** One fact through the ledger: unchanged, applied, left to a newer Catodi change, or parked until it resolves. */
/** `hash` defaults to the fact's; the retry passes the stored one, as jsonb reorders the fact's keys. */
async function step(
  c: Ctx,
  kind: string,
  key: string,
  fact: Fact,
  counts: Record<string, Counts>,
  hash = digest(fact),
) {
  const h = HANDLERS[kind] as Handler;
  counts[kind] ??= { new: 0, unchanged: 0, catodiNewer: 0, unresolved: 0 };
  const n = counts[kind];
  const [led] = await c.tx<Led[]>`SELECT hash, target, fact FROM state_merge
    WHERE source = ${c.source} AND person = ${c.personKey} AND kind = ${kind} AND key = ${key}`;
  if (led?.target && (h.once || led.hash === hash)) {
    n.unchanged++;
    return;
  }
  const target = led?.target ?? (await h.resolve(c, fact));
  if (!target) n.unresolved++;
  else if (await h.apply(c, target, fact, led?.target ? led.fact : null, key)) n.new++;
  else n.catodiNewer++;
  await c.tx`INSERT INTO state_merge (source, person, kind, key, hash, target, fact, at)
    VALUES (${c.source}, ${c.personKey}, ${kind}, ${key}, ${hash}, ${target}, ${JSON.stringify(fact)}::jsonb, ${iso(c.now)}::timestamptz)
    ON CONFLICT (source, person, kind, key) DO UPDATE SET hash = EXCLUDED.hash, target = EXCLUDED.target,
      fact = EXCLUDED.fact, at = EXCLUDED.at`;
}

/** The person's first profile (the one a session without a choice uses), made as core/profiles makes it. */
async function firstProfile(tx: Tx, personId: string, now: Date): Promise<string> {
  const found = await one(tx`SELECT id FROM profile WHERE person_id = ${personId} ORDER BY created_at, id LIMIT 1`);
  if (found) return found;
  const [p] = await tx<{ name: string; language: string }[]>`SELECT name, language FROM person WHERE id = ${personId}`;
  const id = newId("pr", now.getTime());
  await tx`INSERT INTO profile (id, person_id, name, kids_max_age, pin_hash, audio_languages, subtitle_languages,
      subtitle_mode, chips, created_at)
    VALUES (${id}, ${personId}, ${(p?.name ?? "").slice(0, 30).trim()}, NULL, NULL, ${JSON.stringify([p?.language ?? "en"])}::jsonb,
      '[]', 'foreign', '[]', ${iso(now)}::timestamptz)`;
  return id;
}

type FilePerson = StateFile["people"][number];

/** The file's person here: a previous run's, else by e-mail (any sign-in e-mail too), else by name, else new. */
async function personOf(tx: Tx, source: string, p: FilePerson, now: Date) {
  const [led] = await tx<{ target: string }[]>`SELECT target FROM state_merge
    WHERE source = ${source} AND person = ${p.key} AND kind = 'person' AND key = ''`;
  if (led) {
    const still = await one(tx`SELECT id FROM person WHERE id = ${led.target}`);
    return { id: still, match: still ? "earlier" : "removed" };
  }
  const email = p.email?.trim().toLowerCase() || null;
  let id = email
    ? await one(tx`SELECT p.id FROM person p WHERE lower(p.email) = ${email} OR EXISTS (SELECT 1 FROM identity i
        WHERE i.person_id = p.id AND ((i.kind = 'proxy' AND i.subject = ${email}) OR lower(i.email) = ${email}))
        ORDER BY p.created_at, p.id LIMIT 1`)
    : null;
  let match = "email";
  if (!id) {
    // Names are unique here (case-insensitive), so a name match is the same person or a clash that would refuse.
    id = await one(tx`SELECT id FROM person WHERE lower(name) = ${p.name.toLowerCase()}`);
    match = "name";
  }
  if (!id) {
    id = newId("us", now.getTime());
    await tx`INSERT INTO person (id, name, language, email, created_at)
      VALUES (${id}, ${p.name}, ${p.language ?? "en"}, ${p.email?.trim() || null}, ${iso(now)}::timestamptz)`;
    // The file's e-mail becomes their proxy e-mail (owner, 15 Dec 2026). A person who already holds it matched
    // above, so a clash cannot happen here; DO NOTHING keeps the merge going should it anyway.
    const proxy = email && plainEmail(email);
    if (proxy)
      await tx`INSERT INTO identity (person_id, kind, subject, created_at)
        VALUES (${id}, 'proxy', ${proxy}, ${iso(now)}::timestamptz) ON CONFLICT DO NOTHING`;
    match = "created";
  }
  const fact = { name: p.name, email: p.email ?? null };
  await tx`INSERT INTO state_merge (source, person, kind, key, hash, target, fact, at)
    VALUES (${source}, ${p.key}, 'person', '', ${digest(fact)}, ${id}, ${JSON.stringify(fact)}::jsonb, ${iso(now)}::timestamptz)`;
  return { id, match };
}

const DRY = new Error("dry run");
const exists = async (tx: Tx, table: string) =>
  ((await tx`SELECT to_regclass(${table}) IS NOT NULL AS ok`)[0]?.ok as boolean) ?? false;

/** Merges `file` (unless `dryRun`, which rolls everything back and only reports). One merge at a time. */
export async function mergeState(
  sql: Sql,
  file: StateFile,
  opts: { dryRun: boolean; pathMap?: PathMap; now?: () => number; describe?: Describe },
): Promise<MergeReport> {
  const now = new Date(opts.now?.() ?? Date.now());
  const map = opts.pathMap ?? [];
  const report: MergeReport = {
    dryRun: opts.dryRun,
    source: file.source,
    people: [],
    needSignIn: [],
    kinds: {},
    skipped: [],
  };
  try {
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('catodi.state_merge'))`;
      const video = await exists(tx, "play_state");
      const music = await exists(tx, "music_taste");
      if (!video && file.people.some((p) => p.video)) report.skipped.push("video");
      if (!music && file.people.some((p) => p.music)) report.skipped.push("music");
      for (const p of file.people) {
        const found = await personOf(tx, file.source, p, now);
        report.people.push({ key: p.key, name: p.name, person: found.id, match: found.match });
        if (!found.id) continue;
        const c: Ctx = {
          tx,
          source: file.source,
          personKey: p.key,
          personId: found.id,
          profileId: await firstProfile(tx, found.id, now),
          now,
          describe: opts.describe,
        };
        const run = (kind: string, key: string, fact: Record<string, unknown> & { ref: string[] }) =>
          step(c, kind, key, { ...fact, ref: mapRef(fact.ref, map) }, report.kinds);
        const keyOf = (ref: string[]) => normRef(ref[0] as string);
        // Entry keys count repeats, so a track twice in a source playlist is two entries (Music allows that).
        const entries = async (kind: string, pl: z.infer<typeof Playlist>) => {
          const seen = new Map<string, number>();
          for (const e of pl.entries) {
            const k = keyOf(e.ref);
            const nth = (seen.get(k) ?? 0) + 1;
            seen.set(k, nth);
            await run(kind, JSON.stringify([pl.key, k, nth]), { ref: e.ref, playlist: pl.key });
          }
        };
        if (video && p.video) {
          for (const f of p.video.plays) await run("video.play", keyOf(f.ref), f);
          for (const f of p.video.myList) await run("video.myList", keyOf(f.ref), f);
          for (const pl of p.video.playlists) {
            await step(c, "video.playlist", pl.key, { ref: [], name: pl.name }, report.kinds);
            await entries("video.entry", pl);
          }
        }
        if (music && p.music) {
          for (const f of p.music.plays) await run("music.play", keyOf(f.ref), f);
          for (const f of p.music.favourites) await run("music.favourite", `${f.kind}:${keyOf(f.ref)}`, f);
          for (const f of p.music.ratings) await run("music.rating", `${f.kind}:${keyOf(f.ref)}`, f);
          for (const f of p.music.follows) await run("music.follow", keyOf(f.ref), f);
          for (const pl of p.music.playlists) {
            await step(c, "music.playlist", pl.key, { ref: [], name: pl.name }, report.kinds);
            await entries("music.entry", pl);
          }
        }
        if (!(await one(tx`SELECT person_id AS id FROM identity WHERE person_id = ${found.id} LIMIT 1`)))
          report.needSignIn.push({ name: p.name, person: found.id });
      }
      if (opts.dryRun) throw DRY;
    });
  } catch (e) {
    if (e !== DRY) throw e;
  }
  return report;
}

/** The hourly retry (`backup.unpark`): facts that waited for their title or track go in once it is there. */
export async function retryWaiting(sql: Sql, now = Date.now, describe?: Describe): Promise<number> {
  return (await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('catodi.state_merge'))`;
    const rows = await tx<
      { source: string; person: string; kind: string; key: string; fact: Fact; hash: string; us: string }[]
    >`
      SELECT m.source, m.person, m.kind, m.key, m.fact, m.hash, p.target AS us FROM state_merge m
      JOIN state_merge p ON p.source = m.source AND p.person = m.person AND p.kind = 'person' AND p.key = ''
      JOIN person u ON u.id = p.target
      WHERE m.target IS NULL ORDER BY m.source, m.person, m.kind, m.key`;
    const counts: Record<string, Counts> = {};
    const at = new Date(now());
    for (const r of rows) {
      if (!HANDLERS[r.kind]) continue;
      const c: Ctx = { tx, source: r.source, personKey: r.person, personId: r.us, profileId: "", now: at, describe };
      c.profileId = await firstProfile(tx, r.us, at);
      await step(c, r.kind, r.key, r.fact, counts, r.hash);
    }
    return Object.values(counts).reduce((a, n) => a + n.new + n.catodiNewer, 0);
  })) as number;
}

/** The report as lines for the CLI. */
export function mergeLines(r: MergeReport): string[] {
  const out = [r.dryRun ? "Dry run: nothing was written." : "Merged.", `Source: ${r.source}`];
  out.push(
    `People: ${r.people.length}`,
    ...r.people.map((p) => `  ${p.name}: ${p.match}${p.person ? ` (${p.person})` : ""}`),
  );
  for (const [kind, n] of Object.entries(r.kinds))
    out.push(
      `${kind}: ${n.new} new, ${n.unchanged} unchanged, ${n.catodiNewer} kept (Catodi newer), ${n.unresolved} unresolved`,
    );
  if (r.needSignIn.length)
    out.push(
      `No way to sign in yet: ${r.needSignIn.map((p) => `${p.name} (${p.person})`).join(", ")}. Give each a sign-in link (Admin → People, or the user_recovery_link tool).`,
    );
  if (r.skipped.length) out.push(`Not on this server: ${r.skipped.join(", ")}`);
  if (Object.values(r.kinds).some((n) => n.unresolved))
    out.push(
      "Unresolved facts wait for their titles or tracks: they go in after the scan (hourly) or on the next run.",
    );
  return out;
}

/** `import --merge <file> [--dry-run] [--map /old=/new]…`: the CLI of both servers. */
export async function mergeCmd(
  args: string[],
  databaseUrl: string,
  schema: Record<string, unknown>,
  out: (line: string) => void,
): Promise<number> {
  const usage = "usage: import --merge <user-state.json> [--dry-run] [--map /old/folder=/new/folder]…";
  const pathMap: PathMap = [];
  let file: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--merge" || a === "--dry-run") continue;
    if (a === "--map") {
      const [from, to] = (args[++i] ?? "").split("=");
      if (!from?.startsWith("/") || !to?.startsWith("/")) {
        out(usage);
        return 1;
      }
      pathMap.push({ from, to });
    } else if (!a.startsWith("--") && !file) file = a;
    else {
      out(usage);
      return 1;
    }
  }
  if (!file) {
    out(usage);
    return 1;
  }
  let state: StateFile;
  try {
    state = readStateFile(JSON.parse(readFileSync(file, "utf8")));
  } catch (e) {
    out(e instanceof SyntaxError ? `${file} is not JSON` : (e as Error).message);
    return 1;
  }
  const db = await openDb(databaseUrl, schema, { max: 1, migrations: process.env.CATODI_MIGRATIONS || undefined });
  try {
    for (const line of mergeLines(await mergeState(db.sql, state, { dryRun: args.includes("--dry-run"), pathMap })))
      out(line);
    return 0;
  } finally {
    await db.close();
  }
}
