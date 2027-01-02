// The library reads. Every query starts with `scope(viewer)`, the one place the per-viewer filter lives: tracks
// whose file is present, in a library the viewer may read, and not explicit on a kids profile. Queries select tracks
// from `vt`, albums from `va` (albums with a visible track) and artists from `vr`, never from the raw tables.
import { type library as contract, playback } from "@catodi/contract/music";
import type { Db } from "@catodi/kernel/db";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { norm } from "../scan/names.ts";
import type { PlayableTrack } from "../stream/stream.ts";

export type Album = z.infer<typeof contract.Album>;
export type AlbumDetail = z.infer<typeof contract.AlbumDetail>;
export type Artist = z.infer<typeof contract.Artist>;
export type ArtistDetail = z.infer<typeof contract.ArtistDetail>;
export type Track = z.infer<typeof contract.Track>;
export type Genre = z.infer<typeof contract.Genre>;
export type Art = z.infer<typeof contract.Art>;
type Credit = z.infer<typeof contract.Credit>;
type GenreRef = z.infer<typeof contract.GenreRef>;
export type Page<T> = { items: T[]; nextCursor: string | null };
type PageQ = { cursor?: string; limit: number };

/** Who reads: the libraries they may see (null: all) and whether a kids profile hides explicit tracks. */
export type Viewer = { libraries: string[] | null; kids: boolean };

/** The viewer filter, once: everything else reads `vt`, `va` and `vr`. */
export function scope(v: Viewer): SQL {
  const libs = v.libraries === null ? sql`` : sql`and f.library_id = any(${pgArray(v.libraries)})`;
  const kids = v.kids ? sql`and not t.explicit` : sql``;
  return sql`with
    vt as not materialized (select t.* from track t join media_file f on f.id = t.file_id
      where f.missing_since is null and f.trashed_at is null ${libs} ${kids}),
    va as not materialized (select * from album a where exists (select 1 from vt where vt.album_id = a.id)),
    vr as not materialized (select * from artist r where
      exists (select 1 from track_artist ta join vt on vt.id = ta.track_id where ta.artist_id = r.id)
      or exists (select 1 from album_artist aa join va on va.id = aa.album_id where aa.artist_id = r.id))`;
}

/** A text[] parameter (postgres.js sends a JS array as one). */
const pgArray = (ids: readonly string[]) => sql`${sql.param([...ids])}::text[]`;
const dir = (order: "asc" | "desc") => sql.raw(order === "desc" ? "desc" : "asc");
const offsetOf = (q: PageQ) => Math.max(0, Number(q.cursor ?? 0) || 0);

type AlbumRow = {
  id: string;
  title: string;
  year: number | null;
  isCompilation: boolean;
  hasCover: boolean;
  seedColor: string | null;
  addedAt: Date | string;
  trackCount: number;
  durationMs: number;
  explicit: boolean;
  type: string | null;
  versions: number;
};
type TrackRow = {
  id: string;
  title: string;
  albumId: string;
  albumTitle: string;
  discNumber: number;
  trackNumber: number | null;
  durationMs: number;
  explicit: boolean;
  codec: string;
  lossless: boolean;
  bitDepth: number | null;
  sampleRate: number;
  bitrateKbps: number | null;
  channels: number;
  hasCover: boolean;
  seedColor: string | null;
  rgTrackGain: number | null;
  rgTrackPeak: number | null;
  rgAlbumGain: number | null;
  rgAlbumPeak: number | null;
  loudnessLufs: number | null;
  loudnessAlbumLufs: number | null;
  loudnessPeakDb: number | null;
};
type Picture = {
  own: boolean;
  artId: string | null;
  seedColor: string | null;
  local: boolean;
  author: string | null;
  license: string | null;
  url: string | null;
};
type ArtistRow = { id: string; name: string; sortName: string; albumCount: number; trackCount: number };

/** An album's songs, one row per song when the library holds two copies of one (`oneCopyEach`). */
const oneCopy = sql`select distinct on (disc_number, coalesce(track_number, -1), lower(title)) duration_ms from vt
  where vt.album_id = a.id`;

/**
 * Two files of one song on one album (a 16/44.1 and a 24/88.2 rip, or the same file twice) are one song: the best
 * copy stands for it (lossless, then resolution, then bitrate), so the album lists and plays it once (MUS-15). The
 * same disc, number and title make the same song. Order is kept.
 */
export function oneCopyEach<
  T extends Pick<
    TrackRow,
    "title" | "discNumber" | "trackNumber" | "lossless" | "bitDepth" | "sampleRate" | "bitrateKbps"
  >,
>(rows: T[]): T[] {
  const key = (r: T) => `${r.discNumber}\0${r.trackNumber ?? -1}\0${r.title.toLowerCase()}`;
  const score = (r: T) => [r.lossless ? 1 : 0, (r.bitDepth ?? 16) * r.sampleRate, r.bitrateKbps ?? 0];
  const better = (a: T, b: T) => {
    const [x, y] = [score(a), score(b)];
    const i = x.findIndex((n, j) => n !== y[j]);
    return i >= 0 && (x[i] as number) > (y[i] as number);
  };
  const best = new Map<string, T>();
  for (const r of rows) {
    const had = best.get(key(r));
    if (!had || better(r, had)) best.set(key(r), r);
  }
  const kept = new Set(best.values());
  return rows.filter((r) => kept.has(r));
}

