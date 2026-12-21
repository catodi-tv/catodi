import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AudioStatus } from "expo-audio";
import { preload } from "./gapless.ts";
import { type ExpoPlayer, NativeAudio } from "./native-audio.ts";

/** A fake expo-audio player: records calls; `say` sends a status and `remote` a lock-screen next/previous as the
 * native side would. */
function rig(os: "ios" | "android" = "android", now: () => number = () => 0) {
  const calls: string[] = [];
  let listener: (s: AudioStatus) => void = () => {};
  let remote: (e: { next: boolean }) => void = () => {};
  let lockOptions: unknown;
  const fake: ExpoPlayer = {
    volume: 1,
    play: () => void calls.push("play"),
    pause: () => void calls.push("pause"),
    replace: (s) => void calls.push(`replace ${typeof s === "object" && s ? s.uri : s}`),
    seekTo: async (t) => void calls.push(`seek ${t}`),
    setPlaybackRate: (r) => void calls.push(`rate ${r}`),
    setActiveForLockScreen: (on, m, o) => {
      lockOptions = o;
      calls.push(`lock ${on} ${m?.title}`);
    },
    updateLockScreenMetadata: (m) => void calls.push(`meta ${m.title}`),
    release: () => void calls.push("release"),
    addListener: ((e: string, fn: never) => {
      if (e === "remoteTrack") remote = fn;
      else listener = fn;
      return { remove: () => void calls.push(`unsubscribe ${e}`) };
    }) as ExpoPlayer["addListener"],
  };
  const a = new NativeAudio(() => fake, os, now);
  const events: string[] = [];
  for (const k of [
    "timeupdate",
    "ended",
    "play",
    "pause",
    "loadedmetadata",
    "nexttrack",
    "previoustrack",
    "error",
  ] as const)
    a.addEventListener(k, () => events.push(k));
  // Every status says where it is: a stale one sits at the old track's place, never the new one's by default.
  const say = (s: Partial<AudioStatus> & { currentTime: number }) =>
    listener({
      duration: 0,
      playing: false,
      didJustFinish: false,
      playbackState: "buffering",
      error: null,
      // As Android sends it: loaded when ready, and still when ended.
      isLoaded: s.playbackState === "ready" || s.playbackState === "ended",
      isBuffering: s.playbackState === "buffering",
      ...s,
    } as AudioStatus);
  return { a, fake, calls, events, say, remote: (next: boolean) => remote({ next }), lock: () => lockOptions };
}

test("play flips paused at once and says play; the button does not wait for the native side", async () => {
  const { a, calls, events } = rig();
  a.src = "http://h/s/t.mp3";
  expect(calls).toEqual(["pause", "replace http://h/s/t.mp3"]);
  expect(a.src).toBe("http://h/s/t.mp3");
  expect(a.paused).toBe(true);
  await a.play();
  expect(a.paused).toBe(false);
  expect(events).toEqual(["play"]);
  a.pause();
  expect(a.paused).toBe(true);
  expect(events).toEqual(["play", "pause"]);
});

test("play without a source fails like an element", async () => {
  const { a } = rig();
  await expect(a.play()).rejects.toThrow();
});

test("the old source's 'ready, not playing' after a change is not a pause, nor its length the new one's", async () => {
  const { a, events, say } = rig();
  a.src = "u1";
  void a.play();
  // The pause before the replace, sent late: still about the old track, at its place.
  say({ playbackState: "ready", playing: false, duration: 300, currentTime: 120 });
  expect(a.paused).toBe(false);
  expect(events).toEqual(["play"]);
  say({ playbackState: "buffering", playing: true, duration: 0, currentTime: 0 });
  say({ playbackState: "ready", playing: true, duration: 180, currentTime: 0.25 });
  expect(a.duration).toBe(180);
  expect(events).toEqual(["play", "loadedmetadata", "timeupdate"]);
});

