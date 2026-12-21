// video.collections against a real Postgres schema and the catalogue on the fake TMDB (spec.md, Tests): a manual
// collection's life, TMDB collections refusing changes, and collections hidden when the viewer sees none of their titles.
import { afterAll, expect, test } from "bun:test";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { Problem } from "@catodi/kernel";
import { profile, subtitleMode } from "@catodi/profiles";
import { videoKit } from "../catalog/testkit.ts";
import { playState } from "../state/schema.ts";
import { createCollections } from "./collections.ts";

const k = await videoKit({ schema: { person, profile, subtitleMode, playState } });
afterAll(() => k.close());

const GF = catalogueId("ti", keys.tmdb("movie", 238));
const MATRIX = catalogueId("ti", keys.tmdb("movie", 603));
const INT = catalogueId("ti", keys.tmdb("movie", 77338));
const GF_CO = catalogueId("co", keys.tmdb("collection", 230));

k.write(
  "de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.mkv",
  "de/Matrix (1999) [tmdbid-603]/Matrix.1999.mkv",
  "fr/Intouchables (2011) [tmdbid-77338]/Intouchables.2011.mkv",
);
const de = await k.library("de", "de");
const fr = await k.library("fr", "fr");
await k.scan(de.id);
await k.scan(fr.id);
await k.refreshAll();

const me = k.me();
const all = await k.catalog.viewer(me);
const frOnly = { ...all, libraries: [fr.id] };
const emitted: string[] = [];
const cols = createCollections({
  db: k.db,
  events: { emit: async (_tx, e) => void emitted.push(`${e.type}:${e.audience}`) },
  audit: { record: async (_tx, e) => void k.recorded.push({ kind: e.kind.kind, subject: e.subject }) },
  catalog: k.catalog,
  files: k.files,
});
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof Problem ? e.def.code : String(e);
  }
};
const by = { actor: me.person.id, manager: true };
const viewerOnly = { actor: me.person.id, manager: false };
const order = async (co: string) => (await cols.get(all, co)).cards.map((c) => c.id);

test("make, rename, add, move, remove and delete a manual collection", async () => {
  const c = await cols.create(all, by, "Sonntag");
  expect(c).toMatchObject({ name: "Sonntag", source: "manual", titles: 0 });
  expect(c.id).toMatch(/^co_[0-9a-z]{16}$/);
  // Empty: listed for a manager only.
  expect((await cols.list(all, true, { limit: 50 })).items.map((x) => x.id)).toContain(c.id);
  expect((await cols.list(all, false, { limit: 50 })).items.map((x) => x.id)).not.toContain(c.id);

  expect((await cols.rename(all, by, c.id, "Sonntagabend")).name).toBe("Sonntagabend");
  for (const t of [GF, MATRIX, INT]) await cols.add(all, by, c.id, t);
  await cols.add(all, by, c.id, GF); // already there
  expect(await order(c.id)).toEqual([GF, MATRIX, INT]);
  await cols.move(by, c.id, INT, GF);
  expect(await order(c.id)).toEqual([INT, GF, MATRIX]);
  await cols.move(by, c.id, INT, null);
  expect(await order(c.id)).toEqual([GF, MATRIX, INT]);
  await cols.removeTitle(by, c.id, MATRIX);
  expect(await order(c.id)).toEqual([GF, INT]);
  expect((await cols.get(all, c.id)).collection).toMatchObject({ titles: 2, name: "Sonntagabend" });
  expect(await code(cols.add(all, by, c.id, "ti_0000000000000000"))).toBe("catalog.not-found");

  await cols.remove(by, c.id);
  expect(await code(cols.get(all, c.id))).toBe("collection.not-found");
  expect(k.recorded.filter((r) => r.subject === c.id).map((r) => r.kind)).toEqual([
    "collection.created",
    "collection.updated",
    "collection.updated",
    "collection.updated",
    "collection.updated",
    "collection.updated",
    "collection.updated",
    "collection.updated",
    "collection.deleted",
  ]);
  expect(emitted.at(-1)).toBe("collection.changed:everyone");
});

