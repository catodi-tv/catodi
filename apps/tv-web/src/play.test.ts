import { expect, test } from "bun:test";
import { translator } from "@catodi/i18n";
import type { S } from "./api.ts";
import {
  activeMarker,
  audioSub,
  barFocus,
  barKey,
  chapterAt,
  chapterStep,
  clearLoading,
  clock,
  copyPick,
  cueLines,
  detach,
  errorBody,
  eventLog,
  failKey,
  fallbackAfter,
  forcedIn,
  giveUpKey,
  goneAction,
  hintSize,
  hintSum,
  keepsSeekRow,
  keptPick,
  offersStart,
  playerBack,
  playerCaption,
  playWith,
  pointerAt,
  pointerWake,
  pressGuard,
  previewAt,
  qualityRows,
  reasonText,
  refused,
  retryBudget,
  rowSub,
  screenWithDefaults,
  seekStep,
  sessionWithDefaults,
  signedClock,
  signedMs,
  skipKey,
  skipsToNext,
  stallWatch,
  startGuard,
  startProfile,
  subLift,
  subtitleWords,
  trackDetail,
  trackGroups,
  trackLabel,
  trickFrame,
  tvOffsets,
  tvQuality,
} from "./play.ts";

const t = translator("en");

// Mayday on an A10 iPad: AVPlayer's "Cannot Open" on an HEVC 4K transcode, as the patched expo-video writes it.
const mayday = errorBody(
  "player.native",
  "Failed to load the player item: Cannot Open (AVFoundationErrorDomain -11828; CoreMediaErrorDomain -12642)",
);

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
  const p = { containers: ["mp4", "mkv"], video: [], audio: [], maxHeight: 1080 };
  expect(startProfile(p, "stream")).toEqual({ ...p, containers: [] });
  expect(startProfile(p, null)).toBe(p);
});

test("direct play and native HLS use <video src>; hls.js only without native HLS", () => {
  expect(playWith("direct-play", false)).toBe("src");
  expect(playWith("transcode", true)).toBe("src");
  expect(playWith("transcode", false)).toBe("hls.js");
  expect(playWith("direct-stream", false)).toBe("hls.js");
});

test("the event log hands out what happened since the last heartbeat, at most 50", () => {
  const log = eventLog(() => new Date("2026-11-24T10:00:00Z"));
  log.add("play", 1200.4);
  log.add("stall", -5, "waiting");
  expect(log.take()).toEqual([
    { at: "2026-11-24T10:00:00.000Z", kind: "play", positionMs: 1200, detail: undefined },
    { at: "2026-11-24T10:00:00.000Z", kind: "stall", positionMs: 0, detail: "waiting" },
  ]);
  expect(log.take()).toEqual([]);
  for (let i = 0; i < 60; i++) log.add("seek", i);
  const kept = log.take();
  expect(kept.length).toBe(50);
  expect(kept[0]?.positionMs).toBe(10);
});

test("clock", () => {
  expect(clock(7_000)).toBe("0:07");
  expect(clock(725_000)).toBe("12:05");
  expect(clock(3_730_000)).toBe("1:02:10");
  expect(clock(-1)).toBe("0:00");
});

test("track labels: the language's own name and the stream's facts, never the file's title (W8b.1)", () => {
  // The C1 tour's file: raw titles "german Aac 2.0 256 kbps" and "danish".
  const mixed = [
    { language: "de", codec: "aac", channels: 2, title: "german Aac 2.0 256 kbps" },
    { language: "da", codec: "ac3", channels: 6, title: "danish" },
    { language: "sw", codec: "pcm_s16le", channels: 1, title: null },
    { language: "pt-BR", codec: "eac3", channels: 8, title: null },
    { language: null, codec: "truehd", channels: null, title: "Track 5" },
  ];
  expect(mixed.map((a) => `${trackLabel(t, a)} · ${trackDetail(a)}`)).toEqual([
    "Deutsch · AAC · 2 ch",
    "Dansk · Dolby Digital · 5.1",
    "Swahili · PCM · Mono",
    "Português (BR) · Dolby Digital Plus · 7.1",
    "Unknown language · Dolby TrueHD",
  ]);
  const sub = {
    index: 3,
    language: null,
    title: "Signs",
    forced: true,
    hearingImpaired: false,
    image: false,
    url: null,
    selected: false,
  };
  expect(trackLabel(t, sub)).toBe("Unknown language");
  expect(subtitleWords(t, [sub])(sub)).toEqual({ name: "Unknown language", sub: "signs only" });
});

