// video.state against a real Postgres schema and the catalogue on the fake TMDB (spec.md, Acceptance): one watch
// state across copies and editions (D5), watched at 90 %, mark watched, next up, track memory, forced subtitles.
import { afterAll, expect, test } from "bun:test";
import { mediaFile, mediaStream } from "@catodi/files";
import { person } from "@catodi/identity";
import { catalogueId, keys } from "@catodi/ids";
import { Problem } from "@catodi/kernel";
import { profile, subtitleMode } from "@catodi/profiles";
import { eq } from "drizzle-orm";
import { item } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { playEvent, playState, trackMemory, versionPick } from "./schema.ts";
import { createState, forcedOf, nextRow, pickDefaults, resumeOf, watchedAt } from "./state.ts";

const k = await videoKit({ schema: { person, profile, subtitleMode, playState, playEvent, trackMemory, versionPick } });
afterAll(() => k.close());

const MIN = 60_000;
const GF = catalogueId("it", keys.tmdb("movie", 238));
const FRIENDS = catalogueId("ti", keys.tmdb("tv", 1668));
const me = k.me();
const pr = k.profile.id;
await k.db.db.insert(person).values({ id: me.person.id, name: "Me", language: "de", createdAt: new Date() });
await k.db.db.insert(profile).values({
  id: pr,
  personId: me.person.id,
  name: "Me",
  audioLanguages: ["de", "en"],
  subtitleLanguages: ["de"],
  subtitleMode: "foreign",
  chips: [],
  createdAt: new Date(),
});

k.write(
  "de/Der Pate (1972) [tmdbid-238]/Der.Pate.1972.German.mkv",
  "it/Il Padrino (1972) [tmdbid-238]/Il.Padrino.1972.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  "it/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E02.mkv",
);
const de = await k.library("de", "de");
const it = await k.library("it", "it");
await k.scan(de.id);
await k.scan(it.id);
await k.refreshAll();
const viewer = await k.catalog.viewer(me);
const [deFile, itFile] = (await k.files.versionsOf([GF])).toSorted((a) => (a.libraryId === de.id ? -1 : 1));
if (!deFile || !itFile) throw new Error("fixture: the film is not placed");
const setFile = (id: string, durationMs: number, edition: string | null = null) =>
  k.db.db.update(mediaFile).set({ durationMs, edition }).where(eq(mediaFile.id, id));
await setFile(deFile.id, 175 * MIN);
await setFile(itFile.id, 176 * MIN);
await k.streams(deFile.id, [null], ["de"]);
await k.streams(itFile.id, [null], ["it"]);
// The Italian file also has a forced Italian track (signs and foreign lines).
await k.db.db
  .insert(mediaStream)
  .values({ fileId: itFile.id, index: 3, kind: "subtitle", codec: "srt", language: "it", forced: true });
const episodes = await k.catalog.seasonItems(viewer, FRIENDS, 1);
const [e1, e2] = episodes.filter((e) => e.available);
if (!e1 || !e2) throw new Error("fixture: Friends is not placed");
for (const e of [e1, e2]) for (const f of await k.files.versionsOf([e.id])) await setFile(f.id, 22 * MIN);

const prefs = {
  audioLanguages: ["de", "en"],
  subtitleLanguages: ["de"],
  subtitleMode: "foreign" as "off" | "forced" | "always" | "foreign",
};
const emitted: { type: string; subject: string; audience: string; data?: unknown }[] = [];
let clock = Date.parse("2026-11-24T20:00:00Z");
const state = createState({
  db: k.db,
  events: { emit: async (_tx, e) => void emitted.push(e) },
  catalog: k.catalog,
  profiles: { languages: async () => prefs },
  version: (id) => k.files.version(id),
  // video.markers, faked: only the German file has an intro.
  markers: async (v) =>
    v === deFile.id ? [{ kind: "intro" as const, startMs: 1000, endMs: 41000, source: "fingerprint" as const }] : [],
  now: () => clock,
});
const copies = await k.catalog.copies(viewer, GF);
const deCopy = copies.find((c) => c.audioLanguage === "de");
const itCopy = copies.find((c) => c.audioLanguage === "it");
const progress = (file: { id: string }, positionMs: number, durationMs: number, edition: string | null = null) =>
  state.progress(pr, GF, {
    positionMs,
    durationMs,
    versionId: file.id,
    edition,
    audioLang: "it",
    subtitle: null,
  });

