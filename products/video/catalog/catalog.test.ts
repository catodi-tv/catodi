// The catalogue against a real Postgres schema and the fake TMDB (spec.md, Tests).
import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createFakeTmdb, FAKE_TMDB_TOKEN } from "@catodi/fake-tmdb";
import { library, libraryPath } from "@catodi/files";
import { catalogueId, copyId, keys } from "@catodi/ids";
import { eq, inArray } from "drizzle-orm";
import { letterStarts } from "./catalog.ts";
import { alias, image, item, textI18n, title, titleLanguage } from "./schema.ts";
import { videoKit } from "./testkit.ts";
import { createTmdb } from "./tmdb.ts";

const k = await videoKit();
afterAll(() => k.close());

const GF = catalogueId("ti", keys.tmdb("movie", 238));
const GF_ITEM = catalogueId("it", keys.tmdb("movie", 238));
const FRIENDS = catalogueId("ti", "name:friends:1994");

k.write(
  "de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.German.DL.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 00/Friends.S00E01.mkv",
);
const de = await k.library("de", "de");
const it = await k.library("it", "it");
await k.scan(de.id);
await k.scan(it.id);
await k.refreshAll();
const [gfFile] = await k.files.versionsOf([GF_ITEM]);
const viewer = await k.catalog.viewer(k.me());

test("a refresh writes text per language, aliases, images, ratings, cast and the collection", async () => {
  const texts = await k.db.db.select().from(textI18n).where(eq(textI18n.owner, GF));
  expect(Object.fromEntries(texts.map((t) => [t.lang, t.name]))).toEqual({
    de: "Der Pate",
    en: "The Godfather",
    it: "Il padrino",
  });
  const names = (await k.db.db.select().from(alias).where(eq(alias.titleId, GF))).map((a) => `${a.kind}:${a.name}`);
  expect(names).toEqual(
    expect.arrayContaining([
      "original:The Godfather",
      "translation:Il padrino",
      "alternative:Mario Puzo's The Godfather",
      // The file name is the German name: the real name takes its row, so search can name it and rank it (LIB-13).
      "translation:Der Pate",
    ]),
  );
  expect(names).not.toContain("file:Der Pate");
  const [t] = await k.db.db.select().from(title).where(eq(title.id, GF));
  expect(t).toMatchObject({ year: 1972, originalLanguage: "en", ratings: { US: "R", DE: "16", IT: "VM14" } });
  const posters = await k.db.db.select().from(image).where(eq(image.owner, GF));
  expect(posters.map((p) => p.lang ?? "null").toSorted()).toEqual(["de", "en", "en", "null", "null"]);
});

test("the title resolves text, art and cast for the viewer's languages", async () => {
  const t = await k.catalog.title(viewer, GF);
  expect(t).toMatchObject({
    name: "Der Pate",
    textLanguage: "de",
    overview: "Eine Mafiafamilie und ihr Erbe.",
    tagline: "An offer you can't refuse.",
    certification: "16",
    runtimeMs: 175 * 60_000,
    externalIds: { tmdb: 238, imdb: "tt0068646", tvdb: null },
    matched: true,
    poster: { url: "w342/gf-de.jpg", w: 342, h: 513 },
    backdrop: { url: "w1280/gf-bd.jpg" },
    cast: [
      { name: "Marlon Brando", character: "Don Vito Corleone", photo: { url: "w185/brando.jpg" } },
      { name: "Al Pacino" },
    ],
  });
  const en = await k.catalog.viewer(k.me({ person: { ...k.me().person, language: "en" } }));
  expect((await k.catalog.title({ ...en, textLangs: ["en"] }, GF))?.name).toBe("The Godfather");
});

test("a film's item carries the film's overview, so Continue watching draws its stage from Home alone", async () => {
  const [gf] = await k.catalog.items(viewer, [GF_ITEM]);
  expect(gf).toMatchObject({
    titleName: "Der Pate",
    item: { kind: "movie", overview: "Eine Mafiafamilie und ihr Erbe." },
  });
});

