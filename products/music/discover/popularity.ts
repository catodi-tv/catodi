// How popular the library's music is with everyone (spec.md): how many people ListenBrainz has seen listen to each
// album, artist and song, kept per music ID so the library sorts by it in the database. Listeners, not listens: one
// fan's (or bot's) ten thousand plays make no hit.
import type { Db } from "@catodi/kernel/db";
import { type SQL, sql } from "drizzle-orm";
import { editionOf, mbidOf } from "../enrich/match.ts";
import { normalize, romanize } from "./match.ts";
import { musicPopularity } from "./schema.ts";
import type { Counted, ListenBrainz } from "./services.ts";

const DAY = 86_400_000;
export const POPULARITY_JOB = "music.popularity";
/** How old a count may get: a whole library is a few calls. */
export const COUNT_TTL_MS = 7 * DAY;
/** A song ListenBrainz does not know is searched again after this long: each one is a call. */
export const MISS_TTL_MS = 90 * DAY;
/** IDs per count: the most ListenBrainz takes. */
const COUNT_BATCH = 1000;
/** Songs searched before they are counted and written. */
const SONG_BATCH = 25;

/** A title for comparing: Latin letters, no case or accents, without "(feat. …)" and "(Remastered 2011)". */
const titleKey = (s: string) => normalize(romanize(editionOf(s).base));
/** What stands between the names of a credit: "A feat. B", "A & B", "A x B". */
const JOINS = /\s*(?:[,&+/;×]|\s(?:feat|ft|featuring|with|and|x|vs)\b\.?)\s*/i;
/** A credit as a whole and each name in it, the words in one order ("Utada Hikaru" is "Hikaru Utada"). */
const names = (credit: string) =>
  [credit, ...credit.split(JOINS)].map((n) => normalize(romanize(n)).split(" ").sort().join(" ")).filter(Boolean);

type Song = { title: string; artists: string[] };

/** The recordings of a search answer that are this song: its title but for the edition, by one of its artists. */
export function sameSong(answer: unknown, song: Song): string[] {
  const title = titleKey(song.title);
  const by = new Set(song.artists.flatMap(names));
  if (!title || !Array.isArray(answer)) return [];
  return answer.flatMap((r) => {
    const id = mbidOf(r?.recording_mbid);
    const fits = titleKey(String(r?.recording_name ?? "")) === title;
    return id && fits && names(String(r?.artist_credit_name ?? "")).some((n) => by.has(n)) ? [id] : [];
  });
}

/** `popularity/<kind>` → listeners per ID, 0 for what nobody played; null when it is not what we expect. */
export function parseListeners(body: unknown, kind: Counted): Map<string, number> | null {
  if (!Array.isArray(body)) return null;
  const field = `${kind.replace("-", "_")}_mbid`;
  return new Map(body.map((r) => [String(r?.[field]), Number(r?.total_user_count) || 0]));
}

/** The MusicBrainz IDs albums and performing artists go by (music.enrich's, an artist's tag first). */
const ALBUMS = sql`select album_id as id, release_group_mbid as mbid from album_info where release_group_mbid is not null`;
const ARTISTS = sql`select r.id, coalesce(r.mbid, i.mbid) as mbid from artist r
  left join artist_info i on i.artist_id = r.id where coalesce(r.mbid, i.mbid) is not null
  and exists (select 1 from track_artist ta where ta.artist_id = r.id and ta.role = 'main')`;
/** The songs found before, each by the recording that was counted for it. */
const SONGS = sql`select id, mbid from music_popularity where id like 'tr\\_%' and mbid is not null`;

