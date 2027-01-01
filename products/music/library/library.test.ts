// The library reads, health and art on the scanned fixture library (needs ffmpeg on PATH for the fixtures).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { mediaFile } from "@catodi/files";
import { eq } from "drizzle-orm";
import * as enrichSchema from "../enrich/schema.ts";
import { artistInfo } from "../enrich/schema.ts";
import * as playlistSchema from "../playlists/schema.ts";
import { hasFfmpeg, library } from "../scan/fixtures.ts";
import { album, track } from "../scan/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import { PEOPLE_TABLES } from "../taste/testkit.ts";
import { createArt, limiter, seedColor } from "./art.ts";
import { createHealth } from "./health.ts";
import { libraryQueries, type Viewer } from "./query.ts";
import * as schema from "./schema.ts";

const t = test.skipIf(!hasFfmpeg);
let k: MusicKit;
let q: ReturnType<typeof libraryQueries>;
const all: Viewer = { libraries: null, kids: false };

beforeAll(async () => {
  if (!hasFfmpeg) return;
  k = await musicKit({ schema: { ...schema, ...enrichSchema, ...playlistSchema, ...PEOPLE_TABLES } });
  await k.scan();
  q = libraryQueries(k.db, (id) => `/s/x/art/${id}`);
}, 60_000);
afterAll(async () => {
  if (hasFfmpeg) await k.close();
});

t("albums: one page at a time, sorted, with artists, genres, counts and art", async () => {
  const first = await q.albums(all, { sort: "title", order: "asc", limit: 3 });
  expect(first.items.map((a) => a.title)).toEqual(["Hi-Res Sessions", "High Current", "The Long Room"]);
  expect(first.nextCursor).toBe("3");
  const rest = await q.albums(all, { sort: "title", order: "asc", limit: 50, cursor: first.nextCursor ?? "" });
  expect(rest.items).toHaveLength(5);
  expect(rest.nextCursor).toBeNull();
  const lr = (await q.albums(all, { sort: "year", order: "desc", limit: 50 })).items.find(
    (a) => a.title === "The Long Room",
  );
  expect(lr).toMatchObject({
    artists: [{ name: "Ada Vale", role: "main" }],
    year: 2022,
    trackCount: 4,
    durationMs: 8000,
    isCompilation: false,
    genres: [{ name: "Ambient" }],
    art: { url: `/s/x/art/${lr?.id}`, seedColor: null },
  });
  expect(Date.parse(lr?.addedAt ?? "")).toBeGreaterThan(0);
  const nd = (await q.albums(all, { sort: "title", order: "asc", limit: 50 })).items.find(
    (a) => a.title === "Night Drive Vol. 1",
  );
  expect(nd).toMatchObject({ artists: [], isCompilation: true });
  // A track says whose album it is: nobody's for a compilation, so a card of it says "Various artists" (MUS-5).
  const [neon] = (await q.album(all, nd?.id ?? ""))?.tracks ?? [];
  expect(neon?.albumArtists).toEqual([]);
  expect((await q.album(all, lr?.id ?? ""))?.tracks[0]?.albumArtists).toMatchObject([{ name: "Ada Vale" }]);
  // The untagged file has no cover: no art.
  const un = (await q.albums(all, { sort: "title", order: "asc", limit: 50 })).items.find(
    (a) => a.title === "Unsorted",
  );
  expect(un?.art).toBeNull();
});