test("resume rules (D5): same cut keeps the position, another cut maps by fraction and offers start over", () => {
  const s = { positionMs: 60 * MIN, durationMs: 120 * MIN, lastEdition: null, watched: false };
  expect(resumeOf(s, { durationMs: 122 * MIN, edition: null })).toEqual({
    positionMs: 60 * MIN,
    startOver: false,
    durationMs: s.durationMs,
  });
  expect(resumeOf(s, { durationMs: 150 * MIN, edition: null })).toEqual({
    positionMs: 75 * MIN,
    startOver: true,
    durationMs: 150 * MIN,
  });
  expect(resumeOf(s, { durationMs: 120 * MIN, edition: "Director's Cut" })).toEqual({
    positionMs: 60 * MIN,
    startOver: true,
    durationMs: 120 * MIN,
  });
  expect(resumeOf({ ...s, positionMs: 0 }, { durationMs: 1, edition: null })).toBeNull();
  expect(resumeOf({ ...s, watched: true }, { durationMs: 1, edition: null })).toBeNull();
});

test("progress rules: under 60 s is no resume, 90 % is watched once, an older write changes nothing", () => {
  const p = { durationMs: 100 * MIN, versionId: "mf_x", edition: null, audioLang: null, subtitle: null };
  expect(nextRow(undefined, { ...p, positionMs: 30_000 }, 1)?.row.positionMs).toBe(0);
  const done = nextRow(undefined, { ...p, positionMs: 91 * MIN }, 2);
  expect(done).toMatchObject({ finished: true, row: { watched: true, playCount: 1, positionMs: 0 } });
  if (!done) throw new Error("not finished");
  const again = nextRow({ profileId: "", itemId: "", ...done.row }, { ...p, positionMs: 95 * MIN }, 3);
  expect(again).toMatchObject({ finished: false, row: { playCount: 1 } });
  expect(nextRow({ profileId: "", itemId: "", ...done.row }, { ...p, positionMs: 5 * MIN }, 1)).toBeNull();
});

test("PLAY-7: a heartbeat or a session's end scrubbed past 90 % is a peek; played into it, or the offline queue, counts", () => {
  const p = { durationMs: 100 * MIN, versionId: "mf_x", edition: null, audioLang: null, subtitle: null };
  const at55 = nextRow(undefined, { ...p, positionMs: 55 * MIN }, 1);
  const old = { profileId: "", itemId: "", ...(at55?.row as NonNullable<typeof at55>["row"]) };
  const peek = nextRow(old, { ...p, positionMs: 97 * MIN }, 2, [], true);
  expect(peek).toMatchObject({ finished: false, row: { watched: false, playCount: 0, positionMs: 97 * MIN } });
  // Back to 55 %: the resume point follows, nothing was finished.
  const back = nextRow({ ...old, ...peek?.row }, { ...p, positionMs: 56 * MIN }, 3, [], true);
  expect(back?.row).toMatchObject({ watched: false, positionMs: 56 * MIN });
  // Played up to it: the heartbeat before stood close.
  const near = { ...old, positionMs: 89 * MIN };
  expect(nextRow(near, { ...p, positionMs: 90 * MIN }, 4, [], true)?.finished).toBe(true);
  // Closed right after the scrub: the session's end there is a peek too, the resume point stays (retest).
  expect(nextRow(old, { ...p, positionMs: 97 * MIN }, 4, [], true)?.finished).toBe(false);
  expect(nextRow(near, { ...p, positionMs: 97 * MIN }, 4, [], true)?.finished).toBe(true);
  // The offline queue there always counts.
  expect(nextRow(old, { ...p, positionMs: 97 * MIN }, 4)?.finished).toBe(true);
});

test("PLAY-8: watched at the credits start when the version has one in its second half, else at 90 %", () => {
  const credits = (startMs: number) => ({ kind: "credits" as const, startMs });
  expect(watchedAt(100 * MIN)).toBe(90 * MIN);
  expect(watchedAt(100 * MIN, [{ kind: "intro", startMs: 95 * MIN }, credits(85 * MIN)])).toBe(85 * MIN);
  // A misplaced credits marker in the first half, or one after 90 %, leaves the 90 % rule.
  expect(watchedAt(100 * MIN, [credits(10 * MIN)])).toBe(90 * MIN);
  expect(watchedAt(100 * MIN, [credits(95 * MIN)])).toBe(90 * MIN);
  expect(watchedAt(null, [credits(1)])).toBeNull();
  const p = { durationMs: 100 * MIN, versionId: "mf_x", edition: null, audioLang: null, subtitle: null };
  expect(nextRow(undefined, { ...p, positionMs: 84 * MIN }, 1, [credits(85 * MIN)])?.finished).toBe(false);
  expect(nextRow(undefined, { ...p, positionMs: 86 * MIN }, 1, [credits(85 * MIN)])).toMatchObject({
    finished: true,
    row: { watched: true, positionMs: 0 },
  });
});