test("reasons in plain words", () => {
  expect(reasonText(t, { code: "audio-codec", params: { codec: "truehd" } })).toBe(
    "This device cannot play Dolby TrueHD sound, so the sound is converted.",
  );
  // The C1's status line said "cannot open matroska,webm files".
  expect(reasonText(t, { code: "container", params: { container: "matroska,webm" } })).toBe(
    "This device cannot open MKV files, so the video is repackaged on the fly.",
  );
});

test("the skip button: none without markers, the marker's words inside one, gone 2 s before its end", () => {
  expect(activeMarker([], 20_000)).toBeNull();
  const intro = { kind: "intro", startMs: 5_000, endMs: 65_000, source: "fingerprint" } as const;
  expect(activeMarker([intro], 4_999)).toBeNull();
  expect(activeMarker([intro], 5_000)).toBe(intro);
  expect(activeMarker([intro], 63_000)).toBeNull();
  expect(t(skipKey.intro)).toBe("Skip intro");
  expect(t(skipKey.credits)).toBe("Skip credits");
});

test("Skip credits starts the next episode: only the closing ones, and never after a film or the last episode", () => {
  const credits = { kind: "credits", startMs: 2_400_000 } as const;
  const episode = { kind: "episode" } as const;
  expect(skipsToNext(credits, 2_520_000, episode)).toBe(true);
  expect(skipsToNext(credits, 2_520_000, null)).toBe(false);
  expect(skipsToNext(credits, 2_520_000, { kind: "movie" })).toBe(false); // a film's collection: its card asks first
  expect(skipsToNext({ kind: "intro", startMs: 2_400_000 }, 2_520_000, episode)).toBe(false);
  expect(skipsToNext({ kind: "credits", startMs: 60_000 }, 2_520_000, episode)).toBe(false); // opening credits
});

test("From the start: near the resume point only, and not for a few seconds", () => {
  expect(offersStart(600_000, 600_000)).toBe(true);
  expect(offersStart(629_000, 600_000)).toBe(true);
  expect(offersStart(630_000, 600_000)).toBe(false);
  expect(offersStart(0, 600_000)).toBe(false); // already at the start
  expect(offersStart(12_000, 12_000)).toBe(false);
  expect(offersStart(5_000, 0)).toBe(false); // no resume point
});

test("focus always lands on the next card, Still watching and the error; while playing it follows the bar", () => {
  // The next card came up with no focus after a skip to the end: OK did nothing until an arrow key.
  for (const bar of ["hidden", "peek", "pointer", "bar"] as const) expect(barFocus(false, bar)).toBe("land");
  expect(barFocus(true, "bar")).toBe("land");
  expect(barFocus(true, "peek")).toBe("drop");
  expect(barFocus(true, "pointer")).toBe("keep");
});

test("track groups: the profile's languages in order, others by code, unknown last, commentary last", () => {
  const tr = (language: string | null, title: string | null = null, forced = false, hearingImpaired = false) => ({
    language,
    title,
    forced,
    hearingImpaired,
  });
  const g = trackGroups(
    [tr("en", "Commentary"), tr(null), tr("it", null, false, true), tr("it", null, true), tr("it"), tr("en"), tr("de")],
    ["de", "en"],
  );
  expect(g.map((x) => x.kind)).toEqual(["own", "other", "commentary"]);
  expect(g[0]?.tracks.map((t) => t.language)).toEqual(["de", "en"]);
  expect(g[1]?.tracks.map((t) => [t.language, t.forced, t.hearingImpaired])).toEqual([
    ["it", false, false],
    ["it", true, false],
    ["it", false, true],
    [null, false, false],
  ]);
  expect(trackGroups([], [])).toEqual([]);
  // A regional track sits with the profile's base language.
  expect(trackGroups([tr("pt-BR")], ["pt"])[0]?.kind).toBe("own");
});

