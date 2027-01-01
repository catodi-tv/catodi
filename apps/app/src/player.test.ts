// The player's pure parts (W3.7): the device probes, WebVTT cues, times, trickplay frames, the event log, the copy
// to open. The device profiles are checked against the contract's schema, so the server takes what we send.

import { expect, test } from "bun:test";
import { playback } from "@catodi/contract";
import { version } from "../package.json";
import {
  activeMarker,
  appBuild,
  audioOffsets,
  audioOrdinal,
  castGone,
  clampOffset,
  clock,
  clockTime,
  endedEarly,
  endsAt,
  errorBody,
  eventLog,
  fallbackAfter,
  firstStart,
  forcedIn,
  frameMs,
  giveUpKey,
  goneAction,
  HUD_HIDE_MS,
  hdrHang,
  hlsConfig,
  hlsEngine,
  hudHideIn,
  isCommentary,
  keptPick,
  landscapeLock,
  type Marker,
  nativeKey,
  nativeState,
  offersStart,
  onePlayer,
  PLAYER_KEYS,
  pickCopy,
  pickedCopy,
  pickedScreen,
  playButtonState,
  playerKey,
  playerLayout,
  qualityPref,
  qualityRows,
  recovery,
  refreshOnShow,
  refused,
  refusedCodec,
  retryBudget,
  rowParams,
  seekStep,
  skipKey,
  skipsToNext,
  speedLabel,
  stallWatch,
  startGuard,
  startProfile,
  stateEvents,
  stepVolume,
  subtitleToggle,
  titleBack,
  touchTap,
  trackGroups,
  trickFrame,
  tvAwake,
  tvKey,
  upNextAt,
  upNextShown,
  viewerIntent,
  volumePref,
  withTrickplay,
} from "./player.ts";
import { type AndroidCaps, APPLE_PROBES, type AppleCaps, browserVersion, nativeProfile, webProfile } from "./probe.ts";
import { cueAt, parseVtt } from "./vtt.ts";

// Chrome 156 as agent-browser answered on 24 Nov 2026: H.264, AV1, VP9, no HEVC, native HLS and MSE.
const chrome = (type: string) =>
  /hvc1|mpegurl|x-matroska|ac-3|ec-3/.test(type)
    ? type.includes("mpegurl")
      ? "maybe"
      : ""
    : /avc1|av01|vp09|mp4a|opus|flac|audio\/mpeg|^video\/(mp4|webm)$/.test(type)
      ? "probably"
      : "";

// AVPlayer's "Cannot Open" on a transcode it refuses, as the patched expo-video writes it.
const mayday = errorBody(
  "player.native",
  "Failed to load the player item: Cannot Open (AVFoundationErrorDomain -11828; CoreMediaErrorDomain -12642)",
);

test("a Chromium-like browser: H.264 to 4K, AV1, VP9, no HEVC, native HLS, AAC and Opus", () => {
  const p = webProfile({
    canPlay: chrome,
    mse: (x) => chrome(x) !== "",
    hdr: false,
    ua: "Mozilla/5.0 Chrome/156.0.0.0 Safari/537.36",
  });
  expect(playback.DeviceProfile.safeParse(p).success).toBe(true);
  expect(p.video.map((v) => v.codec)).toEqual(["h264", "av1", "vp9"]);
  expect(p.video[0]).toMatchObject({ maxLevel: 52, maxWidth: 3840, ranges: ["sdr"] });
  expect(p.audio.map((a) => a.codec)).toEqual(["aac", "mp3", "opus", "flac"]);
  expect(p.hls).toEqual({ native: true, mse: true, fmp4: true });
  expect(p.containers).toEqual(["mp4", "mov", "webm"]);
  expect(p.os).toBe("Chrome 156");
  expect(p.webvtt).toBe(true);
});

test("a browser without native HLS uses MSE; HEVC Main 10 on an HDR screen shows HDR", () => {
  const firefox = (x: string) => (x.includes("mpegurl") ? "" : chrome(x) || (x.includes("hvc1") ? "probably" : ""));
  const p = webProfile({
    canPlay: firefox,
    mse: (x) => firefox(x) !== "",
    hdr: true,
    ua: "Gecko/20100101 Firefox/145.0",
  });
  expect(p.hls.native).toBe(false);
  expect(p.hls.mse).toBe(true);
  expect(p.video.find((v) => v.codec === "hevc")).toMatchObject({
    bitDepths: [8, 10],
    ranges: ["sdr", "hdr10", "hlg"],
  });
  expect(p.os).toBe("Firefox 145");
});

test("browser names with versions; order matters", () => {
  expect(browserVersion("Mozilla/5.0 Chrome/131.0 Safari/537.36 Edg/131.0")).toBe("Edge 131");
  expect(browserVersion("Mozilla/5.0 (Macintosh) Version/19.1 Safari/605.1.15")).toBe("Safari 19");
  expect(browserVersion("curl/8")).toBeUndefined();
});

test("native profiles parse and differ where the vendors do", () => {
  for (const p of [
    nativeProfile("ios", false),
    nativeProfile("android", false, "Pixel 8", "15"),
    nativeProfile("android", true),
  ])
    expect(playback.DeviceProfile.safeParse(p).success).toBe(true);
  expect(nativeProfile("ios", false).video.find((v) => v.codec === "hevc")?.dvProfiles).toEqual([5, 8]);
  expect(nativeProfile("android", true).platform).toBe("android-tv");
  const appleTV = nativeProfile("ios", true, undefined, "26.4");
  expect([appleTV.platform, appleTV.model, appleTV.os]).toEqual(["tvos", "Apple TV", "tvOS 26.4"]);
  expect(appleTV.video).toEqual(nativeProfile("ios", false).video);
  expect(nativeProfile("android", true).audio.map((a) => a.codec)).toContain("eac3");
  expect(nativeProfile("android", false).audio.map((a) => a.codec)).not.toContain("eac3");
  expect(nativeProfile("android", false, "Pixel 8", "15")).toMatchObject({ model: "Pixel 8", os: "Android 15" });
});

test("an iPhone or iPad profile comes from its own answers: an A10 iPad gets 1080p, never HEVC 4K (Mayday 6 Dec)", () => {
  // Fake answers: a device admitting every type up to the given levels.
  const caps = (avc: number, hevc: number, opts: Partial<AppleCaps> = {}): AppleCaps => ({
    plays: (t) => {
      const a = /avc1\.6400([0-9a-f]{2})/.exec(t);
      if (a) return Number.parseInt(a[1] ?? "", 16) <= avc;
      const h = /hvc1\.\d\.\d\.L(\d+)/.exec(t);
      if (h) return Number(h[1]) <= hevc;
      return true;
    },
    hevc: hevc > 0,
    screen: [2048, 1536],
    hdr: false,
    ...opts,
  });
  const video = (c: AppleCaps) => nativeProfile("ios", false, undefined, "17.7.11", c).video;
  // iPad 6th gen: a 2048 screen, HEVC hardware up to level 5.1 claimed; 4K is still out (screen at most 2048 wide).
  const a10 = video(caps(51, 153));
  for (const v of a10) expect([v.maxWidth, v.maxHeight]).toEqual([1920, 1080]);
  expect(a10.find((v) => v.codec === "hevc")).toMatchObject({ ranges: ["sdr"], maxLevel: 153 });
  // No hardware HEVC: H.264 only.
  expect(video(caps(42, 153, { hevc: false })).map((v) => v.codec)).toEqual(["h264"]);
  // Level 4.1 HEVC only: 1080p HEVC.
  expect(video(caps(42, 123, { screen: [2732, 2048] })).find((v) => v.codec === "hevc")?.maxWidth).toBe(1920);
  // A 4K-capable iPad Pro with an HDR screen: HEVC 4K with HDR, as Apple's pages say.
  const pro = video(caps(52, 153, { screen: [2732, 2048], hdr: true })).find((v) => v.codec === "hevc");
  expect(pro).toMatchObject({ maxWidth: 3840, ranges: ["sdr", "hdr10", "hlg", "dv"], dvProfiles: [5, 8] });
  // Audio as answered; nothing answered still leaves AAC stereo.
  const noEc3 = caps(42, 0, { plays: (t) => !t.includes("ec-3") });
  expect(nativeProfile("ios", false, undefined, "17", noEc3).audio.map((a) => a.codec)).not.toContain("eac3");
  expect(nativeProfile("ios", false, undefined, "17", caps(0, 0, { plays: () => false })).audio).toEqual([
    { codec: "aac", maxChannels: 2 },
  ]);
  for (const t of APPLE_PROBES) expect(t).toMatch(/^(video|audio)\/mp4; codecs="[^"]+"$/);
  // An Apple TV HD admits H.264 up to 4.2: AVPlayer refuses a variant of level 5.0 (-11848, -15517), so the server converts.
  const tv = (c: AppleCaps) => nativeProfile("ios", true, undefined, "26.4", c).video;
  expect(tv(caps(42, 0, { hevc: false, screen: [1920, 1080] }))).toMatchObject([{ codec: "h264", maxLevel: 42 }]);
  // An Apple TV 4K on a 1080p TV: its screen is the HDMI output, 4K stays.
  expect(tv(caps(52, 153, { screen: [1920, 1080] })).map((v) => v.maxWidth)).toEqual([3840, 3840]);
  // A build without the module: Apple's pages, as before.
  expect(nativeProfile("ios", false).video.find((v) => v.codec === "hevc")?.maxWidth).toBe(3840);
});

