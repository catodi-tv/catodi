// The match pipeline against a real Postgres schema, a temp media root and the fake TMDB and AniList (spec.md, Tests).
import { afterAll, expect, test } from "bun:test";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { profile } from "@catodi/profiles";
import { and, eq } from "drizzle-orm";
import { collection, collectionEntry, externalId, item, season, title } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { list, listEntry } from "../lists/schema.ts";
import { playbackSession } from "../playback/schema.ts";
import { createPlacer } from "../scan/place.ts";
import { playEvent, playState, trackMemory, versionPick } from "../state/schema.ts";
import { createMatch, similarity } from "./match.ts";

const k = await videoKit();
afterAll(() => k.close());

const itemOf = async (path: string) => {
  const libs = await k.files.libraries();
  for (const l of libs) {
    const v = (await k.files.versionsOf(await allItems())).find((x) => x.libraryId === l.id && x.path === path);
    if (v) return v.itemId;
  }
  return null;
};
const allItems = async () => (await k.db.db.select({ id: item.id }).from(item)).map((r) => r.id);
const tmdbOfTitle = async (ti: string) =>
  (
    await k.db.db
      .select({ v: externalId.value })
      .from(externalId)
      .where(and(eq(externalId.owner, ti), eq(externalId.source, "tmdb")))
  )[0]?.v;
const titleOfItem = async (it: string | null) =>
  (
    await k.db.db
      .select({ t: item.titleId })
      .from(item)
      .where(eq(item.id, it ?? ""))
  )[0]?.t;
const episodeOf = async (it: string | null) => {
  const [r] = await k.db.db
    .select({ n: item.number, s: season.number, tmdb: externalId.value })
    .from(item)
    .innerJoin(season, eq(season.id, item.seasonId))
    .leftJoin(externalId, and(eq(externalId.owner, item.id), eq(externalId.source, "tmdb")))
    .where(eq(item.id, it ?? ""));
  return r;
};

test("trigram similarity", () => {
  expect(similarity("The Godfather", "the godfather")).toBe(1);
  expect(similarity("Godfather", "The Godfather")).toBeGreaterThan(0.5);
  expect(similarity("Matrix", "Friends")).toBe(0);
});

test("arr folder IDs win, search finds a German title, a name-only file stays by name", async () => {
  k.write(
    "movies/de/Whatever (1999) [tmdbid-603]/Wrong.Name.1999.mkv",
    "movies/de/Ziemlich beste Freunde (2011)/Ziemlich beste Freunde 2011 German DL AAC 720p x264.mkv",
    "movies/de/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv",
  );
  const lb = await k.library("movies/de", "de");
  expect(await k.scan(lb.id)).toMatchObject({ placed: 3 });
  const matrix = await titleOfItem(await itemOf("Whatever (1999) [tmdbid-603]/Wrong.Name.1999.mkv"));
  expect(matrix).toBe(catalogueId("ti", keys.tmdb("movie", 603)));
  expect(await tmdbOfTitle(matrix ?? "")).toBe("movie:603");
  const int = await titleOfItem(
    await itemOf("Ziemlich beste Freunde (2011)/Ziemlich beste Freunde 2011 German DL AAC 720p x264.mkv"),
  );
  expect(await tmdbOfTitle(int ?? "")).toBe("movie:77338");
  const unknown = await titleOfItem(await itemOf("Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv"));
  expect(unknown).toBe(catalogueId("ti", "name:totally unknown film:2003"));
  expect(await tmdbOfTitle(unknown ?? "")).toBeUndefined();
  // A second scan places nothing.
  expect(await k.scan(lb.id)).toMatchObject({ placed: 0 });
});

test("the same movie in two language libraries is one title with two versions", async () => {
  k.write(
    "movies/en/The Godfather (1972)/The.Godfather.1972.1080p.mkv",
    "movies/it/Il padrino (1972)/Il.Padrino.1972.ITA.mkv",
  );
  const en = await k.library("movies/en", "en");
  const it = await k.library("movies/it", "it");
  await k.scan(en.id);
  await k.scan(it.id);
  const a = await itemOf("The Godfather (1972)/The.Godfather.1972.1080p.mkv");
  const b = await itemOf("Il padrino (1972)/Il.Padrino.1972.ITA.mkv");
  expect(a).toBe(b);
  expect(a).toBe(catalogueId("it", keys.tmdb("movie", 238)));
  const [t] = await k.db.db
    .select()
    .from(title)
    .where(eq(title.id, catalogueId("ti", keys.tmdb("movie", 238))));
  expect(t?.libraries.toSorted()).toEqual([en.id, it.id].toSorted());
});