test("forced signs in the playing sound's language; the offset kept per title on the 50 ms grid", () => {
  expect(forcedIn([{ language: "de", forced: true }], [{ language: "de", selected: true }])).toBe("de");
  expect(forcedIn([{ language: "de", forced: true }], [{ language: "en", selected: true }])).toBeNull();
  const m = new Map<string, string>();
  const o = tvOffsets({ get: (k) => m.get(k), set: (k, v) => void m.set(k, v) });
  expect(o.get("ti_1")).toBe(0);
  o.set("ti_1", 162);
  expect(o.get("ti_1")).toBe(150);
  o.set("ti_1", 9000);
  expect(o.get("ti_1")).toBe(2000);
  o.set("ti_1", 0);
  expect(m.get("catodi.audioOffset.ti_1")).toBe("");
  expect(o.get("ti_1")).toBe(0);
  expect(signedMs(150)).toBe("+150 ms");
  expect(signedMs(-50)).toBe("−50 ms");
  expect(signedMs(0)).toBe("0 ms");
});

test("resume: the start is reported until playback reached it, and sought again until it holds (W8b.1)", () => {
  const g = startGuard(84_000);
  // The C1 ignored the first seek and played from 0: no 0 is reported, the player seeks again.
  expect(g.at(0)).toBe(84_000);
  expect(g.pending(0)).toBe(84_000);
  expect(g.at(12_000)).toBe(84_000);
  // A seek lands on the keyframe before: close enough, the real position counts from here.
  expect(g.pending(81_000)).toBeNull();
  expect(g.at(81_000)).toBe(81_000);
  expect(g.at(10_000)).toBe(10_000);
  // The person seeking back before it got there counts at once.
  const h = startGuard(84_000);
  h.moved();
  expect(h.at(0)).toBe(0);
  expect(h.pending(0)).toBeNull();
  // From the beginning nothing is held.
  expect(startGuard(0).at(0)).toBe(0);
});

test("the C1 dropped the seek on playing too: the first timeupdates seek again, a few only", () => {
  const g = startGuard(84_000);
  for (let i = 0; i < 6; i++) expect(g.tick(0)).toBe(84_000);
  expect(g.tick(0)).toBeNull(); // a stream that cannot get there is not sought forever
  expect(g.at(0)).toBe(84_000); // and the saved point is still what the heartbeat says
  const h = startGuard(84_000);
  expect(h.tick(0)).toBe(84_000);
  expect(h.tick(83_000)).toBeNull(); // got there
  expect(h.tick(0)).toBeNull();
  expect(startGuard(0).tick(0)).toBeNull();
});

const de = translator("de");
const audio = (o: Partial<S["AudioTrack"]>) =>
  ({ index: 1, codec: "ac3", channels: 2, language: "de", title: null, selected: false, ...o }) as S["AudioTrack"];

test("sound rows say it in words: Stereo, 5.1 · Originalsprache, whose commentary; never the codec", () => {
  expect(audioSub(de, audio({}), "it")).toBe("Stereo");
  expect(audioSub(de, audio({ language: "it", channels: 6 }), "it")).toBe("5.1 · Originalsprache");
  expect(audioSub(de, audio({ language: "pt-BR", channels: null }), "pt")).toBe("Originalsprache");
  expect(audioSub(de, audio({ title: "Kommentar der Regisseurin" }), null)).toBe("Kommentar der Regisseurin");
  expect(audioSub(t, audio({ channels: 1 }), null)).toBe("Mono");
  expect(audioSub(de, audio({}), null)).not.toContain("AC3");
});