test("an Android profile comes from its decoders: the emulated TV gets no HDR and no Dolby (ATV-11, ATV-15)", () => {
  // MediaCodecInfo.CodecProfileLevel: AVC High 0x8, level 5.1 0x8000 / 4.2 0x2000; HEVC Main 0x1, Main 10 0x2,
  // Main 10 HDR10 0x1000, main-tier level 5.1 0x10000 / 4.1 0x1000.
  const goldfish: AndroidCaps = {
    video: [
      { type: "video/avc", profiles: [[8, 0x8000]], uhd: true, fhd: true },
      {
        type: "video/hevc",
        profiles: [
          [1, 0x10000],
          [2, 0x10000],
        ],
        uhd: true,
        fhd: true,
      },
    ],
    audio: ["audio/mp4a-latm", "audio/mpeg", "audio/opus", "audio/raw"],
    passthrough: [],
    hdr: [],
  };
  const atv = nativeProfile("android", true, "sdk_google_atv64", "16", undefined, goldfish);
  expect(playback.DeviceProfile.safeParse(atv).success).toBe(true);
  expect(atv.video.find((v) => v.codec === "hevc")).toMatchObject({
    maxWidth: 3840,
    maxLevel: 153,
    profiles: ["Main", "Main 10"],
    bitDepths: [8, 10],
    ranges: ["sdr"],
  });
  expect(atv.video.find((v) => v.codec === "h264")).toMatchObject({ maxLevel: 51, maxWidth: 3840 });
  expect(atv.audio.map((a) => a.codec)).toEqual(["aac", "mp3", "opus", "flac"]);
  // A 4K HDR box on an HDR TV with Dolby passthrough: HDR10 and HLG kept, Dolby claimed.
  const box: AndroidCaps = {
    video: [
      // The software decoder (1080p, Main only) must not mix into the hardware one's answer.
      { type: "video/hevc", profiles: [[1, 0x1000]], uhd: false, fhd: true },
      {
        type: "video/hevc",
        profiles: [
          [1, 0x10000],
          [2, 0x10000],
          [0x1000, 0x10000],
        ],
        uhd: true,
        fhd: true,
      },
    ],
    audio: ["audio/mp4a-latm"],
    passthrough: ["ac3", "eac3"],
    hdr: ["hdr10", "hlg"],
  };
  const p = nativeProfile("android", true, undefined, undefined, undefined, box);
  expect(p.video.find((v) => v.codec === "hevc")).toMatchObject({ maxWidth: 3840, ranges: ["sdr", "hdr10", "hlg"] });
  expect(p.audio.map((a) => a.codec)).toContain("eac3");
  // An HDR10 decoder on an SDR screen: the server tone-maps. A phone with a 1080p HEVC decoder only: 1080p.
  expect(
    nativeProfile("android", true, undefined, undefined, undefined, { ...box, hdr: [] }).video.find(
      (v) => v.codec === "hevc",
    )?.ranges,
  ).toEqual(["sdr"]);
  const phone = nativeProfile("android", false, undefined, undefined, undefined, {
    ...box,
    video: [{ type: "video/hevc", profiles: [[1, 0x1000]], uhd: false, fhd: true }],
    passthrough: [],
    audio: ["audio/eac3"],
  });
  expect(phone.video).toEqual([
    expect.objectContaining({ codec: "hevc", maxWidth: 1920, maxLevel: 123, profiles: ["Main"], bitDepths: [8] }),
  ]);
  expect(phone.audio.map((a) => a.codec)).toContain("eac3");
  // No decoder answered at all: H.264 1080p.
  expect(
    nativeProfile("android", false, undefined, undefined, undefined, { ...box, video: [] }).video.map((v) => v.codec),
  ).toEqual(["h264"]);
});

test("WebVTT: header, notes, settings, tags, entities, hours and overlaps", () => {
  const cues = parseVtt(
    [
      "WEBVTT - fixture",
      "",
      "NOTE skipped",
      "",
      "2",
      "00:00:03.000 --> 00:00:04.500 line:90%",
      "<i>Le lanterne</i> &amp; il porto",
      "",
      "1",
      "00:00.500 --> 00:01.500",
      "The lanterns are lit.",
      "Second line",
      "",
      "1:00:00.000 --> 1:00:02.000",
      "Late",
      "",
      "00:00:04.000 --> 00:00:05.000",
      "Overlap",
      "",
      "broken --> timing",
      "x",
    ].join("\r\n"),
  );
  expect(cues.map((c) => c.startMs)).toEqual([500, 3000, 4000, 3_600_000]);
  expect(cueAt(cues, 1000)).toBe("The lanterns are lit.\nSecond line");
  expect(cueAt(cues, 4200)).toBe("Le lanterne & il porto\nOverlap");
  expect(cueAt(cues, 1500)).toBe("");
  expect(cueAt(cues, 3_601_000)).toBe("Late");
});

test("clock", () => {
  expect(clock(0)).toBe("0:00");
  expect(clock(65_400)).toBe("1:05");
  expect(clock(3_723_000)).toBe("1:02:03");
  expect(clock(-5)).toBe("0:00");
});

test("trickplay: the sheet and the offset of the frame under the finger", () => {
  const tp = {
    url: "/s/x/trick/mf/sprite_{n}.jpg",
    intervalMs: 10_000,
    width: 160,
    height: 90,
    cols: 10,
    rows: 10,
    frames: 250,
  };
  expect(trickFrame(tp, 0)).toEqual({ url: "/s/x/trick/mf/sprite_0.jpg", x: 0, y: 0 });
  expect(trickFrame(tp, 125_000)).toEqual({ url: "/s/x/trick/mf/sprite_0.jpg", x: 320, y: 90 });
  expect(trickFrame(tp, 1_005_000)).toEqual({ url: "/s/x/trick/mf/sprite_1.jpg", x: 0, y: 0 });
  expect(trickFrame(tp, 99_999_999)?.url).toBe("/s/x/trick/mf/sprite_2.jpg"); // capped at the last frame
  expect(trickFrame({ ...tp, frames: 0 }, 0)).toBeNull();
});

test("a heartbeat's trickplay reaches a session that started without it, once", () => {
  const tp = {
    url: "/s/x/trick/mf/sprite_{n}.jpg",
    intervalMs: 10_000,
    width: 160,
    height: 90,
    cols: 10,
    rows: 10,
    frames: 9,
  };
  const s: { id: string; trickplay: typeof tp | null } = { id: "ps_a", trickplay: null };
  expect(withTrickplay(s, "ps_a", tp)?.trickplay).toBe(tp);
  expect(withTrickplay(s, "ps_a", null)).toBe(s); // not made yet
  expect(withTrickplay(s, "ps_old", tp)).toBe(s); // an answer for a session already replaced
  const had = { id: "ps_a", trickplay: { ...tp, frames: 3 } };
  expect(withTrickplay(had, "ps_a", tp)).toBe(had); // already there: no new object, no re-render
  expect(withTrickplay(null, "ps_a", tp)).toBeNull();
});

test("the event log drains and keeps the newest 50", () => {
  let n = 0;
  const log = eventLog(() => new Date(Date.UTC(2026, 10, 24, 20, 0, n++)));
  log.add("play", 12.6);
  log.add("error", 1000, "x".repeat(300));
  const first = log.drain();
  expect(first[0]).toEqual({ at: "2026-11-24T20:00:00.000Z", kind: "play", positionMs: 13 });
  expect(first[1]?.detail).toHaveLength(200);
  expect(log.drain()).toEqual([]);
  for (let i = 0; i < 60; i++) log.add("seek", i);
  const many = log.drain();
  expect(many).toHaveLength(50);
  expect(many[0]?.positionMs).toBe(10);
});

test("the copy to open: asked, else the title screen's language, else the default", () => {
  const screen = {
    copies: [
      { id: "cp_de", audioLanguage: "de" },
      { id: "cp_it", audioLanguage: "it" },
    ],
    defaults: { copyId: "cp_de" },
  };
  expect(pickCopy(screen, "cp_it")).toBe("cp_it");
  expect(pickCopy(screen, "cp_gone", "it")).toBe("cp_it");
  expect(pickCopy(screen, undefined, "en")).toBe("cp_de");
  expect(pickCopy(screen)).toBe("cp_de");
});

test("the selected sound track's order among the sound tracks", () => {
  const a = (selected: boolean) => ({ index: 0, language: null, codec: "aac", channels: 2, title: null, selected });
  expect(audioOrdinal({ audio: [a(false), a(false), a(true)] })).toBe(2);
  expect(audioOrdinal({ audio: [] })).toBe(0);
});

// W6.3: skip buttons only with markers, and the layout by window.