test("siblings join their show without a search; multi-episode files; specials", async () => {
  k.write(
    "tv/it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
    "tv/it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02E03.mkv",
    "tv/it/Friends (1994) [tvdbid-79168]/Specials/Friends.S00E01.mkv",
  );
  const lb = await k.library("tv/it", "it");
  const calls = k.fake.calls.length;
  await k.scan(lb.id);
  const finds = k.fake.calls.slice(calls).filter((c) => c.includes("/3/find/") || c.includes("/3/search/"));
  expect(finds.length).toBe(1); // the find is cached for the siblings
  const e1 = await itemOf("Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv");
  const e2 = await itemOf("Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02E03.mkv");
  const sp = await itemOf("Friends (1994) [tvdbid-79168]/Specials/Friends.S00E01.mkv");
  expect(await titleOfItem(e1)).toBe(await titleOfItem(e2));
  expect(await episodeOf(e2)).toMatchObject({ s: 1, n: 2 });
  expect(await episodeOf(sp)).toMatchObject({ s: 0, n: 1 });
  const [e3] = await k.db.db
    .select()
    .from(item)
    .where(eq(item.joinedTo, e2 ?? ""));
  expect(e3?.number).toBe(3);
  // Placed by position; the refresh links TMDB's episode to the same item (alias rule) and adds the virtual ones.
  const ti = (await titleOfItem(e1)) ?? "";
  expect(e1).toBe(catalogueId("it", keys.episode(ti, 1, 1)));
  await k.refreshAll();
  expect(await episodeOf(e1)).toMatchObject({ s: 1, n: 1, tmdb: String(k.fake.episodeId(1668, 1, 1)) });
  const s1 = await k.db.db
    .select()
    .from(item)
    .innerJoin(season, eq(season.id, item.seasonId))
    .where(and(eq(item.titleId, ti), eq(season.number, 1)));
  expect(s1.length).toBe(4);
  expect(s1.filter((r) => r.item.virtual).map((r) => r.item.number)).toEqual([4]);
});

test("two same-named shows in different years stay two titles; a year off by one joins", async () => {
  k.write("tv/en/Doctor Who (1963)/Season 1/Doctor Who S01E01.mkv");
  const lb = await k.library("tv/en", "en");
  await k.scan(lb.id);
  k.write(
    "tv/en/Doctor Who (2005)/Season 1/Doctor Who S01E01.mkv",
    "tv/en/Doctor Who (2005)/Season 1/Doctor Who S01E02.mkv",
    "tv/en/Doctor Who (1964)/Season 1/Doctor Who S01E03.mkv",
  );
  await k.scan(lb.id);
  const show = async (p: string) => tmdbOfTitle((await titleOfItem(await itemOf(p))) ?? "");
  expect(await show("Doctor Who (1963)/Season 1/Doctor Who S01E01.mkv")).toBe("tv:121");
  expect(await show("Doctor Who (2005)/Season 1/Doctor Who S01E01.mkv")).toBe("tv:57243");
  expect(await show("Doctor Who (2005)/Season 1/Doctor Who S01E02.mkv")).toBe("tv:57243");
  expect(await show("Doctor Who (1964)/Season 1/Doctor Who S01E03.mkv")).toBe("tv:121");
});

test("Grand Voyage 0576 lands on TMDB's episode through the absolute group, not on the file's S15E60", async () => {
  k.write(
    "anime/en/Grand Voyage (1999) [tvdbid-900101]/Season 15/Grand Voyage - S15E60 - 0576 - Admiral's Ambition Arc HDTV-720p.mkv",
  );
  const lb = await k.library("anime/en", "en");
  await k.scan(lb.id);
  const it = await itemOf(
    "Grand Voyage (1999) [tvdbid-900101]/Season 15/Grand Voyage - S15E60 - 0576 - Admiral's Ambition Arc HDTV-720p.mkv",
  );
  expect(await episodeOf(it)).toEqual({ s: 14, n: 576, tmdb: String(k.fake.episodeId(30001, 14, 576)) });
  expect(it).toBe(catalogueId("it", keys.tmdb("episode", k.fake.episodeId(30001, 14, 576))));
});