test("the bar's caption: the episode, what you hear, the subtitles", () => {
  const item = { kind: "episode", season: 2, number: 4, name: "Der Leuchtturm" } as S["Item"];
  const session = {
    audio: [audio({ selected: true })],
    subtitles: [{ index: 3, language: "en", selected: false, forced: false, hearingImpaired: false }],
  } as unknown as S["PlaybackSession"];
  expect(playerCaption(de, item, session)).toBe("S2 · F4 · Der Leuchtturm · Deutsch · Untertitel aus");
  (session.subtitles[0] as S["SubtitleTrack"]).selected = true;
  expect(playerCaption(de, { ...item, kind: "movie" }, session)).toBe("Deutsch · Untertitel English");
  expect(playerCaption(de, null, null)).toBe("");
  expect(playerCaption(de, { ...item, name: "4" }, null)).toBe("S2 · F4"); // the file gave only the number
});

test("twins get told apart: their own titles, else Spur n; a lone row keeps its line", () => {
  const sub = (index: number, o: Partial<S["SubtitleTrack"]>) =>
    ({ index, language: "en", title: null, forced: false, hearingImpaired: false, ...o }) as S["SubtitleTrack"];
  const all = [sub(1, { title: "Full" }), sub(2, {}), sub(3, { forced: true }), sub(4, { language: "it" })];
  const line = (y: S["SubtitleTrack"]) => (y.forced ? "nur Schilder" : "");
  expect(rowSub(de, all[0] as S["SubtitleTrack"], all, line)).toBe("Full");
  expect(rowSub(de, all[1] as S["SubtitleTrack"], all, line)).toBe("Spur 2");
  expect(rowSub(de, all[2] as S["SubtitleTrack"], all, line)).toBe("nur Schilder");
  expect(rowSub(de, all[3] as S["SubtitleTrack"], all, line)).toBe("");
});

test("APP-62: subtitles never read the same: SDH by title, picture against text, then English 2", () => {
  const sub = (index: number, o: Partial<S["SubtitleTrack"]>) =>
    ({
      index,
      language: "en",
      title: null,
      forced: false,
      hearingImpaired: false,
      image: false,
      ...o,
    }) as S["SubtitleTrack"];
  const all = [
    sub(1, {}),
    sub(2, { title: "English SDH" }),
    sub(3, { image: true }),
    sub(4, {}),
    sub(5, { forced: true }),
    sub(6, { language: "it" }),
    // C1-6: a lone picture track, and one with an SDH note, still say "picture subtitles".
    sub(7, { language: "ko", image: true }),
    sub(8, { language: "it", hearingImpaired: true, image: true }),
  ];
  const words = subtitleWords(de, all);
  expect(all.map((x) => [words(x).name, words(x).sub])).toEqual([
    ["English", ""],
    ["English", "für Hörgeschädigte"],
    ["English", "Bilduntertitel"],
    ["English 2", ""],
    ["English", "nur Schilder"],
    ["Italiano", ""],
    ["한국어", "Bilduntertitel"],
    ["Italiano", "für Hörgeschädigte · Bilduntertitel"],
  ]);
});

test("detach: hls.js destroyed and <video> left without a source, so no /s/ request follows a 410", () => {
  const calls: string[] = [];
  const v = {
    pause: () => calls.push("pause"),
    removeAttribute: (n: string) => calls.push(`remove ${n}`),
    load: () => calls.push("load"),
  };
  detach(v, { destroy: () => calls.push("destroy") });
  expect(calls).toEqual(["destroy", "pause", "remove src", "load"]);
  calls.length = 0;
  detach(v, null);
  expect(calls).toEqual(["pause", "remove src", "load"]);
});

test("failKey: a failed conversion says so, a refusal says the device cannot play it, else the API's message", () => {
  expect(t(failKey("playback.failed", "playback.no-worker"))).toBe(
    "The server could not prepare this file for playback. Try again in a moment.",
  );
  expect(failKey("playback.unsupported", "playback.no-worker")).toBe("playback.unsupported");
  expect(failKey("playback.no-worker", "playback.no-worker")).toBe("playback.no-worker");
});