test("no markers, no skip button; inside a marker, its button until 2 s before its end", () => {
  expect(activeMarker([], 30_000)).toBeNull();
  const intro = { kind: "intro", startMs: 10_000, endMs: 70_000, source: "fingerprint" } as const;
  const credits = { kind: "credits", startMs: 2_500_000, endMs: 2_600_000, source: "fingerprint" } as const;
  const ms = [intro, credits];
  expect(activeMarker(ms, 9_999)).toBeNull();
  expect(activeMarker(ms, 10_000)).toBe(intro);
  expect(activeMarker(ms, 67_999)).toBe(intro);
  expect(activeMarker(ms, 68_000)).toBeNull();
  expect(activeMarker(ms, 2_550_000)).toBe(credits);
  expect(skipKey[activeMarker(ms, 2_550_000)?.kind ?? "intro"]).toBe("playerSkipCredits");
  // A marker shorter than 2 s never shows a button.
  expect(activeMarker([{ ...intro, endMs: 11_000 }], 10_500)).toBeNull();
});

test("compact on phones in either orientation, wide on desktop and TV", () => {
  expect(playerLayout(844, 390, false)).toBe("compact");
  expect(playerLayout(390, 844, false)).toBe("compact");
  expect(playerLayout(1440, 810, false)).toBe("wide");
  expect(playerLayout(1024, 480, false)).toBe("compact");
  expect(playerLayout(960, 540, true)).toBe("wide");
});

test("the player locks to landscape on phones in either orientation, never on tablets or TVs", () => {
  expect(landscapeLock(390, 844, false)).toBe(true);
  expect(landscapeLock(932, 430, false)).toBe(true);
  expect(landscapeLock(744, 1133, false)).toBe(false); // iPad mini
  expect(landscapeLock(800, 1280, false)).toBe(false); // Android tablet
  expect(landscapeLock(960, 540, true)).toBe(false);
});

test("firstStart: the title page's start wins, else the resume point without asking, else 0", () => {
  const at = { positionMs: 70_000 };
  expect(firstStart(undefined, at)).toBe(70_000); // Continue watching
  expect(firstStart("30000", at)).toBe(30_000);
  expect(firstStart("0", at)).toBe(0); // Start over
  expect(firstStart(undefined, null)).toBe(0);
  expect(firstStart("", at)).toBe(70_000);
  expect(firstStart("soon", at)).toBe(70_000);
  expect(firstStart("-5", null)).toBe(0);
  expect(firstStart("1234.6", null)).toBe(1235);
});

test("hls.js wherever MSE exists but in Safari (AirPlay); native otherwise", () => {
  expect(hlsEngine({ mse: true, airplay: false })).toBe("hls.js");
  expect(hlsEngine({ mse: true, airplay: true })).toBe("native");
  expect(hlsEngine({ mse: false, airplay: false })).toBe("native");
  const c = hlsConfig(90_000);
  expect(c.startPosition).toBe(90);
  // Longer than the origin's longest wait (15 s), and 503s are retried.
  expect(c.fragLoadPolicy.default.maxTimeToFirstByteMs).toBeGreaterThan(15_000);
  expect(c.fragLoadPolicy.default.errorRetry.maxNumRetry).toBeGreaterThanOrEqual(4);
});

test("a 503 then success: retried with a growing pause, the error only after several", () => {
  const waits: number[] = [];
  const queue: (() => void)[] = [];
  const r = recovery(4, (fn, ms) => {
    waits.push(ms);
    queue.push(fn);
  });
  let attached = 0;
  const retry = () => attached++;
  expect(r.fail(retry)).toBe(true);
  // A second failure while the retry waits takes no second one.
  expect(r.fail(retry)).toBe(true);
  expect(waits).toEqual([1000]);
  queue.shift()?.();
  expect(attached).toBe(1);
  // It played again: the count starts over.
  r.ok();
  for (let i = 0; i < 4; i++) {
    expect(r.fail(retry)).toBe(true);
    queue.shift()?.();
  }
  expect(waits).toEqual([1000, 1000, 2000, 4000, 8000]);
  expect(r.fail(retry)).toBe(false);
});

test("hidden tab: back in view, the picture is decoded again at the same time", () => {
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const sets: number[] = [];
  let t = 754.2;
  const v = {
    ended: false,
    readyState: 4,
    get currentTime() {
      return t;
    },
    set currentTime(x: number) {
      sets.push(x);
      t = x;
    },
  };
  const stop = refreshOnShow(doc, v);
  doc.dispatchEvent(new Event("visibilitychange")); // visible → visible: nothing
  expect(sets).toEqual([]);
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  t = 812.5; // the sound ran on
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  expect(sets).toEqual([812.5]);
  stop();
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  expect(sets).toEqual([812.5]);
});

test("audio offset per title on the device: 50 ms grid, ±2000 ms, 0 kept as nothing", async () => {
  const store = new Map<string, string>();
  const o = audioOffsets({ get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v) });
  expect(await o.get("ti_a")).toBe(0);
  await o.set("ti_a", 140);
  expect(await o.get("ti_a")).toBe(150);
  await o.set("ti_b", -9000);
  expect(await o.get("ti_b")).toBe(-2000);
  await o.set("ti_a", 0);
  expect(store.get("catodi.audioOffset.ti_a")).toBe("");
  expect(await o.get("ti_a")).toBe(0);
  expect(clampOffset(-20)).toBe(0);
});

// W8.4: the track menus' groups, the forced note under "Aus".
const names: Record<string, string> = { de: "Deutsch", en: "English", it: "Italiano", fr: "Français", ja: "日本語" };
const nm = (c: string) => names[c] ?? c;
const tr = <M extends object>(language: string | null, title: string | null = null, more?: M) => ({
  language,
  title,
  ...(more as M),
});

test("sound: the profile's languages in its order, then the others A–Z, unknown last, commentary last", () => {
  const tracks = [
    tr("en", "Commentary"),
    tr(null),
    tr("ja"),
    tr("fr"),
    tr("en"),
    tr("de"),
    tr("de", "Kommentar des Regisseurs"),
    tr("it"),
  ];
  const g = trackGroups(tracks, ["de", "en"], nm);
  expect(g.map((x) => x.kind)).toEqual(["own", "other", "commentary"]);
  expect(g[0]?.tracks.map((t) => t.language)).toEqual(["de", "en"]);
  expect(g[1]?.tracks.map((t) => t.language)).toEqual(["fr", "it", "ja", null]);
  expect(g[2]?.tracks.map((t) => [t.language, t.title])).toEqual([
    ["de", "Kommentar des Regisseurs"],
    ["en", "Commentary"],
  ]);
});

test("subtitles: inside a language normal, then signs only, then SDH; empty groups left out", () => {
  const subs = [
    tr("it", null, { forced: false, hearingImpaired: true }),
    tr("it", null, { forced: true, hearingImpaired: false }),
    tr("it", null, { forced: false, hearingImpaired: false }),
    tr("en", null, { forced: false, hearingImpaired: false }),
  ];
  const none = trackGroups(subs, [], nm);
  expect(none.map((x) => x.kind)).toEqual(["other"]);
  expect(none[0]?.tracks.map((t) => [t.language, t.forced, t.hearingImpaired])).toEqual([
    ["en", false, false],
    ["it", false, false],
    ["it", true, false],
    ["it", false, true],
  ]);
  expect(trackGroups([], ["de"], nm)).toEqual([]);
  expect(trackGroups([{ language: "pt-BR", title: null }], ["pt"], nm)[0]?.kind).toBe("own");
  expect(isCommentary("Director's Commentary")).toBe(true);
  expect(isCommentary("Stereo")).toBe(false);
  expect(isCommentary(null)).toBe(false);
});

test("a forced subtitle in the playing sound's language is named under Aus", () => {
  const audio = [
    { language: "en", selected: false },
    { language: "de", selected: true },
  ];
  expect(forcedIn([{ language: "de", forced: true }], audio)).toBe("de");
  expect(forcedIn([{ language: "en", forced: true }], audio)).toBeNull();
  expect(forcedIn([{ language: "de", forced: false }], audio)).toBeNull();
  expect(forcedIn([{ language: "de", forced: true }], [])).toBeNull();
});

test("resume: a 0 before the first seek lands is never reported; the person's own seek counts at once (W8b.1)", () => {
  const g = startGuard(84_000);
  expect(g.at(0)).toBe(84_000);
  expect(g.at(83_500)).toBe(83_500);
  expect(g.at(2_000)).toBe(2_000);
  const h = startGuard(84_000);
  h.moved();
  expect(h.at(0)).toBe(0);
  expect(startGuard(0).at(0)).toBe(0);
});