t("an album lists its tracks in disc and track order; a track carries quality, gain and credits", async () => {
  const [lr] = (await q.albums(all, { sort: "title", order: "asc", limit: 50 })).items.filter(
    (a) => a.title === "The Long Room",
  );
  const d = await q.album(all, lr?.id ?? "");
  expect(d?.tracks.map((x) => x.title)).toEqual(["Room 1.1", "Room 1.2", "Room 2.1", "Room 2.2"]);
  expect(d?.tracks[0]?.quality).toEqual({
    codec: "flac",
    lossless: true,
    bitDepth: 16,
    sampleRate: 44100,
    bitrateKbps: expect.any(Number),
    channels: 2,
  });
  const [lm] = (await q.search(all, "loud mouth", 5)).tracks;
  expect(lm?.replayGain?.trackGainDb).toBeCloseTo(-6.5, 2);
  expect(lm?.explicit).toBe(true);
  expect(await q.album(all, "al_aaaaaaaaaaaaaaaa")).toBeNull();
});

t("artists: album artists by default, everyone with all; an artist's albums and appearances", async () => {
  const names = (await q.artists(all, { sort: "name", order: "asc", limit: 50 })).items.map((a) => a.name);
  expect(names).toEqual(["Ada Vale", "Bo Lind", "Mika Sora", "Northwind", "Volt/Amp"]);
  const every = (await q.artists(all, { sort: "name", order: "asc", limit: 50, all: true })).items.map((a) => a.name);
  expect(every).toContain("Kestrel Union");
  const bo = (await q.artists(all, { sort: "name", order: "asc", limit: 50 })).items.find((a) => a.name === "Bo Lind");
  const d = await q.artist(all, bo?.id ?? "");
  expect(d?.albums.map((a) => a.title)).toEqual(["Rough Cut"]);
  expect(d?.appearsOn.map((a) => a.title).sort()).toEqual(["Night Drive Vol. 1", "Paper Lanterns"]);
});

t("search: every word, the last one cut short, accents and case ignored", async () => {
  const r = await q.search(all, "ADA va", 10);
  expect(r.artists.map((a) => a.name)).toEqual(["Ada Vale"]);
  expect((await q.search(all, "tide", 10)).tracks.map((x) => x.title)).toEqual(["Tidewater"]);
  expect((await q.search(all, "northwind ada", 10)).tracks.map((x) => x.title)).toEqual([
    "Harbour Lights",
    "Tidewater",
  ]);
  expect((await q.search(all, "Lóng ro", 10)).albums.map((a) => a.title)).toEqual(["The Long Room"]);
  expect((await q.search(all, "100%_", 10)).tracks).toEqual([]);
  expect(await q.search(all, "!!", 10)).toEqual({ artists: [], albums: [], tracks: [], nextCursor: null });
});

t("search: a typo finds near names when nothing exact does, the closest first", async () => {
  expect((await q.search(all, "tidewatr", 10)).tracks.map((x) => x.title)[0]).toBe("Tidewater");
  expect((await q.search(all, "kestral", 10)).artists.map((a) => a.name)).toEqual(["Kestrel Union"]);
  expect(await q.search(all, "qzxv", 10)).toEqual({ artists: [], albums: [], tracks: [], nextCursor: null });
  // Too short to guess: only exact.
  expect((await q.search(all, "tdw", 10)).tracks).toEqual([]);
  // Spaces typed into a one-word name do not count (VAPP-7, "di caprio" for DiCaprio).
  expect((await q.search(all, "tide water", 10)).tracks.map((x) => x.title)[0]).toBe("Tidewater");
});

