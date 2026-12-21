// The player's pure parts (player.tsx draws them): how a session's URL is played, the event log that rides on the
// heartbeat, track labels and the clock. ES2019 only.
import type { Key } from "@catodi/i18n";
import {
  channelsName,
  codecName,
  languageName,
  plainParams,
  qualityClass,
  resolutionBadge,
  type TrackNote,
  trackNotes,
} from "@catodi/lang/streams";
import type { S } from "./api.ts";

type T = (key: Key, vars?: Record<string, string | number>) => string;
export type PlayerEvent = S["PlayerEvent"];

/**
 * How to play a session: a direct-play file and native HLS go into `<video src>`; HLS without native support goes
 * through hls.js, loaded only then (`loadScript`), so it never counts against the first-paint budget.
 */
export function playWith(mode: S["PlaybackSession"]["mode"], nativeHls: boolean): "src" | "hls.js" {
  return mode === "direct-play" || nativeHls ? "src" : "hls.js";
}

import { refused } from "@catodi/client/playback";

// One rule for every app: whether a player error says the device refused the format (PLAY-6).
export { refused };

/**
 * How later starts of this playback ask after a player error that `refused` the format: `convert` (a file or copied
 * stream refused before its first frame: the server transcodes, reason `load-failed`, never the same stream again),
 * `stream` (a direct-play file refused after it began: the next start names no containers, so the server streams it
 * instead of handing out the same file), `safe` (a transcode refused before its first frame: Mayday's HEVC 4K on an
 * A10 iPad, "Cannot Open" after the playlists; the next start asks for H.264 up to 1080p and AAC, what every player
 * opens) or as before. Any other error keeps it as it was. It never steps back; a safe transcode that fails keeps the
 * usual retries and give-up. The app's twin is apps/app/src/player.ts. ES2019.
 */
/**
 * Whether a player error is the network's (only retried, never a step down): the media element's MEDIA_ERR_NETWORK
 * and abort, hls.js load errors and timeouts, NSURLErrorDomain anywhere in a native text, CoreMedia's HTTP and
 * timeout codes (-12938 HTTP 404, -12660 HTTP 403, -12645 HTTP failure, -12889 no response in time, -12888 playlist
 * unchanged) and ExoPlayer's 2xxx I/O codes.
 */
const netCodes = /CoreMediaErrorDomain (-12938|-12660|-12645|-12889|-12888)\b/;
export function network(e: { code: string; domain?: string; nativeCode?: string; message?: string }): boolean {
  if (/^media\.[12]$/.test(e.code) || /^hls\..*(Load|TimeOut|Timeout)/.test(e.code)) return true;
  if (e.domain === "PlaybackException") return /^2\d{3}$/.test(e.nativeCode || "");
  const text = `${e.domain || ""} ${e.nativeCode || ""}; ${e.message || ""}`;
  return /NSURLErrorDomain/.test(text) || netCodes.test(text);
}
export type Fallback = "stream" | "convert" | "safe" | null;
export function fallbackAfter(
  was: Fallback,
  mode: S["PlaybackSession"]["mode"],
  error: { code: string; domain?: string; nativeCode?: string; message?: string },
  began: boolean,
): Fallback {
  if (was === "safe") return was;
  // A transcode that never showed a frame steps down whatever the code says (the A10 iPad's bare "Cannot Open", Mayday
  // 6 Dec): only the network keeps the usual retries.
  if (mode === "transcode" && !began) return network(error) ? was : "safe";
  if (!refused(error) || mode === "transcode") return was;
  if (was === "convert") return was;
  if (!began) return "convert";
  return mode === "direct-play" ? "stream" : was;
}
type Codecs = { codec: string; maxWidth: number; maxHeight: number };
export const startProfile = <P extends { containers: string[]; video: Codecs[]; audio: { codec: string }[] }>(
  profile: P,
  fallback: Fallback,
): P =>
  fallback === "safe"
    ? {
        ...profile,
        loadFailed: true,
        video: profile.video
          .filter((v) => v.codec === "h264")
          .map((v) => ({ ...v, maxWidth: Math.min(v.maxWidth, 1920), maxHeight: Math.min(v.maxHeight, 1080) })),
        audio: profile.audio.filter((a) => a.codec === "aac"),
      }
    : fallback === "convert"
      ? { ...profile, loadFailed: true }
      : fallback === "stream"
        ? { ...profile, containers: [] }
        : profile;