test("Android: a tick already sent and the pause, both about the old track, do not give it the old length", async () => {
  const { a, events, say } = rig();
  a.src = "u0";
  void a.play();
  say({ playbackState: "buffering", playing: true, currentTime: 0 });
  say({ playbackState: "ready", playing: true, duration: 300, currentTime: 120 });
  a.src = "u1";
  void a.play();
  say({ playbackState: "ready", playing: true, duration: 300, currentTime: 120.25 }); // emitted before the change
  say({ playbackState: "ready", playing: false, duration: 300, currentTime: 120.25 }); // the pause before the replace
  say({ playbackState: "buffering", playing: true, duration: 0, currentTime: 0 });
  say({ playbackState: "ready", playing: true, duration: 180, currentTime: 0.25 });
  expect(a.duration).toBe(180);
  expect(a.paused).toBe(false);
  expect(events.filter((e) => e === "pause")).toEqual([]);
});

test("Android: next pressed 0.4 s into a track: its pause, near 0, does not give the new track its length", async () => {
  const { a, events, say } = rig();
  a.src = "u0";
  void a.play();
  say({ playbackState: "buffering", playing: true, currentTime: 0 });
  say({ playbackState: "ready", playing: true, duration: 300, currentTime: 0.4 });
  a.src = "u1";
  void a.play();
  say({ playbackState: "ready", playing: false, duration: 300, currentTime: 0.4 }); // the pause before the replace
  say({ playbackState: "buffering", playing: true, duration: 0, currentTime: 0 });
  say({ playbackState: "ready", playing: true, duration: 180, currentTime: 0.25 });
  expect(a.duration).toBe(180);
  expect(events.filter((e) => e === "loadedmetadata")).toHaveLength(2);
});

test("a 'not playing' before the player started is stale; once it played, it is the system pausing", async () => {
  const { a, events, say } = rig();
  a.src = "u1";
  say({ playbackState: "buffering", currentTime: 0 });
  void a.play();
  say({ playbackState: "ready", playing: false, currentTime: 0 });
  expect(a.paused).toBe(false);
  say({ playbackState: "ready", playing: true, currentTime: 1 });
  say({ playbackState: "ready", playing: false, currentTime: 1 });
  expect(a.paused).toBe(true);
  expect(events).toEqual(["play", "timeupdate", "pause"]);
  // The lock screen's play.
  say({ playbackState: "ready", playing: true, currentTime: 1 });
  expect(a.paused).toBe(false);
  expect(events.at(-1)).toBe("play");
});

// iOS as expo-audio 58 sends it: `playbackState` is the player's ("readyToPlay" once it ever was), a new source sends
// no "not loaded", only one "loaded" once its item is ready; while playing, ticks; a seek or a stall is "waiting".
const IOS = { playbackState: "readyToPlay", isLoaded: true, isBuffering: false, timeControlStatus: "paused" };
const IOS_PLAYING = { ...IOS, playing: true, timeControlStatus: "playing" };
const IOS_WAITING = { ...IOS, isBuffering: true, timeControlStatus: "waitingToPlayAtSpecifiedRate" };

test("iOS: a source set while paused (the sleep timer's next track) still gets its events once played", async () => {
  const { a, events, say } = rig("ios");
  a.src = "u1";
  say({ ...IOS, duration: 180, currentTime: 0 }); // its item is ready: the only status until it plays
  void a.play();
  say({ ...IOS_PLAYING, duration: 180, currentTime: 0.25 });
  say({ ...IOS, didJustFinish: true, duration: 180, currentTime: 180 });
  // The ready item's length comes at once, before play: the player knows it while paused.
  expect(events).toEqual(["loadedmetadata", "play", "timeupdate", "timeupdate", "pause", "ended"]);
});

