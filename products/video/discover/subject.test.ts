// The details page over the fake TMDB and a small library (spec.md "Details").
import { afterAll, expect, test } from "bun:test";
import { people as peopleRoutes, discover as routes } from "@catodi/contract";
import { catalogueId, keys } from "@catodi/ids";
import { videoKit } from "../catalog/testkit.ts";
import { rating } from "../ratings/schema.ts";
import { createCards } from "./cards.ts";
import { createSubjects, trailerOf } from "./subject.ts";

const k = await videoKit();
afterAll(() => k.close());
k.write("de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.mkv");
const de = await k.library("de", "de");
const other = await k.library("other", "de");
await k.scan(de.id);
await k.refreshAll();
await k.db.db.insert(rating).values({ imdbId: "tt9500001", value: 7.6, votes: 18234, updatedAt: new Date() });

const HARBOUR = "tmdb:movie:950001";
const LANTERNS = "tmdb:tv:950002";
const GF = catalogueId("ti", keys.tmdb("movie", 238));
const BRANDO = catalogueId("pe", keys.tmdb("person", 3084));
let kinds = new Set(["movie", "series"]);
let clock = Date.parse("2026-11-24T10:00:00Z");
const make = (tmdb = k.catalog.tmdb) => {
  const catalog = { ...k.catalog, tmdb };
  return createSubjects({
    db: k.db.db,
    catalog,
    cards: createCards({ db: k.db.db, catalog }),
    wishKinds: async () => kinds,
    now: () => clock,
  });
};
const screen = make();
const viewer = await k.catalog.viewer(k.me());
const calls = () => k.fake.calls.filter((c) => c.includes("/3/movie/950001")).length;

test("a film: texts in the viewer's language, its country's dates and age rating, IMDb's score, trailer, people", async () => {
  const s = routes.SubjectScreen.parse(await screen(viewer, HARBOUR));
  expect(s).toMatchObject({
    titleId: null,
    name: "Der stille Hafen", // TMDB leaves it out of the German translation: it is the original
    originalName: null,
    overview: "Ein Lotse findet ein verschollenes Schiff.",
    tagline: "It came back.", // no German one
    posterUrl: "http://tmdb/t/p/w342/harbour-de.jpg",
    backdropUrl: "http://tmdb/t/p/w1280/harbour-bd.jpg",
    certification: "12",
    imdb: { value: 7.6, votes: 18234 },
    tmdb: { value: 7.3, votes: 911 },
    dates: { cinema: "2026-12-17", home: "2027-03-03", homeCountry: null },
    status: "upcoming",
    trailerUrl: "https://www.youtube.com/watch?v=ccccccccccc",
    requestable: true,
  });
  expect(s.tags.map((t) => t.name)).toEqual(["heist", "time travel"]);
  expect(s.cast).toHaveLength(20);
  expect(s.cast[0]?.id).toBe("tmdb-960001");
  expect(s.crew.map((c) => `${c.job}:${c.name}`)).toEqual([
    "director:Kim Sample",
    "writer:Alex Sample",
    "writer:Kim Sample",
  ]);
  // One in the library, one not.
  expect(s.similar.map((c) => c.titleId)).toEqual([GF, null]);
});

test("another viewer: the next text language, another country's home date, the English trailer", async () => {
  const s = await screen({ ...viewer, textLangs: ["it"], country: "IT" }, HARBOUR);
  expect(s).toMatchObject({
    name: "Il porto silenzioso",
    originalName: "Der stille Hafen",
    overview: "A pilot finds a ship lost for forty years.", // English before the original
    certification: null,
    dates: { cinema: "2026-11-12", home: "2027-01-15", homeCountry: "US" },
    status: "released",
    trailerUrl: "https://www.youtube.com/watch?v=bbbbbbbbbbb",
  });
});

test("a series: first, last and next episode, anime, a readable name", async () => {
  const s = routes.SubjectScreen.parse(await screen(viewer, LANTERNS));
  expect(s).toMatchObject({
    kind: "series",
    anime: true,
    name: "Paper Lanterns",
    originalName: "紙の灯",
    runtimeMin: 24,
    seasons: 1,
    episodes: 12,
    status: "running",
    dates: {
      cinema: null,
      home: null,
      firstAired: "2026-10-04",
      lastAired: "2026-11-22",
      next: { date: "2026-11-29", season: 1, episode: 9 },
    },
    imdb: null,
  });
  expect(s.crew).toMatchObject([{ id: "tmdb-960301", job: "creator" }]);
});

