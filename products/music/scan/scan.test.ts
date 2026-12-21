// The scan and ID tests on the generated fixture library: what the tags give, and that renames, moves, retags,
// copies and an unmounted folder keep every ID (spec.md "IDs"). Needs ffmpeg on PATH (the fixtures).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { mediaFile } from "@catodi/files";
import { job } from "@catodi/jobs";
import { and, eq, isNull, sql } from "drizzle-orm";
import { hasFfmpeg, library, retagFlac, retagMp3 } from "./fixtures.ts";
import { createLoudness } from "./loudness.ts";
import { mintId } from "./place.ts";
import { probeAudio } from "./probe.ts";
import { album, albumArtist, artist, genre, musicKey, track, trackArtist, trackCredit } from "./schema.ts";
import { type MusicKit, musicKit } from "./testkit.ts";

const t = test.skipIf(!hasFfmpeg);
let k: MusicKit;
let before: Awaited<ReturnType<typeof snapshot>>;

/** Every ID, keyed by what survives the change under test (titles and names). */
async function snapshot() {
  const map = (rows: { id: string; name: string }[]) =>
    Object.fromEntries(rows.sort((a, b) => (a.name < b.name ? -1 : 1)).map((r) => [r.name, r.id]));
  const visible = and(isNull(mediaFile.missingSince), isNull(mediaFile.trashedAt));
  return {
    tracks: map(
      await k.db.db
        .select({ id: track.id, name: track.title })
        .from(track)
        .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
        .where(visible),
    ),
    albums: map(await k.db.db.select({ id: album.id, name: album.title }).from(album)),
    artists: map(await k.db.db.select({ id: artist.id, name: artist.name }).from(artist)),
    genres: map(await k.db.db.select({ id: genre.id, name: genre.name }).from(genre)),
  };
}

beforeEach(async () => {
  if (!hasFfmpeg) return;
  k = await musicKit();
  await k.scan();
  before = await snapshot();
}, 60_000);
afterEach(async () => {
  if (hasFfmpeg) await k.close();
});

const move = (from: string, to: string) => {
  mkdirSync(dirname(k.at(to)), { recursive: true });
  renameSync(k.at(from), k.at(to));
};
const one = async (title: string) => {
  const [r] = await k.db.db.select().from(track).where(eq(track.title, title));
  if (!r) throw new Error(`no track ${title}`);
  return r;
};
const roles = async (title: string) =>
  (
    await k.db.db
      .select({ name: artist.name, role: trackArtist.role })
      .from(trackArtist)
      .innerJoin(artist, eq(artist.id, trackArtist.artistId))
      .where(eq(trackArtist.trackId, (await one(title)).id))
      .orderBy(trackArtist.position)
  ).map((c) => `${c.role}:${c.name}`);

