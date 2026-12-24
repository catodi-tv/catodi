// The requests catalogue hook over the fake TMDB and a generated library (core/requests spec §8).
import { afterAll, expect, test } from "bun:test";
import { mediaFile } from "@catodi/files";
import { like } from "drizzle-orm";
import { videoKit } from "../catalog/testkit.ts";
import { createRequestCatalog, rankHits } from "./requests.ts";

const k = await videoKit();
afterAll(() => k.close());
k.write(
  "de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.German.DL.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02.mkv",
);
const de = await k.library("de", "de");
const it = await k.library("it", "it");
await k.scan(de.id);
await k.scan(it.id);
await k.refreshAll();
const hook = createRequestCatalog({
  db: k.db,
  files: k.files,
  catalog: k.catalog,
  now: () => Date.parse("2026-11-24"),
});

test("have: per language and season (with the episode numbers), inside the given libraries; untagged audio counts as the library's language", async () => {
  const gf = await hook.have("tmdb:movie:238", null);
  expect(gf.titleId).toMatch(/^ti_/);
  expect(gf.languages).toEqual([{ lang: "de", items: 1, of: 1, seasons: [] }]);
  const friends = await hook.have("tmdb:tv:1668", null);
  expect(friends.languages.map((l) => [l.lang, l.items, l.seasons])).toEqual([
    ["it", 2, [{ number: 1, items: 2, episodes: [1, 2] }]],
  ]);
  expect(friends.languages[0]?.of).toBeGreaterThanOrEqual(2);
  expect((await hook.have("tmdb:tv:1668", [de.id])).languages).toEqual([]);
  expect(await hook.have("tmdb:movie:603", null)).toEqual({ titleId: null, languages: [] });
  expect(it.id).toMatch(/^lb_/);
});

test("have since: only files that arrived or were written since count (a request asked again)", async () => {
  const later = new Date(Date.now() + 3_600_000);
  expect((await hook.have("tmdb:movie:238", null, later)).languages).toEqual([]);
  // A newer copy written at the same path (an upgrade): its mtime moves, so it counts.
  await k.db.db
    .update(mediaFile)
    .set({ mtime: new Date(later.getTime() + 1000) })
    .where(like(mediaFile.path, "%Pate%"));
  expect((await hook.have("tmdb:movie:238", null, later)).languages).toEqual([
    { lang: "de", items: 1, of: 1, seasons: [] },
  ]);
});

test("describe: names in the language, seasons with aired episodes, the other IDs; search marks what the library has", async () => {
  const d = await hook.describe("tmdb:tv:1668", "it");
  expect(d?.seasons).toEqual([
    { number: 0, episodes: 2, aired: 2 },
    { number: 1, episodes: 4, aired: 4 },
    { number: 2, episodes: 12, aired: 12 },
  ]);
  expect(d?.alt).toContain("tvdb:series:79168");
  expect((await hook.describe("tmdb:movie:238", "de"))?.name).toBe("Der Pate");
  expect(await hook.describe("tmdb:movie:999999999", "de")).toBeNull();
  const hits = await hook.search("Godfather", "movie", "en");
  expect(hits?.[0]).toMatchObject({ subject: "tmdb:movie:238", kind: "movie" });
  expect(hits?.[0]?.titleId).toMatch(/^ti_/);
});

test("request search: the query's own name first, then the best known, not this week's trend", () => {
  const hits = [
    { name: "The Adventures of Paddington", vote_count: 20, popularity: 90 },
    { title: "Paddington 2", vote_count: 3000, popularity: 40 },
    { title: "Paddington in Peru", vote_count: 500, popularity: 80 },
    { title: "Paddington", vote_count: 6000, popularity: 30 },
    { name: "Paddington Bear", popularity: 50 },
  ];
  expect(rankHits("paddington", hits).map((h) => h.title ?? h.name)).toEqual([
    "Paddington",
    "Paddington 2",
    "Paddington in Peru",
    "The Adventures of Paddington",
    "Paddington Bear",
  ]);
  expect(rankHits("Amélie", [{ title: "X", vote_count: 9 }, { original_title: "Amelie" }])[0]?.original_title).toBe(
    "Amelie",
  );
});

test("describe: a film not out at home waits for its country's date; a series that has not started for its first day", async () => {
  expect((await hook.describe("tmdb:movie:950001", "de"))?.waiting).toEqual({ expected: "2027-03-03" });
  expect((await hook.describe("tmdb:movie:950001", "it"))?.waiting).toEqual({ expected: "2027-01-15" });
  expect((await hook.describe("tmdb:movie:238", "de"))?.waiting).toBeNull();
  expect((await hook.describe("tmdb:tv:1668", "de"))?.waiting).toBeNull();
  const early = createRequestCatalog({
    db: k.db,
    files: k.files,
    catalog: k.catalog,
    now: () => Date.parse("2026-09-01"),
  });
  expect((await early.describe("tmdb:tv:950002", "de"))?.waiting).toEqual({ expected: "2026-10-04" });
});
