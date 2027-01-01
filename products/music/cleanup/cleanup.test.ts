// Cleaning up the music library with real files on a temp media root (spec.md): duplicates with everything that moves
// to the file that stays, a track, an album, the trash, and what stops a file from going.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import "../scan/testkit.ts"; // first: the contract loads in an order that works (see taste/bounded.test.ts)
import { activity, createAudit } from "@catodi/audit";
import { duplicateDecision, mediaFile } from "@catodi/files";
import { createJobs, job } from "@catodi/jobs";
import { createLogger, type JobDef } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { and, eq, isNull } from "drizzle-orm";
import * as discoverSchema from "../discover/schema.ts";
import * as enrichSchema from "../enrich/schema.ts";
import { duplicates } from "../library/duplicates.ts";
import * as librarySchema from "../library/schema.ts";
import { createImporter } from "../playlists/m3u.ts";
import { createPlaylists } from "../playlists/playlists.ts";
import * as playlistSchema from "../playlists/schema.ts";
import { createQueue } from "../queue/queue.ts";
import * as queueSchema from "../queue/schema.ts";
import { hasFfmpeg, retagMp3 } from "../scan/fixtures.ts";
import { makeRules } from "../scan/mapping.ts";
import { createPlacer } from "../scan/place.ts";
import { album, musicKey, track } from "../scan/schema.ts";
import { type MusicKit, musicKit } from "../scan/testkit.ts";
import * as tasteSchema from "../taste/schema.ts";
import { createTaste } from "../taste/taste.ts";
import { ADULT, OTHER, PEOPLE_TABLES, seedPeople } from "../taste/testkit.ts";
import { CHANGE, type Change, createCleanup } from "./cleanup.ts";
import { followers, refreshCovers } from "./keep.ts";

const t = test.skipIf(!hasFfmpeg);
const HI = "Ada Vale/Hi-Res Sessions/01 - Ninety-Six.flac";
const LO = "Ada Vale/Hi-Res Sessions (MP3)/01 - Ninety-Six.mp3";
const log = createLogger("error", () => {});
let k: MusicKit;
let c: ReturnType<typeof createCleanup>;
let jobs: ReturnType<typeof createJobs>;
let playing: string[] = [];
const settled: string[] = [];
const kits: MusicKit[] = [];
afterAll(async () => {
  for (const x of kits) await x.close();
});

/** An MP3 of the fixtures with other tags, as another rip of a song. */
function rip(rel: string, tags: { title: string; artist: string; album: string; track: string }) {
  mkdirSync(dirname(k.at(rel)), { recursive: true });
  copyFileSync(k.at("Volt_Amp/High Current/01 - Live Wire.mp3"), k.at(rel));
  retagMp3(k.at(rel), {
    TIT2: tags.title,
    TPE1: tags.artist,
    TPE2: tags.artist,
    TALB: tags.album,
    TRCK: tags.track,
  });
}
const ninetySix = { title: "Ninety-Six", artist: "Ada Vale", album: "Hi-Res Sessions", track: "1/1" };