// Album columns from `va a`; counts and the explicit mark come from visible tracks only.
const albumCols = sql`a.id, a.title, a.year, a.is_compilation as "isCompilation", a.cover_path is not null as "hasCover",
  art.seed_color as "seedColor", a.added_at as "addedAt", coalesce(a.type, ai.type) as "type",
  (select count(*)::int from (${oneCopy}) s) as "trackCount",
  (select coalesce(sum(duration_ms), 0)::int from (${oneCopy}) s) as "durationMs",
  (select coalesce(bool_or(explicit), false) from vt where vt.album_id = a.id) as "explicit",
  (select count(*)::int from album_info ed join va e on e.id = ed.album_id
    where ai.primary_album_id is not null and ed.primary_album_id = ai.primary_album_id) as "versions"`;
const albumFrom = sql`va a left join album_art art on art.album_id = a.id left join album_info ai on ai.album_id = a.id`;

/** The artists the lists show: those with an album of their own (from `vr r`). */
const albumArtists = sql`exists (select 1 from album_artist aa join va on va.id = aa.album_id where aa.artist_id = r.id)`;

/** An edition is left out of lists while its primary edition is visible, so a release shows once. */
const primaryOnly = sql`not exists (select 1 from album_info x join va p on p.id = x.primary_album_id
  where x.album_id = a.id and x.primary_album_id <> a.id)`;

// Track columns from `vt t join album a`.
const trackCols = sql`t.id, t.title, t.album_id as "albumId", a.title as "albumTitle", t.disc_number as "discNumber",
  t.track_number as "trackNumber", t.duration_ms as "durationMs", t.explicit, t.codec, t.lossless,
  t.bit_depth as "bitDepth", t.sample_rate as "sampleRate", t.bitrate_kbps as "bitrateKbps", t.channels,
  a.cover_path is not null as "hasCover", art.seed_color as "seedColor", t.rg_track_gain as "rgTrackGain",
  t.rg_track_peak as "rgTrackPeak", t.rg_album_gain as "rgAlbumGain", t.rg_album_peak as "rgAlbumPeak",
  t.loudness_lufs as "loudnessLufs", t.loudness_album_lufs as "loudnessAlbumLufs", t.loudness_peak_db as "loudnessPeakDb"`;
const trackFrom = sql`vt t join album a on a.id = t.album_id left join album_art art on art.album_id = a.id`;

/** With `genre`, the counts are the artist's in that genre (MUS-18: a genre's page showed every track of theirs). */
const artistCols = (genre?: string) => {
  const inGenre = (track: SQL) =>
    genre
      ? sql`and exists (select 1 from track_genre tg where tg.track_id = ${track} and tg.genre_id = ${genre})`
      : sql``;
  return sql`r.id, r.name, r.sort_name collate "C" as "sortName",
  (select count(*)::int from album_artist aa join va on va.id = aa.album_id where aa.artist_id = r.id
    ${genre ? sql`and exists (select 1 from vt where vt.album_id = va.id ${inGenre(sql`vt.id`)})` : sql``}) as "albumCount",
  (select count(distinct ta.track_id)::int from track_artist ta join vt on vt.id = ta.track_id where ta.artist_id = r.id
    ${inGenre(sql`vt.id`)}) as "trackCount"`;
};

const inOrder = <T extends { id: string }>(items: T[], ids: readonly string[]) => {
  const byId = new Map(items.map((i) => [i.id, i]));
  return ids.flatMap((id) => byId.get(id) ?? []);
};

/** Search words shorter than this (letters, spaces left out) find exact names only: trigrams of a few letters match
 * almost anything. */
const FUZZY_MIN_LETTERS = 4;
/** How close a typo must come to a word run of the name (pg_trgm `word_similarity`): "beatels" to "the beatles" is 0.5. */
const FUZZY_THRESHOLD = 0.5;

/** Near names re-ranked by spelling (`closestFirst`): trigrams tie many of them, so more are read than shown. */
const NEAR_POOL = 100;

