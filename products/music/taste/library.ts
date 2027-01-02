// The real sources port (sources.ts) over music.library's tables and reads and music.queue's `music_play`: what the
// personal modules (taste, discover, playlists, requests) see of the library and the listens. music.taste registers it
// at start, so mixes, radio, Wrapped and charts read the scanned library.
import type { Db } from "@catodi/kernel/db";
import { sql } from "drizzle-orm";
import { normalize } from "../discover/match.ts";
import { editionOf } from "../enrich/match.ts";
import type { LibraryQueries } from "../library/query.ts";
import { norm } from "../scan/names.ts";
import {
  type Card,
  LIKE_POINTS,
  type MusicSources,
  type Play,
  type Release,
  SCROBBLE_RULE,
  type SortKey,
  type TopOf,
  type TrackFact,
  type TrackQuery,
  type Viewer,
} from "./sources.ts";

const ids = (xs: readonly string[]) => sql`${sql.param([...xs])}::text[]`;
/** Whole-library reads go in pages of this many tracks. */
export const FACT_PAGE = 2000;

/**
 * A name's words that every `search` column (`norm` of title plus artists) holds when the `normalize` forms are equal:
 * `normalize` only drops words ("feat." parts) and turns "&" into "and", so all its words but "and" are in `norm`'s.
 * Matched on the padded column, which the `*_search_trgm` indexes cover.
 * ponytail: a name that is only "and" or "&" finds nothing by name (it would match every row).
 */
function hasWords(col: ReturnType<typeof sql>, name: string) {
  const words = normalize(name)
    .split(" ")
    .filter((w) => w && w !== "and");
  if (!words.length) return null;
  return sql.join(
    words.map((w) => sql`(' ' || ${col} || ' ') like ${`% ${w} %`}`),
    sql` and `,
  );
}

/** The candidate IDs of a `TrackQuery`: one indexed select per criterion; null when it has none. */
function candidates(q: TrackQuery) {
  const parts: ReturnType<typeof sql>[] = [];
  const names = (list: readonly string[] | undefined, col: ReturnType<typeof sql>, from: ReturnType<typeof sql>) => {
    for (const n of list ?? []) {
      const w = hasWords(col, n);
      if (w) parts.push(sql`${from} where ${w}`);
    }
  };
  if (q.album) parts.push(sql`select id from track where album_id = ${q.album}`);
  if (q.artist)
    parts.push(sql`select track_id from track_artist where artist_id = ${q.artist} and role in ('main', 'featured')`);
  if (q.recordingMbids?.length) parts.push(sql`select id from track where mbid = any(${ids(q.recordingMbids)})`);
  if (q.releaseGroupMbids?.length)
    parts.push(sql`select t.id from album_info ai join track t on t.album_id = ai.album_id
      where ai.release_group_mbid = any(${ids(q.releaseGroupMbids)})`);
  if (q.artistMbids?.length)
    parts.push(sql`select ta.track_id from artist r join track_artist ta on ta.artist_id = r.id and ta.role = 'main'
      where r.mbid = any(${ids(q.artistMbids)})`);
  names(q.titles, sql`search`, sql`select id from track`);
  names(q.albums, sql`a.search`, sql`select t.id from album a join track t on t.album_id = a.id`);
  names(
    q.artists,
    sql`r.search`,
    sql`select ta.track_id from artist r join track_artist ta on ta.artist_id = r.id and ta.role = 'main'`,
  );
  return parts.length ? sql.join(parts, sql` union `) : null;
}

