// A person's levelling, gapless and crossfade choice: defaults, a partial change, and the gain a stream answer carries.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { person } from "@catodi/identity";
import { createLogger } from "@catodi/kernel";
import { createShare, shareKey } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { createPrefs, DEFAULT_PREFS } from "./prefs.ts";
import { musicPlaybackPref } from "./schema.ts";
import { createStreams } from "./stream.ts";
import { fakeTracks, me, track } from "./testing.ts";

const db = await testDb({ person, musicPlaybackPref });
const dir = mkdtempSync(join(tmpdir(), "catodi-prefs-"));
afterAll(async () => {
  await db.drop();
  rmSync(dir, { recursive: true, force: true });
});
const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
await db.db.insert(person).values({ id: ANN, name: "Anna", language: "de", createdAt: new Date() });
const prefs = createPrefs(db);
const T1 = "tr_aaaaaaaaaaaaaaaa";
const streams = createStreams({
  share: createShare(shareKey(dir)),
  log: createLogger("error", () => {}),
  address: () => "10.0.0.1",
  levelling: prefs.levelling,
});
streams.useTracks(fakeTracks([track(T1, join(dir, "x.flac"), { rgTrackGain: -5, rgAlbumGain: -2 })]));

test("album levelling, gapless and no crossfade until the person changes them; a change keeps the others", async () => {
  expect(await prefs.get(ANN)).toEqual(DEFAULT_PREFS);
  expect(DEFAULT_PREFS.crossfade).toBe(0);
  expect(await prefs.update(ANN, { gapless: false })).toEqual({ levelling: "album", gapless: false, crossfade: 0 });
  expect(await prefs.update(ANN, { levelling: "track" })).toEqual({ levelling: "track", gapless: false, crossfade: 0 });
  expect(await prefs.update(ANN, { crossfade: 6 })).toEqual({ levelling: "track", gapless: false, crossfade: 6 });
  expect(await prefs.get(ANN)).toEqual({ levelling: "track", gapless: false, crossfade: 6 });
});

test("the stream answer carries the gain of the person's mode", async () => {
  const m = me(ANN);
  await prefs.update(ANN, { levelling: "track" });
  expect((await streams.stream(m, { trackId: T1, format: "original" })).gainDb).toBe(-5);
  await prefs.update(ANN, { levelling: "album" });
  expect((await streams.stream(m, { trackId: T1, format: "original" })).gainDb).toBe(-2);
  await prefs.update(ANN, { levelling: "off" });
  expect((await streams.stream(m, { trackId: T1, format: "original" })).gainDb).toBeNull();
});