test("a report under 60 s keeps a saved position: 0 after a saved 1:24 keeps 1:24 (W8b.1)", () => {
  const p = { durationMs: 100 * MIN, versionId: "mf_y", edition: null, audioLang: "de", subtitle: null };
  const old = {
    profileId: "",
    itemId: "",
    ...(nextRow(undefined, { ...p, versionId: "mf_x", positionMs: 84_000 }, 1)?.row as NonNullable<
      ReturnType<typeof nextRow>
    >["row"]),
  };
  expect(old.positionMs).toBe(84_000);
  const zero = nextRow(old, { ...p, positionMs: 0 }, 2);
  expect(zero?.row).toMatchObject({ positionMs: 84_000, lastFileId: "mf_x", audioLang: "de" });
  expect(nextRow(old, { ...p, positionMs: 30_000 }, 2)?.row.positionMs).toBe(84_000);
  // A real position, lower or higher, is saved.
  expect(nextRow(old, { ...p, positionMs: 70_000 }, 2)?.row.positionMs).toBe(70_000);
  expect(nextRow(old, { ...p, positionMs: 5 * MIN }, 2)?.row).toMatchObject({
    positionMs: 5 * MIN,
    lastFileId: "mf_y",
  });
});

test("acceptance: started in Italian on one client, resumes in German on another", async () => {
  await progress(itFile, 40 * MIN, 176 * MIN);
  expect(emitted.at(-1)).toEqual({ type: "play-state.updated", subject: GF, audience: me.person.id, data: {} });
  const screen = await state.player(viewer, pr, GF, deCopy?.id);
  expect(screen.defaults.copyId).toBe(deCopy?.id ?? "");
  expect(screen.resume).toMatchObject({ positionMs: 40 * MIN, startOver: false });
  expect(screen.copies.map((c) => c.audioLanguage)).toEqual(["de", "it"]);
  expect(screen.next).toBeNull();
  // The markers are those of the chosen copy's version (W6.11).
  expect(screen.markers).toEqual([{ kind: "intro", startMs: 1000, endMs: 41000, source: "fingerprint" }]);
  expect((await state.player(viewer, pr, GF, itCopy?.id)).markers).toEqual([]);
  // The German file turns out to be a longer cut: resume by fraction, offer start over.
  await setFile(deFile.id, 200 * MIN, "Extended");
  const longer = await state.player(viewer, pr, GF, deCopy?.id);
  expect(longer.resume).toMatchObject({ positionMs: Math.round((40 / 176) * 200 * MIN), startOver: true });
  await setFile(deFile.id, 175 * MIN);
});

test("forced subtitles always play: with subtitles off, and when the profile wants none", async () => {
  expect(itCopy && forcedOf(itCopy)).toEqual({ lang: "it", forced: true, hearingImpaired: false });
  for (const mode of ["off", "forced", "foreign"] as const) {
    prefs.subtitleMode = mode;
    // Italian audio is foreign to this profile, but it has no Italian or German full track wanted: the forced one.
    const d = await state.defaults(pr, GF, copies, itCopy?.id);
    expect(d.subtitle).toEqual({ lang: "it", forced: true, hearingImpaired: false });
  }
  // Track memory with subtitles off on Italian audio still gets the forced track.
  await state.remember(pr, GF, { audioLang: "it", subtitle: null });
  expect((await state.defaults(pr, GF, copies)).subtitle).toEqual({ lang: "it", forced: true, hearingImpaired: false });
  prefs.subtitleMode = "foreign";
  await k.db.db.delete(trackMemory);
});