// Present tracks only (file not missing or trashed): what is gone cannot be picked for a mix.
const factCols = sql`select t.id, t.title, t.album_id as "albumId", a.title as album,
  coalesce(array(select ta.artist_id from track_artist ta where ta.track_id = t.id and ta.role = 'main'
    order by ta.position), '{}') as main,
  coalesce(array(select ta.artist_id from track_artist ta where ta.track_id = t.id and ta.role = 'featured'
    order by ta.position), '{}') as featured,
  coalesce(array(select r.name from track_artist ta join artist r on r.id = ta.artist_id
    where ta.track_id = t.id and ta.role = 'main' order by ta.position), '{}') as artists,
  coalesce(array(select r.name from track_artist ta join artist r on r.id = ta.artist_id
    where ta.track_id = t.id and ta.role = 'featured' order by ta.position), '{}') as "featuredNames",
  coalesce(array(select tg.genre_id from track_genre tg where tg.track_id = t.id order by tg.genre_id), '{}') as genres,
  a.year, (extract(epoch from a.added_at) * 1000)::float8 as "addedAt", t.duration_ms as "durationMs", t.explicit,
  t.track_number as "trackNumber", t.mbid as "recordingMbid", a.mbid as "releaseMbid",
  ai.release_group_mbid as "releaseGroupMbid",
  coalesce(array(select coalesce(r.mbid, '') from track_artist ta join artist r on r.id = ta.artist_id
    where ta.track_id = t.id and ta.role = 'main' order by ta.position), '{}') as "artistMbids"
  from track t join media_file f on f.id = t.file_id join album a on a.id = t.album_id
  left join album_info ai on ai.album_id = a.id
  where f.missing_since is null and f.trashed_at is null`;

/** `MusicSources.find`'s statement (exported for the EXPLAIN test); null when the query names nothing. */
export function findQuery(q: TrackQuery, libs: readonly string[] | null) {
  const from = candidates(q);
  if (!from) return null;
  const w = [factCols, sql`t.id in (${from})`];
  if (libs) w.push(sql`f.library_id = any(${ids(libs)})`);
  return sql`${sql.join(w, sql` and `)} order by t.id`;
}

/** `MusicSources.topPlayed`'s statement (exported for the EXPLAIN test): the artist's tracks by `track_artist_artist`
 * (a genre's by `track_genre_genre`), their completed plays by `music_play_track`. */
export const topPlayedQuery = (of: TopOf, limit: number) =>
  sql`select p.track_id as id from music_play p where p.completed and p.track_id in (${
    "artist" in of
      ? sql`select ta.track_id from track_artist ta where ta.artist_id = ${of.artist} and ta.role in ('main', 'featured')`
      : sql`select tg.track_id from track_genre tg where tg.genre_id = ${of.genre}`
  }) group by p.track_id order by count(*) desc, p.track_id limit ${limit}`;

// A listen's profile: its own, or (heard on a session without one) the person's first.
const playProfile = sql`coalesce(p.profile_id,
  (select pr.id from profile pr where pr.person_id = p.person_id order by pr.created_at, pr.id limit 1))`;
const playCols = sql`select p.seq::float8 as seq, p.id, ${playProfile} as "profileId",
  p.track_id as "trackId", (extract(epoch from p.started_at) * 1000)::float8 as "startedAt",
  p.played_ms as "playedMs", p.completed from music_play p`;
/** The listens of one profile (the person's index first, then the profile). */
const ofProfile = (profileId: string) => {
  const person = sql`(select person_id from profile where id = ${profileId})`;
  // `playProfile` = this one, said so that Postgres looks the person's first profile up once, not per listen.
  return sql`p.person_id = ${person} and (p.profile_id = ${profileId} or (p.profile_id is null and ${profileId} =
    (select pr.id from profile pr where pr.person_id = ${person} order by pr.created_at, pr.id limit 1)))`;
};

/** A play that counts as a listen (`isScrobble`), of `music_play p join track t`. */
const isListen = sql`t.duration_ms >= ${SCROBBLE_RULE.minTrackMs}::int
  and p.played_ms >= least(t.duration_ms * ${SCROBBLE_RULE.fraction}::float8, ${SCROBBLE_RULE.ms}::int)`;
/** The album has a track whose file is there. */
const inLibrary = (album: ReturnType<typeof sql>) => sql`exists (select 1 from track t
  join media_file f on f.id = t.file_id where t.album_id = ${album} and f.missing_since is null and f.trashed_at is null)`;