test("an absolute number without a TMDB group maps through AniList's seasons, else TMDB's", async () => {
  // Hex Academy: AniList S1 24, (movie), S2 23 → 30 is S2E6.
  expect(await k.match.absolute(90002, 30)).toMatchObject({ season: 2, episode: 6, via: "anilist" });
  // Long Anime: no AniList entry → TMDB's season lengths 10, 10, 5.
  expect(await k.match.absolute(70001, 23)).toMatchObject({ season: 3, episode: 3, via: "seasons" });
  expect(await k.match.absolute(70001, 99)).toBeNull();
});

test("a name-only title keeps its ID when it is identified later; identify locks the match", async () => {
  k.write("movies/x/Mtrx (1999)/Mtrx.1999.mkv");
  const lb = await k.library("movies/x", null);
  await k.scan(lb.id);
  const it0 = await itemOf("Mtrx (1999)/Mtrx.1999.mkv");
  const ti0 = (await titleOfItem(it0)) ?? "";
  expect(await tmdbOfTitle(ti0)).toBeUndefined();
  const cands = await k.match.candidates(ti0, { q: "The Matrix" });
  expect(cands[0]).toMatchObject({ tmdb: { kind: "movie", id: 603 }, inLibrary: expect.stringMatching(/^ti_/) });
  // The Matrix is already in the library (first test): identify merges this title into it.
  const target = await k.match.identify(ti0, { kind: "movie", id: 603 }, "us_admin");
  expect(target).toBe(catalogueId("ti", keys.tmdb("movie", 603)));
  expect(await titleOfItem(await itemOf("Mtrx (1999)/Mtrx.1999.mkv"))).toBe(target);
  expect((await k.db.db.select().from(title).where(eq(title.id, ti0))).length).toBe(0);
  expect(k.recorded.at(-1)).toMatchObject({ kind: "title.identified", subject: target, params: { tmdb: 603 } });
  const [t] = await k.db.db.select().from(title).where(eq(title.id, target));
  expect(t?.matchLocked).not.toBeNull();
});

test("a merge takes along what every profile watched, chose and listed, for films and episodes", async () => {
  const d = k.db.db;
  k.write(
    "merge/Mtrixx (1999)/Mtrixx.1999.mkv",
    "merge/Freindz (1994)/Season 1/Freindz.S01E01.mkv",
    "merge/Freindz (1994)/Season 1/Freindz.S01E02.mkv",
  );
  const lb = await k.library("merge", null);
  await k.scan(lb.id);
  const film = (await itemOf("Mtrixx (1999)/Mtrixx.1999.mkv")) ?? "";
  const e1 = (await itemOf("Freindz (1994)/Season 1/Freindz.S01E01.mkv")) ?? "";
  const e2 = (await itemOf("Freindz (1994)/Season 1/Freindz.S01E02.mkv")) ?? "";
  const [filmTitle, show] = [(await titleOfItem(film)) ?? "", (await titleOfItem(e1)) ?? ""];
  const [matrix, friends] = [catalogueId("ti", keys.tmdb("movie", 603)), catalogueId("ti", keys.tmdb("tv", 1668))];
  const matrixItem = catalogueId("it", keys.tmdb("movie", 603));

  const at = (day: number) => new Date(Date.UTC(2026, 10, day));
  await d.insert(person).values({ id: "us_m", name: "M", language: "de", createdAt: at(1) });
  for (const id of ["pr_a", "pr_b"])
    await d.insert(profile).values({
      id,
      personId: "us_m",
      name: id,
      audioLanguages: [],
      subtitleLanguages: [],
      subtitleMode: "foreign",
      chips: [],
      createdAt: at(1),
    });
  await d.insert(playState).values([
    // a: watched the old one long ago, is 5 s into the surviving one. b: only the old one.
    { profileId: "pr_a", itemId: film, watched: true, playCount: 2, finishedAt: at(2), updatedAt: at(2) },
    { profileId: "pr_a", itemId: matrixItem, positionMs: 5000, playCount: 1, updatedAt: at(3) },
    { profileId: "pr_b", itemId: film, positionMs: 7000, updatedAt: at(2) },
    { profileId: "pr_b", itemId: e2, watched: true, playCount: 1, updatedAt: at(2) },
  ]);
  await d.insert(playEvent).values({ profileId: "pr_a", itemId: film, at: at(2) });
  await d.insert(trackMemory).values([
    { profileId: "pr_a", titleId: filmTitle, audioLang: "it" },
    { profileId: "pr_b", titleId: filmTitle, audioLang: "it" },
    { profileId: "pr_a", titleId: matrix, audioLang: "de" },
  ]);
  await d.insert(versionPick).values({ profileId: "pr_a", titleId: filmTitle, versionId: "mf_x" });
  for (const [id, refs] of [
    ["ls_one", [filmTitle, e2, show]],
    ["ls_both", [matrix, filmTitle]],
    ["ls_subject", ["tmdb:movie:603", filmTitle]],
  ] as const) {
    await d
      .insert(list)
      .values({ id, profileId: "pr_a", kind: "playlist", name: id, createdAt: at(1), updatedAt: at(1) });
    await d.insert(listEntry).values(refs.map((ref, i) => ({ listId: id, ref, position: i, addedAt: at(1) })));
  }
  await d.insert(collection).values({ id: "co_hand", source: "manual" });
  await d.insert(collectionEntry).values({ collectionId: "co_hand", titleId: filmTitle, order: 0, position: 1024 });

  expect(await k.match.identify(filmTitle, { kind: "movie", id: 603 }, "us_admin")).toBe(matrix);
  expect(await k.match.identify(show, { kind: "tv", id: 1668 }, "us_admin")).toBe(friends);
  const newE2 = (await itemOf("Freindz (1994)/Season 1/Freindz.S01E02.mkv")) ?? "";
  expect(await titleOfItem(newE2)).toBe(friends);

  const states = await d.select().from(playState).orderBy(playState.profileId, playState.positionMs);
  expect(states.map((s) => [s.profileId, s.itemId, s.positionMs, s.watched, s.playCount])).toEqual([
    ["pr_a", matrixItem, 5000, true, 2],
    ["pr_b", newE2, 0, true, 1],
    ["pr_b", matrixItem, 7000, false, 0],
  ]);
  expect((await d.select().from(playEvent)).map((e) => e.itemId)).toEqual([matrixItem]);
  const memory = await d.select().from(trackMemory).orderBy(trackMemory.profileId);
  expect(memory.map((m) => [m.titleId, m.audioLang])).toEqual([
    [matrix, "de"],
    [matrix, "it"],
  ]);
  expect((await d.select().from(versionPick)).map((v) => v.titleId)).toEqual([matrix]);
  const entries = await d.select().from(listEntry).orderBy(listEntry.listId, listEntry.position);
  expect(entries.map((e) => [e.listId, e.ref])).toEqual([
    ["ls_both", matrix],
    ["ls_one", matrix],
    ["ls_one", newE2],
    ["ls_one", friends],
    ["ls_subject", "tmdb:movie:603"],
  ]);
  const inHand = await d.select().from(collectionEntry).where(eq(collectionEntry.collectionId, "co_hand"));
  expect(inHand).toMatchObject([{ titleId: matrix, position: 1024 }]);
});