/**
 * The heartbeat's error as a playback report wants it: our code and the text, plus the native domain and code under
 * them, so the report says why without asking anyone. `media.<n>` is the media element's MediaError, `hls.<details>`
 * hls.js's; a native player's text carries them in brackets, as the patched expo-video writes them
 * ("Cannot Open (AVFoundationErrorDomain -11828; CoreMediaErrorDomain -12642)", "(PlaybackException 2004; …)").
 */
export function errorBody(code: string, message: string) {
  const media = /^media\.(\d+)$/.exec(code);
  const hls = /^hls\.(.+)$/.exec(code);
  const native = /\(([A-Za-z][\w.]*) (-?\w+)[;)]/.exec(message);
  const [domain, nativeCode] = media
    ? ["MediaError", media[1]]
    : hls
      ? ["hls.js", hls[1]]
      : native
        ? [native[1], native[2]]
        : [];
  return {
    code: code.slice(0, 80),
    message: message.slice(0, 500),
    ...(domain && nativeCode ? { domain: domain.slice(0, 80), nativeCode: nativeCode.slice(0, 80) } : {}),
  };
}

/**
 * Stops every media request once playback failed or the server ended it: native HLS and hls.js both keep asking for
 * `/s/` segments after a 410 (W9b.1, the C1), so hls.js goes and `<video>` loses its source (no `error` event: an
 * element without a source just empties).
 */
export function detach(
  v: Pick<HTMLVideoElement, "pause" | "removeAttribute" | "load">,
  hls: { destroy(): void } | null,
) {
  if (hls) hls.destroy();
  v.pause();
  v.removeAttribute("src");
  v.load();
}

/**
 * The error screen's sentence for a refused or ended session: a refusal, a failed conversion (the server's job,
 * never the device's fault), else the API's own message. The player giving up is `tvErrorTv`.
 */
export const failKey = (code: string, otherwise: Key): Key =>
  code === "playback.unsupported"
    ? "playback.unsupported"
    : code === "playback.failed"
      ? "tvErrorConversion"
      : otherwise;

/**
 * What the player does when the server answers a heartbeat or a segment with an error code. `playback.stopped` is an
 * expired session (idle too long) or one the server forgot, never a failure: open a new one at the position, or when paused, wait for the
 * next play. Only `playback.failed` says the conversion failed. ES2019.
 */
export function goneAction(code: string | undefined, paused: boolean): "reopen" | "wait" | "failed" | null {
  if (code === "playback.failed") return "failed";
  // A session the server forgot (unknown, or ended while it was away) is the same as an expired one; so is one whose
  // worker restarted or went away (`playback.interrupted`, not the file's fault): the player goes on by itself.
  if (code === "playback.stopped" || code === "playback.session-not-found" || code === "playback.interrupted")
    return paused ? "wait" : "reopen";
  return null;
}

/**
 * The error screen's sentence when the retries are spent: a server that stayed away is "cannot reach", a worker that
 * kept going away is the conversion, neither is the TV's fault.
 */
export const giveUpKey = (why: string): Key =>
  why === "start failed" ? "network" : why === "playback.interrupted" ? "tvErrorConversion" : "tvErrorTv";

/**
 * True once the position has not moved for `afterMs` while the picture should play (`active`: started, not paused,
 * not ended; a seek counts, its target stands still while nothing arrives, W10b.4); once per stall. The app's twin is apps/app/src/player.ts `stallWatch`.
 */
// 25 s, not 8: a conversion that starts or catches up slowly (a 503 for ~10 s while the worker resumes) is not a
// dead stream; recovering after 8 s threw the session away, restarted the conversion and looped (staging, 27 Nov,
// The Road to El Dorado on the C1: nine sessions in five minutes). A forgotten session is caught sooner by the
// heartbeat's 404/410 answer; this watch is only the backstop.
export function stallWatch(afterMs = 25_000) {
  let pos = -1;
  let since = 0;
  let fired = false;
  return (now: number, posMs: number, active: boolean): boolean => {
    if (!active || posMs !== pos) {
      pos = posMs;
      since = now;
      fired = false;
      return false;
    }
    if (fired || now - since < afterMs) return false;
    fired = true;
    return true;
  };
}