test("the remote on a hidden or peeking bar: Left/Right seek at once, Up/Down and OK focus, OK skips a marker", () => {
  const k = (dir?: "up" | "down" | "left" | "right", ok = false, back = false) => ({ dir, ok, back });
  // The pointer's bar: any key is D-pad mode again and acts as on a peek (OK pauses, Up/Down focus the bar).
  for (const bar of ["hidden", "peek", "pointer"] as const) {
    expect(barKey(bar, k("left"), false)).toBe("back");
    expect(barKey(bar, k("right"), false)).toBe("forward");
    expect(barKey(bar, k("up"), false)).toBe("focus");
    expect(barKey(bar, k("down"), false)).toBe("focus");
    expect(barKey(bar, k(undefined, true), false)).toBe("toggle"); // OK pauses at once, it does not just show the bar
    expect(barKey(bar, k(undefined, true), true)).toBe("skip");
    expect(barKey(bar, k(undefined, false, true), false)).toBeNull(); // Back closes the player as before
    expect(barKey(bar, k(), false)).toBe("focus"); // a colour key just brings the bar up
  }
  // A focused bar: the D-pad moves between its controls.
  expect(barKey("bar", k("left"), false)).toBeNull();
  // OK on the shown bar presses the focused control in its keydown (Play after an OK pause plays again), with nothing
  // focused it plays or pauses (owner, 5 Dec).
  expect(barKey("bar", k(undefined, true), false, true)).toBe("press");
  expect(barKey("bar", k(undefined, true), true, true)).toBe("press");
  expect(barKey("bar", k(undefined, true), false)).toBe("toggle");
  expect(barKey("bar", k(undefined, false, true), false, true)).toBeNull();
});

test("subtitles move up above the bar and the preview while they are up, and back down when they hide", () => {
  expect(subLift(1080, [])).toBe(0); // bar hidden: the browser's own place
  expect(subLift(1080, [820])).toBe(276); // above the bar's foot, 16 px clear of it
  expect(subLift(1080, [820, 530.4])).toBe(566); // and above the preview over it
  // The cues sit on the safe area's bottom (54 px up): the lift adds only what makes the gap 16 px.
  expect(subLift(1080, [820], 54)).toBe(222); // cue foot 1026 - 222 = 804, 16 px clear of 820
  expect(subLift(1080, [820, 530.4], 54)).toBe(512);
  expect(subLift(1080, [1070], 54)).toBe(0); // a top inside the space under the cues lifts nothing
  expect(subLift(1080, [1080])).toBe(0); // a top level with the picture's edge covers nothing
  expect(subLift(1080, [1200])).toBe(0); // nothing over the picture
});

test("cue lines: tags gone, entities read, one box per line (C1-3)", () => {
  expect(cueLines("<i>Beautiful</i> dress.")).toEqual(["Beautiful dress."]);
  expect(cueLines("<v Nick>- Hi &amp; bye\n<c.yellow>- 1 &lt; 2</c>\n")).toEqual(["- Hi & bye", "- 1 < 2"]);
  expect(cueLines("")).toEqual([]);
});

test("chapters on the TV bar: the one the position is in, and the chapter step", () => {
  const ch = [{ startMs: 0 }, { startMs: 60_000 }, { startMs: 120_000 }];
  expect(chapterAt(ch, 70_000)).toBe(ch[1]);
  expect(chapterAt([{ startMs: 5000 }], 1000)).toBeUndefined();
  expect(chapterStep(ch, 10_000, 1)).toBe(60_000);
  expect(chapterStep(ch, 120_000, 1)).toBeNull();
  expect(chapterStep(ch, 90_000, -1)).toBe(60_000);
  expect(chapterStep(ch, 62_000, -1)).toBe(0); // within 3 s: the one before
  expect(chapterStep(ch, 2000, -1)).toBeNull();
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
  expect(w(7900, 5000, true)).toBe(false);
  expect(w(8000, 5000, true)).toBe(true);
  expect(w(9000, 5000, true)).toBe(false);
  expect(w(10000, 5200, true)).toBe(false);
  expect(w(30000, 5200, false)).toBe(false);
  expect(w(37000, 5200, true)).toBe(false);
  expect(w(38000, 5200, true)).toBe(true);
});

