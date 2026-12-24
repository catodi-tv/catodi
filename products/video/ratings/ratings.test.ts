// video.ratings (spec.md, Tests): a generated slice of title.ratings.tsv.gz served by a local Bun.serve.
import { afterAll, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { catalogueId, keys } from "@catodi/ids";
import { videoKit } from "../catalog/testkit.ts";
import { createScreens } from "../screens/screens.ts";
import { createRatings, type ImportResult } from "./ratings.ts";
import { rating } from "./schema.ts";

const k = await videoKit();
k.write("de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.mkv", "de/The Matrix (1999) [tmdbid-603]/The.Matrix.1999.mkv");
const lib = await k.library("de", "de");
await k.scan(lib.id);
await k.refreshAll();
const GF = catalogueId("ti", keys.tmdb("movie", 238));
const MATRIX = catalogueId("ti", keys.tmdb("movie", 603));

// A few hundred unknown rows around the two known ones (tt0068646 The Godfather, tt0133093 The Matrix).
const slice = (rows: string[]) => {
  const noise = Array.from({ length: 300 }, (_, i) => `tt9${String(i).padStart(6, "0")}\t6.${i % 10}\t${100 + i}`);
  return gzipSync(["tconst\taverageRating\tnumVotes", ...noise.slice(0, 150), ...rows, ...noise.slice(150)].join("\n"));
};
let file = slice(["tt0068646\t9.2\t2100000", "tt0133093\t8.7\t2000000", "tt0111161\t9.3\t999"]);
let mode: "ok" | "fail" = "ok";
const lastModified = new Date("2026-11-24T08:00:00Z");
const asked: (string | null)[] = [];
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const since = req.headers.get("if-modified-since");
    asked.push(since);
    if (mode === "fail") return new Response("nope", { status: 503 });
    if (since && Date.parse(since) >= lastModified.getTime()) return new Response(null, { status: 304 });
    return new Response(file, { headers: { "last-modified": lastModified.toUTCString() } });
  },
});
afterAll(async () => {
  server.stop(true);
  await k.close();
});

let clock = Date.parse("2026-11-24T10:00:00Z");
const r = createRatings({ db: k.db, url: server.url.href, now: () => clock });
const rows = async () => (await k.db.db.select().from(rating)).map((x) => `${x.imdbId}:${x.value}:${x.votes}`).sort();
const viewer = await k.catalog.viewer(k.me());

test("an import keeps only the known IDs", async () => {
  expect(await r.importNow()).toEqual<ImportResult>({ state: "imported", kept: 2, removed: 0 });
  expect(await rows()).toEqual(["tt0068646:9.2:2100000", "tt0133093:8.7:2000000"]);
  expect(asked.at(-1)).toBeNull();
});

test("the rating shows on the title, the title screen and the cards", async () => {
  expect((await k.catalog.title(viewer, GF))?.imdbRating).toEqual({ value: 9.2, votes: 2100000 });
  const screens = createScreens({ catalog: k.catalog, watched: async () => new Set(), arrived: async () => [] });
  const screen = await screens.title(viewer, k.profile.id, GF);
  expect(screen.title.imdbRating).toEqual({ value: 9.2, votes: 2100000 });
  const cards = await k.catalog.cardsOf(viewer, [GF, MATRIX]);
  expect(cards.map((c) => c.imdbRating)).toEqual([9.2, 8.7]);
});

test("the first import after the upgrade reads the same file again and keeps well-known titles beyond the catalogue", async () => {
  // Only the catalogue's rows, newer than the file: as an import before Discover left them.
  file = slice(["tt0068646\t9.2\t2100000", "tt0133093\t8.7\t2000000", "tt0111161\t9.3\t1000"]);
  expect(await r.importNow()).toEqual({ state: "imported", kept: 3, removed: 0 });
  expect(asked.at(-1)).toBeNull();
  expect(await rows()).toContain("tt0111161:9.3:1000");
});

test("an unchanged file (304) changes nothing", async () => {
  clock += 86_400_000;
  expect(await r.importNow()).toEqual({ state: "unchanged", kept: 0, removed: 0 });
  expect(asked.at(-1)).toBe(new Date("2026-11-24T10:00:00Z").toUTCString());
  expect(await rows()).toEqual(["tt0068646:9.2:2100000", "tt0111161:9.3:1000", "tt0133093:8.7:2000000"]);
});

test("a download that breaks off changes nothing, so the next one is whole", async () => {
  const cut = file.subarray(0, file.length - 40);
  const broken = createRatings({ db: k.db, now: () => clock, fetch: (async () => new Response(cut)) as never });
  const before = await k.db.db.select().from(rating);
  await expect(broken.importNow()).rejects.toThrow("ratings.download-failed");
  expect(await k.db.db.select().from(rating)).toEqual(before);
});

test("a failed download keeps the old rows and fails", async () => {
  mode = "fail";
  await expect(r.importNow()).rejects.toThrow("ratings.download-failed");
  const broken = createRatings({ db: k.db, url: "http://127.0.0.1:1/x", now: () => clock });
  await expect(broken.importNow()).rejects.toThrow("ratings.download-failed");
  expect(await rows()).toHaveLength(3);
  mode = "ok";
});

test("fewer than 10 votes is null, and rows that left the file go", async () => {
  // A new file: The Godfather's votes fall under 10 (noise), The Matrix changes.
  await k.db.db.delete(rating);
  file = slice(["tt0068646\t9.9\t9", "tt0133093\t8.6\t2000100"]);
  clock += 86_400_000;
  expect(await r.importNow()).toEqual({ state: "imported", kept: 1, removed: 0 });
  expect(await rows()).toEqual(["tt0133093:8.6:2000100"]);
  expect((await k.catalog.title(viewer, GF))?.imdbRating).toBeNull();
  expect((await k.catalog.cardsOf(viewer, [GF]))[0]?.imdbRating).toBeNull();

  // The next file lacks The Matrix: its row is removed (an old row date makes the file count as newer).
  file = slice([]);
  clock += 86_400_000;
  await k.db.db.update(rating).set({ updatedAt: new Date("2026-11-01T00:00:00Z") });
  expect(await r.importNow()).toEqual({ state: "imported", kept: 0, removed: 1 });
  expect(await rows()).toEqual([]);
});

// Opt-in: the real 9 MB file from IMDb.
test.skipIf(process.env.CATODI_REAL_IMDB !== "1")(
  "the real dataset (CATODI_REAL_IMDB=1)",
  async () => {
    await k.db.db.delete(rating);
    const real = createRatings({ db: k.db });
    const res = await real.importNow();
    expect(res.kept).toBeGreaterThan(100_000);
    expect(res.kept).toBeLessThan(200_000);
    const [gf] = await k.catalog.cardsOf(viewer, [GF]);
    expect(gf?.imdbRating).toBeGreaterThan(8);
  },
  120_000,
);
