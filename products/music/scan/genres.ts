// Genres for songs whose files have none (spec.md "Genres"): what MusicBrainz says of the album (music.enrich's
// `album_info`), else of the artist (`artist_info`), as `track_genre` rows marked `filled`. Real rows, so everything
// that reads genres has them: radio, mixes, tiles, counts, smart playlists.
import type { Db } from "@catodi/kernel/db";
import { sql } from "drizzle-orm";
import { norm } from "./names.ts";
import { mintId } from "./place.ts";

const PER_SONG = 3;

/** One key for the spellings of a genre: "Hip-Hop" and "HipHop", "Drum & Bass" and "Drum and Bass", "R&B" and "RnB". */
export const genreKey = (name: string) =>
  norm(name)
    .split(" ")
    .filter((w) => w !== "and" && w !== "n")
    .map((w) => (w === "rnb" ? "rb" : w))
    .join("");

const CAPITALS = new Set(["aor", "ebm", "edm", "idm", "mpb", "uk", "us"]);
/** MusicBrainz writes genres in lower case: "k-pop" → "K-Pop", "drum and bass" → "Drum and Bass". */
export const genreName = (name: string) =>
  name.replace(/(?<![\p{L}\p{N}'’])[\p{L}\p{N}]+/gu, (w, at: number) =>
    CAPITALS.has(w)
      ? w.toUpperCase()
      : at > 0 && (w === "and" || w === "of")
        ? w
        : w.charAt(0).toUpperCase() + w.slice(1),
  );

/** Every song without a genre of its own, and the album or artist (`ref`) whose genres it gets; null: none known. */
const bare = sql`select t.id as track_id, coalesce(
    (select i.album_id from album_info i where i.album_id = t.album_id and cardinality(i.genres) > 0),
    (select i.artist_id from track_artist ta join artist_info i on i.artist_id = ta.artist_id
      where ta.track_id = t.id and ta.role = 'main' and cardinality(i.genres) > 0 order by ta.position limit 1),
    (select i.artist_id from album_artist aa join artist_info i on i.artist_id = aa.artist_id
      where aa.album_id = t.album_id and cardinality(i.genres) > 0 order by aa.position limit 1)) as ref
  from track t where not exists (select 1 from track_genre g where g.track_id = t.id and not g.filled)`;

/**
 * Brings the filled-in genres up to date, over the whole library: after a place run and after each enrichment run. A
 * genre the library has under another spelling is that one. Of an album's or artist's genres (most votes first) the
 * ones the files use already come first, so songs land among their like and not each on a tile of its own. Answers how
 * many rows came or went.
 */
export function fillGenres(db: Db): Promise<number> {
  return db.db.transaction(async (tx) => {
    // The place run writes the same rows.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('music.place'))`);
    const refs = [
      ...(await tx.execute(sql`select s.ref, coalesce(al.genres, ar.genres) as genres
        from (select distinct ref from (${bare}) b where ref is not null) s
        left join album_info al on al.album_id = s.ref left join artist_info ar on ar.artist_id = s.ref`)),
    ] as { ref: string; genres: string[] }[];
    const known = new Map<string, { id: string; tagged: boolean }>();
    const have = [
      ...(await tx.execute(sql`select g.id, g.name, count(*) filter (where not tg.filled)::int as n
        from genre g left join track_genre tg on tg.genre_id = g.id group by g.id order by n desc, g.id`)),
    ] as { id: string; name: string; n: number }[];
    for (const g of have) if (!known.has(genreKey(g.name))) known.set(genreKey(g.name), { id: g.id, tagged: g.n > 0 });

    const fresh = new Map<string, string>();
    const pick = { ref: [] as string[], genre: [] as string[] };
    for (const r of refs) {
      const own = [...new Map(r.genres.map((name) => [genreKey(name), name]))].filter(([key]) => key);
      const tagged = (key: string) => Number(known.get(key)?.tagged ?? false);
      for (const [key, name] of own.sort(([a], [b]) => tagged(b) - tagged(a)).slice(0, PER_SONG)) {
        const id = known.get(key)?.id ?? mintId("genre", norm(name));
        if (!known.has(key)) {
          known.set(key, { id, tagged: false });
          fresh.set(id, genreName(name));
        }
        pick.ref.push(r.ref);
        pick.genre.push(id);
      }
    }
    if (fresh.size)
      await tx.execute(sql`insert into genre (id, name) select * from unnest(${sql.param([...fresh.keys()])}::text[],
        ${sql.param([...fresh.values()])}::text[]) on conflict do nothing`);
    const [r] = [
      ...(await tx.execute(sql`with want as materialized (select b.track_id, p.genre_id from (${bare}) b
          join unnest(${sql.param(pick.ref)}::text[], ${sql.param(pick.genre)}::text[]) p(ref, genre_id) using (ref)),
        gone as (delete from track_genre tg where tg.filled and not exists (select 1 from want w
          where w.track_id = tg.track_id and w.genre_id = tg.genre_id) returning 1),
        come as (insert into track_genre (track_id, genre_id, filled) select track_id, genre_id, true from want
          on conflict do nothing returning 1)
        select ((select count(*) from gone) + (select count(*) from come))::int as n`)),
    ] as { n: number }[];
    if (r?.n) await tx.execute(sql`delete from genre where id not in (select genre_id from track_genre)`);
    return r?.n ?? 0;
  });
}