test("the stall watch counts a seek that gets nowhere: the target position stands still (W10b.4)", () => {
  const w = stallWatch(8000);
  // A seeking element keeps currentTime at the target; a new target (scrubbing) starts over.
  expect(w(0, 900_000, true)).toBe(false);
  expect(w(5_000, 960_000, true)).toBe(false);
  expect(w(12_000, 960_000, true)).toBe(false);
  expect(w(13_000, 960_000, true)).toBe(true);
});

test("an older server's session and screen get empty defaults", () => {
  const s = sessionWithDefaults({ id: "ps_1" } as S["PlaybackSession"]);
  expect([s.audio, s.subtitles, s.markers, s.chapters]).toEqual([[], [], [], []]);
  expect(
    sessionWithDefaults({ ...s, chapters: [{ startMs: 0, title: "a" }] } as S["PlaybackSession"]).chapters.length,
  ).toBe(1);
  const p = screenWithDefaults({ item: {} } as S["PlayerScreen"]);
  expect(p.copies).toEqual([]);
  expect(p.defaults.subtitle).toBeUndefined();
});

test("spent retries blame the server only when it was unreachable", () => {
  expect(giveUpKey("start failed")).toBe("network");
  expect(giveUpKey("stall")).not.toBe("network");
  expect(giveUpKey("playback.interrupted")).toBe("tvErrorConversion"); // the worker kept going away, not the TV
  expect(giveUpKey("session gone")).not.toBe("network");
});

test("Loading ends once the position rises with a session, in any mode", () => {
  const loading = { at: "loading" };
  expect(clearLoading(loading, 1000, 1200, true)).toEqual({ at: "playing" });
  expect(clearLoading(loading, 1000, 1000, true)).toBe(loading);
  expect(clearLoading(loading, 1000, 1200, false)).toBe(loading);
  const failed = { at: "failed" };
  expect(clearLoading(failed, 0, 5, true)).toBe(failed);
});

test("seekStep: 10 s a press, growing while the key is held", () => {
  expect([0, 3, 4, 11, 12, 23, 24, 100].map(seekStep)).toEqual([
    10_000, 10_000, 30_000, 30_000, 60_000, 60_000, 120_000, 120_000,
  ]);
});

test("qualityRows: Auto names what it picked, Original only when the file plays as it is", () => {
  const q = {
    width: 1920,
    height: 800,
    bitrateKbps: 8000,
    cap: null,
    sourceWidth: 1920,
    sourceHeight: 800,
    original: true,
    steps: [{ height: 720, bitrateKbps: 4000 }],
  };
  // A scope film (1920 × 800) is 1080p, and Original caps at its class (APP-63).
  expect(qualityRows(q).map((r) => [r.kind, r.cap, r.badge, r.selected])).toEqual([
    ["auto", null, "FHD", true],
    ["original", 1080, "FHD", false],
    ["step", 720, "HD", false],
  ]);
  const capped = qualityRows({ ...q, cap: 720, original: false });
  expect(capped.map((r) => [r.kind, r.badge, r.selected])).toEqual([
    ["auto", null, false],
    ["step", "HD", true],
  ]);
});

test("tvQuality keeps a height cap, Auto is empty, junk is Auto", () => {
  const m = new Map<string, string>();
  const q = tvQuality({ get: (k) => m.get(k) || undefined, set: (k, v) => void m.set(k, v) });
  expect(q.get()).toBeNull();
  q.set(720);
  expect(q.get()).toBe(720);
  q.set(null);
  expect(q.get()).toBeNull();
  m.set("catodi.quality", "abc");
  expect(q.get()).toBeNull();
});