t("finds every fixture track, album and artist, with the tags' details", async () => {
  expect(Object.keys(before.tracks)).toHaveLength(library.length);
  expect(Object.keys(before.albums).sort()).toEqual([
    "Hi-Res Sessions",
    "High Current",
    "Night Drive Vol. 1",
    "Paper Lanterns",
    "Rough Cut",
    "Starfall Chronicles (Original Game Soundtrack)",
    "The Long Room",
    "Unsorted",
  ]);
  expect(Object.keys(before.artists).sort()).toEqual([
    "Ada Vale",
    "Bo Lind",
    "Kestrel Union",
    "Mika Sora",
    "Northwind",
    "Volt/Amp",
  ]);
  expect(await roles("Tidewater")).toEqual(["main:Northwind", "featured:Bo Lind", "featured:Ada Vale"]);
  expect(await roles("Live Wire")).toEqual(["main:Volt/Amp"]);
  // A joined credit "Bo Lind, Kestrel Union" is two people, its composer tag too.
  expect(await roles("Overpass")).toEqual(["main:Bo Lind", "main:Kestrel Union"]);
  // A various-artists compilation: no album artist, its tracks keep theirs.
  const [nd] = await k.db.db.select().from(album).where(eq(album.title, "Night Drive Vol. 1"));
  expect(nd?.isCompilation).toBe(true);
  expect(
    await k.db.db
      .select()
      .from(albumArtist)
      .where(eq(albumArtist.albumId, nd?.id ?? "")),
  ).toEqual([]);
  // Multi-disc: disc numbers from the tags, one album, the folder cover above the CD folders.
  const room = await one("Room 2.1");
  expect(room).toMatchObject({ discNumber: 2, trackNumber: 1, codec: "flac", lossless: true });
  const [lr] = await k.db.db.select().from(album).where(eq(album.id, room.albumId));
  expect(lr?.coverPath).toBe(k.at("Ada Vale/The Long Room/cover.png"));
  // Hi-res, explicit, soundtrack, an embedded cover, the untagged file named from its folder and file.
  expect(await one("Ninety-Six")).toMatchObject({ bitDepth: 24, sampleRate: 96000 });
  expect((await one("Loud Mouth")).explicit).toBe(true);
  expect((await one("Clean Edit")).explicit).toBe(false);
  const [st] = await k.db.db
    .select()
    .from(album)
    .where(eq(album.title, "Starfall Chronicles (Original Game Soundtrack)"));
  expect(st?.type).toBe("soundtrack");
  const [hc] = await k.db.db.select().from(album).where(eq(album.title, "High Current"));
  expect(hc?.coverPath).toBe(k.at("Volt_Amp/High Current/01 - Live Wire.mp3"));
  expect((await one("untagged")).untagged).toEqual(["title", "artist", "album"]);
  expect((await one("Live Wire")).untagged).toEqual([]);
});

t("MusicBrainz IDs, credits and ReplayGain from the tags", async () => {
  const ns = await one("Ninety-Six");
  expect(ns.mbid).toBe("0b4c6b0e-1f63-4f8c-9d8a-111111111111");
  const [hr] = await k.db.db.select().from(album).where(eq(album.id, ns.albumId));
  expect(hr?.mbid).toBe("5a3c7b2e-2e64-4a1b-8c7d-222222222222");
  const credits = await k.db.db
    .select({ name: artist.name, role: trackCredit.role, detail: trackCredit.detail })
    .from(trackCredit)
    .innerJoin(artist, eq(artist.id, trackCredit.artistId))
    .where(eq(trackCredit.trackId, (await one("Neon Mile")).id))
    .orderBy(trackCredit.position);
  expect(credits).toEqual([
    { name: "Ada Vale", role: "composer", detail: "" },
    { name: "Bo Lind", role: "performer", detail: "guitar" },
    { name: "Kestrel Union", role: "producer", detail: "" },
  ]);
  const lm = await one("Loud Mouth");
  expect(lm.rgTrackGain).toBeCloseTo(-6.5, 2);
  expect(lm.rgTrackPeak).toBeCloseTo(0.501187, 4);
});

t("the IDs are frozen", async () => {
  for (const [kind, prefix] of [
    ["tracks", "tr"],
    ["albums", "al"],
    ["artists", "ar"],
    ["genres", "ge"],
  ] as const)
    for (const id of Object.values(before[kind])) expect(id).toMatch(new RegExp(`^${prefix}_[a-z2-7]{16}$`));
  // Golden values: if these change, a library scanned from scratch gets other IDs than before. Do not update them.
  expect(mintId("artist", "n:ada vale")).toBe("ar_ry6nwykqfdjunuii");
  expect(mintId("track", "t:x|y|1|1|z", "a/b.flac#1")).toBe("tr_ogi4xnq63gb4t266");
  expect(before.artists["Ada Vale"]).toBe(mintId("artist", "n:ada vale"));
  expect(before.genres.Ambient).toBe(mintId("genre", "ambient"));
  expect(before.albums["The Long Room"]).toBe(mintId("album", "t:ada vale|the long room"));
  expect(before.tracks["Room 2.1"]).toBe(mintId("track", "t:ada vale|the long room|2|1|room 2 1"));
});

