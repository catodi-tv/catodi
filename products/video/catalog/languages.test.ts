// A language new to the household: titles fetched before it get their texts once (spec.md "Languages").
import { afterAll, expect, test } from "bun:test";
import type { FakeMovie, FakeShow } from "@catodi/fake-tmdb";
import { and, eq } from "drizzle-orm";
import { externalId, genre, item, textI18n, title } from "./schema.ts";
import { videoKit } from "./testkit.ts";

const common = {
  originalLanguage: "en",
  date: "2020-01-01",
  genres: [18],
  popularity: 1,
  imdb: null,
  ratings: {},
  posters: [],
  backdrops: [],
  cast: [],
};
const movie = (id: number, name: string, fr?: string): FakeMovie => ({
  ...common,
  id,
  title: name,
  original: name,
  runtime: 90,
  text: {
    en: { name, overview: `${name} in English.` },
    ...(fr && { fr: { name: fr, overview: `${fr} en français.`, tagline: "Un vent doux." } }),
  },
});
const series: FakeShow = {
  ...common,
  id: 92010,
  name: "Salt Roads",
  original: "Salt Roads",
  tvdb: null,
  text: { en: { name: "Salt Roads" }, fr: { name: "Les Routes du sel", overview: "Une famille de sauniers." } },
  seasons: { 1: 2, 2: 2, 3: 2 },
  episodeNames: {
    en: { "1x1": "Dawn", "1x2": "Noon", "2x1": "Dusk", "2x2": "Night" },
    fr: { "1x1": "L'Aube", "2x1": "Le Crépuscule" },
  },
};
const movies = [movie(92001, "Quiet Mill", "Le Moulin tranquille"), movie(92002, "Plain Stone"), movie(92003, "Gone")];
const k = await videoKit({ fake: { movies, shows: [series] } });
afterAll(() => k.close());
k.write(
  ...movies.map((m) => `en/${m.title} (2020) [tmdbid-${m.id}]/${m.title}.mkv`),
  "en/Salt Roads (2020) [tmdbid-92010]/Season 1/Salt.Roads.S01E01.mkv",
  "en/Salt Roads (2020) [tmdbid-92010]/Season 2/Salt.Roads.S02E01.mkv",
);
const lb = await k.library("en", "en");
await k.scan(lb.id);
await k.refreshAll();
await k.catalog.daily();
const idOf = async (value: string) =>
  (await k.db.db.select().from(externalId).where(eq(externalId.value, value)))[0]?.owner ?? "";
const french = async (owner: string) =>
  (
    await k.db.db
      .select({ name: textI18n.name, overview: textI18n.overview, tagline: textI18n.tagline })
      .from(textI18n)
      .where(and(eq(textI18n.owner, owner), eq(textI18n.lang, "fr")))
  )[0];
const since = (n: number) => k.fake.calls.slice(n);

test("nothing is asked while nobody new reads here", async () => {
  const n = k.fake.calls.length;
  expect(await k.catalog.newLanguages()).toEqual({ titles: 0 });
  expect(since(n)).toEqual([]);
});

test("a person's new language: every title gets it once, seasons with files in that language alone", async () => {
  const before = await k.db.db.select({ id: title.id, at: title.refreshedAt }).from(title).orderBy(title.id);
  movies.pop(); // TMDB drops "Gone"
  k.peopleLanguages.push("fr");
  k.tick(60_000);
  const n = k.fake.calls.length;
  const progress: number[] = [];
  expect(await k.catalog.newLanguages({ progress: (done) => progress.push(done) })).toEqual({ titles: 4 });
  expect(progress).toEqual([1, 2, 3, 4]);

  expect(await french(await idOf("movie:92001"))).toEqual({
    name: "Le Moulin tranquille",
    overview: "Le Moulin tranquille en français.",
    tagline: "Un vent doux.",
  });
  expect(await french(await idOf("movie:92002"))).toEqual({ name: null, overview: null, tagline: null });
  const show = await idOf("tv:92010");
  expect(await french(show)).toMatchObject({ name: "Les Routes du sel", overview: "Une famille de sauniers." });
  const eps = await k.db.db.select().from(item).where(eq(item.titleId, show));
  const names = await Promise.all(eps.map(async (e) => (await french(e.id))?.name ?? null));
  expect(names.filter(Boolean).toSorted()).toEqual(["L'Aube", "Le Crépuscule"]);

  const seasons = since(n).filter((c) => c.includes("/season/"));
  expect(seasons).toHaveLength(2);
  for (const c of seasons) expect(c).toContain("language=fr");
  const [g] = await k.db.db.select().from(genre).where(eq(genre.id, 18));
  expect(Object.keys(g?.names ?? {})).toContain("fr");
  // The 14-day round is as it was: thousands of titles do not fall due on one day.
  expect(await k.db.db.select({ id: title.id, at: title.refreshedAt }).from(title).orderBy(title.id)).toEqual(before);

  const again = k.fake.calls.length;
  expect(await k.catalog.newLanguages()).toEqual({ titles: 0 });
  expect(since(again)).toEqual([]);
});

test("TMDB down: the run stops after three titles and the next one goes on", async () => {
  k.peopleLanguages.push("es");
  const { tmdb } = k.catalog;
  if (!tmdb) throw new Error("no fake TMDB");
  const { movie, tv } = tmdb;
  let asked = 0;
  const down = async () => {
    asked++;
    throw new Error("down");
  };
  Object.assign(tmdb, { movie: down, tv: down });
  await expect(k.catalog.newLanguages()).rejects.toThrow("down");
  expect(asked).toBe(3);
  Object.assign(tmdb, { movie, tv });
  expect((await k.catalog.newLanguages()).titles).toBe(4);
  expect((await k.catalog.newLanguages()).titles).toBe(0);
});