test("the library's part shows only to who may see it: the title, its people, its card", async () => {
  const s = await screen(viewer, "tmdb:movie:238");
  expect(s.titleId).toBe(GF);
  expect(s.cast[0]?.id).toBe(BRANDO);
  const blind = await screen({ ...viewer, libraries: [other.id] }, "tmdb:movie:238");
  expect(blind.titleId).toBeNull();
  expect(blind.cast[0]?.id).toBe("tmdb-3084");
});

test("a kids profile: nothing for a title the library lacks; its own without titles to request", async () => {
  const kid = { ...viewer, kidsMaxAge: 6 };
  await expect(screen(kid, HARBOUR)).rejects.toMatchObject({ message: "catalog.not-found" });
  await expect(screen(kid, "tmdb:movie:238")).rejects.toMatchObject({ message: "catalog.not-found" }); // rated 16
  const teen = await screen({ ...viewer, kidsMaxAge: 16 }, "tmdb:movie:238");
  expect(teen).toMatchObject({ titleId: GF, requestable: false });
});

test("no target takes the kind: not requestable, and only the library's similar titles", async () => {
  kinds = new Set(["series"]);
  const s = await screen(viewer, HARBOUR);
  expect(s.requestable).toBe(false);
  expect(s.similar.map((c) => c.titleId)).toEqual([GF]);
  kinds = new Set(["movie", "series"]);
});

test("TMDB is asked once a day; down is its own error and asked again; unknown is 404", async () => {
  const before = calls();
  await screen(viewer, HARBOUR);
  expect(calls()).toBe(before);
  clock += 25 * 3600_000;
  k.fake.failNext(500);
  await expect(screen(viewer, HARBOUR)).rejects.toMatchObject({ message: "catalog.tmdb-unavailable" });
  expect((await screen(viewer, HARBOUR)).name).toBe("Der stille Hafen");
  expect(calls()).toBe(before + 2);
  await expect(make(null)(viewer, HARBOUR)).rejects.toMatchObject({ message: "catalog.tmdb-unavailable" });
  for (const s of ["tmdb:movie:999999999", "tmdb:person:1", "imdb:tt0068646"])
    await expect(screen(viewer, s)).rejects.toMatchObject({ message: "catalog.not-found" });
});

test("trailer: official YouTube trailers only", () => {
  const v = { key: "aaaaaaaaaaa", site: "YouTube", type: "Trailer", official: true, iso_639_1: "de" };
  expect(
    trailerOf(
      [
        { ...v, site: "Vimeo" },
        { ...v, official: false },
        { ...v, iso_639_1: "fr" },
      ],
      "de",
    ),
  ).toBeNull();
  expect(trailerOf([v], "de")).toBe("https://www.youtube.com/watch?v=aaaaaaaaaaa");
});

test("getPerson with tmdb-<n>: TMDB's person alone, the library's page when the viewer sees them there", async () => {
  const p = peopleRoutes.Person.parse(await k.catalog.person(viewer, "tmdb-960001"));
  expect(p).toMatchObject({ id: "tmdb-960001", name: "Robin Example 1", tmdb: 960001, inLibrary: [] });
  expect(p.notInLibrary.map((c) => c.subject)).toEqual([HARBOUR]);
  const brando = await k.catalog.person(viewer, "tmdb-3084");
  expect(brando).toEqual({ ...(await k.catalog.person(viewer, BRANDO)), id: "tmdb-3084" });
  expect(brando.inLibrary.map((c) => c.title.id)).toEqual([GF]);
  // Without a title they may see, only what TMDB says.
  expect((await k.catalog.person({ ...viewer, libraries: [other.id] }, "tmdb-3084")).inLibrary).toEqual([]);
  const kid = { ...viewer, kidsMaxAge: 6 };
  for (const id of ["tmdb-960001", "tmdb-3084"])
    await expect(k.catalog.person(kid, id)).rejects.toMatchObject({ message: "catalog.not-found" });
  await expect(k.catalog.person(viewer, "tmdb-999999999")).rejects.toMatchObject({ message: "catalog.not-found" });
});