test("player keys: YouTube's, never with a modifier, never while typing; arrows stay a focused slider's", () => {
  const e = (
    key: string,
    mod: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {},
  ) => ({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    ...mod,
  });
  const free = { typing: false, slider: false };
  expect(playerKey(e(" "), free)).toEqual({ act: "toggle" });
  expect(playerKey(e("k"), free)).toEqual({ act: "toggle" });
  expect(playerKey(e("K"), free)).toEqual({ act: "toggle" });
  expect(playerKey(e("ArrowLeft"), free)).toEqual({ seek: -10_000 });
  expect(playerKey(e("ArrowRight"), free)).toEqual({ seek: 10_000 });
  expect(playerKey(e("ArrowUp"), free)).toEqual({ volume: 0.1 });
  expect(playerKey(e("ArrowDown"), free)).toEqual({ volume: -0.1 });
  expect(playerKey(e("f"), free)).toEqual({ act: "fullscreen" });
  expect(playerKey(e("m"), free)).toEqual({ act: "mute" });
  expect(playerKey(e("c"), free)).toEqual({ act: "subtitles" });
  expect(playerKey(e(","), free)).toEqual({ frame: -1 });
  expect(playerKey(e("."), free)).toEqual({ frame: 1 });
  expect(playerKey(e("PageUp"), free)).toEqual({ chapter: -1 });
  expect(playerKey(e("PageDown"), free)).toEqual({ chapter: 1 });
  expect(playerKey(e("?"), free)).toEqual({ act: "keys" });
  expect(playerKey(e("x"), free)).toBeNull();
  // Next episode leaves the picture, so it takes Shift; with Caps Lock an N alone is still none.
  expect(playerKey(e("N", { shiftKey: true }), free)).toEqual({ act: "next" });
  expect(playerKey(e("n", { shiftKey: true }), free)).toEqual({ act: "next" });
  expect(playerKey(e("n", { shiftKey: false }), free)).toBeNull();
  expect(playerKey(e("N", { shiftKey: false }), free)).toBeNull();
  // A tablet's keyboard names no Shift (src/keys.tsx).
  expect(playerKey({ key: "N", metaKey: false, ctrlKey: false, altKey: false }, free)).toEqual({ act: "next" });
  expect(playerKey({ key: "n", metaKey: false, ctrlKey: false, altKey: false }, free)).toBeNull();
  expect(playerKey(e("f", { metaKey: true }), free)).toBeNull(); // Cmd + F is the browser's
  expect(playerKey(e("k", { ctrlKey: true }), free)).toBeNull();
  expect(playerKey(e("k"), { typing: true, slider: false })).toBeNull();
  expect(playerKey(e("ArrowLeft"), { typing: false, slider: true })).toBeNull();
  expect(playerKey(e(" "), { typing: false, slider: true })).toEqual({ act: "toggle" });
  // The sheet lists every key the player answers.
  for (const k of PLAYER_KEYS)
    for (const c of k.keys) if (c.length === 1) expect(playerKey(e(c), free)).toEqual(k.does);
});

test("a tablet's keyboard keeps the player's keys but volume, mute, fullscreen and picture in picture", () => {
  const native = PLAYER_KEYS.filter((k) => nativeKey(k.does)).map((k) => k.label);
  expect(native).toEqual([
    "keysPlayPause",
    "keysBack10",
    "keysForward10",
    "keysSubtitles",
    "keysFrameBack",
    "keysFrameForward",
    "keysChapterPrev",
    "keysChapterNext",
    "playerNext",
    "keysTitle",
  ]);
});

test("a frame: from the frame rate, 1/24 s when unknown; volume on the 10 % grid within 0-1", () => {
  expect(frameMs()).toBeCloseTo(41.667, 2);
  expect(frameMs(null)).toBeCloseTo(41.667, 2);
  expect(frameMs(0)).toBeCloseTo(41.667, 2);
  expect(frameMs(25)).toBe(40);
  expect(stepVolume(0.5, 0.1)).toBe(0.6);
  expect(stepVolume(0.95, 0.1)).toBe(1);
  expect(stepVolume(0.05, -0.1)).toBe(0);
  expect(stepVolume(0.7, -0.1)).toBe(0.6);
});

test("C: off when one shows; else the last one, else the menu's first (own language first, no signs-only)", () => {
  const sub = (index: number, language: string, more: Partial<{ forced: boolean; selected: boolean }> = {}) => ({
    index,
    language,
    title: null,
    forced: false,
    hearingImpaired: false,
    selected: false,
    ...more,
  });
  const name = (c: string) => c;
  const subs = [sub(0, "en"), sub(1, "de", { forced: true }), sub(2, "de")];
  expect(subtitleToggle(subs, null, ["de"], name)).toBe(2);
  expect(subtitleToggle(subs, 0, ["de"], name)).toBe(0);
  expect(subtitleToggle(subs, 9, [], name)).toBe(2); // gone: the menu's first, A–Z
  expect(subtitleToggle([sub(0, "en", { selected: true })], null, [], name)).toBeNull();
  expect(subtitleToggle([sub(1, "de", { forced: true })], null, [], name)).toBe(1);
  expect(subtitleToggle([], null, [], name)).toBeNull();
});

test("an expired session reopens at the position, a paused one waits for play, only playback.failed fails", () => {
  expect(goneAction("playback.stopped", false)).toBe("reopen");
  expect(goneAction("playback.stopped", true)).toBe("wait");
  expect(goneAction("playback.session-not-found", false)).toBe("reopen"); // the server forgot it
  expect(goneAction("playback.session-not-found", true)).toBe("wait");
  expect(goneAction("playback.failed", true)).toBe("failed");
  expect(goneAction("network", false)).toBeNull();
  expect(goneAction(undefined, false)).toBeNull();
});

test("a session its worker lost (playback.interrupted) goes on by itself at the position with the pick kept; a media error does not", () => {
  // A job lost on its last attempt (the worker restarted): the heartbeat or a segment answers playback.interrupted.
  expect(goneAction("playback.interrupted", false)).toBe("reopen");
  expect(goneAction("playback.interrupted", true)).toBe("wait"); // paused: the next play opens the new session
  // ffmpeg failed on the file itself: the error screen, no new session.
  expect(goneAction("playback.failed", false)).toBe("failed");
  // The recovery as the player runs it: one budgeted try at the position, the copy's language kept, not remembered.
  const b = retryBudget();
  const at = 754_000;
  expect(b.next(at)).toBe(1000);
  expect(keptPick("chosen")).toBe("once");
  // A worker that keeps going away spends the budget and ends on the error screen instead of a loop.
  expect([b.next(at), b.next(at), b.next(at)]).toEqual([3000, 8000, null]);
  // Played on for 30 s: the next loss recovers again.
  b.played(at + 30_000);
  expect(b.next(at + 30_000)).toBe(1000);
});

test("a cast whose session the server ended loads a new one on the receiver from the budget, never in a loop", () => {
  const b = retryBudget();
  const at = 754_000;
  // A worker loss or a forgotten session: a new cast session at the position after the device's own waits.
  expect(castGone("playback.interrupted", false, b, at)).toEqual({ reloadInMs: 1000 });
  expect(castGone("playback.session-not-found", false, b, at)).toEqual({ reloadInMs: 3000 });
  expect(castGone("playback.stopped", false, b, at)).toEqual({ reloadInMs: 8000 });
  // A worker that keeps going away: the failure line, not a fourth reload.
  expect(castGone("playback.interrupted", false, b, at)).toBe("failed");
  // Played on 30 s: the next loss reloads again.
  b.played(at + 30_000);
  expect(castGone("playback.interrupted", false, b, at + 30_000)).toEqual({ reloadInMs: 1000 });
  // A paused receiver waits for its next play and spends nothing; a failed conversion ends at once.
  const fresh = retryBudget();
  expect(castGone("playback.interrupted", true, fresh, at)).toBe("wait");
  expect(castGone("playback.failed", false, fresh, at)).toBe("failed");
  expect(fresh.next(at)).toBe(1000);
  // The server away for a beat, or any other answer: nothing to do (the end of the item leaves).
  expect(castGone(undefined, false, retryBudget(), at)).toBeNull();
});

test("by default a slow start (no movement for 10-20 s while segments come late) is not a stall", () => {
  const w = stallWatch();
  expect(w(0, 0, true)).toBe(false);
  expect(w(20_000, 0, true)).toBe(false);
  expect(w(24_900, 0, true)).toBe(false);
  expect(w(25_000, 0, true)).toBe(true);
});

test("the stall watch fires once after 8 s without movement, only while the picture should play", () => {
  const w = stallWatch(8000);
  expect(w(0, 5000, true)).toBe(false);
  expect(w(7_900, 5000, true)).toBe(false);
  expect(w(8_000, 5000, true)).toBe(true);
  expect(w(9_000, 5000, true)).toBe(false); // once per stall
  expect(w(10_000, 5200, true)).toBe(false); // moved: starts over
  expect(w(30_000, 5200, false)).toBe(false); // paused, ended or not started: never
  expect(w(37_000, 5200, true)).toBe(false); // inactive time does not count
  expect(w(38_000, 5200, true)).toBe(true);
});

test("the stall watch counts a seek that gets nowhere: the target position stands still (W10b.4)", () => {
  const w = stallWatch(8000);
  // A seeking element keeps currentTime at the target; a new target (scrubbing) starts over.
  expect(w(0, 900_000, true)).toBe(false);
  expect(w(5_000, 960_000, true)).toBe(false);
  expect(w(12_000, 960_000, true)).toBe(false);
  expect(w(13_000, 960_000, true)).toBe(true);
});

test("an HDR stream Safari never fetches is a hang after 10 s: metadata, no picture size, not paused, once", () => {
  const stuck = { readyState: 1, videoWidth: 0, paused: false };
  const h = hdrHang();
  expect(h(0, { ...stuck, readyState: 0 })).toBe(false); // the playlist is still on its way
  expect(h(20_000, stuck)).toBe(false);
  expect(h(25_000, { ...stuck, paused: true })).toBe(false); // waits for the viewer's tap: starts over
  expect(h(30_000, stuck)).toBe(false);
  expect(h(39_900, stuck)).toBe(false);
  expect(h(40_000, stuck)).toBe(true);
  expect(h(60_000, stuck)).toBe(false);
  const plays = hdrHang();
  expect(plays(0, stuck)).toBe(false);
  expect(plays(30_000, { ...stuck, videoWidth: 3840 })).toBe(false); // the first part came late
});