test("iOS: a source change while playing: old ticks skipped, the new item's own status and ticks taken", async () => {
  const { a, events, say } = rig("ios");
  a.src = "u0";
  say({ ...IOS, duration: 300, currentTime: 0 });
  void a.play();
  say({ ...IOS_PLAYING, duration: 300, currentTime: 120 });
  a.src = "u1";
  void a.play();
  say({ ...IOS_PLAYING, duration: 300, currentTime: 120.25 }); // a tick sent before the change
  say({ ...IOS, duration: 300, currentTime: 120.3 }); // the pause's tick, still on the old item
  say({ ...IOS, duration: 180, currentTime: 0 }); // the new item is ready: no "not loaded" came before it
  say({ ...IOS_PLAYING, duration: 180, currentTime: 0.25 });
  expect(a.duration).toBe(180);
  expect(a.currentTime).toBe(0.25);
  expect(a.paused).toBe(false);
  expect(events.slice(events.lastIndexOf("play"))).toEqual(["play", "loadedmetadata", "timeupdate"]);
});

test("iOS: a system pause is loaded, not playing and not waiting: a pause", async () => {
  const { a, events, say } = rig("ios");
  a.src = "u1";
  say({ ...IOS, duration: 180, currentTime: 0 });
  void a.play();
  say({ ...IOS_PLAYING, duration: 180, currentTime: 1 });
  say({ ...IOS, duration: 180, currentTime: 1 });
  expect(a.paused).toBe(true);
  expect(events).toEqual(["loadedmetadata", "play", "timeupdate", "pause"]);
});

test("iOS: a seek or a stall while playing waits to play and is no pause", async () => {
  const { a, events, say } = rig("ios");
  a.src = "u1";
  say({ ...IOS, duration: 180, currentTime: 0 });
  void a.play();
  say({ ...IOS_PLAYING, duration: 180, currentTime: 1 });
  a.currentTime = 90;
  say({ ...IOS_WAITING, duration: 180, currentTime: 90 }); // the seek
  say({ ...IOS_PLAYING, duration: 180, currentTime: 90.25 });
  say({ ...IOS_WAITING, duration: 180, currentTime: 95 }); // a stall
  expect(a.paused).toBe(false);
  expect(events).not.toContain("pause");
  say({ ...IOS_PLAYING, duration: 180, currentTime: 95.25 });
  expect(a.paused).toBe(false);
});

test("a failed stream pauses, so the button shows play again", async () => {
  const { a, events, say } = rig();
  a.src = "u1";
  void a.play();
  say({ playbackState: "idle", error: "Source error", currentTime: 0 });
  say({ playbackState: "idle", error: "Source error", currentTime: 0 });
  expect(a.paused).toBe(true);
  // The error once per source, so the player skips one item, not two.
  expect(events).toEqual(["play", "pause", "error"]);
});

test("the end comes once: pause, then ended; a later play starts over", async () => {
  const { a, calls, events, say } = rig();
  a.src = "u1";
  say({ playbackState: "buffering", currentTime: 0 });
  void a.play();
  say({ playbackState: "ready", playing: true, duration: 3, currentTime: 2.9 });
  say({ playbackState: "ended", playing: false, didJustFinish: true, duration: 3, currentTime: 3 });
  say({ playbackState: "ended", playing: false, didJustFinish: true, duration: 3, currentTime: 3 });
  expect(a.ended).toBe(true);
  expect(a.paused).toBe(true);
  expect(events.filter((e) => e === "ended")).toHaveLength(1);
  expect(events.slice(-2)).toEqual(["pause", "ended"]);
  calls.length = 0;
  void a.play();
  expect(a.ended).toBe(false);
  expect(a.currentTime).toBe(0);
  expect(calls).toEqual(["seek 0", "play"]);
});

test("timeupdate follows the position while playing; a seek goes through seekTo and is read back at once", () => {
  const { a, calls, events, say } = rig();
  a.src = "u1";
  say({ playbackState: "buffering", currentTime: 0 });
  void a.play();
  say({ playbackState: "ready", playing: true, currentTime: 1 });
  say({ playbackState: "ready", playing: true, currentTime: 1.25 });
  say({ playbackState: "ready", playing: true, currentTime: 1.25 });
  expect(events.filter((e) => e === "timeupdate")).toHaveLength(2);
  a.currentTime = 42;
  expect(a.currentTime).toBe(42);
  expect(calls.at(-1)).toBe("seek 42");
});