/** "Loading…" ends once the position moves, in direct play as in HLS (no event of either path is needed). */
export function clearLoading<P extends { at: string }>(
  phase: P,
  prevMs: number,
  nowMs: number,
  hasSession: boolean,
): P | { at: "playing" } {
  return phase.at === "loading" && hasSession && nowMs > prevMs ? { at: "playing" } : phase;
}

/** The player events since the last heartbeat; the contract takes at most 50, so the oldest go first. */
export function eventLog(now: () => Date = () => new Date()) {
  let events: PlayerEvent[] = [];
  return {
    add(kind: PlayerEvent["kind"], positionMs: number, detail?: string) {
      events.push({ at: now().toISOString(), kind, positionMs: Math.max(0, Math.round(positionMs)), detail });
      if (events.length > 50) events = events.slice(-50);
    },
    take(): PlayerEvent[] {
      const out = events;
      events = [];
      return out;
    },
  };
}

/** `1:02:10`, `12:05`, `0:07`. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => (n < 10 ? `0${n}` : String(n));
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/**
 * A track's name: the language's own name from the language tables ("Deutsch", "Dansk"), never the file's raw title
 * (W8b.1: "DE · german Aac 2.0 256 kbps" on the C1). Commentary is the menu's group, signs only and SDH the row's
 * second line (`subtitleWords`), the codec and channels its detail (`trackDetail`).
 */
export const trackLabel = (t: T, tr: { language: string | null }) =>
  tr.language ? languageName(tr.language) : t("tvUntagged");

/** An audio track's codec and channels ("AAC · 2 ch"): only under the error screen's Details, never in a menu. */
export const trackDetail = (a: { codec: string; channels: number | null }) =>
  [codecName(a.codec)].concat(a.channels ? [channelsName(a.channels)] : []).join(" · ");

/**
 * A sound row's second line in words (TV rules): "Stereo", "5.1 · Originalsprache"; a commentary says whose it is
 * (the track's own title, "Kommentar der Regisseurin"). No codec: that is Details.
 */
export function audioSub(t: T, a: S["AudioTrack"], original: string | null): string {
  if (isCommentary(a.title)) return a.title || "";
  const ch = a.channels === 2 ? t("tvStereo") : a.channels ? channelsName(a.channels) : "";
  const orig = !!original && !!a.language && a.language.split("-")[0] === original.split("-")[0];
  return [ch, orig ? t("playerOriginal") : ""].filter(Boolean).join(" · ");
}

/**
 * A row's second line that tells twins apart: three English subtitles with nothing else to say get their own titles
 * ("Forced", "Full", "SDH" as the file names them) or "Spur 2"; a row with no twin keeps its line.
 */
export function rowSub<X extends { language: string | null; title: string | null }>(
  t: T,
  x: X,
  all: readonly X[],
  line: (y: X) => string,
): string {
  const own = line(x);
  const twins = all.filter((o) => o.language === x.language && line(o) === own);
  if (twins.length < 2) return own;
  return [own, x.title || t("tvTrackN", { n: twins.indexOf(x) + 1 })].filter(Boolean).join(" · ");
}

