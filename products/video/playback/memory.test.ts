// The sound a person picks is remembered per title (video.state "Track memory", spec.md "Sessions" 2.): sessions on
// the real catalogue and the real video.state, with a fake decide() that plays every file directly. English picked
// on episode 1 of a German copy starts episode 2 in English; a file without English starts in the copy's language;
// picking German again clears it; another person is unaffected; a replaced file keeps the language.
import { afterAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { mediaStream } from "@catodi/files";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { createJobs } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { createEvents } from "@catodi/kernel/events";
import type { DeviceProfile } from "@catodi/playback-decision";
import { profile, subtitleMode } from "@catodi/profiles";
import { createShare, shareKey } from "@catodi/share";
import { and, eq } from "drizzle-orm";
import { item } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { playEvent, playState, trackMemory } from "../state/schema.ts";
import { createState } from "../state/state.ts";
import { type Caller, createPlayback } from "./playback.ts";
import { derivedFile, playbackExtract, playbackKeyframes, playbackSession } from "./schema.ts";

const k = await videoKit({
  schema: {
    person,
    profile,
    subtitleMode,
    playState,
    playEvent,
    trackMemory,
    playbackSession,
    playbackExtract,
    playbackKeyframes,
    derivedFile,
  },
});
afterAll(() => k.close());

const me = k.me();
const OTHER = { person: "us_01kav9ft00b9d5mpjtb9d5mpjv", profile: "pr_01kav9ft00b9d5mpjtb9d5mpjv" };
await k.db.db.insert(person).values([
  { id: me.person.id, name: "Me", language: "de", createdAt: new Date() },
  { id: OTHER.person, name: "Other", language: "de", createdAt: new Date() },
]);
const prof = { audioLanguages: ["de"], subtitleLanguages: [], chips: [], createdAt: new Date() };
await k.db.db.insert(profile).values([
  { id: k.profile.id, personId: me.person.id, name: "Me", subtitleMode: "off", ...prof },
  { id: OTHER.profile, personId: OTHER.person, name: "Other", subtitleMode: "off", ...prof },
]);

const dir = "de/Friends (1994) [tvdbid-79168]/Season 1";
k.write(
  `${dir}/Friends.S01E01.mkv`,
  `${dir}/Friends.S01E02.mkv`,
  `${dir}/Friends.S01E03.mkv`,
  `${dir}/Friends.S01E04.mkv`,
  `${dir}/Friends.S01E04.720p.mkv`,
);
// The Matrix: a German 4K, a German and English 720p, an Italian copy and a trailer.
const mx = "de/Matrix (1999) [tmdbid-603]";
k.write(
  `${mx}/Matrix.1999.2160p.mkv`,
  `${mx}/Matrix.1999.720p.mkv`,
  `${mx}/Trailers/Matrix Trailer.mkv`,
  "it/Matrix (1999) [tmdbid-603]/Matrix.1999.mkv",
);
const de = await k.library("de", "de");
const it = await k.library("it", "it");
await k.scan(de.id);
await k.scan(it.id);
await k.refreshAll();
const viewer = await k.catalog.viewer(me);
const FRIENDS = catalogueId("ti", keys.tmdb("tv", 1668));
const [e1, e2, e3, e4] = (await k.catalog.seasonItems(viewer, FRIENDS, 1)).filter((e) => e.available);
if (!e1 || !e2 || !e3 || !e4) throw new Error("fixture: Friends is not placed");
const fileOf = async (itemId: string) => {
  const f = (await k.files.versionsOf([itemId])).find((v) => !v.missingSince);
  if (!f) throw new Error("fixture: no file");
  return f;
};
await k.streams((await fileOf(e1.id)).id, ["de", "en"]);
await k.streams((await fileOf(e2.id)).id, ["de", "en"]);
// Episode 3 has German only.
await k.streams((await fileOf(e3.id)).id, ["de"], ["de"]);
// Episode 4 has two versions: the best one with English, the other with French first and German.
const e4Versions = (await k.catalog.copies(viewer, e4.id))[0]?.versions ?? [];
if (e4Versions.length !== 2) throw new Error("fixture: episode 4 needs two versions");
await k.streams(e4Versions[0]?.id ?? "", ["de", "en"]);
await k.streams(e4Versions[1]?.id ?? "", ["fr", "de"]);
const MATRIX = catalogueId("ti", keys.tmdb("movie", 603));
const [film] = await k.db.db
  .select()
  .from(item)
  .where(and(eq(item.titleId, MATRIX), eq(item.kind, "movie")));
const [trailer] = await k.db.db
  .select()
  .from(item)
  .where(and(eq(item.titleId, MATRIX), eq(item.kind, "extra")));
if (!film || !trailer) throw new Error("fixture: The Matrix is not placed");
const mxFiles = await k.files.versionsOf([film.id, trailer.id]);
const mxFile = (name: string) => {
  const f = mxFiles.find((v) => v.path.endsWith(name));
  if (!f) throw new Error(`fixture: no ${name}`);
  return f.id;
};
const UHD = mxFile("2160p.mkv");
const HD = mxFile("720p.mkv");
await k.streams(UHD, ["de"]);
await k.db.db
  .update(mediaStream)
  .set({ height: 2160 })
  .where(and(eq(mediaStream.fileId, UHD), eq(mediaStream.index, 0)));
await k.streams(HD, ["de", "en"]);
await k.streams(mxFile("Matrix.1999.mkv"), ["it"]);
await k.streams(mxFile("Matrix Trailer.mkv"), ["de", "en"]);
let decideSecond = false;

const log = createLogger("error", () => {});
const events = createEvents({ db: k.db, log });
const kinds = ["live", "prepare", "subtitles", "trickplay", "keyframes"].map((x) => [`transcode.${x}`, {}] as const);
const jobs = createJobs({ db: k.db, events, log, kinds: new Map(kinds) });
const state = createState({
  db: k.db,
  events,
  catalog: k.catalog,
  profiles: { languages: async () => ({ audioLanguages: ["de"], subtitleLanguages: [], subtitleMode: "off" }) },
  version: (id) => k.files.version(id),
});
const share = createShare(shareKey(k.media));
const p = createPlayback({
  db: k.db,
  events,
  jobs,
  audit: { record: async () => {} },
  catalog: k.catalog,
  library: async () => ({ paths: [join(k.media, "de"), join(k.media, "it")] }),
  version: (id) => k.files.version(id),
  probeOf: async () => ({ path: "", probed: true, error: null }),
  workers: async () => [],
  state,
  reports: { open: async () => {}, events: async () => ({ kept: false }), close: async () => {} },
  share,
  cache: join(k.media, "..", "cache"),
  cacheLimit: () => 1,
  decide: (v) => {
    const second = decideSecond ? v.find((x) => x.id === e4Versions[1]?.id) : undefined;
    return { mode: "direct-play", versionId: (second ?? v[0])?.id ?? "", reasons: [] };
  },
  log,
});

const caller = (who: "me" | "other"): Caller => ({
  personId: who === "me" ? me.person.id : OTHER.person,
  personName: who,
  profile: { id: who === "me" ? k.profile.id : OTHER.profile, name: who },
  deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt",
  viewer,
});
const device: DeviceProfile = {
  platform: "web",
  containers: ["matroska"],
  hls: { native: false, mse: true, fmp4: true },
  video: [],
  audio: [],
  webvtt: true,
  ass: false,
  network: "ethernet",
};
const start = async (itemId: string, who: "me" | "other" = "me", copyId?: string) => {
  const s = await p.create(caller(who), { itemId, deviceProfile: device, ...(copyId ? { copyId } : {}) }, "Browser");
  await p.end(caller(who).personId, s.id);
  return s;
};
const heard = (s: Awaited<ReturnType<typeof start>>) => s.audio.find((a) => a.selected)?.language;
const pick = async (itemId: string, language: string) => {
  const s = await p.create(caller("me"), { itemId, deviceProfile: device }, "Browser");
  const index = s.audio.find((a) => a.language === language)?.index;
  const switched = await p.switchTracks(me.person.id, s.id, { audio: index, positionMs: 0 });
  await p.end(me.person.id, s.id);
  return switched;
};

test("English picked on episode 1 starts episode 2 in English; another person still hears German", async () => {
  expect(heard(await start(e2.id))).toBe("de");
  expect(heard(await pick(e1.id, "en"))).toBe("en");
  expect(heard(await start(e2.id))).toBe("en");
  expect(heard(await start(e2.id, "other"))).toBe("de");
});

test("a file without the remembered language starts in the copy's language, silently", async () => {
  const s = await start(e3.id);
  expect(heard(s)).toBe("de");
  expect(s.audio.map((a) => a.language)).toEqual(["de"]);
  // The memory stays for the episodes that have it.
  expect(heard(await start(e2.id))).toBe("en");
  // Turning German subtitles on there is no pick of German sound: episode 2 still starts in English.
  const there = await p.create(caller("me"), { itemId: e3.id, deviceProfile: device }, "Browser");
  const sub = there.subtitles.find((x) => x.language === "de")?.index;
  await p.switchTracks(me.person.id, there.id, { subtitle: sub, positionMs: 0 });
  await p.end(me.person.id, there.id);
  expect(heard(await start(e2.id))).toBe("en");
});

test("another version wins and lacks the remembered sound: it plays in the copy's language, not its first track", async () => {
  // The German copy as the phone opens it (its series language): both versions, the best one with English.
  const deCopy = (await k.catalog.copies(viewer, e4.id)).find((c) => c.audioLanguage === "de")?.id;
  decideSecond = true;
  try {
    const s = await start(e4.id, "me", deCopy);
    expect(s.versionId).toBe(e4Versions[1]?.id ?? "");
    expect(heard(s)).toBe("de");
  } finally {
    decideSecond = false;
  }
  // The best version keeps playing the remembered English.
  expect(heard(await start(e4.id, "me", deCopy))).toBe("en");
});

test("a replaced file keeps the language: a new file with its tracks in another order", async () => {
  const old = await fileOf(e2.id);
  // Another file (other bytes, so not a move) in place of the old one.
  rmSync(join(k.media, dir, "Friends.S01E02.mkv"));
  k.write(`${dir}/Friends.S01E02.1080p.mkv`);
  await k.scan(de.id);
  const replaced = await fileOf(e2.id);
  expect(replaced.id).not.toBe(old.id);
  await k.streams(replaced.id, ["en", "de"]);
  const s = await start(e2.id);
  expect(s.audio.find((a) => a.selected)).toMatchObject({ language: "en", index: 1 });
});

test("picking the copy's own language again clears the memory", async () => {
  expect(heard(await pick(e1.id, "de"))).toBe("de");
  expect(heard(await start(e2.id))).toBe("de");
  expect((await state.defaults(k.profile.id, e2.id, await k.catalog.copies(viewer, e2.id))).audioLang).toBeNull();
});

// --- Copy picks (the owner's product advisor, 27 Nov): a picked copy is a sound pick; the language beats the resolution;
// a copy offered after a failure and extras play once without remembering.

const mxCopies = () => k.catalog.copies(viewer, film.id);
const copyIn = async (language: string, of = film.id) => {
  const c = (await k.catalog.copies(viewer, of)).find((x) => x.audioLanguage === language);
  if (!c) throw new Error(`fixture: no ${language} copy`);
  return c.id;
};
const play = async (itemId: string, copy?: { copyId: string; copyPick?: "chosen" | "once" }) => {
  const s = await p.create(caller("me"), { itemId, deviceProfile: device, ...copy }, "Browser");
  await p.end(me.person.id, s.id);
  return s;
};
const memory = async () =>
  (
    await k.db.db
      .select({ audioLang: trackMemory.audioLang })
      .from(trackMemory)
      .where(and(eq(trackMemory.profileId, k.profile.id), eq(trackMemory.titleId, MATRIX)))
  )[0]?.audioLang;

test("the German 4K starts without a memory", async () => {
  const s = await play(film.id);
  expect([s.versionId, heard(s)]).toEqual([UHD, "de"]);
  expect(await memory()).toBeUndefined();
});

test("a copy picked in the player (copyPick chosen) plays its language and is remembered", async () => {
  const s = await play(film.id, { copyId: await copyIn("it"), copyPick: "chosen" });
  expect(heard(s)).toBe("it");
  expect(await memory()).toBe("it");
  // The next start, no copy asked: the Italian copy.
  const next = await play(film.id);
  expect([next.copyId, heard(next)]).toEqual([await copyIn("it"), "it"]);
});

test("a tapped language row (copyPick chosen) beats the memory, also where the copy carries the remembered sound", async () => {
  await play(film.id, { copyId: await copyIn("en"), copyPick: "chosen" });
  expect(await memory()).toBe("en");
  // German tapped: the German 4K in German, though the German 720p has English.
  const s = await play(film.id, { copyId: await copyIn("de"), copyPick: "chosen" });
  expect([s.versionId, heard(s)]).toEqual([UHD, "de"]);
  expect(await memory()).toBe("de");
});

test("language beats resolution: only the 720p has the remembered English, so the start plays it", async () => {
  await play(film.id, { copyId: await copyIn("en"), copyPick: "chosen" });
  // No copy asked: the English copy (the 720p).
  const plain = await play(film.id);
  expect([plain.versionId, heard(plain)]).toEqual([HD, "en"]);
  // The German copy as an untapped row sends it: the 720p in English, not the 4K in German.
  const de = await play(film.id, { copyId: await copyIn("de") });
  expect([de.copyId, de.versionId, heard(de)]).toEqual([await copyIn("de"), HD, "en"]);
  const d = await state.defaults(k.profile.id, film.id, await mxCopies(), await copyIn("de"));
  expect(d).toMatchObject({ audioLang: "en", versionId: HD });
  // A person's own version pick still wins.
  const forced = await p.create(
    caller("me"),
    { itemId: film.id, copyId: await copyIn("de"), versionId: UHD, deviceProfile: device },
    "Browser",
  );
  await p.end(me.person.id, forced.id);
  expect([forced.versionId, heard(forced)]).toEqual([UHD, "de"]);
});

test("an untapped row (copyId without copyPick) loses to the memory and writes nothing", async () => {
  expect(await memory()).toBe("en");
  // The title page shows that row as the picked one (video.screens `defaults`).
  expect(await state.remembered(k.profile.id, MATRIX)).toBe("en");
  expect(heard(await play(film.id, { copyId: await copyIn("de") }))).toBe("en");
  expect(await memory()).toBe("en");
});

test("a copy picked on the error screen (copyPick once) plays its own language for that playback only", async () => {
  expect(await memory()).toBe("en");
  const s = await play(film.id, { copyId: await copyIn("it"), copyPick: "once" });
  expect([s.copyId, heard(s)]).toEqual([await copyIn("it"), "it"]);
  expect(await memory()).toBe("en");
  // German offered there: the German 4K in German, though the German 720p carries the remembered English.
  const de = await play(film.id, { copyId: await copyIn("de"), copyPick: "once" });
  expect([de.versionId, heard(de)]).toEqual([UHD, "de"]);
  expect(await memory()).toBe("en");
  expect(heard(await play(film.id))).toBe("en");
});

test("an extra starts in the title's remembered language but never writes it", async () => {
  expect(await memory()).toBe("en");
  // Reads: the trailer starts in English.
  const s = await p.create(caller("me"), { itemId: trailer.id, deviceProfile: device }, "Browser");
  expect(heard(s)).toBe("en");
  // A sound switch there is for that playback only.
  const de = s.audio.find((a) => a.language === "de")?.index;
  expect(heard(await p.switchTracks(me.person.id, s.id, { audio: de, positionMs: 0 }))).toBe("de");
  await p.end(me.person.id, s.id);
  expect(await memory()).toBe("en");
  // So is a copy picked there.
  const picked = await play(trailer.id, { copyId: await copyIn("de", trailer.id), copyPick: "chosen" });
  expect(heard(picked)).toBe("de");
  expect(await memory()).toBe("en");
  expect(heard(await play(film.id))).toBe("en");
});