test("defaults: track memory picks the copy, then the profile's languages", async () => {
  expect((await state.defaults(pr, GF, copies)).copyId).toBe(deCopy?.id ?? "");
  await state.remember(pr, GF, { audioLang: "it", subtitle: { lang: "it", forced: true, hearingImpaired: false } });
  expect(await state.defaults(pr, GF, copies)).toMatchObject({
    copyId: itCopy?.id ?? "",
    subtitle: { lang: "it", forced: true, hearingImpaired: false },
    audioLang: null,
  });
  // Memory for another audio says nothing about subtitles here: the profile rule (foreign → German) applies.
  const mem = { audioLang: "en", subtitle: null };
  const only = itCopy ? [itCopy] : [];
  expect(pickDefaults(only, mem, { ...prefs, subtitleLanguages: ["it"] })?.subtitle).toMatchObject({ forced: false });
  await k.db.db.delete(trackMemory);
});

test("defaults: the remembered sound counts when a present file has it, and that file plays", () => {
  const file = (id: string, audio: string[], missing = false) =>
    ({
      id,
      missingSince: missing ? new Date().toISOString() : null,
      streams: [
        ...audio.map((language, index) => ({ index, kind: "audio", language, forced: false, hearingImpaired: false })),
        { index: 9, kind: "subtitle", language: "en", forced: true, hearingImpaired: false },
      ],
    }) as unknown as NonNullable<typeof deCopy>["versions"][number];
  const copy = (versions: ReturnType<typeof file>[]) => ({ id: "cp_x", audioLanguage: "de", edition: null, versions });
  const mem = { audioLang: "en", subtitle: null };
  const off = { ...prefs, subtitleMode: "off" as const };
  // Best file has English: English, with its forced English subtitles.
  expect(pickDefaults([copy([file("a", ["de", "en"])])], mem, off)).toMatchObject({
    audioLang: "en",
    subtitle: { lang: "en", forced: true },
  });
  // Only a missing file has English: the start plays German, so no English forced subtitles.
  expect(pickDefaults([copy([file("gone", ["de", "en"], true), file("b", ["de"])])], mem, off)).toMatchObject({
    audioLang: null,
    subtitle: null,
    version: { id: "b" },
  });
  // Only a lesser version has English: the language beats the resolution, so it plays, in English.
  expect(pickDefaults([copy([file("b", ["de"]), file("c", ["de", "en"])])], mem, off)).toMatchObject({
    audioLang: "en",
    subtitle: { lang: "en", forced: true },
    version: { id: "c" },
  });
  // No memory: the best file.
  expect(pickDefaults([copy([file("b", ["de"]), file("c", ["de", "en"])])], undefined, off)).toMatchObject({
    audioLang: null,
    version: { id: "b" },
  });
});

test("watched at 90 % counts one play; PUT checks the version and ignores an older write", async () => {
  clock += MIN;
  await progress(itFile, 170 * MIN, 176 * MIN);
  await progress(itFile, 175 * MIN, 176 * MIN);
  const s = await state.get(pr, GF);
  expect(s).toMatchObject({ watched: true, playCount: 1, positionMs: 0, versionId: itFile.id });
  expect((await k.db.db.select().from(playEvent)).length).toBe(1);
  expect((await state.player(viewer, pr, GF)).resume).toBeNull();

  const old = new Date(clock - 3600_000).toISOString();
  expect(await state.put(pr, GF, { positionMs: 20 * MIN, versionId: deFile.id, at: old })).toMatchObject({
    positionMs: 0,
    watched: true,
  });
  clock += MIN;
  expect(await state.put(pr, GF, { positionMs: 20 * MIN, versionId: deFile.id })).toMatchObject({
    positionMs: 20 * MIN,
    durationMs: 175 * MIN,
    audioLang: "it",
  });
  // A client clock far ahead (offline queue from a TV set to 2100) is capped at now: a heartbeat after it still counts.
  clock += MIN;
  await state.put(pr, GF, { positionMs: 30 * MIN, versionId: deFile.id, at: "2100-01-01T00:00:00Z" });
  clock += MIN;
  expect(await state.put(pr, GF, { positionMs: 40 * MIN, versionId: deFile.id })).toMatchObject({
    positionMs: 40 * MIN,
  });
  // W8b.1: a heartbeat from 0 (a player whose resume seek had not landed) keeps the saved position.
  clock += MIN;
  expect(await state.put(pr, GF, { positionMs: 0, versionId: deFile.id })).toMatchObject({ positionMs: 40 * MIN });
  const err = await state.put(pr, GF, { positionMs: 1, versionId: "mf_none" }).catch((e) => e);
  expect(err).toBeInstanceOf(Problem);
  expect((err as Problem).def.code).toBe("state.version-mismatch");
});