test("a preview moves from where it is and stays inside the film", () => {
  expect(previewAt(100_000, -10_000, 600_000)).toBe(90_000);
  expect(previewAt(5000, -10_000, 600_000)).toBe(0);
  expect(previewAt(595_000, 30_000, 600_000)).toBe(599_000);
  expect(previewAt(100_000, 10_000, 0)).toBe(110_000);
  expect(signedClock(-390_000)).toBe("−6:30");
  expect(signedClock(10_000)).toBe("+0:10");
});

test("seeks in a row add up on the hint, one after a pause starts over", () => {
  const a = hintSum(null, -10_000, 1000);
  const b = hintSum(a, -10_000, 1800);
  const c = hintSum(b, -10_000, 2500);
  expect(c.ms).toBe(-30_000);
  expect(hintSum(c, 10_000, 4100).ms).toBe(10_000);
  expect([-10_000, 30_000, -90_000, -180_000].map((ms) => hintSize(t, ms))).toEqual([
    "−10 s",
    "+30 s",
    "−90 s",
    "−3 min",
  ]);
});

test("trickplay: the sheet and the offset of the frame at a position", () => {
  const tp = { url: "/s/x/sprite_{n}.jpg", intervalMs: 10_000, width: 160, height: 90, cols: 4, rows: 4, frames: 40 };
  expect(trickFrame(tp, 0)).toEqual({ url: "/s/x/sprite_0.jpg", x: 0, y: 0 });
  expect(trickFrame(tp, 55_000)).toEqual({ url: "/s/x/sprite_0.jpg", x: 160, y: 90 });
  expect(trickFrame(tp, 170_000)).toEqual({ url: "/s/x/sprite_1.jpg", x: 160, y: 0 });
  expect(trickFrame(tp, 9_999_999)?.url).toBe("/s/x/sprite_2.jpg");
  expect(trickFrame({ ...tp, frames: 0 }, 0)).toBeNull();
});

test("W14.9: the pointer's x on the scrubber maps to a time; the 24 px padding reads the ends", () => {
  // A bar at x 100, 1000 px wide: the track runs 124..1076 (952 px) over a 600 s film.
  expect(pointerAt(124, 100, 1000, 600_000)).toBe(0);
  expect(pointerAt(600, 100, 1000, 600_000)).toBe(300_000);
  expect(pointerAt(1076, 100, 1000, 600_000)).toBe(599_000); // the last second stays inside the film
  expect(pointerAt(50, 100, 1000, 600_000)).toBe(0);
  expect(pointerAt(5000, 100, 1000, 600_000)).toBe(599_000);
  expect(pointerAt(500, 100, 1000, 0)).toBe(0);
  expect(pointerAt(500, 100, 40, 600_000)).toBe(0);
  // Whole seconds (the preview sprites are one frame per few seconds anyway).
  expect(pointerAt(401, 100, 1000, 600_000) % 1000).toBe(0);
});

test("the pointer: a twitch under 24 px within 300 ms does not wake the bar, a real move does", () => {
  const wake = pointerWake();
  expect(wake(500, 500, 0)).toBe(false); // the first move only sets where it rests
  expect(wake(510, 505, 100)).toBe(false); // 11 px: a hand on the remote
  expect(wake(520, 510, 250)).toBe(false); // 22 px so far, still a twitch
  expect(wake(530, 500, 290)).toBe(true); // 30 px within 300 ms: a real move
  expect(wake(540, 500, 320)).toBe(false); // the next counts from there
  expect(wake(560, 500, 340)).toBe(true);
  // A slow drift: never 24 px within one window.
  const drift = pointerWake();
  for (let i = 0; i < 20; i++) expect(drift(100 + i * 10, 100, i * 400)).toBe(false);
});