test("locked fields survive a refresh; unlock gives them back", async () => {
  await k.db.db.transaction((tx) => k.catalog.editText(tx, GF, { language: "de", name: "Der Pate (Teil 1)" }));
  await k.catalog.refreshNow(GF);
  expect((await k.catalog.title(viewer, GF))?.name).toBe("Der Pate (Teil 1)");
  await k.db.db.transaction((tx) => k.catalog.editText(tx, GF, { language: "de", unlock: ["name"] }));
  await k.catalog.refreshNow(GF);
  expect((await k.catalog.title(viewer, GF))?.name).toBe("Der Pate");
});

test("a multi-audio file is three copies of one version, the viewer's languages first", async () => {
  await k.streams(gfFile?.id ?? "", ["it", "de", "en"], ["de"]);
  await k.catalog.relanguage([GF_ITEM]);
  const copies = await k.catalog.copies(viewer, GF_ITEM);
  expect(copies.map((c) => c.audioLanguage)).toEqual(["de", "en", "it"]);
  expect(copies[0]).toMatchObject({ id: copyId(GF_ITEM, null, "de"), subtitleLanguages: ["de"] });
  expect([...new Set(copies.flatMap((c) => c.versions.map((v) => v.id)))]).toEqual([gfFile?.id ?? ""]);
  const langs = await k.db.db.select().from(titleLanguage).where(eq(titleLanguage.titleId, GF));
  expect(langs.map((l) => [l.lang, l.items]).toSorted()).toEqual([
    ["de", 1],
    ["en", 1],
    ["it", 1],
  ]);
});

test("untagged audio counts as the library's language; a series counts its episodes, not its specials", async () => {
  const friends = (
    await k.db.db
      .select()
      .from(item)
      .where(eq(item.titleId, (await friendsId()) ?? ""))
  ).map((i) => i.id);
  // Padded past Postgres's 65,534 parameters: a full library's relanguage used to throw.
  await k.catalog.relanguage([...friends, ...Array.from({ length: 70_000 }, (_, i) => `it_none${i}`)]);
  const rows = await k.db.db
    .select()
    .from(titleLanguage)
    .where(eq(titleLanguage.titleId, (await friendsId()) ?? ""));
  expect(rows.map((r) => [r.lang, r.items])).toEqual([["it", 2]]);
  expect(await k.catalog.coverage(viewer, (await friendsId()) ?? "")).toEqual([
    { lang: "de", items: 0, of: 2 },
    { lang: "en", items: 0, of: 2 },
    { lang: "it", items: 2, of: 2 },
  ]);
});

const friendsId = async () =>
  (await k.db.db.select({ id: title.id }).from(title).where(eq(title.kind, "series")))[0]?.id;

test("artFirst puts titles without a poster after the others", async () => {
  const q = { langs: [], sort: "added" as const, limit: 50 };
  const added = (await k.catalog.cards(viewer, q)).items.map((c) => c.id);
  const [newest = ""] = added;
  const art = await k.db.db.select().from(image).where(eq(image.owner, newest));
  await k.db.db.delete(image).where(eq(image.owner, newest));
  try {
    expect((await k.catalog.cards(viewer, q)).items.map((c) => c.id)).toEqual(added);
    const first = await k.catalog.cards(viewer, { ...q, artFirst: true });
    expect(first.items.map((c) => c.id)).toEqual([...added.slice(1), newest]);
  } finally {
    await k.db.db.insert(image).values(art);
  }
});