/** A native player second by second (`wants`: playWhenReady): the logged events, and when the stall watch fired. */
function native(steps: { status: string; wants: boolean; pos: number }[]) {
  const watch = stallWatch();
  let was = { paused: true, buffering: false, stalled: false };
  const events: string[] = [];
  const fired: number[] = [];
  steps.forEach(({ status, wants, pos }, s) => {
    const st = nativeState(status, wants, false);
    const { playing } = st;
    const { kinds, stalled } = stateEvents(was, st);
    for (const k of kinds) events.push(`${s} ${k}`);
    was = { paused: !playing, buffering: st.buffering, stalled };
    if (watch(s * 1000, pos, playing)) fired.push(s);
  });
  return { events, fired };
}
const secs = (n: number, status: string, wants: boolean, pos = 5000) => Array(n).fill({ status, wants, pos });

test("a native stall is no pause: the watch fires after 25 s, a stall that ends is one stall", () => {
  const plays = secs(1, "readyToPlay", true, 4000);
  expect(native([...plays, ...secs(40, "loading", true)])).toEqual({ events: ["0 play", "1 stall"], fired: [26] });
  expect(native([...plays, ...secs(20, "loading", true), ...secs(2, "readyToPlay", true, 6000)])).toEqual({
    events: ["0 play", "1 stall", "21 stall-end"],
    fired: [],
  });
});

test("a viewer's pause never fires the stall watch, and ends the stall it falls into", () => {
  const plays = secs(1, "readyToPlay", true, 4000);
  expect(native([...plays, ...secs(600, "readyToPlay", false)])).toEqual({ events: ["0 play", "1 pause"], fired: [] });
  // Paused 10 s into a stall, resumed 10 min later while it still waits: a new stall, 25 s from there.
  expect(
    native([...plays, ...secs(10, "loading", true), ...secs(600, "loading", false), ...secs(30, "loading", true)]),
  ).toEqual({
    events: ["0 play", "1 stall", "11 stall-end", "11 pause", "611 stall", "611 play"],
    fired: [635],
  });
  // The end of the file is no stall.
  expect(native([...plays, ...secs(60, "idle", true)]).fired).toEqual([]);
});

test("spent retries blame the server only when it was unreachable", () => {
  expect(giveUpKey("start failed")).toBe("network");
  expect(giveUpKey("stall")).not.toBe("network");
  expect(giveUpKey("session gone")).not.toBe("network");
});

// W12.0: the Quality menu's rows and what the device keeps.
test("quality rows: Auto names what it picked, Original only when it plays as is, the cap's row is selected", () => {
  const q = {
    width: 1920,
    height: 1080,
    bitrateKbps: 8000,
    cap: null,
    sourceWidth: 3840,
    sourceHeight: 2160,
    original: false,
    steps: [
      { height: 1080, bitrateKbps: 8000 },
      { height: 720, bitrateKbps: 4000 },
    ],
  };
  expect(qualityRows(q).map((r) => [r.kind, r.cap, r.badge, r.selected])).toEqual([
    ["auto", null, "FHD", true],
    ["step", 1080, "FHD", false],
    ["step", 720, "HD", false],
  ]);
  const capped = qualityRows({ ...q, cap: 720, original: true });
  expect(capped.map((r) => [r.kind, r.badge, r.selected])).toEqual([
    ["auto", null, false],
    ["original", "4K", false],
    ["step", "FHD", false],
    ["step", "HD", true],
  ]);
  expect(qualityRows({ ...q, cap: 2160, original: true }).find((r) => r.kind === "original")?.selected).toBe(true);
  // HD asked for an SD file (a pick before the picture): the file plays as it is, Original is the one in force.
  const sd = { ...q, sourceWidth: 640, sourceHeight: 360, steps: [], cap: 720, original: true };
  expect(qualityRows(sd).map((r) => [r.kind, r.badge, r.selected])).toEqual([
    ["auto", null, false],
    ["original", "SD", true],
  ]);
  // APP-63: a scope film is named by its class, not its frame height ("Auto (800p)", "1604p" on staging).
  const scope = { ...q, width: 1920, height: 800, sourceWidth: 3840, sourceHeight: 1604, original: true };
  expect(qualityRows(scope).map((r) => [r.cap, r.badge])).toEqual([
    [null, "FHD"],
    [2160, "4K"],
    [1080, "FHD"],
    [720, "HD"],
  ]);
});

test("quality and volume stay on the device until changed", async () => {
  const store = new Map<string, string>();
  const kv = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => void store.set(k, v),
  };
  const q = qualityPref(kv);
  expect(await q.get()).toBeNull();
  await q.set(720);
  expect(await q.get()).toBe(720);
  await q.set(null);
  expect(await q.get()).toBeNull();
  const v = volumePref(kv);
  expect(await v.get()).toEqual({ volume: 1, muted: false });
  await v.set(0.3, true);
  expect(await v.get()).toEqual({ volume: 0.3, muted: true });
  await kv.set("catodi.volume", "7,0");
  expect((await v.get()).volume).toBe(1);
});

const lateCredits = { kind: "credits", startMs: 2_700_000, endMs: 3_000_000 } as Marker;
test("the up-next card starts at the credits marker, else 25 s before the end", () => {
  expect(upNextAt([lateCredits], 3_000_000)).toBe(2_700_000);
  expect(upNextAt([], 3_000_000)).toBe(2_975_000);
  // a "credits" part in the first half is no credits
  expect(upNextAt([{ ...lateCredits, startMs: 60_000 }], 3_000_000)).toBe(2_975_000);
});
test("the card stays away without a next episode, when cancelled or without a duration", () => {
  expect(upNextShown(2_990_000, 3_000_000, [], true, false)).toBe(true);
  expect(upNextShown(2_900_000, 3_000_000, [], true, false)).toBe(false);
  expect(upNextShown(2_900_000, 3_000_000, [lateCredits], true, false)).toBe(true);
  expect(upNextShown(2_990_000, 3_000_000, [], false, false)).toBe(false);
  expect(upNextShown(2_990_000, 3_000_000, [], true, true)).toBe(false);
  expect(upNextShown(10, 0, [], true, false)).toBe(false);
});
test("Skip credits starts the next episode, and only then", () => {
  const next = { kind: "episode" };
  expect(skipsToNext(lateCredits, 3_000_000, next)).toBe(true);
  // A film, the last episode, and a queue's next title: past the credits, as ever.
  expect(skipsToNext(lateCredits, 3_000_000, null)).toBe(false);
  expect(skipsToNext(lateCredits, 3_000_000, { kind: "movie" })).toBe(false);
  // Opening credits and the other marks are jumped over.
  expect(skipsToNext({ ...lateCredits, startMs: 60_000 }, 3_000_000, next)).toBe(false);
  expect(skipsToNext({ ...lateCredits, kind: "intro" }, 3_000_000, next)).toBe(false);
});
test("From the start is offered around the resume point of a playback that resumed", () => {
  expect(offersStart(600_000, 600_000)).toBe(true);
  expect(offersStart(590_000, 600_000)).toBe(true); // a seek back 10 s
  expect(offersStart(631_000, 600_000)).toBe(false); // played on
  expect(offersStart(0, 600_000)).toBe(false); // pressed
  expect(offersStart(0, 0)).toBe(false); // started at the beginning
});
test("the end time is the clock plus what is left at the speed, written in the person's language", () => {
  const now = Date.UTC(2026, 10, 27, 12, 0, 0);
  expect(endsAt(now, 0, 3_600_000)).toBe(now + 3_600_000);
  expect(endsAt(now, 1_800_000, 3_600_000, 2)).toBe(now + 900_000);
  expect(endsAt(now, 4_000_000, 3_600_000)).toBe(now);
  const local = new Date(2026, 10, 27, 22, 25).getTime();
  expect(clockTime(local, "de")).toBe("22:25");
  expect(clockTime(local, "it")).toBe("22:25");
  expect(clockTime(local, "en")).toMatch(/^10:25\sPM$/);
  expect(speedLabel(0.75, "de")).toBe("0,75×");
  expect(speedLabel(1.5, "en")).toBe("1.5×");
});

test("Android TV remote: OK pauses at once with the controls hidden, left and right seek, up and down show them, a focused control keeps its keys", () => {
  // What Android TV sends: each key once, on its release (eventKeyAction 1).
  const k = (eventType: string, up: boolean) => tvKey({ eventType, eventKeyAction: 1 }, up);
  expect(k("select", false)).toBe("toggle");
  for (const d of ["up", "down"]) expect(k(d, false)).toBe("show");
  expect(k("left", false)).toBe("back");
  expect(k("right", false)).toBe("fwd");
  // Controls up: the focused control takes OK and the arrows (OK on Play is Play's press, never twice).
  expect(k("select", true)).toBeNull();
  expect(k("left", true)).toBeNull();
  // The media keys are the media session's; toggling here too undid its toggle.
  for (const m of ["playPause", "play", "pause"]) {
    expect(k(m, false)).toBeNull();
    expect(k(m, true)).toBeNull();
  }
  expect(tvKey({ eventType: "focus", eventKeyAction: -1 }, false)).toBeNull();
});