beforeEach(async () => {
  if (!hasFfmpeg) return;
  playing = [];
  settled.length = 0;
  k = await musicKit({
    schema: {
      ...PEOPLE_TABLES,
      ...librarySchema,
      ...enrichSchema,
      ...tasteSchema,
      ...playlistSchema,
      ...queueSchema,
      ...discoverSchema,
      activity,
    },
  });
  kits.push(k);
  await seedPeople(k.db);
  const events = createEvents({ db: k.db, log });
  const kinds = new Map<string, JobDef>([[CHANGE, { run: (p, ctx) => c.run(p, ctx), maxAttempts: 20 }]]);
  jobs = createJobs({ db: k.db, events, log, kinds });
  const taste = createTaste({ db: k.db });
  c = createCleanup({
    db: k.db,
    files: k.scanner,
    jobs,
    events,
    audit: createAudit({ db: k.db }),
    playing: async () => playing,
    follow: followers([
      createQueue({
        db: k.db,
        events,
        profiles: async () => [{ id: ADULT.profileId, name: "Anna" }],
        devices: async () => [],
        tracks: async () => [],
      }),
      createPlaylists({ db: k.db, taste }),
      taste,
    ]),
    settle: async (albums, libraries) => {
      await refreshCovers(k.db, albums);
      settled.push(...libraries);
    },
    mediaRoot: k.media,
    log,
    pollMs: 10,
  });
  k.scanner.guard(c.inUse);
  // The second rip comes later, as it does: the album is known by then.
  await k.scan();
  rip(LO, ninetySix);
  writeFileSync(k.at(`${dirname(LO)}/cover.jpg`), "a picture");
  writeFileSync(k.at(`${dirname(LO)}/01 - Ninety-Six.lrc`), "[00:00.00]La");
  await k.scan();
}, 60_000);

const tree = (rel: string) =>
  existsSync(k.at(rel))
    ? readdirSync(k.at(rel), { recursive: true, withFileTypes: true })
        .filter((x) => x.isFile())
        .map((x) => join(x.parentPath, x.name).slice(k.at(rel).length + 1))
        .sort()
    : null;
/** The file and track at a path, in the library or in the trash. */
const at = async (rel: string) => {
  const [r] = await k.db.db
    .select({ file: mediaFile.id, track: track.id, album: track.albumId, trashed: mediaFile.trashedAt })
    .from(mediaFile)
    .innerJoin(track, eq(track.fileId, mediaFile.id))
    .where(eq(mediaFile.path, k.at(rel)));
  if (!r) throw new Error(`no track at ${rel}`);
  return r;
};
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => e.def?.code ?? String(e),
  );
const plan = (x: Change) => c.plan(x, { limit: 50 });
/** Carries a plan out, as the app does. `between`: what happens after the person said yes. */
async function go(x: Change, between?: () => unknown) {
  const { id } = await plan(x);
  const s = c.start(x, "us_1", id);
  let answered = false;
  s.finally(() => {
    answered = true;
  }).catch(() => {});
  const waits = and(eq(job.kind, CHANGE), eq(job.state, "queued"));
  while (!answered && !(await k.db.db.select().from(job).where(waits)).length) await Bun.sleep(2);
  await between?.();
  while (!answered) {
    await jobs.runDue();
    await Bun.sleep(5);
  }
  return s;
}
const all: Change = { action: "trash", duplicates: "all" };