/** The player's caption under the title: "S2 · F4 · Der Leuchtturm · Deutsch · Untertitel aus" (TvPlayerBar). */
export function playerCaption(t: T, it: S["Item"] | null, session: S["PlaybackSession"] | null): string {
  const audio = session ? session.audio.filter((a) => a.selected)[0] : undefined;
  const sub = session ? session.subtitles.filter((x) => x.selected)[0] : undefined;
  return [
    it && it.kind === "episode" && it.season !== null && it.number !== null
      ? `${t("playerEpisodeShort", { season: it.season, n: it.number })} · ${it.name}`
      : "",
    audio ? trackLabel(t, audio) : "",
    session ? (sub ? t("tvSubtitlesOn", { lang: trackLabel(t, sub) }) : t("tvSubtitlesNone")) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

const noteKey: Record<TrackNote, Key> = {
  signs: "playerTrackSigns",
  hearing: "playerTrackHearing",
  commentary: "playerTrackCommentary",
  image: "playerTrackImage",
};

/**
 * Subtitle rows that never read the same (APP-62; the app's twin is in apps/app/app/play/[it].tsx): the name, with a
 * number for a twin nothing else tells apart ("English 2"), and the second line ("nur Schilder · Bilduntertitel").
 */
export function subtitleWords<
  X extends Pick<S["SubtitleTrack"], "language" | "title" | "forced" | "hearingImpaired" | "image">,
>(t: T, all: readonly X[]) {
  const notes = trackNotes(all);
  return (x: X) => {
    const own = notes[all.indexOf(x)] || { notes: [], n: 0 };
    const lang = trackLabel(t, x);
    return {
      name: own.n > 1 ? t("playerTrackNth", { lang, n: own.n }) : lang,
      sub: own.notes.map((k) => t(noteKey[k])).join(" · "),
    };
  };
}

/** Why it does not play directly, in plain words (packages/i18n `playback.reason.<code>`). */
export const reasonText = (t: T, r: S["PlaybackSession"]["reasons"][number]) =>
  t(`playback.reason.${r.code}` as Key, plainParams(r.params));

const loading: Record<string, Promise<void>> = {};

/** Loads a classic script next to index.html once (works from file:// on the TV, unlike a module import). */
export function loadScript(src: string): Promise<void> {
  if (!loading[src])
    loading[src] = new Promise<void>((resolve, reject) => {
      const el = document.createElement("script");
      el.src = src;
      el.onload = () => resolve();
      el.onerror = () => {
        delete loading[src];
        reject(new Error(`could not load ${src}`));
      };
      document.head.appendChild(el);
    });
  return loading[src] as Promise<void>;
}

type Marker = S["Marker"];

/**
 * The skippable part the position is in (W6.3), or null: no markers (none for a film, and none before W6.11's
 * fingerprints), outside every marker, or under 2 s left. The app's twin is apps/app/src/player.ts.
 */
export function activeMarker(markers: readonly Marker[], posMs: number): Marker | null {
  for (const m of markers) if (posMs >= m.startMs && posMs < m.endMs - 2000) return m;
  return null;
}

/** The chapter the position is in, or undefined before the first (W10.5; the app's twin is ui-core/rules.ts). */
export function chapterAt<T extends { startMs: number }>(chapters: readonly T[], ms: number): T | undefined {
  let at: T | undefined;
  for (const c of chapters) if (c.startMs <= ms) at = c;
  return at;
}

/** Where a chapter step goes: the next start; previous is this chapter's start, or the one before within 3 s. */
export function chapterStep(chapters: readonly { startMs: number }[], ms: number, dir: 1 | -1): number | null {
  const starts = chapters.map((c) => c.startMs).sort((a, b) => a - b);
  if (dir === 1) {
    const n = starts.find((s) => s > ms);
    return n === undefined ? null : n;
  }
  const before = starts.filter((s) => s < ms - 3000);
  return before.length ? (before[before.length - 1] as number) : ms > 3000 ? 0 : null;
}

/** The skip button's words for a marker's kind. */
export const skipKey: Record<Marker["kind"], Key> = {
  intro: "playerSkipIntro",
  recap: "playerSkipRecap",
  credits: "playerSkipCredits",
  preview: "playerSkipPreview",
};

/** A track title that says it is a commentary ("Commentary", "Kommentar", …). */
export const isCommentary = (title: string | null) => !!title && /comment|kommentar|commento|comentario/i.test(title);

export type TrackGroup<T> = { kind: "own" | "other" | "commentary"; tracks: T[] };
type Groupable = { language: string | null; title: string | null; forced?: boolean; hearingImpaired?: boolean };

/**
 * The track menus' groups (README build default 3; the app's twin is apps/app/src/player.ts `trackGroups`): the
 * profile's languages first in its order, then the others A–Z by code, unknown last; commentary sound last. Inside a
 * language: normal, signs only, SDH. Empty groups are left out.
 */
export function trackGroups<T extends Groupable>(tracks: readonly T[], mine: readonly string[]): TrackGroup<T>[] {
  const rank = (t: T) => (t.forced ? 1 : t.hearingImpaired ? 2 : 0);
  // By base language: a `pt-BR` track sits with a profile's `pt`, and the other way round.
  const base = (l: string) => l.split("-")[0] as string;
  const own = mine.map(base);
  const pos = (t: T) => (t.language ? own.indexOf(base(t.language)) : -1);
  const code = (t: T) => t.language || "￿";
  const sorted = tracks.slice().sort((a, b) => {
    const pa = pos(a);
    const pb = pos(b);
    if (pa !== pb) return pa < 0 ? 1 : pb < 0 ? -1 : pa - pb;
    return code(a) < code(b) ? -1 : code(a) > code(b) ? 1 : rank(a) - rank(b);
  });
  const groups: TrackGroup<T>[] = [
    { kind: "own", tracks: [] },
    { kind: "other", tracks: [] },
    { kind: "commentary", tracks: [] },
  ];
  for (const t of sorted) (groups[isCommentary(t.title) ? 2 : pos(t) >= 0 ? 0 : 1] as TrackGroup<T>).tracks.push(t);
  return groups.filter((g) => g.tracks.length > 0);
}

/** The language of a forced subtitle in the playing sound's language: those signs always show. */
export function forcedIn(
  subs: readonly { language: string | null; forced: boolean }[],
  audio: readonly { language: string | null; selected: boolean }[],
): string | null {
  const playing = audio.filter((a) => a.selected)[0];
  const lang = playing ? playing.language : null;
  return lang && subs.some((s) => s.forced && s.language === lang) ? lang : null;
}

/** The audio offset on the 50 ms grid within ±2000 ms (README build default 4). */
export const clampOffset = (ms: number) => Math.max(-2000, Math.min(2000, Math.round(ms / 50) * 50)) || 0;
/** "+150 ms", "0 ms", "−50 ms". */
export const signedMs = (ms: number) => `${ms > 0 ? "+" : ms < 0 ? "−" : ""}${Math.abs(ms)} ms`;

type Kv = { get(k: string): string | undefined; set(k: string, v: string): void };
const OFFSET_KEY = "catodi.audioOffset.";
/** The audio offset per title, kept on this TV (the app keeps its own: apps/app/src/player.ts `audioOffsets`). */
export const tvOffsets = (kv: Kv) => ({
  get: (titleId: string) => clampOffset(Number(kv.get(OFFSET_KEY + titleId)) || 0),
  set: (titleId: string, ms: number) => kv.set(OFFSET_KEY + titleId, String(clampOffset(ms) || "")),
});

/** How close to the start counts as there: a seek lands on the keyframe before it, a few seconds early at most. */
const NEAR_MS = 5000;
/** How many `timeupdate`s still seek to the start when the C1 dropped the seek made on `playing` (W8b.1 gap). */
const TICK_TRIES = 6;

/**
 * The resume point until playback really reached it (W8b.1, C1 finding 2): the C1 ignores a seek made before the
 * media can play and starts at 0:00, and a heartbeat from there wiped "Resume at 1:24". `pending` says where to
 * seek again (on `loadedmetadata`, `canplay` and `playing`; `tick` on the first `timeupdate`s), `at` is the position to report (the start until it is
 * reached), `moved` is the person seeking, after which the player's own position counts. The app's twin is
 * apps/app/src/player.ts `startGuard`.
 */
export function startGuard(startMs: number) {
  let reached = startMs <= 0;
  let ticks = 0;
  const check = (ms: number) => {
    if (!reached && ms >= startMs - NEAR_MS) reached = true;
    return reached;
  };
  return {
    at: (ms: number) => (check(ms) ? ms : startMs),
    pending: (ms: number): number | null => (check(ms) ? null : startMs),
    /** The same on `timeupdate`, for the first few only: a stream that cannot get there is not sought forever. */
    tick: (ms: number): number | null => (check(ms) || ++ticks > TICK_TRIES ? null : startMs),
    moved() {
      reached = true;
    },
  };
}

/**
 * The bar while playing: `hidden`, `peek` (shown after a seek with no control focused, so the next Left or Right
 * seeks again; feedback only), `pointer` (the whole bar, brought up by the Magic Remote's pointer, nothing focused)
 * or `bar` (shown, a control focused: the D-pad moves between them).
 */
export type Bar = "hidden" | "peek" | "pointer" | "bar";
/**
 * What a remote key does on a hidden, peeking or pointer's bar (owner, 26 and 27 Nov): null leaves it to the focused
 * control. A key on the pointer's bar is back in D-pad mode and acts as on a peek. OK on the shown bar (`focused`: a
 * bar control holds the focus) presses that control in its keydown (`press`), so OK on Play after an OK pause plays
 * again (owner, 5 Dec); with nothing focused it plays or pauses like OK on a hidden bar.
 */
export type BarAct = "back" | "forward" | "focus" | "skip" | "toggle" | "press" | null;
export function barKey(
  bar: Bar,
  k: { dir?: "up" | "down" | "left" | "right"; ok: boolean; back: boolean },
  marker: boolean,
  focused = false,
): BarAct {
  if (k.back) return null;
  if (bar === "bar") return k.ok ? (focused ? "press" : marker ? "skip" : "toggle") : null;
  // OK on a hidden or peeking bar pauses (or plays) at once and shows the bar (owner, 27 Nov: it only revealed it);
  // a pending row of seeks is made first (`seekRow` in @catodi/client/playback).
  if (k.ok) return marker ? "skip" : "toggle";
  if (k.dir === "left") return "back";
  if (k.dir === "right") return "forward";
  // Up, Down and any other key: the bar comes up with Play focused.
  return "focus";
}

/**
 * How far one Left or Right on the focused bar seeks (W12.1): 10 s a press, growing while the key is held (`held` =
 * key repeats so far), so a two-hour film crosses in a few seconds.
 */
export function seekStep(held: number): number {
  return held < 4 ? 10_000 : held < 12 ? 30_000 : held < 24 ? 60_000 : 120_000;
}

/** The Quality choice kept on this TV until set back to Auto: a height cap, null for Auto (app twin: `qualityPref`). */
export const tvQuality = (kv: Kv) => ({
  get(): number | null {
    const n = Number(kv.get("catodi.quality"));
    return Number.isInteger(n) && n >= 144 ? n : null;
  },
  set: (cap: number | null) => kv.set("catodi.quality", cap === null ? "" : String(cap)),
});

export type QualityRow = {
  cap: number | null;
  kind: "auto" | "original" | "step";
  /** 4K, FHD, HD, SD (`resolutionBadge`, for `playerRes*`): what Auto picked (null while a cap is set), the file's for
   * Original, the step's class. */
  badge: "4K" | "FHD" | "HD" | "SD" | null;
  bitrateKbps: number | null;
  selected: boolean;
};

/** The Quality panel's rows: Auto (naming what it picked), Original when the file plays as it is, the lower steps. */
export function qualityRows(q: S["PlaybackSession"]["quality"]): QualityRow[] {
  const rows: QualityRow[] = [
    {
      cap: null,
      kind: "auto",
      badge: q.cap === null ? resolutionBadge(q.width, q.height) : null,
      bitrateKbps: null,
      selected: q.cap === null,
    },
  ];
  if (q.original && q.sourceWidth && q.sourceHeight) {
    const cap = qualityClass(q.sourceWidth, q.sourceHeight);
    rows.push({
      cap,
      kind: "original",
      badge: resolutionBadge(q.sourceWidth, q.sourceHeight),
      bitrateKbps: null,
      // A cap at or above the file's own class (HD asked for an SD file) plays it as it is.
      selected: q.cap !== null && q.cap >= cap,
    });
  }
  for (const x of q.steps)
    rows.push({
      cap: x.height,
      kind: "step",
      badge: resolutionBadge(Math.round((x.height * 16) / 9), x.height),
      bitrateKbps: x.bitrateKbps,
      selected: q.cap === x.height,
    });
  return rows;
}

/** An older server may lack the lists a newer client reads: they default to empty, never a blank player. ES2019. */
export function sessionWithDefaults(s: S["PlaybackSession"]): S["PlaybackSession"] {
  return {
    ...s,
    audio: s.audio || [],
    subtitles: s.subtitles || [],
    markers: s.markers || [],
    chapters: s.chapters || [],
  };
}

/** The same for the player screen: no copies, no defaults, no resume, no next. */
export function screenWithDefaults(s: S["PlayerScreen"]): S["PlayerScreen"] {
  return { ...s, copies: s.copies || [], defaults: s.defaults || ({} as S["PlayerScreen"]["defaults"]) };
}

/** The preview position of a seek on the focused bar (TvSeek): `from` moved by `deltaMs`, inside the film. */
export function previewAt(from: number, deltaMs: number, durationMs: number): number {
  return Math.max(0, Math.min(durationMs > 0 ? durationMs - 1000 : Number.POSITIVE_INFINITY, from + deltaMs));
}

/**
 * The film position under the Magic Remote's pointer on the scrubber (W14.9): the track runs from 24 px inside the
 * bar's left edge to 24 px inside its right edge (the knob's own rule), so a pointer in the padding reads 0 or the end.
 * Inside the film like `previewAt`, whole seconds.
 */
export function pointerAt(x: number, left: number, width: number, durationMs: number): number {
  const inner = width - 48;
  if (inner <= 0 || durationMs <= 0) return 0;
  const frac = Math.max(0, Math.min(1, (x - left - 24) / inner));
  return previewAt(Math.round((frac * durationMs) / 1000) * 1000, 0, durationMs);
}

/** "−6:30" or "+0:10": the way from the position to the preview. */
export function signedClock(ms: number): string {
  return `${ms < 0 ? "−" : "+"}${clock(Math.abs(ms))}`;
}

/**
 * The sum a row of seeks on the hidden bar shows (TvSeekHint: "−10 s", pressed three times "−30 s"): a seek within
 * `windowMs` of the last adds to it, the one after a pause starts over. The twin of the app's player.
 */
export function hintSum(prev: { ms: number; at: number } | null, ms: number, now: number, windowMs = 1500) {
  return { ms: prev && now - prev.at < windowMs ? prev.ms + ms : ms, at: now };
}

/**
 * Whether a key keeps a pending row of seeks (`seekRow` in @catodi/client/playback) going instead of making it first: Left, Right, rewind and
 * forward (owner, 27 Nov: every relative seek counts from the position on screen). Any other key makes the row's seek
 * first. ES2019.
 */
export const keepsSeekRow = (k: { dir?: string; media?: string | null }) =>
  k.dir === "left" || k.dir === "right" || k.media === "rewind" || k.media === "forward";

/**
 * The Magic Remote's pointer moved for real (owner, 27 Nov): `minPx` from where it was within `windowMs`. Less is a
 * twitch (a hand on the remote on the sofa) and does not bring the bar up. ES2019.
 */
export function pointerWake(minPx = 24, windowMs = 300) {
  let from: { x: number; y: number; at: number } | null = null;
  return (x: number, y: number, now: number): boolean => {
    if (!from || now - from.at > windowMs) {
      from = { x, y, at: now };
      return false;
    }
    const dx = x - from.x;
    const dy = y - from.y;
    if (dx * dx + dy * dy < minPx * minPx) return false;
    from = { x, y, at: now };
    return true;
  };
}

/**
 * One press of the Magic Remote's OK with the pointer out comes as a click and an OK keydown, in either order (seen
 * on the C1): the first acts, the other kind within `windowMs` is the same press and is swallowed. Two of the same
 * kind are two presses, and a third event after a swallowed one acts again. True: act on this one. ES2019.
 */
export function pressGuard(windowMs = 500) {
  let last: { kind: "key" | "click"; at: number } | null = null;
  return (kind: "key" | "click", now: number): boolean => {
    if (last && last.kind !== kind && now - last.at < windowMs) {
      last = null;
      return false;
    }
    last = { kind, at: now };
    return true;
  };
}

/**
 * T8: how far the subtitles move up (px) so they sit above whatever the bar puts at the foot of the picture (its
 * row, the preview): from the video's bottom edge to the highest of those tops, plus `SUB_GAP` between the cue and
 * that top, less the space already under the cues (`foot`: the safe area's bottom, where player.css puts them); 0
 * with nothing over the picture. Applied as a transform on the cues (player.css), never a reflow.
 */
export function subLift(videoBottom: number, tops: number[], foot = 0): number {
  const over = tops.length ? videoBottom - Math.min(...tops) : 0;
  return over > 0 ? Math.max(0, Math.round(over + SUB_GAP - foot)) : 0;
}
/** The space between a lifted cue and the frame or bar under it (owner, 27 Nov). */
export const SUB_GAP = 16;
/**
 * A text cue's lines as the player draws them (C1-3: the C1's Chromium 79 ignores `::cue` backgrounds, so the
 * player draws the cues itself, each line on its own box): tags (`<i>`, `<c.x>`, `<v Name>`) gone, the common
 * entities read, empty lines dropped. ES2019.
 */
export const cueLines = (text: string): string[] =>
  text
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, "\u00a0")
    .replace(/&amp;/g, "&")
    .split("\n")
    .filter((x) => x.trim() !== "");

/** The hint's size in words: "−10 s", "+30 s", from two minutes in minutes ("−2 min"). */
export function hintSize(t: T, ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  return `${ms < 0 ? "−" : "+"}${s < 120 ? `${s} s` : t("tvMinutes", { n: Math.round(s / 60) })}`;
}

/** The trickplay sheet and the frame's offset in it for a position, or null without frames (twin: apps/app/src/player.ts). */
export function trickFrame(
  tp: NonNullable<S["Trickplay"]>,
  posMs: number,
): { url: string; x: number; y: number } | null {
  if (!tp.frames) return null;
  const n = Math.min(tp.frames - 1, Math.max(0, Math.floor(posMs / tp.intervalMs)));
  const perSheet = tp.cols * tp.rows;
  const inSheet = n % perSheet;
  return {
    url: tp.url.replace("{n}", String(Math.floor(n / perSheet))),
    x: (inSheet % tp.cols) * tp.width,
    y: Math.floor(inSheet / tp.cols) * tp.height,
  };
}

export {
  createRun,
  DEFAULT_PLAYBACK,
  markerAction,
  retryBudget,
  unreachable,
  withSubtitles,
} from "@catodi/client/playback";

/** How the person got to a copy (video.state "Copy picks"): `chosen` is remembered, `once` plays it this time only. */
export type CopyPick = "chosen" | "once";

/**
 * What a start says of the copy: nothing (the server's default, the remembered language first), a copy kept with the
 * remembered sound inside it (a retry of a default start), or a pick (`copyPick`): the copy menu's `chosen`, which the
 * server remembers for the title, or the error screen's `once`, for this playback only.
 */
export function copyPick(copyId: string | undefined, pick?: CopyPick): { copyId?: string; copyPick?: CopyPick } {
  if (!copyId) return {};
  return pick ? { copyId, copyPick: pick } : { copyId };
}

/**
 * The pick a new session of the same copy sends once a session ran (an expired one, a broken stream, a retry): a
 * picked copy keeps its own language without being remembered again (`once`); an in-session sound switch had cleared
 * the pick, so the memory (that switch) applies.
 */
export const keptPick = (pick: CopyPick | undefined): CopyPick | undefined => (pick ? "once" : undefined);

/**
 * Back from the player (C1-18, owner 13 Dec): the playing item's title page (an episode's: its series, on its
 * season), unless that page opened the player; Back there goes on to where playback started. Null: close the player
 * as before. Also where the resume screen's "Zur Titelseite" goes (none when it would be the page under it). ES2019.
 */
export function playerBack(
  below: { at: string; ti?: string } | undefined,
  item: { titleId: string; season: number | null } | null,
): { at: "title"; ti: string; season?: number } | null {
  if (!item || (below && below.at === "title" && below.ti === item.titleId)) return null;
  return item.season === null
    ? { at: "title", ti: item.titleId }
    : { at: "title", ti: item.titleId, season: item.season };
}