test("Android TV remote: the focused scrubber keeps seeking, a held arrow seeks on until let go (ATV-7)", () => {
  const k = (eventType: string, up: boolean, scrub = false, a = 1) =>
    tvKey({ eventType, eventKeyAction: a }, up, false, scrub);
  // The scrubber focused: left and right seek again, OK plays or pauses, up and down are the native focus moves.
  expect(k("right", true, true)).toBe("fwd");
  expect(k("left", true, true)).toBe("back");
  expect(k("select", true, true)).toBe("toggle");
  expect(k("up", true, true)).toBeNull();
  expect(k("down", true, true)).toBeNull();
  // Held: the long press starts a hold (hidden or on the scrubber), its release ends it.
  expect(k("longRight", false, false, 0)).toBe("hold-fwd");
  expect(k("longLeft", true, true, 0)).toBe("hold-back");
  expect(k("longRight", true, false, 0)).toBeNull(); // another control: the D-pad moves the focus
  expect(k("longRight", true, true, 1)).toBe("let-go");
  expect(k("longLeft", true, false, 1)).toBe("let-go");
  // Faster the longer it is held.
  expect([0, 3, 4, 11, 12, 23, 24, 99].map(seekStep)).toEqual([
    10_000, 10_000, 30_000, 30_000, 60_000, 60_000, 120_000, 120_000,
  ]);
});

test("Siri Remote: a swipe on the touch surface acts like an arrow", () => {
  // react-native-tvos sends swipes without a key action, once, when the swipe ends.
  const acts = ["swipeUp", "swipeDown", "swipeLeft", "swipeRight"].map((d) => tvKey({ eventType: d }, false, true));
  expect(acts).toEqual(["show", "show", "back", "fwd"]);
  for (const d of ["swipeUp", "swipeLeft"]) expect(tvKey({ eventType: d }, true, true)).toBeNull();
});

test("Android TV remote: a key acts once, on its release; a held key once when let go", () => {
  // The release counts (it was dropped, so OK never paused); a press, when the native flag sends one, does not.
  expect(tvKey({ eventType: "select", eventKeyAction: 1 }, false)).toBe("toggle");
  expect(tvKey({ eventType: "select", eventKeyAction: 0 }, false)).toBeNull();
  expect(tvKey({ eventType: "select", eventKeyAction: "1" }, false)).toBe("toggle");
  // A held OK or arrow comes as long* on press and release: one act, on the release.
  expect([0, 1].map((a) => tvKey({ eventType: "longSelect", eventKeyAction: a }, false))).toEqual([null, "toggle"]);
  expect([0, 1].map((a) => tvKey({ eventType: "longDown", eventKeyAction: a }, false))).toEqual([null, "show"]);
  expect(tvKey({ eventType: "longPlayPause", eventKeyAction: 1 }, false)).toBeNull();
});

test("Apple TV remote: Play/Pause toggles, controls up or not (no media session takes it there)", () => {
  for (const up of [false, true]) {
    expect(tvKey({ eventType: "playPause", eventKeyAction: 1 }, up, true)).toBe("toggle");
    expect(tvKey({ eventType: "playPause", eventKeyAction: 0 }, up, true)).toBeNull();
  }
  // Held, it is the system's (long play/pause); the other keys work as on Android TV.
  expect(tvKey({ eventType: "longPlayPause", eventKeyAction: 1 }, false, true)).toBeNull();
  expect(tvKey({ eventType: "select", eventKeyAction: 1 }, false, true)).toBe("toggle");
  expect(tvKey({ eventType: "select", eventKeyAction: 1 }, true, true)).toBeNull();
  // The focused scrubber (IOS-8): a click on the pad's edge (an arrow's release) and a swipe both seek.
  expect(tvKey({ eventType: "right", eventKeyAction: 1 }, true, true, true)).toBe("fwd");
  expect(tvKey({ eventType: "swipeLeft" }, true, true, true)).toBe("back");
  expect(tvKey({ eventType: "longRight", eventKeyAction: 0 }, true, true, true)).toBe("hold-fwd");
});

test("a tapped language row goes with Play as a pick; an untapped one sends nothing (the memory wins)", () => {
  // Untapped: the page's highlighted row is only what it shows.
  expect(rowParams(true, null, "cp_de")).toEqual({});
  expect(rowParams(false, null, "de")).toEqual({});
  // A tapped row that is no longer offered falls back to the default: not a pick either.
  expect(rowParams(false, "fr", "de")).toEqual({});
  expect(rowParams(true, "cp_it", "cp_it")).toEqual({ copy: "cp_it", pick: "chosen" });
  expect(rowParams(false, "it", "it")).toEqual({ lang: "it", pick: "chosen" });
});

test("pickedCopy: the start's copyPick for a picked copy the player opens", () => {
  const screen = {
    copies: [
      { id: "cp_de", audioLanguage: "de" },
      { id: "cp_it", audioLanguage: "it" },
    ],
  };
  expect(pickedCopy(screen, "cp_it", undefined, "chosen")).toBe("chosen");
  expect(pickedCopy(screen, undefined, "it", "chosen")).toBe("chosen");
  // The error screen's other copy: its own language for this playback.
  expect(pickedCopy(screen, "cp_it", undefined, "once")).toBe("once");
  // Every default: no pick.
  expect(pickedCopy(screen, "cp_it")).toBeUndefined();
  expect(pickedCopy(screen, undefined, undefined, "chosen")).toBeUndefined();
  expect(pickedCopy(screen, "cp_it", undefined, "1")).toBeUndefined();
  // A series language this episode does not have: the default copy plays, no pick.
  expect(pickedCopy(screen, undefined, "fr", "chosen")).toBeUndefined();
});

test("pickedScreen: the player screen asks for the picked copy's start, a default asks nothing", () => {
  const screen = {
    copies: [
      { id: "cp_de", audioLanguage: "de" },
      { id: "cp_it", audioLanguage: "it" },
    ],
    defaults: { copyId: "cp_de" },
  };
  expect(pickedScreen(screen, "cp_it", undefined, "chosen")).toEqual({ copyId: "cp_it", copyPick: "chosen" });
  // A series row names a language: the episode's copy in it.
  expect(pickedScreen(screen, undefined, "it", "chosen")).toEqual({ copyId: "cp_it", copyPick: "chosen" });
  expect(pickedScreen(screen, "cp_de", undefined, "once")).toEqual({ copyId: "cp_de", copyPick: "once" });
  expect(pickedScreen(screen, "cp_it")).toBeUndefined();
  expect(pickedScreen(screen, undefined, "fr", "chosen")).toBeUndefined();
});

test("keptPick: a new session of a picked copy keeps its language without remembering it again", () => {
  expect(keptPick("chosen")).toBe("once");
  expect(keptPick("once")).toBe("once");
  expect(keptPick(undefined)).toBeUndefined();
});

test("PLAY-6: only a format refusal steps a playback down; network, session and unknown native errors keep retrying", () => {
  const e = (code: string, message = "") => errorBody(code, message);
  // Web: the media element's decode and source errors, hls.js refusing the codecs.
  for (const code of ["media.3", "media.4", "hls.bufferAppendError", "hls.manifestIncompatibleCodecsError"])
    expect(refused(e(code))).toBe(true);
  expect(refused(e("hls.bufferAddCodecError"))).toBe(true);
  for (const code of ["media.1", "media.2", "media", "stall", "mediakeys", "hls.fragLoadError", "hls.levelLoadTimeOut"])
    expect(refused(e(code))).toBe(false);
  // iOS: AVFoundation/CoreMedia format and decode codes refuse; URL errors do not.
  const ios = (detail: string) => e("player.native", `Failed to load the player item: Cannot Open (${detail})`);
  expect(refused(mayday)).toBe(true);
  expect(refused(ios("AVFoundationErrorDomain -11829"))).toBe(true);
  expect(refused(ios("CoreMediaErrorDomain -12642"))).toBe(true);
  expect(refused(ios("NSURLErrorDomain -1009"))).toBe(false);
  expect(refused(ios("AVFoundationErrorDomain -11800"))).toBe(false);
  // The iPad's own log for Mayday's HEVC 4K transcode: "no alternates with valid codecs", then CoreMedia -15517. The
  // refusal can sit under a generic outer code; any code in the text counts.
  expect(refused(ios("AVFoundationErrorDomain -11800; CoreMediaErrorDomain -15517"))).toBe(true);
  expect(fallbackAfter(null, "transcode", ios("CoreMediaErrorDomain -15517"), false)).toBe("safe");
  // Android: ExoPlayer 4xxx (decoder, format) refuses, 2xxx (IO) does not.
  const exo = (n: number, name: string) =>
    e("player.native", `A playback exception has occurred: x (PlaybackException ${n}; ${name})`);
  expect(refused(exo(4003, "ERROR_CODE_DECODING_FAILED"))).toBe(true);
  expect(refused(exo(4005, "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED"))).toBe(true);
  expect(refused(exo(2001, "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED"))).toBe(false);
  // Its parser crashing on the stream comes as the I/O code 2000: a refusal; a plain 2000 stays the network's.
  const crash = e(
    "player.native",
    "A playback exception has occurred: Source error Unexpected IllegalArgumentException (PlaybackException 2000; ERROR_CODE_IO_UNSPECIFIED)",
  );
  expect(fallbackAfter(null, "direct-stream", crash, false)).toBe("convert");
  expect(fallbackAfter("convert", "transcode", crash, false)).toBe("safe");
  expect(fallbackAfter(null, "direct-stream", exo(2000, "ERROR_CODE_IO_UNSPECIFIED"), false)).toBeNull();
  // No native code (an older patch): conservative, not refused.
  expect(refused(e("player.native", "Cannot Open"))).toBe(false);
  // A transient error before the first frame no longer downgrades anything.
  expect(fallbackAfter(null, "transcode", e("hls.fragLoadError"), false)).toBeNull();
  expect(fallbackAfter(null, "direct-stream", ios("NSURLErrorDomain -1001"), false)).toBeNull();
  expect(fallbackAfter(null, "direct-play", exo(2004, "ERROR_CODE_IO_BAD_HTTP_STATUS"), true)).toBeNull();
  // A transcode that never showed a frame steps down to H.264 and AAC whatever the code, even none (the TestFlight
  // build's bare "Cannot Open", Mayday rp_01m96nrgrw8vcr3dkj8wah9y3g); the network only retries.
  expect(fallbackAfter("convert", "transcode", e("player.native", "Cannot Open"), false)).toBe("safe");
  expect(
    fallbackAfter(null, "transcode", e("player.native", "Failed to load the player item: Cannot Open"), false),
  ).toBe("safe");
  expect(fallbackAfter(null, "transcode", e("media.3"), false)).toBe("safe");
  for (const net of [
    e("hls.fragLoadError"),
    e("hls.manifestLoadTimeOut"),
    e("media.2"),
    ios("NSURLErrorDomain -1009"),
    ios("AVFoundationErrorDomain -11800; CoreMediaErrorDomain -12938"),
    exo(2001, "ERROR_CODE_IO_NETWORK_CONNECTION_FAILED"),
  ])
    expect(fallbackAfter(null, "transcode", net, false)).toBeNull();
  // Once it began, only a real refusal changes anything, and a transcode stays as it is.
  expect(fallbackAfter(null, "transcode", e("player.native", "Cannot Open"), true)).toBeNull();
  const profile = { containers: ["mp4", "mov"], video: [], audio: [], maxHeight: 720 };
  expect(startProfile(profile, "stream")).toEqual({ ...profile, containers: [] });
  expect(startProfile(profile, null)).toBe(profile);
});