test("volume reaches the player (sleep fade, levelling)", () => {
  const { a, fake } = rig();
  a.volume = 0.3;
  expect(fake.volume).toBe(0.3);
  expect(a.volume).toBe(0.3);
});

test("the lock screen is taken once, then only its metadata changes", () => {
  const { a, calls } = rig();
  a.nowPlaying({ title: "One" });
  a.nowPlaying({ title: "Two" });
  expect(calls).toEqual(["lock true One", "meta Two"]);
});

test("a cast leaves the lock screen; the hand-back's reload (a failed speaker switch too) takes it again", () => {
  const { a, calls } = rig();
  a.nowPlaying({ title: "One" });
  a.leaveLockScreen();
  a.leaveLockScreen();
  a.nowPlaying({ title: "One" });
  expect(calls).toEqual(["lock true One", "lock false undefined", "lock true One"]);
});

test("MUSIC-31: the lock screen shows next and previous, and pressing them asks the app's queue", async () => {
  const { a, calls, events, remote, lock } = rig();
  a.src = "u1";
  await a.play();
  a.nowPlaying({ title: "One" });
  expect(lock()).toMatchObject({ showNextTrack: true, showPreviousTrack: true });
  calls.length = 0;
  events.length = 0;
  remote(true);
  remote(false);
  // Only events: the provider's next()/previous() pick the track; the engine itself changes nothing.
  expect(events).toEqual(["nexttrack", "previoustrack"]);
  expect(calls).toEqual([]);
  expect(a.src).toBe("u1");
});

test("removing the source pauses and clears it", async () => {
  const { a, calls } = rig();
  a.src = "u1";
  await a.play();
  a.removeAttribute("src");
  expect(a.src).toBe("");
  expect(a.paused).toBe(true);
  expect(calls.slice(-2)).toEqual(["pause", "replace null"]);
});

test("iOS: a pause during a stall (paused, buffer still empty) is a pause", async () => {
  const { a, events, say } = rig("ios");
  a.src = "u1";
  say({ ...IOS, duration: 180, currentTime: 0 });
  void a.play();
  say({ ...IOS_PLAYING, duration: 180, currentTime: 1 });
  say({ ...IOS_WAITING, duration: 180, currentTime: 5 }); // the stall
  expect(a.paused).toBe(false);
  say({ ...IOS, isBuffering: true, duration: 180, currentTime: 5 }); // the lock screen's pause, buffer still empty
  expect(a.paused).toBe(true);
  expect(events.at(-1)).toBe("pause");
});

test("release stops, unsubscribes and frees the native player, once", async () => {
  const { a, calls, events, say } = rig();
  a.src = "u1";
  await a.play();
  calls.length = 0;
  a.release();
  expect(calls).toEqual([
    "pause",
    "replace null",
    "unsubscribe playbackStatusUpdate",
    "unsubscribe remoteTrack",
    "release",
  ]);
  expect(a.paused).toBe(true);
  a.release();
  expect(calls).toHaveLength(5);
  const before = events.length;
  say({ playbackState: "ready", playing: true, currentTime: 3 });
  expect(events).toHaveLength(before);
});

// The engine leans on patches/expo-audio@58.0.12.patch (root patchedDependencies); an expo-audio update must carry it
// over. These read the installed module's sources, so a lost patch fails here rather than only on a phone.
const expoAudio = (file: string) =>
  readFileSync(join(dirname(require.resolve("expo-audio/package.json")), file), "utf8");

test("MUSIC-31 patch: the single player sends lock-screen next/previous to JS and media keys reach it", () => {
  const player = expoAudio("android/src/main/java/expo/modules/audio/AudioPlayer.kt");
  expect(player).toContain('override fun nextTrack() = emit("remoteTrack", mapOf("next" to true))');
  expect(player).toContain('override fun previousTrack() = emit("remoteTrack", mapOf("next" to false))');
  const service = expoAudio("android/src/main/java/expo/modules/audio/service/AudioControlsService.kt");
  expect(service).toContain("override fun seekToNext() = if (playable.supportsNextTrack) playable.nextTrack()");
  expect(expoAudio("ios/AudioPlayer.swift")).toContain('emit(event: "remoteTrack", payload: payload)');
  // expo-audio ships a prebuilt module (local-maven-repo, iOS prebuilds): only a build from source has the patch.
  const app = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8"));
  expect(app.expo.autolinking.buildFromSource).toContain("expo-audio");
});