test("a TMDB refresh keeps a title's manual collection entries and their order", async () => {
  const c = await cols.create(all, by, "Refresh");
  for (const t of [MATRIX, GF]) await cols.add(all, by, c.id, t);
  await cols.move(by, c.id, GF, MATRIX);
  expect(await k.catalog.refreshNow(GF)).toBe("refreshed");
  expect(await order(c.id)).toEqual([GF, MATRIX]);
  // The TMDB collection is still rewritten as before.
  expect((await cols.get(all, GF_CO)).cards.map((x) => x.id)).toEqual([GF]);
  await cols.remove(by, c.id);
});

test("a TMDB collection with one title is left out of the list but opens; changes are refused", async () => {
  const listed = await cols.list(all, true, { limit: 50 });
  expect(listed.items.map((x) => x.id)).not.toContain(GF_CO);
  expect((await cols.get(all, GF_CO)).collection).toMatchObject({
    name: "The Godfather Collection",
    source: "tmdb",
    titles: 1,
  });
  // A manual collection with one title is still listed: someone made it on purpose.
  const one = await cols.create(all, by, "Eins");
  await cols.add(all, by, one.id, GF);
  expect((await cols.list(all, false, { limit: 50 })).items.find((x) => x.id === one.id)?.titles).toBe(1);
  await cols.remove(by, one.id);
  expect(await code(cols.rename(all, by, GF_CO, "x"))).toBe("collection.read-only");
  expect(await code(cols.add(all, by, GF_CO, MATRIX))).toBe("collection.read-only");
  expect(await code(cols.remove(by, GF_CO))).toBe("collection.read-only");
  expect(await code(cols.move(by, GF_CO, GF, null))).toBe("collection.read-only");
});

test("a collection whose titles are all outside the viewer's libraries is not listed", async () => {
  expect((await cols.list(frOnly, false, { limit: 50 })).items.map((x) => x.id)).not.toContain(GF_CO);
  expect(await code(cols.get(frOnly, GF_CO))).toBe("collection.not-found");
  const c = await cols.create(all, by, "Mixed");
  await cols.add(all, by, c.id, GF);
  await cols.add(all, by, c.id, INT);
  const seen = (await cols.list(frOnly, false, { limit: 50 })).items.find((x) => x.id === c.id);
  expect(seen?.titles).toBe(1);
  expect((await cols.get(frOnly, c.id)).cards.map((x) => x.id)).toEqual([INT]);
});

test("a person without the flag is refused; deleting asks first over MCP", async () => {
  const c = await cols.create(all, by, "Flag");
  expect(await code(cols.create(all, viewerOnly, "No"))).toBe("collection.not-allowed");
  expect(await code(cols.rename(all, viewerOnly, c.id, "No"))).toBe("collection.not-allowed");
  expect(await code(cols.add(all, viewerOnly, c.id, GF))).toBe("collection.not-allowed");
  expect(await code(cols.removeTitle(viewerOnly, c.id, GF))).toBe("collection.not-allowed");
  expect(await code(cols.move(viewerOnly, c.id, GF, null))).toBe("collection.not-allowed");
  expect(await code(cols.remove(viewerOnly, c.id))).toBe("collection.not-allowed");
  const { collectionsModule } = await import("./index.ts");
  const tier = collectionsModule.mcpTools?.find((t) => t.name === "collection_manage")?.tier as (i: unknown) => unknown;
  expect(tier({ action: "delete", collection: c.id })).toMatchObject({ tier: 1 });
  expect(tier({ action: "add", collection: c.id })).toBeNull();
});