t("IDs the database already holds win over newly made ones, genres too", async () => {
  // As if the library had first been scanned under another namespace.
  await k.db.db.execute(sql`truncate track, album, artist, genre cascade`);
  await k.db.db.execute(sql`update music_key set id = overlay(id placing 'zzzz' from 4 for 4)`);
  await k.db.db.insert(genre).values({ id: "ge_zzzzaaaaaaaaaaaa", name: "ambient" });
  await k.scan();
  const now = await snapshot();
  const old = (ids: Record<string, string>) =>
    Object.fromEntries(Object.entries(ids).map(([n, id]) => [n, `${id.slice(0, 3)}zzzz${id.slice(7)}`]));
  expect(now.tracks).toEqual(old(before.tracks));
  expect(now.albums).toEqual(old(before.albums));
  expect(now.artists).toEqual(old(before.artists));
  expect(now.genres).toEqual({ ...before.genres, Ambient: "ge_zzzzaaaaaaaaaaaa" });
});

t("a rescan with no change reads nothing and takes well under a second", async () => {
  const started = performance.now();
  const r = await k.scan();
  expect(r).toMatchObject({ read: 0, added: 0, updated: 0, errors: 0 });
  expect(performance.now() - started).toBeLessThan(1000);
  expect(await snapshot()).toEqual(before);
});

t("renaming files and folders keeps every ID", async () => {
  move("Bo Lind/Rough Cut/02 - Clean Edit.mp3", "Bo Lind/Rough Cut/2. clean edit (radio).mp3");
  move("Ada Vale/The Long Room", "Ada Vale/2022 - The Long Room [FLAC]");
  move("Northwind", "N/Northwind");
  move("Unsorted/untagged.mp3", "Inbox/untagged.mp3");
  expect(await k.scan()).toMatchObject({ added: 0 });
  const after = await snapshot();
  // The untagged file takes its album name from the folder, so that one album is renamed; its ID stays.
  expect(after.albums.Inbox).toBe(before.albums.Unsorted as string);
  delete after.albums.Inbox;
  delete before.albums.Unsorted;
  expect(after).toEqual(before);
  // The folder cover moved with the album.
  const [lr] = await k.db.db.select().from(album).where(eq(album.title, "The Long Room"));
  expect(lr?.coverPath).toBe(k.at("Ada Vale/2022 - The Long Room [FLAC]/cover.png"));
});

t("retagging keeps the IDs of the track, its album and its artists", async () => {
  retagFlac(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac"), {
    TITLE: "Loud Mouth (Remastered)",
    TRACKNUMBER: "7",
    GENRE: "Rap",
  });
  retagMp3(k.at("Volt_Amp/High Current/01 - Live Wire.mp3"), {
    TIT2: "Livewire!",
    TPE1: "Volt/Amp",
    TPE2: "Volt/Amp",
    TALB: "High Current",
    TRCK: "1",
  });
  expect(await k.scan()).toMatchObject({ read: 2, updated: 2, added: 0 });
  const after = await snapshot();
  expect(after.tracks["Loud Mouth (Remastered)"]).toBe(before.tracks["Loud Mouth"]);
  expect(after.tracks["Livewire!"]).toBe(before.tracks["Live Wire"]);
  expect(after.albums).toEqual(before.albums);
  expect(after.artists).toEqual(before.artists);
});