t("search: one kind, page after page, until every hit was there", async () => {
  const every = (await q.search(all, "ada", 50)).tracks.map((x) => x.id);
  expect(every.length).toBeGreaterThan(2);
  const got: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await q.search(all, "ada", 2, "tracks", cursor);
    expect([page.artists, page.albums]).toEqual([[], []]);
    got.push(...page.tracks.map((x) => x.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(got).toEqual(every);
  expect(await q.searchTrackIds(all, "ada")).toEqual(every);
  expect(await q.searchTrackIds(all, "!!")).toEqual([]);
  // A kind without hits does not fall back to look-alikes when another kind has the word.
  expect((await q.search(all, "tidewater", 10, "artists")).artists).toEqual([]);
});

t("the whole list by ID is the list, and the index says where each letter starts in it", async () => {
  const by = { sort: "title", order: "asc" } as const;
  const songs = (await q.tracks(all, { ...by, limit: 200 })).items;
  expect(await q.trackIds(all, by)).toEqual(songs.map((x) => x.id));
  const kids = { libraries: null, kids: true };
  expect(await q.trackIds(kids, by)).toEqual((await q.tracks(kids, { ...by, limit: 200 })).items.map((x) => x.id));
  expect(
    await q.visible(
      kids,
      songs.map((x) => x.id),
    ),
  ).toEqual(new Set(await q.trackIds(kids, by)));
  const { total, letters } = await q.index(all, { of: "tracks", sort: "title" });
  expect(total).toBe(songs.length);
  expect(songs[letters.T ?? -1]?.title.startsWith("T")).toBe(true);
  expect(songs[(letters.T ?? 0) - 1]?.title.startsWith("T")).toBe(false);
  const artists = (await q.artists(all, { sort: "name", order: "asc", limit: 200 })).items;
  const names = await q.index(all, { of: "artists", sort: "title" });
  const firsts = artists.map((a) => a.sortName.slice(0, 1).toUpperCase());
  expect(names).toEqual({
    total: artists.length,
    letters: Object.fromEntries(firsts.map((l) => [l, firsts.indexOf(l)])),
  });
  const albums = (await q.albums(all, { sort: "artist", order: "asc", limit: 200 })).items;
  const byArtist = await q.index(all, { of: "albums", sort: "artist" });
  expect(byArtist.total).toBe(albums.length);
  expect(albums[byArtist.letters.A ?? -1]?.artists[0]?.name).toBe("Ada Vale");
  // A list that is not in a name's order has a length and no letters.
  expect(await q.index(all, { of: "albums", sort: "year" })).toEqual({ total: albums.length, letters: {} });
  expect((await q.index(all, { of: "genres", sort: "title" })).total).toBe(
    (await q.genres(all, { limit: 200 })).items.length,
  );
});

t("an artist's own songs: not those they are only a guest on", async () => {
  const [bo] = (await q.search(all, "bo lind", 5)).artists;
  const own = await q.tracks(all, { sort: "album", order: "asc", limit: 200, artist: bo?.id });
  expect(own.items.length).toBeGreaterThan(0);
  for (const x of own.items) expect(x.artists.some((c) => c.artistId === bo?.id && c.role === "main")).toBe(true);
  expect(await q.trackIds(all, { sort: "album", order: "asc", artist: bo?.id })).toEqual(own.items.map((x) => x.id));
});

t("tracks, genres, lookups, people and soundtracks", async () => {
  const page = await q.tracks(all, { sort: "album", order: "asc", limit: 200 });
  expect(page.items).toHaveLength(library.length);
  const genres = (await q.genres(all, { limit: 50 })).items.map((g) => g.name);
  expect(genres).toContain("Video Game Music");
  const ids = page.items.slice(0, 3).map((x) => x.id);
  expect((await q.tracksByIds(all, [...ids].reverse())).map((x) => x.id)).toEqual([...ids].reverse());
  // What music.stream gets: the file's absolute path, codec, main artists and a signable cover path.
  const [p0] = await q.playable(all, [ids[0] ?? ""]);
  expect(p0?.id).toBe(ids[0] ?? "");
  expect(p0?.path.startsWith("/")).toBe(true);
  expect(p0?.codec).toBe(page.items[0]?.quality.codec ?? "");
  expect(p0?.art).toBe(page.items[0]?.art ? `art/${page.items[0]?.albumId}` : null);
  expect(await q.playable({ libraries: ["lb_other"], kids: false }, ids)).toEqual([]);
  const people = (await q.people(all, { limit: 50, role: "producer" })).items;
  expect(people.map((p) => p.name)).toEqual(["Kestrel Union"]);
  const pt = await q.personTracks(all, people[0]?.id ?? "", { limit: 50 });
  expect(pt.items.map((x) => x.title)).toEqual(["Neon Mile"]);
  const credits = await q.trackCredits(all, pt.items[0]?.id ?? "");
  expect(credits?.credits.map((c) => `${c.role}:${c.name}:${c.detail}`)).toEqual([
    "composer:Ada Vale:null",
    "performer:Bo Lind:guitar",
    "producer:Kestrel Union:null",
  ]);
  expect((await q.soundtracks(all, { limit: 50 })).items.map((a) => a.title)).toEqual([
    "Starfall Chronicles (Original Game Soundtrack)",
  ]);
});

t("a genre: its counts, its artists and albums; what the viewer cannot see is not there", async () => {
  const list = (await q.genres(all, { limit: 50 })).items;
  const ambient = list.find((g) => g.name === "Ambient");
  expect(ambient).toMatchObject({ albumCount: 2, trackCount: 5 });
  expect(await q.genre(all, ambient?.id ?? "")).toEqual(ambient ?? null);
  const artists = await q.artists(all, { genre: ambient?.id, all: true, sort: "albumCount", order: "desc", limit: 50 });
  expect(artists.items.map((a) => a.name)).toEqual(["Ada Vale"]);
  // Counted in the genre, not every track of theirs (MUS-18).
  const ada = (await q.artists(all, { all: true, sort: "name", order: "asc", limit: 50 })).items.find(
    (a) => a.name === "Ada Vale",
  );
  expect([ada?.trackCount, artists.items[0]?.trackCount]).toEqual([8, 5]);
  const albums = await q.albums(all, { genre: ambient?.id, sort: "title", order: "asc", limit: 50 });
  expect(albums.items.map((a) => a.title)).toEqual(["Hi-Res Sessions", "The Long Room"]);
  const hipHop = list.find((g) => g.name === "Hip Hop");
  expect((await q.genre({ libraries: null, kids: true }, hipHop?.id ?? ""))?.trackCount).toBe(1);
  expect(await q.genre({ libraries: ["lb_other"], kids: false }, ambient?.id ?? "")).toBeNull();
  expect(await q.genre(all, "ge_aaaaaaaaaaaaaaaa")).toBeNull();
});

t(
  "the viewer filter: a kids profile hides explicit tracks, a library set hides the rest, missing files hide",
  async () => {
    const kids = await q.search({ libraries: null, kids: true }, "rough cut", 10);
    expect(kids.albums[0]).toMatchObject({ trackCount: 1, explicit: false });
    expect((await q.search({ libraries: null, kids: true }, "loud mouth", 10)).tracks).toEqual([]);
    const none = await q.albums({ libraries: ["lb_other"], kids: false }, { sort: "title", order: "asc", limit: 50 });
    expect(none.items).toEqual([]);
    expect(
      (await q.albums({ libraries: [k.library.id], kids: false }, { sort: "title", order: "asc", limit: 50 })).items,
    ).toHaveLength(8);
    const [hr] = await k.db.db.select().from(track).where(eq(track.title, "Ninety-Six"));
    await k.db.db
      .update(mediaFile)
      .set({ missingSince: new Date() })
      .where(eq(mediaFile.id, hr?.fileId ?? ""));
    expect((await q.search(all, "hi res", 10)).albums).toEqual([]);
    await k.db.db
      .update(mediaFile)
      .set({ missingSince: null })
      .where(eq(mediaFile.id, hr?.fileId ?? ""));
  },
);

t("editions: grouped albums show once, as the primary, with a count; editions lists all", async () => {
  const [lr] = await k.db.db.select().from(album).where(eq(album.title, "The Long Room"));
  const [hr] = await k.db.db.select().from(album).where(eq(album.title, "Hi-Res Sessions"));
  const rows = [lr, hr].map((a, i) => ({
    albumId: a?.id ?? "",
    releaseGroupMbid: "rg",
    primaryAlbumId: lr?.id ?? "",
    fetchedAt: new Date(),
    mbid: `m${i}`,
  }));
  await k.db.db.insert(enrichSchema.albumInfo).values(rows);
  const titles = (await q.albums(all, { sort: "title", order: "asc", limit: 50 })).items;
  expect(titles.map((a) => a.title)).not.toContain("Hi-Res Sessions");
  expect(titles.find((a) => a.title === "The Long Room")?.versions).toBe(2);
  expect((await q.albums(all, { sort: "title", order: "asc", limit: 50, editions: true })).items).toHaveLength(8);
  expect((await q.search(all, "hi res", 10)).albums.map((a) => a.title)).toEqual(["The Long Room"]);
  await k.db.db.delete(enrichSchema.albumInfo);
});

t("health: untagged files, albums without a cover, duplicates", async () => {
  const h = createHealth(k.db);
  // The Long Room's four fixture tracks are the same tone, so the same audio: one duplicate group already.
  expect(await h.counts()).toEqual({ untagged: 1, "missing-art": 3, duplicate: 1, "playlist-entry": 0 });
  const [u] = (await h.page({ kind: "untagged", limit: 10 })).items;
  expect(u).toMatchObject({
    kind: "untagged",
    detail: ["title", "artist", "album"],
    files: [{ path: "Unsorted/untagged.mp3" }],
  });
  const copy = "Bo Lind/Rough Cut (copy)/01 - Loud Mouth.flac";
  await Bun.write(k.at(copy), Bun.file(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac")));
  await k.scan();
  const d = (await h.page({ kind: "duplicate", limit: 10 })).items.find((i) => i.files.some((f) => f.path === copy));
  expect(d?.detail).toEqual(["same-audio", "same-album-position"]);
  expect(d?.files.map((f) => f.path).sort()).toEqual([copy, "Bo Lind/Rough Cut/01 - Loud Mouth.flac"].sort());
  // Stable IDs across checks.
  expect((await h.page({ kind: "duplicate", limit: 10 })).items.map((i) => i.id)).toContain(d?.id ?? "");
  // The counts (in SQL) agree with the issues behind them, a pair found both ways counted once.
  const all = await h.issues();
  expect(await h.counts()).toEqual({
    untagged: all.filter((i) => i.kind === "untagged").length,
    "missing-art": all.filter((i) => i.kind === "missing-art").length,
    duplicate: all.filter((i) => i.kind === "duplicate").length,
    "playlist-entry": 0,
  });
  // Titles differing only by a tab around them count alike in SQL and in JS (Postgres' trim() takes spaces only).
  const [orig] = await k.db.db.select().from(track).where(eq(track.title, "Loud Mouth")).limit(1);
  const pair = (await k.db.db.select().from(track).where(eq(track.title, "Loud Mouth"))).filter(
    (x) => x.albumId === orig?.albumId,
  );
  try {
    for (const [i, x] of pair.entries())
      await k.db.db
        .update(track)
        .set({ audioSig: null, title: i ? "\tLoud Mouth " : "loud mouth" })
        .where(eq(track.id, x.id));
    const now = await h.issues();
    expect(now.some((i) => i.kind === "duplicate" && i.detail.join() === "same-album-position")).toBe(true);
    expect((await h.counts()).duplicate).toBe(now.filter((i) => i.kind === "duplicate").length);
  } finally {
    for (const x of pair)
      await k.db.db.update(track).set({ audioSig: x.audioSig, title: x.title }).where(eq(track.id, x.id));
  }
});

t("art: a folder cover and an embedded one, resized and cached, with a seed colour", async () => {
  const art = createArt({ db: k.db, cacheDir: `${k.media}/../art` });
  const [lr] = await k.db.db.select().from(album).where(eq(album.title, "The Long Room"));
  const res = await art.open(lr?.id ?? "", 160);
  expect(res?.headers.get("content-type")).toBe("image/jpeg");
  const img = new Uint8Array(await (res as Response).arrayBuffer());
  expect(await seedColor(img)).toMatch(/^#1[0-9A-F]{5}$/);
  const [hc] = await k.db.db.select().from(album).where(eq(album.title, "High Current"));
  expect((await art.open(hc?.id ?? ""))?.status).toBe(200);
  const [un] = await k.db.db.select().from(album).where(eq(album.title, "Unsorted"));
  expect(await art.open(un?.id ?? "")).toBeNull();
  const lib = libraryQueries(k.db, (id) => id);
  const found = (await lib.search(all, "high current", 5)).albums[0];
  expect(found?.art?.seedColor).toMatch(/^#[BC][0-9A-F]{5}$/);
});

t("artist pictures: a file in the artist folder beats the Commons photo, which beats the newest cover", async () => {
  const ada = (await q.artists(all, { sort: "name", order: "asc", limit: 50 })).items.find(
    (a) => a.name === "Ada Vale",
  );
  const id = ada?.id ?? "";
  expect(ada?.art?.url).toStartWith("/s/x/art/al_");
  expect((await q.artist(all, id))?.photo).toBeNull();
  const [lr] = await k.db.db.select().from(album).where(eq(album.title, "The Long Room"));
  const cover = lr?.coverPath ?? "";
  const art = createArt({ db: k.db, cacheDir: `${k.media}/../art` });

  // The Commons photo music.enrich saved, with its credit.
  const photo = `${k.media}/../artist-photos/${id}.jpg`;
  mkdirSync(dirname(photo), { recursive: true });
  copyFileSync(cover, photo);
  const credit = { author: "Jane Roe", license: "CC BY-SA 4.0", url: "https://commons.wikimedia.org/wiki/File:A.jpg" };
  await k.db.db.insert(artistInfo).values({
    artistId: id,
    photoPath: photo,
    photoAuthor: credit.author,
    photoLicense: credit.license,
    photoUrl: credit.url,
  });
  expect(await q.artist(all, id)).toMatchObject({
    art: { url: `/s/x/art/${id}`, seedColor: null },
    photo: { source: "commons", credit },
  });
  expect((await art.open(id, 160))?.status).toBe(200);
  // Its colour is read with the first thumbnail; rows and search show the same picture.
  expect((await q.artistsByIds(all, [id]))[0]?.art?.seedColor).toMatch(/^#1[0-9A-F]{5}$/);
  expect((await q.search(all, "ada vale", 5)).artists[0]?.art?.url).toBe(`/s/x/art/${id}`);

  // A picture in the artist folder wins, without a credit; the Commons file is then never served.
  copyFileSync(cover, k.at("Ada Vale/artist.jpg"));
  expect(await k.placer.artistImages()).toBe(1);
  expect((await q.artist(all, id))?.photo).toEqual({ source: "local", credit: null });
  rmSync(photo);
  expect((await art.open(id))?.status).toBe(200);
  expect(await k.placer.artistImages()).toBe(0);

  // Gone from the folder: the next scan drops it, and without a Commons photo the newest cover is back.
  rmSync(k.at("Ada Vale/artist.jpg"));
  await k.db.db.delete(artistInfo).where(eq(artistInfo.artistId, id));
  expect(await k.placer.artistImages()).toBe(1);
  expect(await q.artist(all, id)).toMatchObject({
    art: { url: expect.stringMatching(/^\/s\/x\/art\/al_/) },
    photo: null,
  });
});

test("limiter: never more than n at once, all run", async () => {
  const run = limiter(2);
  let now = 0;
  let max = 0;
  await Promise.all(
    Array.from({ length: 6 }, () =>
      run(async () => {
        max = Math.max(max, ++now);
        await Bun.sleep(5);
        now--;
      }),
    ),
  );
  expect(max).toBe(2);
});