t("cleaning all: the better file stays and takes over everything that hung on the other", async () => {
  // A live take under the song's own title: shown, never chosen.
  rip("Volt_Amp/High Current/02 - Short Circuit (Live).mp3", {
    title: "Short Circuit",
    artist: "Volt/Amp",
    album: "High Current",
    track: "2/2",
  });
  mkdirSync(k.at("Lists"));
  writeFileSync(k.at("Lists/mix.m3u"), `../${LO}\n../Volt_Amp/High Current/01 - Live Wire.mp3\n`);
  await k.scan();
  const importer = createImporter({ db: k.db });
  await importer.run(k.library.id);
  const [hi, lo] = [await at(HI), await at(LO)];

  const db = k.db.db;
  const then = new Date("2026-11-01T00:00:00Z");
  const like = { kind: "track" as const, updatedAt: then, favourite: true, favouritedAt: then };
  await db.insert(tasteSchema.musicTaste).values([
    { ...like, profileId: ADULT.profileId, refId: lo.track, rating: 4 },
    { kind: "track", updatedAt: then, profileId: ADULT.profileId, refId: hi.track, disliked: true },
    { kind: "track", updatedAt: then, profileId: OTHER.profileId, refId: lo.track, disliked: true, rating: 1 },
    { kind: "track", updatedAt: then, profileId: OTHER.profileId, refId: hi.track, rating: 5 },
  ]);
  const list = "ls_01kav9ft00a000000000000000";
  const made = { createdAt: then, updatedAt: then };
  await db
    .insert(playlistSchema.musicPlaylist)
    .values({ id: list, ownerId: ADULT.profileId, name: "Mine", kind: "plain", ...made });
  await db
    .insert(playlistSchema.musicPlaylistItem)
    .values({ id: "i1", playlistId: list, trackId: lo.track, position: 0, addedAt: then });
  const queued = (trackId: string, n: number) => ({ id: `item-000${n}`, trackId, origin: "user", index: n });
  await db.insert(queueSchema.musicQueue).values({
    profileId: ADULT.profileId,
    personId: ADULT.personId,
    version: 7,
    state: { items: [queued(hi.track, 1), queued(lo.track, 2)], currentId: "item-0002" },
    positionAt: then,
    updatedAt: then,
  });
  await db.insert(queueSchema.musicPlay).values({
    personId: ADULT.personId,
    id: "play-1",
    profileId: ADULT.profileId,
    trackId: lo.track,
    startedAt: then,
    playedMs: 2000,
    completed: true,
  });

  const p = await plan(all);
  expect(p).toMatchObject({ files: 1, problems: 0, code: null, left: { version: 1, length: 0 } });
  expect(p.items).toMatchObject([{ path: `music/${LO}`, stays: `music/${HI}`, code: null }]);
  expect(await go(all)).toMatchObject({ state: "done", done: 1, failed: 0 });

  // The folder is gone with its cover and lyrics; nothing else moved.
  expect(tree(dirname(LO))).toBeNull();
  expect(tree(`.catodi-trash/${lo.file}/${dirname(LO)}`)).toEqual([
    "01 - Ninety-Six.lrc",
    "01 - Ninety-Six.mp3",
    "cover.jpg",
  ]);
  expect(tree("Volt_Amp/High Current")).toHaveLength(3);
  const opinions = await db.select().from(tasteSchema.musicTaste);
  expect(opinions.map((o) => o.refId)).toEqual([hi.track, hi.track]);
  expect(opinions.find((o) => o.profileId === ADULT.profileId)).toMatchObject({
    favourite: true,
    favouritedAt: then,
    disliked: false,
    rating: 4,
  });
  expect(opinions.find((o) => o.profileId === OTHER.profileId)).toMatchObject({ disliked: true, rating: 5 });
  const items = () =>
    db
      .select({ t: playlistSchema.musicPlaylistItem.trackId, l: playlistSchema.musicPlaylistItem.playlistId })
      .from(playlistSchema.musicPlaylistItem);
  const wire = (await at("Volt_Amp/High Current/01 - Live Wire.mp3")).track;
  expect((await items()).map((i) => i.t).sort()).toEqual([hi.track, hi.track, wire].sort());
  const [q] = await db.select().from(queueSchema.musicQueue);
  expect(q?.version).toBe(8);
  expect(q?.state).toMatchObject({ items: [{ trackId: hi.track }, { id: "item-0002", trackId: hi.track }] });
  expect(await db.select().from(event).where(eq(event.type, "music-queue.changed"))).toHaveLength(1);
  expect((await db.select().from(queueSchema.musicPlay))[0]?.trackId).toBe(hi.track);

  // The playlist file still names the trashed path: its entry is the song that stayed.
  await importer.run(k.library.id);
  expect((await items()).map((i) => i.t).sort()).toEqual([hi.track, hi.track, wire].sort());
  // Back from the trash it is a track of its own, without what moved.
  expect(await c.trash({ limit: 50 })).toMatchObject({
    items: [
      { album: lo.album, name: "Hi-Res Sessions", artist: "Ada Vale", files: [{ title: "Ninety-Six", path: LO }] },
    ],
  });
  expect(await go({ action: "restore", album: lo.album })).toMatchObject({ state: "done", done: 1 });
  expect(tree(dirname(LO))).toEqual(["01 - Ninety-Six.lrc", "01 - Ninety-Six.mp3", "cover.jpg"]);
  expect(await at(LO)).toMatchObject({ file: lo.file, track: lo.track, trashed: null });
  expect((await db.select().from(tasteSchema.musicTaste)).every((o) => o.refId === hi.track)).toBe(true);
  expect((await duplicates(k.db)).filter((g) => !g.differs.length)).toHaveLength(1);
  await importer.run(k.library.id);
  expect((await items()).some((i) => i.t === lo.track)).toBe(true);
});