test("a film playing while its title merges goes on saving its place on the surviving item", async () => {
  k.write("live/Matrxi (1999)/Matrxi.1999.mkv");
  const lb = await k.library("live", null);
  await k.scan(lb.id);
  const old = (await itemOf("Matrxi (1999)/Matrxi.1999.mkv")) ?? "";
  const at = new Date();
  const session = (id: string, endedAt: Date | null) => ({
    id,
    personId: "us_m",
    personName: "M",
    itemId: old,
    copyId: "cp_x",
    versionId: "mf_x",
    mode: "direct-play" as const,
    reasons: [],
    startMs: 0,
    positionMs: 0,
    deviceId: "dv_x",
    deviceName: "web",
    platform: "web" as const,
    deviceProfile: {},
    startedAt: at,
    heartbeatAt: at,
    endedAt,
  });
  await k.db.db.insert(playbackSession).values([session("ps_open", null), session("ps_over", at)]);
  await k.match.identify((await titleOfItem(old)) ?? "", { kind: "movie", id: 603 }, "us_admin");
  const now = await k.db.db.select().from(playbackSession).orderBy(playbackSession.id);
  expect(now.map((s) => s.itemId)).toEqual([catalogueId("it", keys.tmdb("movie", 603)), old]);
});

test("identify without a merge keeps the ID; a series cannot become a movie", async () => {
  k.write("movies/y/Some Film (1972)/Some.Film.1972.mkv");
  const lb = await k.library("movies/y", null);
  await k.scan(lb.id);
  const ti0 = (await titleOfItem(await itemOf("Some Film (1972)/Some.Film.1972.mkv"))) ?? "";
  const godfather = catalogueId("ti", keys.tmdb("movie", 238));
  // Godfather is already a title; use the Intouchables sequel that is not.
  expect(await k.match.identify(ti0, { kind: "movie", id: 1771 }, "us_admin")).toBe(ti0);
  expect(await tmdbOfTitle(ti0)).toBe("movie:1771");
  expect(godfather).not.toBe(ti0);
  const friends = (await titleOfItem(await itemOf("Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv"))) ?? "";
  await expect(k.match.identify(friends, { kind: "movie", id: 603 }, "us_admin")).rejects.toMatchObject({
    def: { code: "match.kind-mismatch" },
  });
});