/** `librariesOf` is core.access' library restriction of a person (null: every library). */
export function librarySources(
  db: Db,
  q: LibraryQueries,
  librariesOf: (personId: string) => Promise<string[] | null>,
): MusicSources & { forget(): void } {
  const rows = async <T>(query: ReturnType<typeof sql>) => [...(await db.db.execute(query))] as T[];
  const byKind = { track: q.tracksByIds, album: q.albumsByIds, artist: q.artistsByIds } as const;

  /**
   * The facts of every track read so far, one copy for everyone; `forget` drops them when the scan changed some. An
   * album's tracks repeat its name, artists and genres: `values` keeps one of each, which cuts the memory to a fifth.
   * shortcut: music.enrich writes `releaseGroupMbid` without dropping them, forget there once a whole read uses it.
   */
  const empty = () => ({ facts: new Map<string, TrackFact>(), values: new Map<string, unknown>() });
  let kept = empty();
  const shared = (t: TrackFact, values: Map<string, unknown>) => {
    for (const [k, v] of Object.entries(t)) {
      if (k === "id" || k === "title" || (typeof v !== "string" && !Array.isArray(v))) continue;
      const key = JSON.stringify(v); // strings too: an album called "[]" is not an empty list
      if (!values.has(key)) values.set(key, v);
      Object.assign(t, { [k]: values.get(key) });
    }
    return t;
  };
  let reading: Promise<unknown> = Promise.resolve();
  async function presentIds(who?: Pick<Viewer, "personId">) {
    const libs = who ? await librariesOf(who.personId) : null;
    const [r] = await rows<{ ids: string[] | null }>(sql`select array_agg(t.id order by t.id) as ids
      from track t join media_file f on f.id = t.file_id where f.missing_since is null and f.trashed_at is null
      ${libs ? sql`and f.library_id = any(${ids(libs)})` : sql``}`);
    return r?.ids ?? [];
  }
  /** The kept facts, those of `want` it lacks read first: one reader at a time, so visits at once share one read. */
  function factsOf(want: readonly string[]): Promise<Map<string, TrackFact>> {
    const read = reading.then(async () => {
      // This copy, also when `forget` comes meanwhile: what was read before a change never lands in the new one.
      const { facts: into, values } = kept;
      const lacking = want.filter((id) => !into.has(id));
      for (let i = 0; i < lacking.length; i += FACT_PAGE)
        for (const t of await rows<TrackFact>(sql`${factCols} and t.id = any(${ids(lacking.slice(i, i + FACT_PAGE))})`))
          into.set(t.id, shared(t, values));
      return into;
    });
    reading = read.catch(() => {});
    return read;
  }

  return {
    forget() {
      kept = empty();
    },

    async tracks(only, who) {
      if (only) {
        const w = [factCols, sql`t.id = any(${ids(only)})`];
        const libs = who ? await librariesOf(who.personId) : null;
        if (libs) w.push(sql`f.library_id = any(${ids(libs)})`);
        return rows<TrackFact>(sql`${sql.join(w, sql` and `)} order by t.id`);
      }
      // Every track (radio, smart playlists): which ones exist and may be seen is asked each time, only what they are
      // is kept.
      const present = await presentIds(who);
      const known = await factsOf(present);
      return present.flatMap((id) => known.get(id) ?? []);
    },

    async find(q, who) {
      const query = findQuery(q, who ? await librariesOf(who.personId) : null);
      return query ? rows<TrackFact>(query) : [];
    },

    async mbids() {
      const found = await rows<{ id: string; mbid: string }>(sql`select r.id, coalesce(r.mbid, ai.mbid) as mbid
        from artist r join (select artist_id, count(*) as n from track_artist where role = 'main' group by 1) ta
          on ta.artist_id = r.id
        left join artist_info ai on ai.artist_id = r.id
        where coalesce(r.mbid, ai.mbid) is not null order by ta.n desc, r.id`);
      return new Map(found.map((r) => [r.id, r.mbid]));
    },

    async named(names) {
      const found = await rows<{ id: string; name: string }>(sql`select r.id, r.search as name from artist r
        where r.search = any(${ids(names.map(norm))})
          and exists (select 1 from track_artist ta where ta.artist_id = r.id and ta.role = 'main')`);
      const by = Map.groupBy(found, (r) => r.name);
      return new Map([...by].map(([name, rs]) => [name, rs.map((r) => r.id)]));
    },

    async affinity(profileId, at) {
      const mine = sql`m.profile_id = ${profileId}`;
      const found = await rows<{ id: string; points: number }>(sql`select id,
          (case when bool_or(no) then 0 else sum(points) end)::float8 as points from (
          select ta.artist_id as id, false as no, sum(heard.points) as points
            from (select p.track_id, sum(power(0.5::float8, greatest(0, extract(epoch from
                  ${new Date(at).toISOString()}::timestamptz - p.started_at)::float8) / ${365 * 86_400}::float8)) as points
                from music_play p join track t on t.id = p.track_id
                where ${ofProfile(profileId)} and ${isListen} group by 1) heard
            join track_artist ta on ta.track_id = heard.track_id and ta.role = 'main' group by 1
          union all select ta.artist_id, false, count(*) * ${LIKE_POINTS.track}::int from music_taste m
            join track_artist ta on ta.track_id = m.ref_id and ta.role = 'main'
            where ${mine} and m.kind = 'track' and m.favourite group by 1
          union all select aa.artist_id, false, count(*) * ${LIKE_POINTS.album}::int from music_taste m
            join album_artist aa on aa.album_id = m.ref_id where ${mine} and m.kind = 'album' and m.favourite group by 1
          union all select m.ref_id, m.disliked, ${LIKE_POINTS.artist}::int from music_taste m
            where ${mine} and m.kind = 'artist' and (m.favourite or m.disliked)
          union all select m.artist_id, false, ${LIKE_POINTS.artist}::int from music_follow m where ${mine}
        ) s group by id order by points desc, id`);
      return new Map(found.map((r) => [r.id, r.points]));
    },

    async releases(artistIds) {
      if (!artistIds.length) return [];
      const [listed, unmatched] = await Promise.all([
        rows<Release>(sql`select d.artist_id as "artistId", r.name as artist, d.release_group_mbid as mbid, d.title,
            d.type, d.first_date as date, coalesce(own.ids, '{}') as "albumIds"
          from artist_discography d join artist r on r.id = d.artist_id
          left join (select ai.release_group_mbid, array_agg(ai.album_id
                order by ai.primary_album_id is not distinct from ai.album_id desc, ai.album_id) as ids
              from album_info ai where ${inLibrary(sql`ai.album_id`)} group by 1) own
            on own.release_group_mbid = d.release_group_mbid
          where d.artist_id = any(${ids(artistIds)}) and d.type in ('album', 'ep', 'single')
            and d.first_date is not null order by d.first_date desc, d.release_group_mbid, d.artist_id`),
        // Albums that were not matched to MusicBrainz go by their title, without "(Deluxe Edition)".
        rows<{ artistId: string; id: string; title: string }>(sql`select aa.artist_id as "artistId", a.id, a.title
          from album_artist aa join album a on a.id = aa.album_id left join album_info ai on ai.album_id = a.id
          where aa.artist_id = any(${ids(artistIds)}) and ai.release_group_mbid is null and ${inLibrary(sql`a.id`)}
          order by a.id`),
      ]);
      const key = (artistId: string, title: string) => `${artistId}:${normalize(editionOf(title).base) || title}`;
      const byTitle = Map.groupBy(unmatched, (a) => key(a.artistId, a.title));
      if (!byTitle.size) return listed;
      return listed.map((r) =>
        r.albumIds.length ? r : { ...r, albumIds: byTitle.get(key(r.artistId, r.title))?.map((a) => a.id) ?? [] },
      );
    },

    songs: async (artistIds) =>
      artistIds.length
        ? rows(sql`select distinct ta.artist_id as "artistId", t.title from track_artist ta
            join track t on t.id = ta.track_id join media_file f on f.id = t.file_id
            where ta.artist_id = any(${ids(artistIds)}) and ta.role = 'main'
              and f.missing_since is null and f.trashed_at is null`)
        : [],

    async names(kind, want) {
      if (!want.length) return new Map();
      const table = sql.raw(kind);
      const col = sql.raw(kind === "album" ? "title" : "name");
      const found = await rows<{ id: string; name: string }>(
        sql`select id, ${col} as name from ${table} where id = any(${ids(want)})`,
      );
      return new Map(found.map((r) => [r.id, r.name]));
    },

    cards: async (kind, want, v) =>
      (await byKind[kind]({ libraries: await librariesOf(v.personId), kids: v.kids }, want)) as Card[],

    visible: async (want, v) =>
      q.visible({ libraries: await librariesOf(v.personId), kids: v.kids }, [...new Set(want)]),

    async plays({ profileId, from, to }) {
      const w = [sql`true`];
      if (profileId) w.push(ofProfile(profileId));
      if (from !== undefined) w.push(sql`p.started_at >= ${new Date(from).toISOString()}::timestamptz`);
      if (to !== undefined) w.push(sql`p.started_at < ${new Date(to).toISOString()}::timestamptz`);
      return rows<Play>(sql`${playCols} where ${sql.join(w, sql` and `)} order by p.started_at, p.id`);
    },

    async listens(profileId) {
      const [r] = await rows<{ n: number }>(sql`select count(*)::int as n from music_play p
        join track t on t.id = p.track_id
        where ${ofProfile(profileId)} and ${isListen}`);
      return r?.n ?? 0;
    },

    async topPlayed(of, limit) {
      return (await rows<{ id: string }>(topPlayedQuery(of, limit))).map((r) => r.id);
    },

    async newAlbums(artistIds, since) {
      if (!artistIds.length) return [];
      return (
        await rows<{ id: string }>(sql`select a.id from album a
          where a.added_at >= ${new Date(since).toISOString()}::timestamptz and exists (
            select 1 from track t join track_artist ta on ta.track_id = t.id and ta.role = 'main'
            join media_file f on f.id = t.file_id
            where t.album_id = a.id and ta.artist_id = any(${ids(artistIds)}) and f.missing_since is null
              and f.trashed_at is null)
          order by a.added_at desc, a.id`)
      ).map((r) => r.id);
    },

    async sortKeys(kind, want, profileId) {
      if (!want.length) return new Map();
      const plays = (on: ReturnType<typeof sql>) =>
        sql`(select count(*) from music_play p ${on} and ${ofProfile(profileId)})::int as plays`;
      const listeners = (id: ReturnType<typeof sql>) =>
        sql`(select listeners from music_popularity where id = ${id}) as listeners`;
      const query =
        kind === "track"
          ? sql`select t.id, t.sort_title as title, a.year, ${plays(sql`where p.track_id = t.id`)}, ${listeners(sql`t.id`)}
              from track t join album a on a.id = t.album_id where t.id = any(${ids(want)})`
          : kind === "album"
            ? sql`select a.id, a.sort_title as title, a.year, ${plays(sql`join track t on t.id = p.track_id where t.album_id = a.id`)}, ${listeners(sql`a.id`)}
                from album a where a.id = any(${ids(want)})`
            : sql`select r.id, r.sort_name as title, null::int as year, ${plays(
                sql`join track_artist ta on ta.track_id = p.track_id and ta.role = 'main' where ta.artist_id = r.id`,
              )}, ${listeners(sql`r.id`)} from artist r where r.id = any(${ids(want)})`;
      const found = await rows<{ id: string } & SortKey>(query);
      return new Map(found.map(({ id, ...k }) => [id, k]));
    },

    // Listens a user-state merge brought (`import:` IDs, core/backup merge-spec.md) were heard elsewhere: never scrobbled.
    playsAfter: (seq, limit) =>
      rows<Play>(sql`${playCols} where p.seq > ${seq} and p.id not like 'import:%' order by p.seq limit ${limit}`),
  };
}