t("the other one stays when a person picks it; files that differ need a pick; both can be kept", async () => {
  const [hi, lo] = [await at(HI), await at(LO)];
  const [g] = await duplicates(k.db);
  const one: Change = { action: "trash", duplicates: g?.id, keep: [lo.file] };
  expect((await plan({ ...all, keep: [lo.file] })).items).toMatchObject([{ path: `music/${HI}` }]);
  expect(await code(plan({ ...one, keep: ["mf_0000000000000000"] }))).toBe("server.invalid-input");
  expect(await code(plan({ ...one, duplicates: "gone" }))).toBe("files.plan-changed");
  expect(await go(one)).toMatchObject({ state: "done", done: 1 });
  expect([(await at(HI)).trashed !== null, (await at(LO)).trashed]).toEqual([true, null]);
  // The album's cover was in the file that went.
  const [al] = await k.db.db.select().from(album).where(eq(album.id, hi.album));
  expect(al?.coverPath).toBe(k.at(`${dirname(LO)}/cover.jpg`));

  // Read again under other tag rules, the kept file (a lossy one is known by its tags only) does not take the trashed
  // track's ID.
  await createPlacer({ db: k.db, setItem: k.scanner.setItem, log, rules: { ...makeRules(), stamp: "other" } }).run(
    k.library.id,
  );
  expect((await at(LO)).track).toBe(lo.track);

  await go({ action: "restore", file: hi.file });
  const [a, b] = [hi.file, lo.file].sort() as [string, string];
  await k.db.db.insert(duplicateDecision).values({ a, b, by: "us_1", at: new Date() });
  expect(await duplicates(k.db)).toEqual([]);
  expect(await code(c.start(all, "us_1"))).toBe("files.nothing-to-do");

  await k.db.db.delete(duplicateDecision);
  await k.db.db.update(track).set({ durationMs: 9000 }).where(eq(track.id, lo.track));
  const [d] = await duplicates(k.db);
  expect(await code(plan({ action: "trash", duplicates: d?.id }))).toBe("server.invalid-input");
  expect((await plan({ action: "trash", duplicates: d?.id, keep: [hi.file] })).files).toBe(1);
});

t("what stops a file: it plays, it changed, the one that stays is gone, the folder is read-only", async () => {
  const lo = await at(LO);
  playing = [lo.track];
  expect(await plan(all)).toMatchObject({ files: 0, problems: 1, code: "files.in-use" });
  expect(await code(c.start(all, "us_1"))).toBe("files.in-use");
  playing = [];
  // Started after the yes, before the job.
  const play = () => {
    playing = [lo.track];
  };
  expect(await go(all, play)).toMatchObject({ done: 0, failed: 1, failures: [{ code: "files.in-use" }] });
  playing = [];

  writeFileSync(k.at(LO), "another file under the same name");
  expect(await plan(all)).toMatchObject({ files: 0, code: "files.plan-changed" });
  rip(LO, ninetySix);
  // The last copy never goes: the better one vanished meanwhile.
  const bytes = await Bun.file(k.at(HI)).bytes();
  expect(await go(all, () => rmSync(k.at(HI)))).toMatchObject({ failures: [{ code: "files.kept-gone" }] });
  expect(await plan(all)).toMatchObject({ files: 0, code: "files.kept-gone" });
  expect(existsSync(k.at(LO))).toBe(true);
  writeFileSync(k.at(HI), bytes);
  // The list was made for other files.
  const old = await plan(all);
  rip("Ada Vale/Hi-Res Sessions (Old)/01 - Ninety-Six.mp3", ninetySix);
  await k.scan();
  expect(await code(c.start(all, "us_1", old.id))).toBe("files.plan-changed");

  chmodSync(k.root, 0o555);
  try {
    expect(await plan(all)).toMatchObject({ files: 0, code: "files.read-only" });
    await c.start(all, "us_1").catch((e) => expect(e.def.title).toContain("compose.music.yaml"));
    expect(existsSync(k.at(LO))).toBe(true);
  } finally {
    chmodSync(k.root, 0o755);
  }
});

