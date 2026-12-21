// A title with no file on disk is hidden from browsing until a file comes back (catalog spec.md "Missing"): home
// rows, library listing, search and continue watching leave it out; a series drops the missing episodes and seasons;
// the title by ID, the agent's title view and admin health still have it.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { profile, subtitleMode } from "@catodi/profiles";
import { eq } from "drizzle-orm";
import { title } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { createHealth } from "../health/health.ts";
import { createSearch } from "../search/search.ts";
import { playEvent, playState, trackMemory } from "../state/schema.ts";
import { createState } from "../state/state.ts";
import { createScreens } from "./screens.ts";

const k = await videoKit({ schema: { person, profile, subtitleMode, playState, playEvent, trackMemory } });
afterAll(() => k.close());

const GF = catalogueId("ti", keys.tmdb("movie", 238));
const GF_ITEM = catalogueId("it", keys.tmdb("movie", 238));
const FRIENDS = catalogueId("ti", keys.tmdb("tv", 1668));
const me = k.me();
const pr = k.profile.id;
await k.db.db.insert(person).values({ id: me.person.id, name: "Me", language: "de", createdAt: new Date() });
await k.db.db.insert(profile).values({
  id: pr,
  personId: me.person.id,
  name: "Me",
  audioLanguages: ["de", "en"],
  subtitleLanguages: [],
  subtitleMode: "foreign",
  chips: [],
  createdAt: new Date(),
});

const GF_DIR = "de/Der Pate (1972) [tmdbid-238]";
const S01E02 = "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02.mkv";
const S02E01 = "it/Friends (1994) [tvdbid-79168]/Season 2/Friends.S02E01.mkv";
k.write(
  `${GF_DIR}/Der.Pate.1972.German.mkv`,
  "de/Matrix (1999) [tmdbid-603]/Matrix.1999.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  S01E02,
  S02E01,
);
const de = await k.library("de", "de");
const it = await k.library("it", "it");
await k.scan(de.id);
await k.scan(it.id);
await k.refreshAll();
const viewer = await k.catalog.viewer(me);
const state = createState({
  db: k.db,
  events: { emit: async () => {} },
  catalog: k.catalog,
  profiles: { languages: async () => ({ audioLanguages: ["de"], subtitleLanguages: [], subtitleMode: "off" }) },
  version: (id) => k.files.version(id),
  now: () => Date.parse("2026-11-24T20:00:00Z"),
});
const search = createSearch({ db: k.db, catalog: k.catalog });
const screens = createScreens({
  catalog: k.catalog,
  watched: async () => new Set(),
  arrived: async () => [],
  nextUp: (v, p, limit, ti) => state.nextUp(v, p, limit, ti),
  now: () => Date.parse("2026-11-24T20:00:00Z"),
});
const health = createHealth({ db: k.db, files: k.files, relanguage: (ids) => k.catalog.relanguage(ids) });

/** Moves a file or folder out of its library (an unmounted disk) or back, then scans. */
async function away(rel: string, gone: boolean) {
  const [from, to] = gone ? [rel, `gone/${rel}`] : [`gone/${rel}`, rel];
  mkdirSync(dirname(join(k.media, to)), { recursive: true });
  renameSync(join(k.media, from), join(k.media, to));
  await k.scan(rel.startsWith("de/") ? de.id : it.id);
}

const browsed = async () => {
  const home = await screens.home(viewer, pr);
  return {
    library: (await k.catalog.cards(viewer, { langs: [], sort: "added", limit: 50 })).items.map((c) => c.id),
    recent: home.recent.map((c) => c.id).concat(home.hero.map((c) => c.id)),
    continue: home.continue.map((c) => c.item.titleId),
    search: (await search.search(viewer, "Pate", { langs: [], limit: 20 })).items.map((c) => c.id),
  };
};