/** Edits from `a` to `b` (insert, delete, change, or swap two neighbours: "beatels" is one from "beatles"). */
export function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) (d[0] as number[])[j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const row = d[i] as number[];
      const up = d[i - 1] as number[];
      row[j] = Math.min(
        (up[j] as number) + 1,
        (row[j - 1] as number) + 1,
        (up[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        row[j] = Math.min(row[j] as number, ((d[i - 2] as number[])[j - 2] as number) + 1);
    }
  return (d[a.length] as number[])[b.length] as number;
}

/**
 * Near names, fewest edits first between the typed words and the closest run of as many words in the name (MUS-4:
 * "beatels" put "Bj Beatz" above "The Beatles", trigrams scoring them the same). Ties keep the trigram order.
 */
export function closestFirst<T extends { search: string }>(typed: string, rows: readonly T[]): T[] {
  const k = typed.split(" ").length;
  const cost = (search: string) => {
    const w = search.split(" ");
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i + k <= Math.max(w.length, k); i++)
      best = Math.min(best, editDistance(typed, w.slice(i, i + k).join(" ")));
    return best;
  };
  return rows
    .map((r, i) => ({ r, i, c: cost(r.search) }))
    .sort((x, y) => x.c - y.c || x.i - y.i)
    .map((x) => x.r);
}

/** What a search is made of: its words with a letter or digit in them, as `search` columns have them. */
const wordsOf = (text: string) =>
  norm(text)
    .split(" ")
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
/** Every word starts a word of `col`, the last one may be cut short. */
const holds = (words: readonly string[], col: SQL) =>
  sql.join(
    words.map((w, i) => {
      const esc = w.replace(/[\\%_]/g, (c) => `\\${c}`);
      // One padded expression for both, the one the `*_search_trgm` indexes cover.
      return sql`(' ' || ${col} || ' ') like ${i === words.length - 1 ? `% ${esc}%` : `% ${esc} %`}`;
    }),
    sql` and `,
  );
const bestTracks = sql`length(t.search), t.sort_title collate "C", t.id`;

/** Songs before the one to play that a longer list keeps, for Back. */
const QUEUE_BACK = 100;

/**
 * What a play queue takes of a whole list, in its order: all of it up to `max`; of a longer one the songs from just
 * before `at` (the one to play) on, or for `shuffle` a random pick from everywhere. `at` is that song's place in it.
 */
export function queueIds(
  all: string[],
  o: { at: number; shuffle?: boolean },
  max = playback.MAX_QUEUE_ITEMS,
  random: () => number = Math.random,
): { ids: string[]; at: number } {
  if (all.length <= max) return { ids: all, at: Math.min(o.at, Math.max(0, all.length - 1)) };
  if (o.shuffle) {
    // Every song is as likely as any other, and the order stays (selection sampling).
    let need = max;
    return { ids: all.filter((_, i) => random() * (all.length - i) < need && need-- > 0), at: 0 };
  }
  const from = Math.max(0, Math.min(o.at - QUEUE_BACK, all.length - max));
  return { ids: all.slice(from, from + max), at: Math.min(o.at, all.length - 1) - from };
}

/** The list's length and where each letter starts, from how many rows each first character of the sort key has (null:
 * no key, sorted last). Sort keys are lower case without accents in the `C` order: signs and digits, a to z, the rest. */
export function letterStarts(counts: readonly { c: string | null; n: number }[]) {
  const rank = (c: string | null) => (c === null ? 3 : c < "a" ? 0 : c <= "z" ? 1 : 2);
  const sorted = [...counts].sort((x, y) => rank(x.c) - rank(y.c) || ((x.c ?? "") < (y.c ?? "") ? -1 : 1));
  const letters: Record<string, number> = {};
  let total = 0;
  for (const { c, n } of sorted) {
    if (c !== null) letters[rank(c) === 1 ? c.toUpperCase() : "#"] ??= total;
    total += n;
  }
  return { total, letters };
}

/** `artUrl(id)` signs the picture URL of an album or artist (music.library: `/s/{token}/art/<al or ar>`). */
export function libraryQueries(db: Db, artUrl: (id: string) => string) {
  const all = async <T>(v: Viewer, query: SQL) => [...(await db.db.execute(sql`${scope(v)} ${query}`))] as T[];

  /**
   * IDs whose `search` comes near `text` (pg_trgm's `<%` on the padded column, which the `*_search_trgm` indexes
   * serve), closest first. A few more rows than asked, as the viewer filter applies after. The threshold is set for
   * this transaction only.
   */
  const nearIds = (table: "artist" | "album" | "track", text: string, count: number) =>
    db.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('pg_trgm.word_similarity_threshold', ${String(FUZZY_THRESHOLD)}, true)`);
      const padded = sql`(' ' || x.search || ' ')`;
      const rows = await tx.execute(
        sql`select x.id, x.search from ${sql.identifier(table)} x where ${text} <% ${padded}
          order by word_similarity(${text}, ${padded}) desc, similarity(${text}, x.search) desc, length(x.search), x.id
          limit ${Math.max(count * 3, NEAR_POOL)}`,
      );
      return closestFirst(text, [...rows] as { id: string; search: string }[]).map((r) => r.id);
    });
  const art = (albumId: string, hasCover: boolean, seedColor: string | null): Art | null =>
    hasCover ? { url: artUrl(albumId), seedColor } : null;

  async function albumCredits(ids: readonly string[]) {
    const out = new Map<string, Credit[]>();
    if (!ids.length) return out;
    const rows = [
      ...(await db.db.execute(sql`select aa.album_id as "albumId", r.id as "artistId", r.name from album_artist aa
        join artist r on r.id = aa.artist_id where aa.album_id = any(${pgArray(ids)}) order by aa.album_id, aa.position`)),
    ] as { albumId: string; artistId: string; name: string }[];
    for (const r of rows) push(out, r.albumId, { artistId: r.artistId, name: r.name, role: "main" });
    return out;
  }

  async function trackCredits(ids: readonly string[]) {
    const out = new Map<string, Credit[]>();
    if (!ids.length) return out;
    const rows = [
      ...(await db.db.execute(sql`select ta.track_id as "trackId", r.id as "artistId", r.name, ta.role
        from track_artist ta join artist r on r.id = ta.artist_id where ta.track_id = any(${pgArray(ids)})
        order by ta.track_id, ta.role <> 'main', ta.position`)),
    ] as { trackId: string; artistId: string; name: string; role: Credit["role"] }[];
    for (const r of rows) push(out, r.trackId, { artistId: r.artistId, name: r.name, role: r.role });
    return out;
  }

  async function genresOf(v: Viewer, by: "album" | "track", ids: readonly string[]) {
    const out = new Map<string, GenreRef[]>();
    if (!ids.length) return out;
    const key = by === "album" ? sql`vt.album_id` : sql`vt.id`;
    const rows = await all<{ ref: string; id: string; name: string }>(
      v,
      sql`select distinct ${key} as ref, g.id, g.name, lower(g.name) as k from vt
        join track_genre tg on tg.track_id = vt.id join genre g on g.id = tg.genre_id
        where ${key} = any(${pgArray(ids)}) order by ref, k`,
    );
    for (const r of rows) push(out, r.ref, { id: r.id, name: r.name });
    return out;
  }

  async function toAlbums(v: Viewer, rows: AlbumRow[]): Promise<Album[]> {
    const ids = rows.map((r) => r.id);
    const [credits, genres] = await Promise.all([albumCredits(ids), genresOf(v, "album", ids)]);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      artists: credits.get(r.id) ?? [],
      year: r.year,
      isCompilation: r.isCompilation,
      explicit: r.explicit,
      trackCount: r.trackCount,
      durationMs: r.durationMs,
      genres: genres.get(r.id) ?? [],
      art: art(r.id, r.hasCover, r.seedColor),
      addedAt: new Date(r.addedAt).toISOString(),
      type: (r.type as Album["type"]) ?? null,
      ...(r.versions > 1 ? { versions: r.versions } : {}),
    }));
  }

  async function toTracks(v: Viewer, rows: TrackRow[]): Promise<Track[]> {
    const ids = rows.map((r) => r.id);
    const [credits, genres, albumArtists] = await Promise.all([
      trackCredits(ids),
      genresOf(v, "track", ids),
      albumCredits([...new Set(rows.map((r) => r.albumId))]),
    ]);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      albumId: r.albumId,
      albumTitle: r.albumTitle,
      artists: credits.get(r.id) ?? [],
      albumArtists: albumArtists.get(r.albumId) ?? [],
      discNumber: r.discNumber,
      trackNumber: r.trackNumber,
      durationMs: r.durationMs,
      explicit: r.explicit,
      genres: genres.get(r.id) ?? [],
      quality: {
        codec: r.codec,
        lossless: r.lossless,
        bitDepth: r.lossless ? r.bitDepth : null,
        sampleRate: r.sampleRate,
        bitrateKbps: r.bitrateKbps,
        channels: r.channels,
      },
      art: art(r.albumId, r.hasCover, r.seedColor),
      replayGain:
        r.rgTrackGain === null && r.rgAlbumGain === null
          ? null
          : {
              trackGainDb: r.rgTrackGain,
              trackPeak: r.rgTrackPeak,
              albumGainDb: r.rgAlbumGain,
              albumPeak: r.rgAlbumPeak,
            },
      loudness:
        r.loudnessLufs === null
          ? null
          : { trackLufs: r.loudnessLufs, albumLufs: r.loudnessAlbumLufs, truePeakDb: r.loudnessPeakDb },
    }));
  }

  /**
   * Each artist's picture, in one statement: its own (a file in the artist folder, music.scan, wins over the Commons
   * photo, music.enrich), else the newest visible album with a cover. `photo` says which own picture it is.
   */
  async function withPictures(v: Viewer, rows: ArtistRow[]) {
    const pics = new Map<string, Picture>();
    if (rows.length)
      for (const p of await all<Picture & { id: string }>(
        v,
        sql`select r.id, own.found as own, coalesce(case when own.found then r.id end, c.id) as "artId",
            case when own.found then x.seed_color else c.seed_color end as "seedColor", r.image_path is not null as local,
            i.photo_author as author, i.photo_license as license, i.photo_url as url
          from artist r left join artist_info i on i.artist_id = r.id left join artist_art x on x.artist_id = r.id
          cross join lateral (select r.image_path is not null or i.photo_path is not null as found) own
          left join lateral (select va.id, art.seed_color from album_artist aa join va on va.id = aa.album_id
            left join album_art art on art.album_id = va.id
            where not own.found and aa.artist_id = r.id and va.cover_path is not null
            order by va.year desc nulls last, va.added_at desc limit 1) c on true
          where r.id = any(${pgArray(rows.map((r) => r.id))})`,
      ))
        pics.set(p.id, p);
    return rows.map((r) => {
      const p = pics.get(r.id);
      const photo: ArtistDetail["photo"] = !p?.own
        ? null
        : p.local || !p.url
          ? { source: "local", credit: null }
          : { source: "commons", credit: { author: p.author, license: p.license, url: p.url } };
      return { ...r, art: p?.artId ? { url: artUrl(p.artId), seedColor: p.seedColor } : null, photo };
    });
  }

  async function toArtists(v: Viewer, rows: ArtistRow[]): Promise<Artist[]> {
    return (await withPictures(v, rows)).map(({ photo: _, ...a }) => a);
  }

  /** One more row than asked tells whether there is a next page. */
  const paged = <T>(items: T[], q: PageQ): Page<T> => ({
    items: items.slice(0, q.limit),
    nextCursor: items.length > q.limit ? String(offsetOf(q) + q.limit) : null,
  });
  const window = (q: PageQ) => sql`limit ${q.limit + 1} offset ${offsetOf(q)}`;

  const albumRows = (v: Viewer, where: SQL, order: SQL, tail: SQL = sql``) =>
    all<AlbumRow>(v, sql`select ${albumCols} from ${albumFrom} where ${where} order by ${order} ${tail}`);
  const trackRows = (v: Viewer, where: SQL, order: SQL = sql`t.id`, tail: SQL = sql``) =>
    all<TrackRow>(v, sql`select ${trackCols} from ${trackFrom} where ${where} order by ${order} ${tail}`);
  const artistRows = (v: Viewer, where: SQL, order: SQL = sql`r.id`, tail: SQL = sql``, genre?: string) =>
    all<ArtistRow>(v, sql`select ${artistCols(genre)} from vr r where ${where} order by ${order} ${tail}`);

  const genreRows = (v: Viewer, where: SQL, tail: SQL = sql``) =>
    all<Genre>(
      v,
      sql`select g.id, g.name, count(distinct vt.album_id)::int as "albumCount", count(distinct vt.id)::int as "trackCount"
        from genre g join track_genre tg on tg.genre_id = g.id join vt on vt.id = tg.track_id
        where ${where} group by g.id order by lower(g.name), g.id ${tail}`,
    );

  /** How many people listen to it (music.discover's `music.popularity` job); null: not known. */
  const listeners = (id: SQL) => sql`(select listeners from music_popularity where id = ${id})`;
  const albumSort = {
    title: sql`a.sort_title collate "C"`,
    artist: sql`(select r.sort_name collate "C" from album_artist aa join artist r on r.id = aa.artist_id
      where aa.album_id = a.id order by aa.position limit 1)`,
    year: sql`a.year`,
    addedAt: sql`a.added_at`,
    popularity: listeners(sql`a.id`),
  };
  const trackSort = {
    title: sql`t.sort_title collate "C"`,
    artist: sql`(select r.sort_name collate "C" from track_artist ta join artist r on r.id = ta.artist_id
      where ta.track_id = t.id order by ta.role <> 'main', ta.position limit 1)`,
    album: sql`a.sort_title collate "C"`,
    duration: sql`t.duration_ms`,
    popularity: listeners(sql`t.id`),
  };
  /** A hit on its album and three compilations would stand four times in a row: its own album's copy is the one. */
  const oncePerSong = (where: SQL) => sql`select distinct on (coalesce(p.mbid, t.id)) t.id
    from vt t join album a on a.id = t.album_id left join music_popularity p on p.id = t.id where ${where}
    order by coalesce(p.mbid, t.id), a.is_compilation, a.year nulls last, t.id`;
  type TrackList = {
    sort: keyof typeof trackSort;
    order: "asc" | "desc";
    album?: string;
    artist?: string;
    genre?: string;
  };
  function trackList(p: TrackList) {
    const w: SQL[] = [sql`true`];
    if (p.album) w.push(sql`t.album_id = ${p.album}`);
    if (p.artist)
      w.push(sql`exists (select 1 from track_artist ta
        where ta.track_id = t.id and ta.artist_id = ${p.artist} and ta.role = 'main')`);
    if (p.genre)
      w.push(sql`exists (select 1 from track_genre tg where tg.track_id = t.id and tg.genre_id = ${p.genre})`);
    // "album" keeps disc and track order inside each album whatever the direction.
    const then =
      p.sort === "album"
        ? sql`a.id, t.disc_number, t.track_number nulls last, t.sort_title collate "C", t.id`
        : sql`t.sort_title collate "C", t.id`;
    const where = sql.join(w, sql` and `);
    return {
      where: p.sort === "popularity" ? sql`t.id in (${oncePerSong(where)})` : where,
      order: sql`${trackSort[p.sort]} ${dir(p.order)} nulls last, ${then}`,
    };
  }

  const q = {
    async albums(
      v: Viewer,
      p: PageQ & {
        sort: keyof typeof albumSort;
        order: "asc" | "desc";
        artist?: string;
        genre?: string;
        editions?: boolean;
      },
    ): Promise<Page<Album>> {
      const w: SQL[] = [p.editions ? sql`true` : primaryOnly];
      if (p.artist)
        w.push(sql`exists (select 1 from album_artist aa where aa.album_id = a.id and aa.artist_id = ${p.artist})`);
      if (p.genre)
        w.push(sql`exists (select 1 from vt join track_genre tg on tg.track_id = vt.id
          where vt.album_id = a.id and tg.genre_id = ${p.genre})`);
      const order = sql`${albumSort[p.sort]} ${dir(p.order)} nulls last, a.sort_title collate "C", a.id`;
      // The page first, then its counts: far down the list the rows before it cost nothing.
      const onPage = sql`a.id in (select a.id from va a where ${sql.join(w, sql` and `)} order by ${order} ${window(p)})`;
      return paged(await toAlbums(v, await albumRows(v, onPage, order)), p);
    },

    async album(v: Viewer, id: string): Promise<AlbumDetail | null> {
      const [album] = await toAlbums(v, await albumRows(v, sql`a.id = ${id}`, sql`a.id`));
      if (!album) return null;
      const tracks = await trackRows(
        v,
        sql`t.album_id = ${id}`,
        sql`t.disc_number, t.track_number nulls last, t.sort_title collate "C", t.id`,
      );
      return { ...album, tracks: await toTracks(v, oneCopyEach(tracks)) };
    },

    async artists(
      v: Viewer,
      p: PageQ & { sort: "name" | "albumCount" | "popularity"; order: "asc" | "desc"; all?: boolean; genre?: string },
    ): Promise<Page<Artist>> {
      const w = [p.all ? sql`true` : albumArtists];
      // A genre's artists: main credit on a visible track of it.
      if (p.genre)
        w.push(sql`exists (select 1 from track_artist ta join vt on vt.id = ta.track_id
          join track_genre tg on tg.track_id = vt.id where ta.artist_id = r.id and ta.role = 'main'
          and tg.genre_id = ${p.genre})`);
      const where = sql.join(w, sql` and `);
      const byCount = p.sort === "albumCount";
      const key = byCount ? sql`"albumCount"` : p.sort === "name" ? sql`r.sort_name collate "C"` : listeners(sql`r.id`);
      const order = sql`${key} ${dir(p.order)} nulls last,
        r.sort_name collate "C", r.id`;
      // By name the page comes first, then its counts (as for the albums).
      const onPage = sql`r.id in (select r.id from vr r where ${where} order by ${order} ${window(p)})`;
      const rows = byCount
        ? await artistRows(v, where, order, window(p), p.genre)
        : await artistRows(v, onPage, order, undefined, p.genre);
      return paged(await toArtists(v, rows), p);
    },

    async artist(v: Viewer, id: string): Promise<ArtistDetail | null> {
      const [artist] = await withPictures(v, await artistRows(v, sql`r.id = ${id}`));
      if (!artist) return null;
      const newest = sql`a.year desc nulls last, a.added_at desc, a.id`;
      const own = sql`exists (select 1 from album_artist aa where aa.album_id = a.id and aa.artist_id = ${id})`;
      const [albums, appearsOn] = await Promise.all([
        albumRows(v, sql`${own} and ${primaryOnly}`, newest).then((r) => toAlbums(v, r)),
        albumRows(
          v,
          sql`not ${own} and ${primaryOnly} and exists (select 1 from vt join track_artist ta on ta.track_id = vt.id
            where vt.album_id = a.id and ta.artist_id = ${id})`,
          newest,
        ).then((r) => toAlbums(v, r)),
      ]);
      return { ...artist, albums, appearsOn };
    },

    async tracks(v: Viewer, p: PageQ & TrackList): Promise<Page<Track>> {
      const { where, order } = trackList(p);
      return paged(await toTracks(v, await trackRows(v, where, order, window(p))), p);
    },

    /** Every track of that list, by ID only. */
    async trackIds(v: Viewer, p: TrackList): Promise<string[]> {
      const { where, order } = trackList(p);
      const rows = await all<{ id: string }>(v, sql`select t.id from ${trackFrom} where ${where} order by ${order}`);
      return rows.map((r) => r.id);
    },

    /** Those of these tracks the viewer may see. */
    async visible(v: Viewer, ids: readonly string[]): Promise<Set<string>> {
      if (!ids.length) return new Set();
      return new Set(
        (await all<{ id: string }>(v, sql`select vt.id from vt where vt.id = any(${pgArray(ids)})`)).map((r) => r.id),
      );
    },

    /** How long the app's list of `of` is, and at which row each letter starts (a list in a name's order). */
    async index(v: Viewer, p: { of: "albums" | "artists" | "tracks" | "genres"; sort: keyof typeof albumSort }) {
      const named = p.of === "albums" ? /^(title|artist)$/.test(p.sort) : p.of !== "genres" && p.sort !== "popularity";
      const [key, from] = {
        albums: [p.sort === "artist" ? albumSort.artist : albumSort.title, sql`va a where ${primaryOnly}`],
        artists: [sql`r.sort_name`, sql`vr r where ${albumArtists}`],
        tracks: [
          sql`t.sort_title`,
          p.sort === "popularity" ? sql`vt t where t.id in (${oncePerSong(sql`true`)})` : sql`vt t`,
        ],
        genres: [
          sql`g.name`,
          sql`genre g where exists (select 1 from track_genre tg join vt on vt.id = tg.track_id
          where tg.genre_id = g.id)`,
        ],
      }[p.of] as [SQL, SQL];
      const { total, letters } = letterStarts(
        await all<{ c: string | null; n: number }>(
          v,
          sql`select left(k, 1) as c, count(*)::int as n from (select ${key} as k from ${from}) x group by 1`,
        ),
      );
      return { total, letters: named ? letters : {} };
    },

    async genres(v: Viewer, p: PageQ): Promise<Page<Genre>> {
      return paged(await genreRows(v, sql`true`, window(p)), p);
    },

    /** One genre with its counts; null when the viewer sees none of its tracks. */
    async genre(v: Viewer, id: string): Promise<Genre | null> {
      return (await genreRows(v, sql`g.id = ${id}`))[0] ?? null;
    },

    /** Every track a search finds word by word, by ID, in its order. */
    async searchTrackIds(v: Viewer, text: string): Promise<string[]> {
      const words = wordsOf(text);
      if (!words.length) return [];
      const rows = await all<{ id: string }>(
        v,
        sql`select t.id from ${trackFrom} where ${holds(words, sql`t.search`)} order by ${bestTracks}`,
      );
      return rows.map((r) => r.id);
    },

    /**
     * Every word must start a word of the name (the last one may be cut short).
     * The trigram indexes on the padded `search` serve it (a short last word may still scan: few trigrams to go on).
     * With `only`, a page (from `cursor`, a row) of that one kind.
     */
    async search(v: Viewer, text: string, limit: number, only?: "artists" | "albums" | "tracks", cursor?: string) {
      const words = wordsOf(text);
      if (!words.length) return { artists: [], albums: [], tracks: [], nextCursor: null };
      const skip = only ? offsetOf({ cursor, limit }) : 0;
      // One more than asked says whether there is more. Of the kinds not asked for one hit does: is the word found at all?
      const rowsOf = (kind: typeof only) =>
        !only || only === kind ? sql`limit ${limit + 1} offset ${skip}` : sql`limit 1`;
      const like = (col: SQL) => holds(words, col);
      const [exactArtists, exactAlbums, exactTracks] = await Promise.all([
        artistRows(v, like(sql`r.search`), sql`length(r.search), r.sort_name collate "C", r.id`, rowsOf("artists")),
        all<{ id: string; primary: string | null }>(
          v,
          sql`select a.id, ai.primary_album_id as "primary" from va a left join album_info ai on ai.album_id = a.id
            where ${like(sql`a.search`)} order by length(a.search), a.sort_title collate "C", a.id ${rowsOf("albums")}`,
        ),
        trackRows(v, like(sql`t.search`), bestTracks, rowsOf("tracks")),
      ]);
      // A typo ("beatels", "radwimsp") finds nothing exact: then near names, closest first. Only then, so a word
      // that finds something never drowns in look-alikes.
      const typed = words.join(" ");
      const fuzzy =
        !exactArtists.length &&
        !exactAlbums.length &&
        !exactTracks.length &&
        typed.replace(/ /g, "").length >= FUZZY_MIN_LETTERS;
      const [nearArtists, nearAlbums, nearTracks] = fuzzy
        ? await Promise.all([
            nearIds("artist", typed, limit),
            nearIds("album", typed, limit),
            nearIds("track", typed, limit),
          ])
        : [[], [], []];
      const near = <T extends { id: string }>(rows: T[], ids: string[]) =>
        inOrder(rows, ids).slice(skip, skip + limit + 1);
      const artists = nearArtists.length
        ? near(await artistRows(v, sql`r.id = any(${pgArray(nearArtists)})`), nearArtists)
        : exactArtists;
      const albumHits = nearAlbums.length
        ? near(
            await all<{ id: string; primary: string | null }>(
              v,
              sql`select a.id, ai.primary_album_id as "primary" from va a left join album_info ai on ai.album_id = a.id
                where a.id = any(${pgArray(nearAlbums)})`,
            ),
            nearAlbums,
          )
        : exactAlbums;
      const tracks = nearTracks.length
        ? near(await trackRows(v, sql`t.id = any(${pgArray(nearTracks)})`), nearTracks)
        : exactTracks;
      const more = only ? { artists, albums: albumHits, tracks }[only].length > limit : false;
      const shown = <T>(kind: typeof only, hits: T[]) => (!only || only === kind ? hits.slice(0, limit) : []);
      const hits = shown("albums", albumHits);
      // A hit on an edition shows the release once, as its primary edition (when that one is visible).
      const albumIds = [...new Set(hits.map((h) => h.primary ?? h.id))];
      const found = albumIds.length ? await albumRows(v, sql`a.id = any(${pgArray(albumIds)})`, sql`a.id`) : [];
      const visible = new Set(found.map((a) => a.id));
      const ids = [...new Set(hits.map((h) => (h.primary && visible.has(h.primary) ? h.primary : h.id)))];
      const rest = ids.filter((id) => !visible.has(id));
      const rows = rest.length
        ? [...found, ...(await albumRows(v, sql`a.id = any(${pgArray(rest)})`, sql`a.id`))]
        : found;
      return {
        artists: await toArtists(v, shown("artists", artists)),
        albums: inOrder(await toAlbums(v, rows), ids),
        tracks: await toTracks(v, shown("tracks", tracks)),
        nextCursor: more ? String(skip + limit) : null,
      };
    },

    /** What music.stream needs of the tracks of `ids` that `v` may see (`PlayableTrack`), in any order. */
    async playable(v: Viewer, ids: readonly string[]) {
      if (!ids.length) return [];
      return all<PlayableTrack>(
        v,
        sql`select t.id, f.path, t.codec, t.sample_rate as "sampleRate", t.bitrate_kbps as "bitrateKbps",
          t.duration_ms as "durationMs", t.explicit, t.title, a.title as album,
          (select string_agg(r.name, ', ' order by ta.position) from track_artist ta join artist r on r.id = ta.artist_id
            where ta.track_id = t.id and ta.role = 'main') as artist,
          case when a.cover_path is not null then 'art/' || a.id end as art,
          t.rg_track_gain as "rgTrackGain", t.rg_track_peak as "rgTrackPeak", t.rg_album_gain as "rgAlbumGain",
          t.rg_album_peak as "rgAlbumPeak", t.loudness_lufs as "loudnessLufs",
          t.loudness_album_lufs as "loudnessAlbumLufs", t.loudness_peak_db as "loudnessPeakDb"
          from vt t join media_file f on f.id = t.file_id join album a on a.id = t.album_id
          where t.id = any(${pgArray(ids)})`,
      );
    },

    async tracksByIds(v: Viewer, ids: readonly string[]): Promise<Track[]> {
      if (!ids.length) return [];
      return inOrder(await toTracks(v, await trackRows(v, sql`t.id = any(${pgArray(ids)})`)), ids);
    },
    async albumsByIds(v: Viewer, ids: readonly string[]): Promise<Album[]> {
      if (!ids.length) return [];
      return inOrder(await toAlbums(v, await albumRows(v, sql`a.id = any(${pgArray(ids)})`, sql`a.id`)), ids);
    },
    async artistsByIds(v: Viewer, ids: readonly string[]): Promise<Artist[]> {
      if (!ids.length) return [];
      return inOrder(await toArtists(v, await artistRows(v, sql`r.id = any(${pgArray(ids)})`)), ids);
    },

    // --- Credits ---------------------------------------------------------------------------

    async trackCredits(v: Viewer, id: string) {
      if (!(await q.tracksByIds(v, [id])).length) return null;
      const credits = [
        ...(await db.db.execute(sql`select tc.artist_id as "artistId", r.name, tc.role, nullif(tc.detail, '') as detail
          from track_credit tc join artist r on r.id = tc.artist_id where tc.track_id = ${id} order by tc.position`)),
      ] as { artistId: string; name: string; role: string; detail: string | null }[];
      return { trackId: id, credits };
    },

    async people(v: Viewer, p: PageQ & { role?: string }) {
      const role = p.role ? sql`where tc.role = ${p.role}` : sql``;
      const rows = await all<{ id: string; name: string; sortName: string; trackCount: number; roles: string[] }>(
        v,
        sql`select r.id, r.name, r.sort_name collate "C" as "sortName", count(distinct tc.track_id)::int as "trackCount",
          (select array_agg(distinct x.role) from track_credit x join vt on vt.id = x.track_id where x.artist_id = r.id)
            as roles
          from track_credit tc join vt on vt.id = tc.track_id join artist r on r.id = tc.artist_id ${role}
          group by r.id order by r.sort_name collate "C", r.id ${window(p)}`,
      );
      return paged(rows, p);
    },

    async personTracks(v: Viewer, id: string, p: PageQ & { role?: string }) {
      const role = p.role ? sql`and tc.role = ${p.role}` : sql``;
      const rows = await trackRows(
        v,
        sql`t.id in (select tc.track_id from track_credit tc where tc.artist_id = ${id} ${role})`,
        sql`t.sort_title collate "C", t.id`,
        window(p),
      );
      return paged(await toTracks(v, rows), p);
    },

    /** The tags' type wins over MusicBrainz'; of several editions only the primary shows, when it is a soundtrack too. */
    async soundtracks(v: Viewer, p: PageQ) {
      const rows = await albumRows(
        v,
        sql`coalesce(a.type, ai.type) = 'soundtrack' and (ai.primary_album_id is null or ai.primary_album_id = a.id
          or not exists (select 1 from va x left join album_info xi on xi.album_id = x.id
            where x.id = ai.primary_album_id and coalesce(x.type, xi.type) = 'soundtrack'))`,
        sql`a.sort_title collate "C", a.id`,
        window(p),
      );
      return paged(await toAlbums(v, rows), p);
    },
  };
  return q;
}

export type LibraryQueries = ReturnType<typeof libraryQueries>;

function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