export function createPopularity(deps: {
  db: Db;
  listenbrainz: Pick<ListenBrainz, "listeners" | "searchRecordings">;
  /** The household's "nothing leaves the server" switch (`enrich.enabled`). */
  enabled(): boolean;
  now?: () => number;
}) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  const rows = async <T>(q: SQL) => [...(await d.execute(q))] as T[];
  const before = (ms: number) => sql`${new Date(now() - ms).toISOString()}::timestamptz`;
  const ask = async (kind: Counted, mbids: string[]) =>
    mbids.length ? parseListeners(await deps.listenbrainz.listeners(kind, mbids), kind) : new Map<string, number>();

  async function write(found: { id: string; mbid: string | null; listeners: number | null }[]) {
    if (!found.length) return;
    const excluded = (c: string) => sql.raw(`excluded.${c}`);
    await d
      .insert(musicPopularity)
      .values(found.map((f) => ({ ...f, checkedAt: new Date(now()) })))
      .onConflictDoUpdate({
        target: musicPopularity.id,
        set: { mbid: excluded("mbid"), listeners: excluded("listeners"), checkedAt: excluded("checked_at") },
      });
  }

  /** Counts what is new in `from` or a week old; false when it could not go on. */
  async function count(kind: Counted, from: SQL, go: () => boolean): Promise<boolean> {
    const due = (
      await rows<{ id: string; mbid: string }>(sql`select k.id, k.mbid from (${from}) k
        left join music_popularity p on p.id = k.id where p.id is null or p.checked_at < ${before(COUNT_TTL_MS)}`)
    ).filter((r) => mbidOf(r.mbid) === r.mbid); // one broken ID from a tag fails the whole call
    for (let i = 0; i < due.length; i += COUNT_BATCH) {
      const batch = due.slice(i, i + COUNT_BATCH);
      const got = go() ? await ask(kind, [...new Set(batch.map((r) => r.mbid))]) : null;
      if (!got) return false;
      await write(batch.map((r) => ({ ...r, listeners: got.get(r.mbid) ?? 0 })));
    }
    return true;
  }

  /** Finds the songs not looked for yet, by name, those of the most popular artists first. */
  async function songs(go: () => boolean) {
    const due = await rows<Song & { id: string; mbid: string | null }>(sql`
      select t.id, t.title, t.mbid, array_agg(r.name order by ta.position) as artists
      from track t join media_file f on f.id = t.file_id and f.missing_since is null and f.trashed_at is null
      join track_artist ta on ta.track_id = t.id and ta.role = 'main' join artist r on r.id = ta.artist_id
      left join music_popularity p on p.id = t.id left join music_popularity pa on pa.id = r.id
      where p.id is null or (p.mbid is null and p.checked_at < ${before(MISS_TTL_MS)})
      group by t.id order by max(pa.listeners) desc nulls last, t.id`);
    // One song on three albums is one call.
    const groups = [
      ...Map.groupBy(due, (t) => `${names(t.artists[0] ?? "")[0]}\0${titleKey(t.title) || t.title}`).values(),
    ];
    for (let i = 0; i < groups.length; i += SONG_BATCH) {
      const found: { tracks: typeof due; mbids: string[] }[] = [];
      let down = false;
      for (const tracks of groups.slice(i, i + SONG_BATCH)) {
        const [song] = tracks;
        if (!song || !go()) break;
        const answer = await deps.listenbrainz.searchRecordings(`${song.artists[0]} ${editionOf(song.title).base}`);
        down = answer === null;
        if (down) break;
        const tagged = tracks.flatMap((t) => mbidOf(t.mbid) ?? []);
        found.push({ tracks, mbids: [...new Set([...sameSong(answer, song), ...tagged])] });
      }
      const got = await ask("recording", [...new Set(found.flatMap((f) => f.mbids))]);
      if (!got) return;
      await write(
        found.flatMap(({ tracks, mbids }) => {
          // Live takes and re-recordings share the name: the one most people know stands for the song.
          const [best = null] = mbids.toSorted((a, b) => (got.get(b) ?? 0) - (got.get(a) ?? 0));
          return tracks.map((t) => ({ id: t.id, mbid: best, listeners: best === null ? null : (got.get(best) ?? 0) }));
        }),
      );
      if (down || !go()) return;
    }
  }

  return {
    /** The job: albums and artists first (a few calls), then song by song until the time is up. */
    async fill(signal: AbortSignal, forMs: number) {
      const until = now() + forMs;
      const go = () => !signal.aborted && now() < until && deps.enabled();
      if (!go()) return;
      // Matched to another release group or artist since, or no more.
      await d.execute(sql`delete from music_popularity p where p.id not like 'tr\\_%'
        and not exists (select 1 from (${ALBUMS} union all ${ARTISTS}) k where k.id = p.id and k.mbid = p.mbid)`);
      if (
        (await count("release-group", ALBUMS, go)) &&
        (await count("artist", ARTISTS, go)) &&
        (await count("recording", SONGS, go))
      )
        await songs(go);
    },

    /** The artist's songs the library has (main or featured), most listeners first, each song once. */
    async top(artistId: string, limit: number): Promise<string[]> {
      const top = await rows<{ id: string }>(sql`select id from (
          select distinct on (p.mbid) t.id, p.listeners from track_artist ta join track t on t.id = ta.track_id
          join album a on a.id = t.album_id join music_popularity p on p.id = t.id and p.listeners > 0
          where ta.artist_id = ${artistId} and ta.role in ('main', 'featured')
          order by p.mbid, a.is_compilation, a.year nulls last, t.id
        ) s order by listeners desc, id limit ${limit}`);
      return top.map((r) => r.id);
    },
  };
}
export type Popularity = ReturnType<typeof createPopularity>;