t("one track: gone from its album, or its double takes its place", async () => {
  const [hi, lo] = [await at(HI), await at(LO)];
  const p = await plan({ action: "trash", track: hi.track });
  expect(p.items).toMatchObject([{ path: `music/${HI}`, stays: `music/${LO}` }]);
  await go({ action: "trash", track: hi.track });
  const keys = await k.db.db.select().from(musicKey).where(eq(musicKey.kind, "track"));
  expect(keys.some((x) => x.id === hi.track)).toBe(false);
  expect((await plan({ action: "trash", track: lo.track })).items).toMatchObject([{ stays: null }]);
  await go({ action: "trash", track: lo.track });
  expect(await code(plan({ action: "trash", track: lo.track }))).toBe("files.nothing-to-do");
  expect(tree("Ada Vale/Hi-Res Sessions")).toBeNull();
});

t("an album goes with its folders and comes back whole; deleted for good it is gone", async () => {
  const room = "Ada Vale/The Long Room";
  writeFileSync(k.at(`${room}/rip.log`), "log");
  const before = tree(room);
  const { album: al } = await at(`${room}/CD1/1-01 - Room 1.1.flac`);
  expect(await plan({ action: "trash", album: al })).toMatchObject({ files: 4, problems: 0, linked: 0 });
  expect(await go({ action: "trash", album: al })).toMatchObject({ name: "The Long Room", done: 4 });
  expect(tree(room)).toBeNull();
  expect(tree("Ada Vale/Hi-Res Sessions")).not.toBeNull();
  expect(settled).toEqual([k.library.id]);
  expect(await c.trash({ limit: 50 })).toMatchObject({ items: [{ album: al, files: [{}, {}, {}, {}] }] });
  await k.scan();
  expect(await go({ action: "restore", album: al })).toMatchObject({ done: 4 });
  expect(tree(room)).toEqual(before);

  await go({ action: "trash", album: al });
  expect(await go({ action: "purge", album: al })).toMatchObject({ done: 4, failed: 0 });
  expect(await c.trash({ limit: 50 })).toEqual({ items: [], nextCursor: null });
  expect(tree(".catodi-trash")).toEqual([]);
  expect(await code(plan({ action: "restore", album: al }))).toBe("files.nothing-to-do");
  const kinds = await k.db.db.select({ kind: activity.kind, params: activity.params }).from(activity);
  expect(kinds).toContainEqual({ kind: "files.changed", params: { action: "purge", files: 4, failed: 0 } });
});

t("a server that stopped after a file went still moves what hung on it", async () => {
  const [hi, lo] = [await at(HI), await at(LO)];
  await go(all, async () => {
    // The first attempt got as far as the file.
    await k.scanner.trash(lo.file, "us_1", { quiet: true });
  });
  const left = await k.db.db
    .select()
    .from(musicKey)
    .where(and(eq(musicKey.kind, "track"), eq(musicKey.id, lo.track)));
  expect(left).toEqual([]);
  expect(
    (await k.db.db.select().from(mediaFile).where(isNull(mediaFile.trashedAt))).some((f) => f.id === hi.file),
  ).toBe(true);
});