t("a corrected album title keeps the album ID; one track retagged away does not drag the album along", async () => {
  for (const f of ["CD1/1-01 - Room 1.1", "CD1/1-02 - Room 1.2", "CD2/2-01 - Room 2.1", "CD2/2-02 - Room 2.2"])
    retagFlac(k.at(`Ada Vale/The Long Room/${f}.flac`), { ALBUM: "The Long Room (Deluxe Edition)" });
  await k.scan();
  const after = await snapshot();
  expect(after.albums["The Long Room (Deluxe Edition)"]).toBe(before.albums["The Long Room"]);
  expect(after.albums["The Long Room"]).toBeUndefined();
  retagFlac(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac"), { ALBUM: "Singles" });
  await k.scan();
  const later = await snapshot();
  expect(later.albums["Rough Cut"]).toBe(before.albums["Rough Cut"]);
  expect(later.albums.Singles).not.toBe(before.albums["Rough Cut"]);
  expect(later.tracks["Loud Mouth"]).toBe(before.tracks["Loud Mouth"]);
});

t("a FLAC that is retagged and moved at once is recognised by its audio", async () => {
  retagFlac(k.at("Ada Vale/Hi-Res Sessions/01 - Ninety-Six.flac"), {
    TITLE: "96",
    ALBUM: "Sessions",
    ARTIST: "A. Vale",
    ALBUMARTIST: "A. Vale",
  });
  // Across folders and with other bytes: core.files sees a new file, the audio fingerprint says it is the same.
  move("Ada Vale/Hi-Res Sessions/01 - Ninety-Six.flac", "A. Vale/Sessions/01 - 96.flac");
  expect(await k.scan()).toMatchObject({ added: 0, updated: 1 });
  const after = await snapshot();
  expect(after.tracks["96"]).toBe(before.tracks["Ninety-Six"]);
  expect(after.albums.Sessions).toBe(before.albums["Hi-Res Sessions"]);
});

t("a file that goes away and comes back keeps its IDs; while away its track is hidden", async () => {
  move("Mika Sora", "../parked-mika");
  await k.scan();
  expect((await snapshot()).tracks["Title Screen"]).toBeUndefined();
  move("../parked-mika", "Mika Sora");
  expect(await k.scan()).toMatchObject({ added: 0 });
  expect(await snapshot()).toEqual(before);
});

t(
  "a file gone for good (core.files drops its row) takes its track, album and artist; it comes back under its IDs",
  async () => {
    move("Mika Sora", "../parked-mika");
    await k.scan();
    await k.db.db
      .delete(mediaFile)
      .where(
        eq(mediaFile.path, k.at("Mika Sora/Starfall Chronicles (Original Game Soundtrack)/01 - Title Screen.opus")),
      );
    await k.db.db
      .delete(mediaFile)
      .where(
        eq(mediaFile.path, k.at("Mika Sora/Starfall Chronicles (Original Game Soundtrack)/02 - Boss Battle.opus")),
      );
    await k.placer.sweep();
    const gone = await snapshot();
    expect(gone.artists["Mika Sora"]).toBeUndefined();
    expect(gone.albums["Starfall Chronicles (Original Game Soundtrack)"]).toBeUndefined();
    move("../parked-mika", "Mika Sora");
    expect(await k.scan()).toMatchObject({ added: 2 });
    expect(await snapshot()).toEqual(before);
  },
);

t("two copies of one track get two IDs, and both stay", async () => {
  const copy = "Bo Lind/Rough Cut (copy)/01 - Loud Mouth.flac";
  mkdirSync(dirname(k.at(copy)), { recursive: true });
  await Bun.write(k.at(copy), Bun.file(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac")));
  await k.scan();
  const idAt = async (rel: string) =>
    (
      await k.db.db
        .select({ id: track.id })
        .from(track)
        .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
        .where(eq(mediaFile.path, k.at(rel)))
    )[0]?.id;
  const original = before.tracks["Loud Mouth"] as string;
  expect(await idAt("Bo Lind/Rough Cut/01 - Loud Mouth.flac")).toBe(original);
  const second = await idAt(copy);
  expect(second).toMatch(/^tr_/);
  expect(second).not.toBe(original);
  rmSync(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac"));
  await k.scan();
  expect(await idAt(copy)).toBe(second);
});

t("a library folder that is not mounted loses nothing", async () => {
  renameSync(k.root, `${k.root}-away`);
  await k.scan().catch(() => {});
  mkdirSync(k.root);
  await k.scan().catch(() => {});
  rmSync(k.root, { recursive: true });
  renameSync(`${k.root}-away`, k.root);
  expect(await snapshot()).toEqual(before);
});

t("keys are only ever added", async () => {
  const keys = () => k.db.db.select().from(musicKey);
  const first = await keys();
  retagFlac(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac"), { TITLE: "Other", ALBUM: "Other" });
  await k.scan();
  const second = await keys();
  for (const x of first) expect(second).toContainEqual(x);
  expect(second.length).toBeGreaterThan(first.length);
});

t("two files that swap names keep their IDs", async () => {
  const dir = "Various Artists/Night Drive Vol. 1";
  move(`${dir}/01 - Neon Mile.flac`, `${dir}/tmp.flac`);
  move(`${dir}/02 - Overpass.flac`, `${dir}/01 - Neon Mile.flac`);
  move(`${dir}/tmp.flac`, `${dir}/02 - Overpass.flac`);
  expect(await k.scan()).toMatchObject({ added: 0 });
  expect(await snapshot()).toEqual(before);
});

t("loudness: untagged tracks are measured, tagged ones are not; the album gets its loudness", async () => {
  const r = await createLoudness({ db: k.db }).run();
  expect(r.more).toBe(false);
  expect(r.measured).toBe(library.length - 1);
  const room = await one("Room 1.1");
  // A 0.4-amplitude sine is about -11 LUFS.
  expect(room.loudnessLufs).toBeGreaterThan(-14);
  expect(room.loudnessLufs).toBeLessThan(-8);
  expect(room.loudnessPeakDb).toBeLessThan(0);
  expect(room.loudnessAlbumLufs).toBeCloseTo(room.loudnessLufs as number, 0);
  const lm = await one("Loud Mouth");
  expect(lm.loudnessLufs).toBeNull();
  // A second run has nothing to do; a retagged file is read again and measured again.
  expect((await createLoudness({ db: k.db }).run()).measured).toBe(0);
  retagFlac(k.at("Ada Vale/The Long Room/CD1/1-01 - Room 1.1.flac"), { COMMENT: "x" });
  await k.scan();
  expect((await one("Room 1.1")).loudnessLufs).toBeNull();
  expect((await createLoudness({ db: k.db }).run()).measured).toBe(1);
});

t("loudness: a track read again only for the tag rules keeps its measurement and its album's", async () => {
  await createLoudness({ db: k.db }).run();
  const room = await one("Room 1.1");
  await k.db.db.update(track).set({ rules: "older" });
  expect((await k.scan()).updated).toBe(library.length);
  const again = await one("Room 1.1");
  expect(again).toMatchObject({
    loudnessLufs: room.loudnessLufs,
    loudnessPeakDb: room.loudnessPeakDb,
    loudnessAt: room.loudnessAt,
    loudnessAlbumLufs: room.loudnessAlbumLufs,
  });
  expect(again.loudnessAlbumLufs).not.toBeNull();
  expect((await createLoudness({ db: k.db }).run()).measured).toBe(0);
});

t("the in-server probe: a ProbeResult for audio, probe.unreadable for anything else", async () => {
  const p = await probeAudio(k.at("Ada Vale/Hi-Res Sessions/01 - Ninety-Six.flac"));
  expect(p).toMatchObject({ container: "flac", streams: [{ type: "audio", channels: 2, bitDepth: 24 }] });
  expect(p.durationMs).toBe(2000);
  await Bun.write(k.at("broken.flac"), "not audio");
  await expect(probeAudio(k.at("broken.flac"))).rejects.toMatchObject({ code: "probe.unreadable", retryable: false });
  // core.files queued a probe for every file it found.
  const probes = await k.db.db.select().from(job).where(eq(job.kind, "transcode.probe"));
  expect(probes.length).toBe(library.length);
});

t(
  "an album without a cover takes an image put into its folder later, without its tracks being read again",
  async () => {
    const [bare] = await k.db.db
      .select({ id: album.id, path: mediaFile.path })
      .from(album)
      .innerJoin(track, eq(track.albumId, album.id))
      .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
      .where(isNull(album.coverPath))
      .limit(1);
    if (!bare) throw new Error("the fixtures have no album without a cover");
    const image = `${dirname(bare.path)}/Scanned booklet.jpg`;
    writeFileSync(image, "");
    expect(await k.placer.covers()).toBe(1);
    const [after] = await k.db.db.select({ cover: album.coverPath }).from(album).where(eq(album.id, bare.id));
    expect(after?.cover).toBe(image);
  },
);
t("an artist credited twice in one role counts once, at the first place", async () => {
  retagFlac(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac"), { ARTIST: "Ada Ray, Ben Ko, ADA RAY" });
  await k.scan();
  expect(await roles("Loud Mouth")).toEqual(["main:Ada Ray", "main:Ben Ko"]);
});

t("artist rules: a comma before a space, role labels, a name tagged with another person's MusicBrainz id", async () => {
  const room = (f: string) => k.at(`Ada Vale/The Long Room/${f}.flac`);
  const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  // "Nintendo" with its composers' ids and sort names (MUSIC-49): one artist, sorted as "Nintendo".
  for (const [f, n, sort] of [
    ["CD1/1-01 - Room 1.1", 1, "Kondo, Koji"],
    ["CD1/1-02 - Room 1.2", 2, "Tanaka, Hirokazu"],
  ] as const)
    retagFlac(room(f), {
      ARTIST: "Nintendo",
      ARTISTSORT: sort,
      MUSICBRAINZ_ARTISTID: id(n),
      ALBUMARTIST: "Nintendo",
      ALBUMARTISTSORT: sort,
      MUSICBRAINZ_ALBUMARTISTID: id(n),
    });
  // Two bands of the same name, each with its own id and a matching sort name: they stay apart.
  for (const [f, n] of [
    ["CD2/2-01 - Room 2.1", 3],
    ["CD2/2-02 - Room 2.2", 4],
  ] as const)
    retagFlac(room(f), {
      ARTIST: "Nirvana",
      ARTISTSORT: "Nirvana",
      MUSICBRAINZ_ARTISTID: id(n),
      ALBUMARTIST: "Nirvana",
      MUSICBRAINZ_ALBUMARTISTID: id(n),
    });
  retagFlac(k.at("Bo Lind/Rough Cut/01 - Loud Mouth.flac"), {
    ARTIST: "10,000 Maniacs",
    ALBUMARTIST: "10,000 Maniacs",
  });
  retagFlac(k.at("Ada Vale/Hi-Res Sessions/01 - Ninety-Six.flac"), {
    ARTIST: "Evan Call, Performed by: Budapest Scoring Orchestra",
    ALBUMARTIST: "Chorus: Evan Call",
  });
  await k.scan();
  const rows = await k.db.db.select().from(artist);
  const named = (n: string) => rows.filter((r) => r.name === n);
  expect(named("Nintendo").map((r) => [r.sortName, r.mbid])).toEqual([["nintendo", null]]);
  expect(named("Nirvana")).toHaveLength(2);
  expect(named("10,000 Maniacs")).toHaveLength(1);
  expect(rows.some((r) => /^(10|000 maniacs|chorus.*|performed by.*)$/i.test(r.name))).toBe(false);
  expect(await roles("Room 1.1")).toEqual(["main:Nintendo"]);
  expect(await roles("Ninety-Six")).toEqual(["main:Evan Call"]);
  const credits = await k.db.db
    .select({ name: artist.name, role: trackCredit.role, detail: trackCredit.detail })
    .from(trackCredit)
    .innerJoin(artist, eq(artist.id, trackCredit.artistId))
    .where(eq(trackCredit.trackId, (await one("Ninety-Six")).id));
  expect(credits).toEqual([{ name: "Budapest Scoring Orchestra", role: "performer", detail: "" }]);
  const [lead] = await k.db.db
    .select({ name: artist.name })
    .from(albumArtist)
    .innerJoin(album, eq(album.id, albumArtist.albumId))
    .innerJoin(artist, eq(artist.id, albumArtist.artistId))
    .where(eq(album.title, "Hi-Res Sessions"));
  expect(lead?.name).toBe("Evan Call");
  // A row that an older scan gave the composer's id (staging before this rule) loses it when the file is read again.
  await k.db.db
    .update(artist)
    .set({ mbid: id(1) })
    .where(eq(artist.name, "Nintendo"));
  retagFlac(room("CD1/1-01 - Room 1.1"), { COMMENT: "again" });
  await k.scan();
  expect((await k.db.db.select().from(artist).where(eq(artist.name, "Nintendo"))).map((r) => r.mbid)).toEqual([null]);
  // A same-name band with its own id keeps it.
  expect((await k.db.db.select().from(artist).where(eq(artist.name, "Nirvana"))).map((r) => r.mbid).sort()).toEqual([
    id(3),
    id(4),
  ]);
});