test("MUSIC-34 patch: the lock-screen session hears every player event, so a paused seek moves its position", () => {
  const src = expoAudio("android/src/main/java/expo/modules/audio/service/MetadataInjectingPlayer.kt");
  // Kotlin's `by` skips Java default methods: with it the session never heard onPositionDiscontinuity.
  expect(src).not.toContain("Player.Listener by listener");
  expect(src).toContain("listener.onPositionDiscontinuity(old, new, reason)");
  expect(src).toContain("listener.onPlaybackStateChanged(playbackState)");
});

test("MU-2: a spare told 'loaded' while paused has data to hand over; a failed one has an error", () => {
  const { a, say } = rig();
  a.src = "u2";
  expect(a.readyState).toBe(0);
  expect(a.error).toBeNull();
  say({ playbackState: "buffering", currentTime: 0 });
  say({ playbackState: "ready", duration: 200, currentTime: 0 });
  expect(a.readyState).toBe(4);
  a.src = "u3";
  expect(a.readyState).toBe(0);
  say({ playbackState: "buffering", currentTime: 0 });
  say({ playbackState: "idle", error: "boom", currentTime: 0 } as never);
  expect(a.error).not.toBeNull();
  expect(a.readyState).toBe(0);
});

test("MU-2: the position runs on by the clock between status ticks while playing, and stops with a pause", async () => {
  let now = 1000;
  const { a, say } = rig("android", () => now);
  a.src = "u1";
  say({ playbackState: "buffering", currentTime: 0 });
  await a.play();
  say({ playbackState: "ready", playing: true, duration: 200, currentTime: 199 });
  now += 200;
  expect(a.currentTime).toBeCloseTo(199.2, 6);
  // Never past the end.
  now += 5000;
  expect(a.currentTime).toBe(200);
  // A seek is read back as asked until the player says where it is.
  a.currentTime = 50;
  now += 300;
  expect(a.currentTime).toBe(50);
  say({ playbackState: "ready", playing: true, duration: 200, currentTime: 50.1 });
  now += 100;
  expect(a.currentTime).toBeCloseTo(50.2, 6);
  a.pause();
  now += 1000;
  expect(a.currentTime).toBeCloseTo(50.2, 6);
});

test("MU-2: the lock screen moves to the new player; the old one forgets it without clearing the new one's", () => {
  const one = rig("ios");
  const two = rig("ios");
  one.a.nowPlaying({ title: "One" });
  two.a.nowPlaying({ title: "Two" });
  one.a.yieldLockScreen();
  // A cast's leave on the old one tells the native side nothing (iOS would clear whichever is active).
  one.a.leaveLockScreen();
  expect(one.calls).toEqual(["lock true One"]);
  expect(two.calls).toEqual(["lock true Two"]);
  // Back to the first at the next track: it takes the lock screen afresh.
  one.a.nowPlaying({ title: "Three" });
  expect(one.calls.at(-1)).toBe("lock true Three");
});

test("MU-2 patch: one notification id for every player, kept across a hand-over", () => {
  const service = expoAudio("android/src/main/java/expo/modules/audio/service/AudioControlsService.kt");
  expect(service).toContain("get() = CHANNEL_ID.hashCode()");
  expect(service).toContain("if (playable == null) hideNotification()");
});

test("MU-2: a spare holding the next track empties through preload without throwing (no load() crashed the app)", () => {
  const { a, calls } = rig();
  a.src = "https://x/s/next";
  // gapless.ts empties a filled spare with removeAttribute + load(), as on an element: after a cast's take-back,
  // a tap on another track, a failed stream. Android crashed here: "TypeError: undefined is not a function".
  preload(a, null);
  expect(a.src).toBe("");
  expect(calls.at(-1)).toBe("replace null");
});