test("mark watched by item and by title; unwatched clears the position", async () => {
  expect(await state.markItem(pr, GF, false)).toMatchObject({ watched: false, positionMs: 0, finishedAt: null });
  expect(await state.markTitle(pr, FRIENDS, true, 1)).toBe(2);
  expect(await state.markTitle(pr, FRIENDS, true)).toBe(0);
  expect(await state.markTitle(pr, FRIENDS, false)).toBe(2);
  expect((await state.get(pr, e1.id)).playCount).toBe(1);
});

test("mark a season up to an episode (Staffel bis hier); upTo needs a season", async () => {
  expect(await state.markTitle(pr, FRIENDS, true, 1, 1)).toBe(1);
  expect((await state.get(pr, e1.id)).watched).toBe(true);
  expect((await state.get(pr, e2.id)).watched).toBe(false);
  expect(await state.markTitle(pr, FRIENDS, true, 1, 2)).toBe(1);
  expect((await state.get(pr, e2.id)).watched).toBe(true);
  expect(await state.markTitle(pr, FRIENDS, true, 2, 9)).toBe(0);
  expect(await state.markTitle(pr, FRIENDS, false, 1, 1)).toBe(1);
  expect((await state.get(pr, e2.id)).watched).toBe(true);
  const err = await state.markTitle(pr, FRIENDS, true, undefined, 2).catch((e) => e);
  expect((err as Problem).def.code).toBe("server.invalid-input");
  await state.markTitle(pr, FRIENDS, false);
});

test("next up: started first, then the next episode of a series watched lately", async () => {
  clock += MIN;
  await progress(itFile, 30 * MIN, 176 * MIN);
  clock += MIN;
  const ep = (e: { id: string }, positionMs: number) =>
    state.progress(pr, e.id, {
      positionMs,
      durationMs: 22 * MIN,
      versionId: "mf_x",
      edition: null,
      audioLang: "it",
      subtitle: null,
    });
  await ep(e1, 21 * MIN);
  let up = await state.nextUp(viewer, pr, 20);
  expect(up.map((u) => [u.item.id, u.reason])).toEqual([
    [GF, "resume"],
    [e2.id, "next"],
  ]);
  expect(up[0]).toMatchObject({ titleName: "Der Pate", positionMs: 30 * MIN, durationMs: 176 * MIN });
  // One title's entry only (the title screen's play button), past entries of other titles.
  expect((await state.nextUp(viewer, pr, 1, e1.titleId)).map((u) => [u.item.id, u.reason])).toEqual([[e2.id, "next"]]);
  expect((await state.nextUp(viewer, pr, 1, up[0]?.item.titleId)).map((u) => u.item.id)).toEqual([GF]);
  // Starting the next episode moves it to resume, once.
  clock += MIN;
  await ep(e2, 5 * MIN);
  up = await state.nextUp(viewer, pr, 20);
  expect(up.map((u) => [u.item.id, u.reason])).toEqual([
    [e2.id, "resume"],
    [GF, "resume"],
  ]);
  // "Aus Weiterschauen entfernen": the started episode is not replaced by itself as the series' next one, the film
  // goes too; both keep their positions, and the next play brings each back.
  await state.hide(pr, e2.id);
  expect((await state.nextUp(viewer, pr, 20)).map((u) => u.item.id)).toEqual([GF]);
  await state.hide(pr, GF);
  expect(await state.nextUp(viewer, pr, 20)).toEqual([]);
  expect((await state.get(pr, GF)).positionMs).toBe(30 * MIN);
  clock += MIN;
  await ep(e2, 6 * MIN);
  clock += MIN;
  await progress(itFile, 31 * MIN, 176 * MIN);
  expect((await state.nextUp(viewer, pr, 20)).map((u) => u.item.id)).toEqual([GF, e2.id]);
  expect((await state.player(viewer, pr, e1.id)).next?.id).toBe(e2.id);
  // Past 60 days the series drops out.
  await ep(e2, 21 * MIN);
  clock += 61 * 24 * 3600_000;
  expect((await state.nextUp(viewer, pr, 20)).map((u) => u.item.id)).toEqual([GF]);
});

