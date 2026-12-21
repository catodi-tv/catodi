// LIB-1: a season TMDB does not have. TheTVDB (and so Sonarr's file names) splits some anime into seasons that TMDB
// keeps as one: GO GO GHOST S02E07 is TMDB's S01E19. Generated names against the fake TMDB and AniList only.
import { afterAll, expect, test } from "bun:test";
import { ANIME, type FakeShow, SHOWS } from "@catodi/fake-tmdb";
import { and, eq } from "drizzle-orm";
import { externalId, item, season } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";

const show = (id: number, name: string, seasons: Record<number, number>): FakeShow => ({
  id,
  name,
  original: name,
  originalLanguage: "ja",
  date: "2024-10-04",
  genres: [],
  popularity: 10,
  imdb: null,
  tvdb: null,
  text: { en: { name } },
  ratings: {},
  posters: [],
  backdrops: [],
  cast: [],
  seasons,
});

const k = await videoKit({
  fake: {
    shows: [
      ...SHOWS,
      show(9100001, "GO GO GHOST", { 1: 24 }),
      // No AniList entry: the household's own files of season 1 say how many came before.
      show(9100002, "Kaiju Garden", { 1: 20 }),
      // TMDB has seasons 1 and 2; a season 3 it does not list yet stays where the file says.
      show(9100003, "Harbor Street", { 1: 10, 2: 10 }),
    ],
    anime: [
      ...ANIME,
      { id: 9200001, title: "GO GO GHOST", format: "TV", episodes: 12, sequel: 9200002 },
      { id: 9200002, title: "GO GO GHOST 2nd Season", format: "TV", episodes: 12 },
    ],
  },
});
afterAll(() => k.close());

/** Season, episode and TMDB episode ID of the item a file sits on. */
const placedAs = async (rel: string) => {
  const [v] = (await k.files.versionsOf((await k.db.db.select({ id: item.id }).from(item)).map((r) => r.id))).filter(
    (x) => x.path === rel,
  );
  const [r] = await k.db.db
    .select({ s: season.number, e: item.number, tmdb: externalId.value })
    .from(item)
    .innerJoin(season, eq(season.id, item.seasonId))
    .leftJoin(externalId, and(eq(externalId.owner, item.id), eq(externalId.source, "tmdb")))
    .where(eq(item.id, v?.itemId ?? ""));
  return r ? `S${r.s}E${r.e}${r.tmdb ? ` tmdb:${r.tmdb}` : ""}` : null;
};

test("a season TMDB lacks is counted on by AniList's season lengths", async () => {
  k.write(
    "tv/GO GO GHOST/Season 01/GO GO GHOST - S01E03.mkv",
    "tv/GO GO GHOST/Season 02/GO GO GHOST - S02E07.mkv",
    "tv/GO GO GHOST/Season 02/GO GO GHOST - S02E11E12.mkv",
  );
  const lb = await k.library("tv", "en");
  await k.scan(lb.id);
  expect(await placedAs("GO GO GHOST/Season 01/GO GO GHOST - S01E03.mkv")).toMatch(/^S1E3\b/);
  expect(await placedAs("GO GO GHOST/Season 02/GO GO GHOST - S02E07.mkv")).toMatch(/^S1E19 tmdb:/);
  expect(await placedAs("GO GO GHOST/Season 02/GO GO GHOST - S02E11E12.mkv")).toMatch(/^S1E23 tmdb:/);
});

test("without AniList, the show's own season 1 files say how many came before; an unknown later season stays", async () => {
  k.write(
    ...Array.from(
      { length: 10 },
      (_, i) => `tv2/Kaiju Garden/Season 01/Kaiju Garden - S01E${String(i + 1).padStart(2, "0")}.mkv`,
    ),
  );
  k.write("tv2/Harbor Street/Season 01/Harbor Street - S01E01.mkv");
  const lb = await k.library("tv2", "en");
  await k.scan(lb.id);
  k.write(
    "tv2/Kaiju Garden/Season 02/Kaiju Garden - S02E04.mkv",
    "tv2/Harbor Street/Season 03/Harbor Street - S03E02.mkv",
  );
  await k.scan(lb.id);
  expect(await placedAs("Kaiju Garden/Season 02/Kaiju Garden - S02E04.mkv")).toMatch(/^S1E14 tmdb:/);
  // Harbor Street has no files of season 2 here: nothing says how many came before, so S03E02 stays as named.
  expect(await placedAs("Harbor Street/Season 03/Harbor Street - S03E02.mkv")).toBe("S3E2");
});

test("an episode-level fix moves one file to another episode of its title, and a rescan keeps it there", async () => {
  k.write("tv3/GO GO GHOST/Season 01/GO GO GHOST - S01E05.mkv", "tv3/GO GO GHOST/Season 01/GO GO GHOST - Bonus.mkv");
  const lb = await k.library("tv3", "en");
  await k.scan(lb.id);
  const versions = await k.files.versionsOf((await k.db.db.select({ id: item.id }).from(item)).map((r) => r.id));
  const wrong = versions.find((v) => v.libraryId === lb.id && v.path.endsWith("S01E05.mkv"));
  const bonus = versions.find((v) => v.libraryId === lb.id && v.path.endsWith("Bonus.mkv"));
  if (!wrong || !bonus) throw new Error("not placed");
  const m = k.match;
  await m.fixEpisode(wrong.id, 1, 6, "us_x");
  await m.fixEpisode(bonus.id, 1, 7, "us_x");
  expect(await placedAs("GO GO GHOST/Season 01/GO GO GHOST - S01E05.mkv")).toMatch(/^S1E6\b/);
  expect(await placedAs("GO GO GHOST/Season 01/GO GO GHOST - Bonus.mkv")).toMatch(/^S1E7\b/);
  expect(await k.scan(lb.id)).toMatchObject({ placed: 0 });
  expect(await placedAs("GO GO GHOST/Season 01/GO GO GHOST - S01E05.mkv")).toMatch(/^S1E6\b/);
});