test("a locked match survives a rescan after the file moved", async () => {
  const ti0 = (await titleOfItem(await itemOf("Some Film (1972)/Some.Film.1972.mkv"))) ?? "";
  const folder = join(k.media, "movies/y");
  renameSync(join(folder, "Some Film (1972)"), join(folder, "Some Film Renamed (1972)"));
  await k.scan((await k.files.libraries()).find((l) => l.paths[0]?.endsWith("movies/y"))?.id ?? "");
  expect(await titleOfItem(await itemOf("Some Film Renamed (1972)/Some.Film.1972.mkv"))).toBe(ti0);
  expect(await tmdbOfTitle(ti0)).toBe("movie:1771");
});

test("TMDB down: the file stays unplaced and the job fails, after the others are placed", async () => {
  k.write("movies/z/Brand New (2020)/Brand.New.2020.mkv", "movies/z/Another (2021)/Another.2021.mkv");
  const lb = await k.library("movies/z", null);
  await k.walk(lb.id);
  const placer = createPlacer({
    db: k.db,
    files: k.files,
    catalog: k.catalog,
    match: {
      place: async (f, l) => {
        if (f.path.startsWith("Brand")) throw new Error("tmdb down");
        return k.match.place(f, l);
      },
      rematch: k.match.rematch,
    },
  });
  await expect(placer.run(lb.id)).rejects.toThrow("1 files not placed");
  expect((await k.files.unplaced(lb.id, 10)).map((f) => f.path)).toEqual(["Brand New (2020)/Brand.New.2020.mkv"]);
});

test("a real 503 from TMDB fails the placement with catalog.tmdb-unavailable", async () => {
  k.write("movies/w/Fresh Title (2020)/Fresh.Title.2020.mkv");
  const lb = await k.library("movies/w", null);
  await k.walk(lb.id);
  const [f] = await k.files.unplaced(lb.id, 1);
  const lib = await k.files.library(lb.id);
  k.fake.failNext(503);
  await expect(k.match.place(f as never, lib as never)).rejects.toMatchObject({
    def: { code: "catalog.tmdb-unavailable" },
  });
});

test("name-only titles are matched once TMDB works (token set later); a locked one stays", async () => {
  k.write("movies/r/Apocalypse Now (1979)/Apocalypse.Now.1979.mkv", "movies/r/The Godfather (1972)/Godfather.1972.mkv");
  const lb = await k.library("movies/r", null);
  await k.walk(lb.id);
  // The first scan ran without CATODI_TMDB_TOKEN: both land by name only.
  const noToken = createMatch({
    db: k.db,
    files: k.files,
    catalog: { ...k.catalog, tmdb: null },
    audit: { record: async () => {} },
    anilist: null,
  });
  await createPlacer({ db: k.db, files: k.files, catalog: k.catalog, match: noToken }).run(lb.id);
  const apocalypse = (await titleOfItem(await itemOf("Apocalypse Now (1979)/Apocalypse.Now.1979.mkv"))) ?? "";
  const godfather = (await titleOfItem(await itemOf("The Godfather (1972)/Godfather.1972.mkv"))) ?? "";
  expect(await tmdbOfTitle(apocalypse)).toBeUndefined();
  expect(await tmdbOfTitle(godfather)).toBeUndefined();
  // A locked name-only title is left alone (else it would merge into the Godfather of the first test).
  await k.db.db.update(title).set({ matchLocked: new Date() }).where(eq(title.id, godfather));

  // With the token, the next video.place run matches the unlocked one in place: same title ID, the file stays on it.
  expect(await k.placer.run(lb.id)).toMatchObject({ placed: 0, rematched: 1 });
  expect(await tmdbOfTitle(apocalypse)).toBe("movie:28");
  expect(await titleOfItem(await itemOf("Apocalypse Now (1979)/Apocalypse.Now.1979.mkv"))).toBe(apocalypse);
  const [t] = await k.db.db.select().from(title).where(eq(title.id, apocalypse));
  expect(t?.matchLocked).toBeNull();
  expect(await tmdbOfTitle(godfather)).toBeUndefined();
  expect(await titleOfItem(await itemOf("The Godfather (1972)/Godfather.1972.mkv"))).toBe(godfather);
});