test("next up after a season mark: the episode after the last one marked, they all finish in one moment", async () => {
  // For this test season 1 also has an episode 0. Both orders of writing: the order in the table must not decide.
  const [second] = await k.db.db.select().from(item).where(eq(item.id, e2.id));
  if (!second) throw new Error("fixture: the second episode is gone");
  await k.db.db.insert(item).values({ ...second, id: "it_zero", number: 0 });
  for (const ids of [
    ["it_zero", e1.id],
    [e1.id, "it_zero"],
  ]) {
    await k.db.db.delete(playState);
    clock += MIN;
    for (const id of ids) await state.markItem(pr, id, true);
    expect((await state.nextUp(viewer, pr, 1, FRIENDS)).map((u) => u.item.id)).toEqual([e2.id]);
  }
  await k.db.db.delete(playState);
  await k.db.db.delete(item).where(eq(item.id, "it_zero"));
});

test("the player screen fits the file the start plays: a picked copy's own file, not the remembered sound's", async () => {
  // The German copy also holds a longer English file without the intro; the remembered sound is English.
  const deV = deCopy?.versions[0];
  if (!deCopy || !deV) throw new Error("fixture: no German copy");
  const enV = {
    ...deV,
    id: itFile.id,
    durationMs: 200 * MIN,
    streams: deV.streams.map((s) => (s.kind === "audio" ? { ...s, language: "en" } : s)),
  };
  const both = { ...deCopy, versions: [deV, enV] };
  const st = createState({
    db: k.db,
    events: { emit: async () => {} },
    catalog: {
      items: (v, ids) => k.catalog.items(v, ids),
      copies: async () => [both, ...copies.filter((c) => c.id !== deCopy.id)],
    },
    profiles: { languages: async () => prefs },
    version: (id) => k.files.version(id),
    markers: async (v) =>
      v === deFile.id ? [{ kind: "intro" as const, startMs: 1000, endMs: 41000, source: "fingerprint" as const }] : [],
    now: () => clock,
  });
  await progress(deFile, 40 * MIN, 175 * MIN);
  await st.remember(pr, GF, { audioLang: "en", subtitle: null });
  // No pick: the English file plays, so its runtime and (no) markers.
  const remembered = await st.player(viewer, pr, GF, deCopy.id);
  expect(remembered.markers).toEqual([]);
  expect(remembered.resume?.startOver).toBe(true);
  // A tapped row (chosen) or the error screen's copy (once) plays the German file in German: its resume and intro.
  for (const pick of ["chosen", "once"] as const) {
    const s = await st.player(viewer, pr, GF, deCopy.id, pick);
    expect(s.resume).toMatchObject({ positionMs: 40 * MIN, startOver: false });
    expect(s.markers).toEqual([{ kind: "intro", startMs: 1000, endMs: 41000, source: "fingerprint" }]);
  }
  await k.db.db.delete(trackMemory).where(eq(trackMemory.profileId, pr));
});

test("PLAY-8: a heartbeat past the version's credits start marks the episode watched (markers from video.markers)", async () => {
  const asked: string[] = [];
  const st = createState({
    db: k.db,
    events: { emit: async () => {} },
    catalog: k.catalog,
    profiles: { languages: async () => prefs },
    version: (id) => k.files.version(id),
    markers: async (v) => {
      asked.push(v);
      return [{ kind: "credits" as const, startMs: 19 * MIN, endMs: 22 * MIN, source: "fingerprint" as const }];
    },
    now: () => clock,
  });
  const at = (positionMs: number) =>
    st.progress(pr, e2.id, {
      positionMs,
      durationMs: 22 * MIN,
      versionId: "mf_cr",
      edition: null,
      audioLang: null,
      subtitle: null,
    });
  await st.markItem(pr, e2.id, false);
  clock += MIN;
  await at(5 * MIN);
  expect(asked).toEqual([]); // the first half asks video.markers nothing
  clock += MIN;
  expect((await at(18 * MIN)).watched).toBe(false);
  clock += MIN;
  expect(await at(19 * MIN + 5000)).toMatchObject({ watched: true, positionMs: 0 });
  expect(asked).toEqual(["mf_cr", "mf_cr"]);
});

test("PLAY-8: a failing markers lookup keeps the heartbeat's position; the 90 % rule decides", async () => {
  const st = createState({
    db: k.db,
    events: { emit: async () => {} },
    catalog: k.catalog,
    profiles: { languages: async () => prefs },
    version: (id) => k.files.version(id),
    markers: async () => {
      throw new Error("markers down");
    },
    now: () => clock,
  });
  const p = { durationMs: 22 * MIN, versionId: "mf_cr", edition: null, audioLang: null, subtitle: null };
  await st.markItem(pr, e2.id, false);
  clock += MIN;
  expect((await st.progress(pr, e2.id, { ...p, positionMs: 15 * MIN })).positionMs).toBe(15 * MIN);
  clock += MIN;
  expect((await st.progress(pr, e2.id, { ...p, positionMs: 21 * MIN })).watched).toBe(true);
  await st.markItem(pr, e2.id, false);
});