test("a film whose files are all missing leaves every browsing surface and returns with its file", async () => {
  await k.db.db.insert(playState).values({
    profileId: pr,
    itemId: GF_ITEM,
    positionMs: 600_000,
    playCount: 0,
    watched: false,
    updatedAt: new Date("2026-11-24T19:00:00Z"),
  });
  let b = await browsed();
  expect(b.library).toContain(GF);
  expect(b.recent).toContain(GF);
  expect(b.continue).toEqual([GF]);
  expect(b.search).toContain(GF);

  await away(GF_DIR, true);
  expect((await k.db.db.select().from(title).where(eq(title.id, GF)))[0]?.available).toBe(false);
  b = await browsed();
  expect(b.library).not.toContain(GF);
  expect(b.recent).not.toContain(GF);
  expect(b.continue).toEqual([]);
  expect(b.search).not.toContain(GF);
  expect(await k.catalog.cardsOf(viewer, [GF])).toEqual([]);
  // The resume point stays; the title page by ID still opens, its copy marked missing.
  expect((await state.get(pr, GF_ITEM)).positionMs).toBe(600_000);
  expect((await k.catalog.title(viewer, GF))?.id).toBe(GF);
  const [copy] = await k.catalog.movieCopies(viewer, GF);
  expect(copy?.versions.every((x) => x.missingSince)).toBe(true);
  // Admin health lists the missing file.
  const missing = await health.issues({ kind: "missing", library: de.id, limit: 10 });
  expect(missing.items.map((x) => x.kind)).toEqual(["missing"]);

  await away(GF_DIR, false);
  b = await browsed();
  expect(b.library).toContain(GF);
  expect(b.continue).toEqual([GF]);
  expect(b.search).toContain(GF);
  await k.db.db.delete(playState);
});

test("a series with a missing episode stays; that episode and a season with none present drop out", async () => {
  await away(S01E02, true);
  await away(S02E01, true);
  expect((await browsed()).library).toContain(FRIENDS);
  const eps = await k.catalog.seasonItems(viewer, FRIENDS, 1);
  // Episode 2's file is missing: gone. TMDB's episodes 3 and 4, never on disk, stay greyed.
  expect(eps.map((e) => [e.number, e.available])).toEqual([
    [1, true],
    [3, false],
    [4, false],
  ]);
  const t = await k.catalog.title(viewer, FRIENDS);
  expect(t?.seasons.map((s) => s.number)).toEqual([0, 1]); // season 2's one file is missing
  const screen = await screens.title(viewer, pr, FRIENDS);
  expect(screen.season?.items.map((e) => e.number)).toEqual([1, 3, 4]);
  // The agent's title view (title_get) still has everything.
  expect((await k.catalog.title(viewer, FRIENDS, true))?.seasons.map((s) => s.number)).toEqual([0, 1, 2]);
  expect((await k.catalog.seasonItems(viewer, FRIENDS, 1, true)).map((e) => e.number)).toEqual([1, 2, 3, 4]);

  await away(S01E02, false);
  await away(S02E01, false);
  expect((await k.catalog.seasonItems(viewer, FRIENDS, 1)).map((e) => e.number)).toEqual([1, 2, 3, 4]);
  expect((await k.catalog.title(viewer, FRIENDS))?.seasons.map((s) => s.number)).toEqual([0, 1, 2]);
});

test("admin Identify still lists an unmatched title whose files are all missing", async () => {
  const dir = "de/Totally Unknown Film (2003)";
  k.write(`${dir}/Totally.Unknown.Film.2003.mkv`);
  await k.scan(de.id);
  const listed = async () => (await k.match.unmatched({ limit: 50 })).items.map((u) => u.parsedName);
  expect(await listed()).toContain("Totally Unknown Film");
  await away(dir, true);
  expect(await listed()).toContain("Totally Unknown Film");
});

test("an extra on disk does not keep a series browsable once every episode is missing", async () => {
  const extra = "it/Friends (1994) [tvdbid-79168]/Extras/Friends.Behind.The.Scenes.mkv";
  k.write(extra);
  await k.scan(it.id);
  const avail = async () => (await k.db.db.select().from(title).where(eq(title.id, FRIENDS)))[0]?.available;
  const eps = [S01E02, S02E01, "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv"];
  for (const e of eps) await away(e, true);
  expect(await avail()).toBe(false);
  expect((await browsed()).library).not.toContain(FRIENDS);
  for (const e of eps) await away(e, false);
  expect(await avail()).toBe(true);
});