test("a TMDB collection lists the films the library lacks and tells what the profile watched", async () => {
  // The fake TMDB lists Part III too; it is in no library.
  const g = await cols.get(all, GF_CO);
  expect(g.collection.missing).toEqual([{ subject: "tmdb:movie:242", name: "The Godfather Part III", year: 1990 }]);
  expect(g.collection).toMatchObject({ yearFrom: 1972, yearTo: 1972, watched: 0, watchedIds: [] });
  expect(g.collection.backdrop).not.toBeNull();
  expect(g.collection.start?.titleId).toBe(GF);
  expect(g.collection.next).toMatchObject({ titleId: GF, part: 1 });
  // A manual collection has no list of films to miss.
  const m = await cols.create(all, by, "Eigene");
  expect((await cols.get(all, m.id)).collection.missing).toEqual([]);
  await cols.remove(by, m.id);
});

test("W14.9: a collection brings up to three posters in collection order, so a box set fans from one fetch", async () => {
  const c = await cols.create(all, by, "Fan");
  for (const t of [INT, GF, MATRIX]) await cols.add(all, by, c.id, t);
  const listed = (await cols.list(all, true, { limit: 50 })).items.find((x) => x.id === c.id);
  const cards = (await cols.get(all, c.id)).cards;
  expect(listed?.posters.length).toBeGreaterThan(0);
  expect(listed?.posters.length).toBeLessThanOrEqual(3);
  expect(listed?.posters).toEqual(cards.slice(0, 3).flatMap((x) => x.poster ?? []));
  expect(listed?.poster).toEqual(listed?.posters[0] ?? null);
  await cols.remove(by, c.id);
});

test("a listed collection carries its years and what the profile watched, so the box set needs no other screen", async () => {
  const c = await cols.create(all, by, "Fakten");
  for (const t of [GF, MATRIX, INT]) await cols.add(all, by, c.id, t);
  const listed = async () => (await cols.list(all, true, { limit: 50 }, k.profile.id)).items.find((x) => x.id === c.id);
  expect(await listed()).toMatchObject({ titles: 3, yearFrom: 1972, yearTo: 2011, watched: 0 });
  const [gf] = await k.catalog.movieCopies(all, GF);
  await k.db.db.insert(person).values({ id: me.person.id, name: "Me", language: "de", createdAt: new Date() });
  await k.db.db.insert(profile).values({
    id: k.profile.id,
    personId: me.person.id,
    name: "Me",
    audioLanguages: ["de"],
    subtitleLanguages: [],
    subtitleMode: "foreign",
    chips: [],
    createdAt: new Date(),
  });
  await k.db.db
    .insert(playState)
    .values({ profileId: k.profile.id, itemId: gf?.itemId ?? "", watched: true, updatedAt: new Date() });
  expect((await listed())?.watched).toBe(1);
  // The detail says the same as the list.
  expect((await cols.get(all, c.id, k.profile.id)).collection).toMatchObject({
    yearFrom: 1972,
    yearTo: 2011,
    watched: 1,
  });
  await cols.remove(by, c.id);
});

test("a listed collection reads cards for its fan only, not for every title: years come from the title rows", async () => {
  const c = await cols.create(all, by, "Cheap");
  for (const t of [GF, MATRIX, INT]) await cols.add(all, by, c.id, t);
  const asked: string[][] = [];
  const spy = createCollections({
    db: k.db,
    events: { emit: async () => {} },
    audit: { record: async () => {} },
    // Cards without years: the years must not come from them.
    catalog: {
      ...k.catalog,
      cardsOf: async (v, ids) => {
        asked.push(ids);
        return (await k.catalog.cardsOf(v, ids)).map((x) => ({ ...x, year: null }));
      },
    },
    files: k.files,
  });
  const listed = (await spy.list(all, true, { limit: 50 })).items.find((x) => x.id === c.id);
  expect(listed).toMatchObject({ titles: 3, yearFrom: 1972, yearTo: 2011 });
  // One read, at most the first three titles of each collection.
  expect(asked.length).toBe(1);
  expect(asked[0]?.length).toBeLessThanOrEqual(3 * (await cols.list(all, true, { limit: 50 })).items.length);
  await cols.remove(by, c.id);
});