test("live progress: a heartbeat emits at most every 30 s per item, with its device; stop and watched at once", async () => {
  const sent: { type: string; subject: string; audience: string; data?: unknown }[] = [];
  const st = createState({
    db: k.db,
    events: { emit: async (_tx, e) => void sent.push(e) },
    catalog: k.catalog,
    profiles: { languages: async () => prefs },
    version: (id) => k.files.version(id),
    now: () => clock,
  });
  const p = { durationMs: 22 * MIN, versionId: "mf_live", edition: null, audioLang: null, subtitle: null };
  const beat = (it: string, positionMs: number) =>
    st.progress(pr, it, { ...p, positionMs }, { heartbeat: true, origin: "ss_tv" });
  await st.markItem(pr, e2.id, false);
  sent.length = 0;
  clock += MIN;
  await beat(e2.id, 2 * MIN);
  expect(sent).toEqual([
    { type: "play-state.updated", subject: e2.id, audience: me.person.id, data: { origin: "ss_tv" } },
  ]);
  clock += 10_000;
  await beat(e2.id, 2 * MIN + 10_000);
  clock += 10_000;
  await beat(e2.id, 2 * MIN + 20_000);
  expect(sent.length).toBe(1);
  // Another item has its own window; the row is still saved while the event waits.
  await beat(e1.id, 3 * MIN);
  expect(sent.length).toBe(2);
  expect((await st.get(pr, e2.id)).positionMs).toBe(2 * MIN + 20_000);
  clock += 10_000;
  await beat(e2.id, 2 * MIN + 30_000);
  expect(sent.length).toBe(3);
  // The end of the session (no heartbeat) and finishing are news at once.
  clock += 1000;
  await st.progress(pr, e2.id, { ...p, positionMs: 2 * MIN + 31_000 }, { origin: "ss_tv" });
  clock += 1000;
  await beat(e2.id, 18 * MIN); // played up to the end (PLAY-7), inside the 30 s window: no news
  clock += 1000;
  await beat(e2.id, 21 * MIN);
  expect(sent.map((e) => e.data)).toEqual([
    { origin: "ss_tv" },
    { origin: "ss_tv" },
    { origin: "ss_tv" },
    { origin: "ss_tv" },
    { origin: "ss_tv" },
  ]);
  expect((await st.get(pr, e2.id)).watched).toBe(true);
  await st.markItem(pr, e2.id, false);
  await st.markItem(pr, e1.id, false);
});

test("two finishing heartbeats at once count one play", async () => {
  await state.markItem(pr, e2.id, false);
  const before = (await state.get(pr, e2.id)).playCount;
  const events = async () => (await k.db.db.select().from(playEvent).where(eq(playEvent.itemId, e2.id))).length;
  const eventsBefore = await events();
  clock += MIN;
  const finish = () =>
    state.progress(pr, e2.id, {
      positionMs: 21 * MIN,
      durationMs: 22 * MIN,
      versionId: "mf_x",
      edition: null,
      audioLang: "it",
      subtitle: null,
    });
  await Promise.all([finish(), finish(), finish()]);
  expect((await state.get(pr, e2.id)).playCount).toBe(before + 1);
  expect(await events()).toBe(eventsBefore + 1);
});

test("version pick: remembered per profile and title, replaced by a new pick, Automatic again with null", async () => {
  const ti = "ti_versionpick001";
  expect(await state.pickedVersion(pr, ti)).toBeNull();
  await state.pickVersion(pr, ti, deFile.id);
  expect(await state.pickedVersion(pr, ti)).toBe(deFile.id);
  await state.pickVersion(pr, ti, itFile.id);
  expect(await state.pickedVersion(pr, ti)).toBe(itFile.id);
  // Apart from the track memory: a version pick says nothing about the sound or the subtitle.
  expect(await state.remembered(pr, ti)).toBeNull();
  await state.pickVersion(pr, ti, null);
  expect(await state.pickedVersion(pr, ti)).toBeNull();
});