test("ATV-15: a codec the decoder failed on leaves later starts' profile; H.264 and AAC never do", () => {
  // staging rp_01m9pgnsdn0wvwzhjdk000mqgb, the Android TV emulator switching to an Italian AC3 track.
  const ac3 =
    "A playback exception has occurred: MediaCodecAudioRenderer error, index=1, format=Format(2, null, video/mp4, audio/ac3, null, 384000, it, [-1, -1, -1.0, null], [6, 48000]), format_supported=NO_UNSUPPORTED_SUBTYPE Decoder init failed: [-49999] (PlaybackException 4001; ERROR_CODE_DECODER_INIT_FAILED)";
  expect(refusedCodec(ac3)).toBe("ac3");
  expect(
    refusedCodec(
      "MediaCodecVideoRenderer error, index=0, format=Format(1, null, video/x-matroska, video/hevc, hvc1.2.4.H153.90, -1, null, [3840, 1600, 23.976, ColorInfo(BT2020, Limited range, SMPTE 2084 (PQ), false, 10bit Luma, 10bit Chroma)], [-1, -1]), format_supported=NO_EXCEEDS_CAPABILITIES",
    ),
  ).toBe("hevc");
  expect(refusedCodec(ac3.replace("audio/ac3", "audio/mp4a-latm"))).toBeUndefined();
  expect(refusedCodec("A playback exception has occurred: Source error (PlaybackException 2001; X)")).toBeUndefined();
  const profile = {
    containers: ["mp4"],
    video: [
      { codec: "h264", maxWidth: 3840, maxHeight: 2160 },
      { codec: "hevc", maxWidth: 3840, maxHeight: 2160 },
    ],
    audio: [{ codec: "aac" }, { codec: "ac3" }],
  };
  expect(startProfile(profile, null, new Set(["ac3", "hevc"]))).toEqual({
    ...profile,
    video: [{ codec: "h264", maxWidth: 3840, maxHeight: 2160 }],
    audio: [{ codec: "aac" }],
  });
});

test("ATV-12: an end long before the item's is a failure the player recovers, and it steps the stream down", () => {
  const hour = 3_600_000;
  expect(endedEarly(0, 2 * hour, false)).toBe(true); // right after "Preparing the stream…"
  expect(endedEarly(hour, 2 * hour, true)).toBe(true);
  expect(endedEarly(2 * hour - 500, 2 * hour, true)).toBe(false); // the real end
  expect(endedEarly(0, 0, true)).toBe(false); // no known duration: only before the first frame
  expect(endedEarly(0, 0, false)).toBe(true);
  const ended = errorBody("player.ended", "ended at 0 of 8940000 ms");
  expect(fallbackAfter(null, "transcode", ended, false)).toBe("safe");
  expect(fallbackAfter(null, "direct-play", ended, false)).toBe("convert");
});

test("a finger on the scrubber keeps the controls up past the hide time; they hide 4 s after it lets go", () => {
  // The player's effect on an injected clock: each change (or touch) cancels the count and starts hudHideIn's anew.
  let now = 0;
  let hideAt: number | null = null;
  const st = { shown: true, playing: true, panel: false, scrubbing: false };
  const touch = (patch: Partial<typeof st> = {}) => {
    Object.assign(st, patch, { shown: true });
    const ms = hudHideIn(st);
    hideAt = ms === null ? null : now + ms;
  };
  const wait = (ms: number) => {
    now += ms;
    if (hideAt !== null && now >= hideAt) {
      st.shown = false;
      hideAt = null;
    }
  };
  touch({ scrubbing: true }); // the drag starts
  wait(HUD_HIDE_MS * 3); // a long, slow drag
  expect(st.shown).toBe(true);
  touch({ scrubbing: false }); // released
  wait(HUD_HIDE_MS - 1);
  expect(st.shown).toBe(true);
  wait(1);
  expect(st.shown).toBe(false);
});

test("the controls stay while paused or a menu is open, and hide only once shown", () => {
  const base = { shown: true, playing: true, panel: false, scrubbing: false };
  expect(hudHideIn(base)).toBe(HUD_HIDE_MS);
  expect(hudHideIn({ ...base, playing: false })).toBeNull();
  expect(hudHideIn({ ...base, panel: true })).toBeNull();
  expect(hudHideIn({ ...base, scrubbing: true })).toBeNull();
  expect(hudHideIn({ ...base, shown: false })).toBeNull();
});

test("TV: a remote key while the controls show restarts their count; focus moves and hidden controls do not", () => {
  expect(tvAwake({ eventType: "left", eventKeyAction: 0 }, true)).toBe(true);
  expect(tvAwake({ eventType: "right", eventKeyAction: 0 }, true)).toBe(true);
  expect(tvAwake({ eventType: "blur" }, true)).toBe(false);
  expect(tvAwake({ eventType: "focus" }, true)).toBe(false);
  expect(tvAwake({ eventType: "left", eventKeyAction: 0 }, false)).toBe(false);
});

test("a touch tap closes a menu first, hides showing controls (paused too), else brings them", () => {
  expect(touchTap({ panel: true, shown: true })).toBe("close");
  expect(touchTap({ panel: false, shown: true })).toBe("hide");
  expect(touchTap({ panel: false, shown: false })).toBe("show");
});

test("a stream the player refused before its first frame is converted on the next start, never asked for again", () => {
  // Mayday on an SDR iPad: AVPlayer refused a copied HDR stream on load, and every retry asked for the same stream.
  expect(fallbackAfter(null, "direct-stream", mayday, false)).toBe("convert");
  expect(fallbackAfter(null, "direct-play", errorBody("media.4", ""), false)).toBe("convert");
  expect(fallbackAfter("stream", "direct-stream", errorBody("media.4", ""), false)).toBe("convert");
  // After the first frame: a direct-play file still only streams, a copied stream keeps its retries.
  expect(fallbackAfter(null, "direct-play", errorBody("media.4", ""), true)).toBe("stream");
  expect(fallbackAfter(null, "direct-stream", errorBody("media.4", ""), true)).toBeNull();
  // A transcode after its first frame changes nothing (the usual give-up), and converting never steps back.
  expect(fallbackAfter(null, "transcode", errorBody("media.4", ""), true)).toBeNull();
  expect(fallbackAfter("convert", "transcode", errorBody("media.4", ""), true)).toBe("convert");
  expect(fallbackAfter("convert", "direct-play", errorBody("media.4", ""), true)).toBe("convert");
  const q: { containers: string[]; video: never[]; audio: never[]; maxHeight: number; loadFailed?: boolean } = {
    containers: ["mp4"],
    video: [],
    audio: [],
    maxHeight: 720,
  };
  expect(startProfile(q, "convert")).toEqual({ ...q, loadFailed: true });
});