test("one OK press, as click and keydown in either order, acts once; a deliberate second press acts", () => {
  const keyFirst = pressGuard();
  expect(keyFirst("key", 1000)).toBe(true);
  expect(keyFirst("click", 1040)).toBe(false); // the same press
  expect(keyFirst("key", 1300)).toBe(true); // a second press, 300 ms on
  const clickFirst = pressGuard();
  expect(clickFirst("click", 1000)).toBe(true);
  expect(clickFirst("key", 1030)).toBe(false); // the same press: Play must not toggle back
  expect(clickFirst("click", 1200)).toBe(true); // a quick second press after the pair acts
  expect(clickFirst("key", 1230)).toBe(false);
  // Two of a kind are two presses, and the other kind after the window is a press of its own.
  const two = pressGuard();
  expect(two("click", 0)).toBe(true);
  expect(two("click", 100)).toBe(true);
  expect(two("key", 700)).toBe(true);
});

test("rewind and forward pressed before a row of seeks settled add to it; other keys make the row's seek first", () => {
  const k = keepsSeekRow;
  expect(k({ dir: "left" })).toBe(true);
  expect(k({ dir: "right" })).toBe(true);
  expect(k({ media: "rewind" })).toBe(true);
  expect(k({ media: "forward" })).toBe(true);
  expect(k({ dir: "up" })).toBe(false);
  expect(k({ media: "playpause" })).toBe(false);
  expect(k({})).toBe(false); // Back, a colour key
});

test("copyPick: a start names no copy, a kept one, or the person's pick", () => {
  // The first start: the server's default (the remembered language first).
  expect(copyPick(undefined)).toEqual({});
  expect(copyPick(undefined, "chosen")).toEqual({});
  // A retry of a default start: the copy, the remembered sound inside it.
  expect(copyPick("cp_it")).toEqual({ copyId: "cp_it" });
  // The copy menu: the server remembers its language.
  expect(copyPick("cp_it", "chosen")).toEqual({ copyId: "cp_it", copyPick: "chosen" });
  // The error screen's other copy: its own language, this playback only.
  expect(copyPick("cp_it", "once")).toEqual({ copyId: "cp_it", copyPick: "once" });
});

test("keptPick: a new session of a picked copy keeps its language without remembering it again", () => {
  expect(keptPick("chosen")).toBe("once");
  expect(keptPick("once")).toBe("once");
  expect(keptPick(undefined)).toBeUndefined();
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
    maxHeight: 1080,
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

test("errorBody: a TV's media and hls.js errors reach the report with their domain and code", () => {
  expect(errorBody("media.3", "PIPELINE_ERROR_DECODE")).toMatchObject({ domain: "MediaError", nativeCode: "3" });
  expect(errorBody("hls.manifestLoadError", "networkError: manifestLoadError")).toMatchObject({
    domain: "hls.js",
    nativeCode: "manifestLoadError",
  });
  expect(errorBody("media", "media")).toEqual({ code: "media", message: "media" });
});

test("Back from the player: the playing title's page unless that page opened it (C1-18)", () => {
  const film = { titleId: "ti_a", season: null };
  const episode = { titleId: "ti_s", season: 2 };
  // From Home, Search or a row: first the title page (an episode: its series on its season).
  expect(playerBack({ at: "home" }, film)).toEqual({ at: "title", ti: "ti_a" });
  expect(playerBack({ at: "search" }, episode)).toEqual({ at: "title", ti: "ti_s", season: 2 });
  expect(playerBack(undefined, film)).toEqual({ at: "title", ti: "ti_a" });
  // Played from its own title page: Back returns there as before.
  expect(playerBack({ at: "title", ti: "ti_s" }, episode)).toBeNull();
  // Another title's page under it (autoplay of a queue): this title's page first.
  expect(playerBack({ at: "title", ti: "ti_b" }, film)).toEqual({ at: "title", ti: "ti_a" });
  // Before the player screen arrived: it just closes.
  expect(playerBack({ at: "home" }, null)).toBeNull();
});