test("season items list TMDB's episodes, the ones without a file unavailable", async () => {
  const ti = (await friendsId()) ?? "";
  expect(ti).not.toBe(FRIENDS); // matched by tvdbid, so keyed by TMDB
  const eps = await k.catalog.seasonItems(viewer, ti, 1);
  expect(eps.map((e) => [e.number, e.available])).toEqual([
    [1, true],
    [2, true],
    [3, false],
    [4, false],
  ]);
  expect(eps[0]).toMatchObject({ name: "The Pilot", still: { url: expect.stringMatching(/^w300\//) }, langs: ["it"] });
  const itView = { ...viewer, textLangs: ["it"] };
  expect((await k.catalog.seasonItems(itView, ti, 1))[0]?.name).toBe("Il primo appuntamento");
  const t = await k.catalog.title(viewer, ti);
  expect(t?.seasons.map((s) => [s.number, s.episodes, s.totalEpisodes])).toEqual([
    [0, 1, 2], // the special on disk (Season 00)
    [1, 2, 4],
    [2, 0, 12],
  ]);
});

test("the letters of a list sorted by name: accents count as their letter, digits, signs and other scripts as #", () => {
  expect(letterStarts(["(Not) Now", "1001 Nights", "Ärger", "Azure", "Émile", "zebra", "Ночь"])).toEqual({
    "#": 0,
    A: 2,
    E: 4,
    Z: 5,
  });
});

test("cards, filters, sort and chips", async () => {
  const all = await k.catalog.cards(viewer, { langs: [], sort: "name", limit: 50 });
  expect(all.items.map((c) => c.name)).toEqual(["Der Pate", "Friends"]);
  expect(all.letters).toEqual({ D: 0, F: 1 });
  expect(all.items[0]).toMatchObject({ langs: ["de", "en", "it"], moreLangs: 0, availability: "available" });
  const page = await k.catalog.cards(viewer, { langs: [], sort: "added", limit: 1 });
  expect(page.nextCursor).toBe("1");
  expect((await k.catalog.cards(viewer, { langs: [], sort: "added", limit: 1, cursor: "1" })).nextCursor).toBeNull();
  expect((await k.catalog.cards(viewer, { kind: "series", langs: [], sort: "added", limit: 50 })).items.length).toBe(1);
  expect((await k.catalog.cards(viewer, { langs: ["de"], sort: "added", limit: 50 })).items.map((c) => c.id)).toEqual([
    GF,
  ]);
  expect(await k.catalog.chips(viewer)).toEqual({ langs: ["it", "de"], selected: ["de"] }); // en is only an audio copy
  expect((await k.catalog.cardsOf(viewer, [(await friendsId()) ?? "", GF, "ti_nope"])).map((c) => c.id)).toEqual([
    (await friendsId()) ?? "",
    GF,
  ]);
});

test("visibility: libraries and the kids rating; hidden is not found", async () => {
  const onlyIt = { ...viewer, libraries: [it.id] };
  expect(await k.catalog.title(onlyIt, GF)).toBeUndefined();
  await expect(k.catalog.copies(onlyIt, GF_ITEM)).rejects.toMatchObject({ def: { code: "catalog.not-found" } });
  expect(await k.catalog.version(onlyIt, gfFile?.id ?? "")).toBeUndefined();
  expect((await k.catalog.version(viewer, gfFile?.id ?? ""))?.id).toBe(gfFile?.id ?? "");
  const kid = { ...viewer, kidsMaxAge: 12, country: "DE" };
  const cards = await k.catalog.cards(kid, { langs: [], sort: "added", limit: 50 });
  expect(cards.items.map((c) => c.name)).toEqual(["Friends"]); // Friends is 12 in DE, the Godfather 16
});

test("images are cached under the data folder on first use", async () => {
  const file = await k.catalog.imageFile("w342/gf-de.jpg");
  expect(file && readFileSync(file, "utf8")).toBe("fake-image w342 gf-de.jpg");
  expect(file && existsSync(file)).toBe(true);
  const calls = k.fake.calls.length;
  expect(await k.catalog.imageFile("w342/gf-de.jpg")).toBe(file);
  expect(k.fake.calls.length).toBe(calls);
  expect(await k.catalog.imageFile("w999/../../etc/passwd")).toBeNull();
  k.catalog.signImagesWith((key) => `/s/token/${key}`);
  expect((await k.catalog.title(viewer, GF))?.poster?.url).toBe("/s/token/w342/gf-de.jpg");
  k.catalog.signImagesWith((key) => key);
  if (file) rmSync(file);
});

test("daily: TMDB changes queue refreshes; titles without files are removed with their text", async () => {
  k.fake.change("movie", [238, 999]);
  const r = await k.catalog.daily();
  expect(r.queued).toBeGreaterThanOrEqual(1);
  k.tick(2 * 24 * 3600_000);
  await k.db.db.update(title).set({ libraries: [] }).where(eq(title.id, GF));
  expect((await k.catalog.daily()).removed).toBe(1);
  expect((await k.db.db.select().from(textI18n).where(eq(textI18n.owner, GF))).length).toBe(0);
});

test("a removed library's titles leave the catalogue with its last placer run, or with the next daily job", async () => {
  k.write("gone1/Alien (1979)/Alien.1979.mkv", "gone2/Brazil (1985)/Brazil.1985.mkv");
  const viewer = await k.catalog.viewer(k.me());
  const names = async () => (await k.catalog.cards(viewer, { langs: [], sort: "name", limit: 200 })).items.length;
  const before = await names();
  const [one, two] = [await k.library("gone1", "en"), await k.library("gone2", "en")];
  await k.scan(one.id);
  await k.scan(two.id);
  expect(await names()).toBe(before + 2);
  await k.db.db.delete(library).where(inArray(library.id, [one.id, two.id]));
  await k.placer.run(one.id);
  expect(await names()).toBe(before + 1);
  await k.catalog.daily();
  expect(await names()).toBe(before);
});

test("a folder given to another library: its titles are there after that library's scan", async () => {
  k.write("swap/Alien (1979)/Alien.1979.mkv");
  const a = await k.library("swap", "en");
  await k.scan(a.id);
  const items = (await k.db.db.select({ id: item.id }).from(item)).map((i) => i.id);
  const file = (await k.files.versionsOf(items)).find((v) => v.libraryId === a.id);
  const titleOf = async () =>
    (
      await k.db.db
        .select({ libraries: title.libraries, available: title.available })
        .from(title)
        .innerJoin(item, eq(item.titleId, title.id))
        .where(eq(item.id, file?.itemId ?? ""))
    )[0];
  await k.db.db
    .update(libraryPath)
    .set({ path: `${k.media}/elsewhere` })
    .where(eq(libraryPath.libraryId, a.id));
  const b = await k.library("swap", "en");
  await k.scan(a.id);
  expect(await titleOf()).toEqual({ libraries: [a.id], available: false });
  await k.scan(b.id);
  expect(await titleOf()).toEqual({ libraries: [b.id], available: true });
});

test("the TMDB client keeps 40 a second and waits out a 429", async () => {
  const fake = createFakeTmdb();
  let clock = 0;
  const slept: number[] = [];
  const tmdb = createTmdb({
    token: FAKE_TMDB_TOKEN,
    fetch: fake.handle,
    base: "http://tmdb",
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms);
      clock += ms;
    },
  });
  for (let i = 0; i < 41; i++) await tmdb.genres("movie", "en");
  expect(slept.length).toBe(1);
  expect(slept[0]).toBe(25);
  fake.failNext(429, 2);
  expect((await tmdb.movie(603, []))?.title).toBe("The Matrix");
  expect(slept.at(-1)).toBe(2000);
  expect(await tmdb.movie(1, [])).toBeNull();
  const bad = createTmdb({ token: "wrong", fetch: fake.handle, base: "http://tmdb" });
  await expect(bad.movie(603, [])).rejects.toMatchObject({ def: { code: "catalog.tmdb-unavailable" } });
  expect(JSON.stringify(fake.calls)).not.toContain(FAKE_TMDB_TOKEN);
});

test("without a token everything is matched by name and nothing calls TMDB", async () => {
  const k2 = await videoKit({ token: false });
  try {
    k2.write("x/The Godfather (1972)/The.Godfather.1972.mkv");
    const lb = await k2.library("x", "en");
    await k2.scan(lb.id);
    const [t] = await k2.db.db.select().from(title);
    expect(t?.id).toBe(catalogueId("ti", "name:the godfather:1972"));
    expect(k2.fake.calls.length).toBe(0);
    await expect(k2.match.candidates(t?.id ?? "")).rejects.toMatchObject({ def: { code: "match.no-token" } });
    expect((await k2.catalog.title(await k2.catalog.viewer(k2.me()), t?.id ?? ""))?.name).toBe("The Godfather");
  } finally {
    await k2.close();
  }
});