test("a transcode the player refused before its first frame restarts as H.264 up to 1080p with AAC", () => {
  // Mayday on an A10 iPad (iPadOS 17): the SDR HEVC 3840x1606 transcode failed with "Cannot Open" after the
  // playlists, five times over, while H.264 1080p transcodes played on it.
  expect(fallbackAfter(null, "transcode", mayday, false)).toBe("safe");
  expect(fallbackAfter("convert", "transcode", mayday, false)).toBe("safe");
  // Safe is the last step: a safe transcode that fails again keeps the usual give-up.
  expect(fallbackAfter("safe", "transcode", mayday, false)).toBe("safe");
  expect(fallbackAfter("safe", "direct-play", errorBody("media.4", ""), true)).toBe("safe");
  const p: {
    containers: string[];
    video: { codec: string; maxWidth: number; maxHeight: number; maxLevel?: number }[];
    audio: { codec: string; maxChannels: number }[];
    loadFailed?: boolean;
  } = {
    containers: ["mp4", "mov"],
    video: [
      { codec: "h264", maxWidth: 3840, maxHeight: 2160, maxLevel: 52 },
      { codec: "hevc", maxWidth: 3840, maxHeight: 2160 },
    ],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "eac3", maxChannels: 8 },
    ],
  };
  expect(startProfile(p, "safe")).toEqual({
    containers: ["mp4", "mov"],
    video: [{ codec: "h264", maxWidth: 1920, maxHeight: 1080, maxLevel: 52 }],
    audio: [{ codec: "aac", maxChannels: 6 }],
    loadFailed: true,
  });
});

test("errorBody: every player error reaches the report with its native domain and code", () => {
  // iOS, as the patched expo-video writes it (Mayday on an iPad, 6 Dec 2026).
  expect(
    errorBody(
      "player.native",
      "Failed to load the player item: Cannot Open (AVFoundationErrorDomain -11828; CoreMediaErrorDomain -12642)",
    ),
  ).toMatchObject({ code: "player.native", domain: "AVFoundationErrorDomain", nativeCode: "-11828" });
  // Android: ExoPlayer's PlaybackException code and name.
  expect(
    errorBody(
      "player.native",
      "A playback exception has occurred: Source error (PlaybackException 2004; ERROR_CODE_IO_BAD_HTTP_STATUS)",
    ),
  ).toMatchObject({ domain: "PlaybackException", nativeCode: "2004" });
  expect(errorBody("media.4", "MEDIA_ERR_SRC_NOT_SUPPORTED")).toMatchObject({ domain: "MediaError", nativeCode: "4" });
  expect(errorBody("hls.fragLoadError", "networkError")).toMatchObject({
    domain: "hls.js",
    nativeCode: "fragLoadError",
  });
  // An older build's text names nothing: no domain, the text as it was.
  expect(errorBody("player.native", "Cannot Open")).toEqual({ code: "player.native", message: "Cannot Open" });
  expect(errorBody("x".repeat(100), "y".repeat(600))).toEqual({ code: "x".repeat(80), message: "y".repeat(500) });
});

test("appBuild: the native build number first, else the web bundle's commit, else dev", () => {
  expect(appBuild({ version: "0.0.2", build: "202612061755" }, "abc123")).toEqual({
    appVersion: "0.0.2",
    appBuild: "202612061755",
  });
  expect(appBuild(null, "4c267cf1a2b3")).toEqual({ appVersion: version, appBuild: "4c267cf1a2b3" });
  expect(appBuild(null, undefined).appBuild).toBe("dev");
});

test("the next play screen keeps the one native player (AirPlay stays on it); alone it clears, then goes", () => {
  const made: string[] = [];
  const log: string[] = [];
  const timers: (() => void)[] = [];
  const pool = onePlayer(
    () => {
      made.push(`p${made.length + 1}`);
      return made[made.length - 1] as string;
    },
    (p) => log.push(`idle ${p}`),
    (p) => log.push(`free ${p}`),
    30_000,
    (fn) => timers.push(fn),
  );
  const run = () => {
    for (const fn of timers.splice(0)) fn();
  };
  // Episode 1, then the next episode's screen: the old one leaves before the new one has its session.
  expect(pool.get()).toBe("p1");
  expect(pool.take()).toBe("p1");
  pool.url = "https://s/ep1";
  pool.give();
  expect(log).toEqual(["idle p1"]);
  expect(pool.url).toBe(""); // the item went with the session: the next screen loads its own
  expect(pool.get()).toBe("p1");
  expect(pool.take()).toBe("p1");
  run(); // the earlier graces run out while the second plays: nothing goes
  expect(log).toEqual(["idle p1"]);
  // Both drawn for a moment (a transition): the leaving one gives, the player plays on untouched.
  expect(pool.take()).toBe("p1");
  pool.give();
  expect(log).toEqual(["idle p1"]);
  expect(timers).toHaveLength(0);
  // Back home: cleared, and after the grace freed; the next play screen makes a new one.
  pool.give();
  pool.take();
  pool.give(); // left again within the grace: only the newest timer frees
  timers.shift()?.();
  expect(log).toEqual(["idle p1", "idle p1", "idle p1"]);
  run();
  expect(log).toEqual(["idle p1", "idle p1", "idle p1", "free p1"]);
  expect(pool.take()).toBe("p2");
  expect(made).toEqual(["p1", "p2"]);
});

test("a play screen's render keeps the shared player until its effect takes it, even when the grace runs out between", () => {
  const log: string[] = [];
  const timers: (() => void)[] = [];
  let n = 0;
  const pool = onePlayer(
    () => `p${++n}`,
    (p) => log.push(`idle ${p}`),
    (p) => log.push(`free ${p}`),
    30_000,
    (fn) => timers.push(fn),
  );
  pool.take();
  pool.give(); // the last screen left: the grace runs
  const drawn = pool.get(); // the next screen renders with the held player
  timers.shift()?.(); // the old grace runs out before the screen's effect
  expect(pool.take()).toBe(drawn); // the effect drives the player it drew, never a freed one
  expect(log).toEqual(["idle p1"]);
  // A render that never commits frees the player after its own grace.
  pool.give();
  pool.get();
  for (const fn of timers.splice(0)) fn();
  expect(log).toEqual(["idle p1", "idle p1", "free p1"]);
});

test("playButtonState: focusable but inert while starting, so the TV's first focus never lands on Next (ATV-17)", () => {
  expect(playButtonState("starting")).toEqual({ focusable: true, pressable: false });
  expect(playButtonState("playing")).toEqual({ focusable: true, pressable: true });
  expect(playButtonState("error").focusable).toBe(false);
  expect(playButtonState("stopped").focusable).toBe(false);
});

test("Back from the player: the title page in its place unless that page opened it (C1-18)", () => {
  expect(titleBack("home", false, "ti_a", null)).toEqual({ ti: "ti_a" });
  expect(titleBack(undefined, false, "ti_s", 2)).toEqual({ ti: "ti_s", season: "2" });
  expect(titleBack("title", false, "ti_s", 2)).toBeNull(); // played from the title page: back there as now
  expect(titleBack("home", true, "ti_a", null)).toBeNull(); // a guest has no title page
  expect(titleBack("home", false, undefined, null)).toBeNull();
});

test("the skip button and the next episode's card take OK over the bare picture only", () => {
  const press = (eventType: string, up: boolean, offer: "skip" | "next" | null) =>
    tvKey({ eventType, eventKeyAction: 1 }, up, false, false, offer);
  expect(press("select", false, null)).toBe("toggle");
  expect(press("select", false, "skip")).toBeNull();
  expect(press("right", false, "skip")).toBe("fwd");
  expect(press("select", false, "next")).toBeNull();
  expect(press("right", false, "next")).toBeNull(); // between the card's two buttons
  expect(press("down", false, "next")).toBe("show");
});

test("a native stream has shown a picture only once it really plays, so a refusal before that steps down", () => {
  // AVPlayer: ready and told to play, still waiting for its first frame.
  const waiting = nativeState("readyToPlay", true, false);
  expect(waiting).toEqual({ playing: true, buffering: false, picture: null });
  const refusal = errorBody(
    "player.native",
    "Cannot Open (AVFoundationErrorDomain -11848; CoreMediaErrorDomain -15517)",
  );
  expect(fallbackAfter(null, "direct-stream", refusal, waiting.picture === "shown")).toBe("convert");
  expect(nativeState("readyToPlay", true, true).picture).toBe("shown");
  expect(nativeState("readyToPlay", false, false).picture).toBe("held");
  expect(nativeState("loading", true, false)).toEqual({ playing: true, buffering: true, picture: null });
  expect(nativeState("error", true, false)).toEqual({ playing: false, buffering: false, picture: null });
});

test("a play or pause while a stream loads decides whether it starts, on the next stream the hold does again", () => {
  const i = viewerIntent();
  i.load();
  expect([i.plays(false), i.plays(true)]).toEqual([true, false]);
  i.say(false);
  expect(i.plays(false)).toBe(false);
  i.say(true);
  expect(i.plays(true)).toBe(true);
  i.load();
  expect([i.plays(false), i.plays(true)]).toEqual([true, false]);
  // The remote's key goes to the player itself: its first answer is no press, a change is one.
  i.hear(true);
  expect(i.plays(true)).toBe(false);
  i.hear(false);
  expect(i.plays(false)).toBe(false);
  i.load();
  i.hear(false);
  expect(i.plays(false)).toBe(true);
});
