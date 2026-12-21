// Pure parts of the player (bun test covers them): times, the trickplay frame under the finger, the event log the
// heartbeat carries, and which copy to open.
import type { Schemas } from "@catodi/client";
import { refused, type retryBudget } from "@catodi/client/playback";
import type { Key } from "@catodi/i18n";
import { qualityClass, resolutionBadge, type TrackNote } from "@catodi/lang/streams";
import pkg from "../package.json" with { type: "json" };

export { refused };

export type Session = Schemas["PlaybackSession"];
export type PlayerEvent = Schemas["PlayerEvent"];
export type Trickplay = NonNullable<Schemas["Trickplay"]>;

/** "1:02:03" or "2:03". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60));
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm.padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

/** The sprite sheet and the frame's offset in it for a position, or null past the last frame. */
export function trickFrame(tp: Trickplay, posMs: number): { url: string; x: number; y: number } | null {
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

/**
 * A heartbeat's `trickplay` for a session that started before the file's sprites were made: the session with them
 * from now on. The same session otherwise (it has them already, or the answer is for another session `ps`).
 */
export function withTrickplay<S extends { id: string; trickplay: Session["trickplay"] }>(
  s: S | null,
  ps: string,
  tp: Session["trickplay"] | undefined,
): S | null {
  return s && tp && s.id === ps && !s.trickplay ? { ...s, trickplay: tp } : s;
}

/** The player events since the last heartbeat; the contract takes at most 50, so the oldest go first. */
export function eventLog(now: () => Date = () => new Date()) {
  let events: PlayerEvent[] = [];
  return {
    add(kind: PlayerEvent["kind"], positionMs: number, detail?: string) {
      events.push({
        at: now().toISOString(),
        kind,
        positionMs: Math.max(0, Math.round(positionMs)),
        ...(detail ? { detail: detail.slice(0, 200) } : {}),
      });
      if (events.length > 50) events = events.slice(-50);
    },
    drain(): PlayerEvent[] {
      const out = events;
      events = [];
      return out;
    },
  };
}

/**
 * Copies the server answered `playback.unsupported` for on this device, for as long as the app runs: the title
 * screen greys their play button out, the player's error screen offers the others (W4.0). A new app start asks again
 * (workers and self-tests change).
 */
export const unplayable = new Set<string>();

/** The copy to open: the one asked for, else the one in the language picked on the title screen, else the default. */
export function pickCopy(
  screen: { copies: { id: string; audioLanguage: string | null }[]; defaults: { copyId: string } },
  copy?: string,
  lang?: string,
): string {
  if (copy && screen.copies.some((c) => c.id === copy)) return copy;
  return screen.copies.find((c) => lang && c.audioLanguage === lang)?.id ?? screen.defaults.copyId;
}

/** How the person got to a copy (video.state "Copy picks"): `chosen` is remembered, `once` plays it this time only. */
export type CopyPick = "chosen" | "once";

/**
 * The title page's play params from its language row (video.state "Copy picks"): a row the person tapped goes with
 * Play as their pick (`pick=chosen`, which the server remembers for the title); an untapped one is only what the page
 * shows first, so nothing goes and the player's default (the remembered language first) wins over it.
 */
export function rowParams(movie: boolean, picked: string | null, current: string | null): Record<string, string> {
  if (!picked || picked !== current) return {};
  return movie ? { copy: picked, pick: "chosen" } : { lang: picked, pick: "chosen" };
}

/**
 * How the player's copy was picked (`rowParams`, the error screen's `pick=once`), sent as the start's `copyPick`;
 * undefined for every default and for a series language this episode does not have.
 */
export function pickedCopy(
  screen: { copies: { id: string; audioLanguage: string | null }[] },
  copy?: string,
  lang?: string,
  pick?: string,
): CopyPick | undefined {
  if (pick !== "chosen" && pick !== "once") return undefined;
  return screen.copies.some((c) => (copy && c.id === copy) || (!!lang && c.audioLanguage === lang)) ? pick : undefined;
}

/**
 * The player screen's query for a picked copy (`pickedCopy`): the same `copyId` and `copyPick` the start sends, so the
 * resume point and markers are those of the file it plays (the copy's own, not the remembered sound's). Undefined
 * without a pick: the default screen fits the default start.
 */
export function pickedScreen(
  screen: { copies: { id: string; audioLanguage: string | null }[]; defaults: { copyId: string } },
  copy?: string,
  lang?: string,
  pick?: string,
): { copyId: string; copyPick: CopyPick } | undefined {
  const copyPick = pickedCopy(screen, copy, lang, pick);
  return copyPick ? { copyId: pickCopy(screen, copy, lang), copyPick } : undefined;
}

/**
 * The pick a new session of the same copy sends once a session ran (a broken stream, an expired session, a cast): a
 * picked copy keeps its own language without being remembered again (`once`). An in-session sound switch clears the
 * pick (undefined), so the memory, which that switch wrote, applies.
 */
export const keptPick = (pick: CopyPick | undefined): CopyPick | undefined => (pick ? "once" : undefined);

/**
 * The play button by phase: while the start is under way it stays focusable but does nothing. Disabled, it handed the
 * TV's first focus to the next control (Next episode), and the OK that opened the player started the next one (ATV-17).
 */
export const playButtonState = (phase: "starting" | "playing" | "error" | "stopped") => ({
  focusable: phase === "starting" || phase === "playing",
  pressable: phase === "playing",
});

/**
 * Where the player starts, or null to ask (the resume prompt, PhoneResume). A `start` the title page sent (ms, "0"
 * for Start over) was the person's choice already; without one, a resume point asks and anything else starts at 0.
 */
export function firstStart(start: string | undefined, resume: { positionMs: number } | null): number | null {
  // "resume": a phone's Play on TV, at the resume point without asking.
  if (start === "resume") return resume ? resume.positionMs : 0;
  const ms = start === undefined || start === "" ? Number.NaN : Number(start);
  if (Number.isFinite(ms) && ms >= 0) return Math.round(ms);
  return resume ? null : 0;
}

/** The selected audio track's position among the version's audio tracks (what a player's own track list counts). */
export const audioOrdinal = (s: Pick<Session, "audio">) =>
  Math.max(
    0,
    s.audio.findIndex((a) => a.selected),
  );

/** An absolute URL for a capability path (`/s/…`); native has no page origin. */
export const absolute = (base: string, url: string) => (/^https?:/.test(url) ? url : base + url);

/** The i18n keys of a playback mode and of the report triggers (admin Playback page, the player's info). */
export const modeKey = {
  "direct-play": "playerModeDirect",
  "direct-stream": "playerModeStream",
  transcode: "playerModeTranscode",
} as const;

export const triggerKey: Record<string, Key> = {
  tap: "reportTriggerTap",
  "job-failed": "reportTriggerJobFailed",
  "player-error": "reportTriggerPlayerError",
  stall: "reportTriggerStall",
  fallback: "reportTriggerFallback",
};

export type Marker = Session["markers"][number];

/**
 * The skippable part the position is in (W6.3), or null: no markers (none yet for a film or before W6.11's
 * fingerprints), outside every marker, or a marker that has under 2 s left (the button would vanish under the finger).
 */
export function activeMarker(markers: readonly Marker[], posMs: number): Marker | null {
  return markers.find((m) => posMs >= m.startMs && posMs < m.endMs - 2000) ?? null;
}

/** The skip button's words for a marker's kind. */
export const skipKey = {
  intro: "playerSkipIntro",
  recap: "playerSkipRecap",
  credits: "playerSkipCredits",
  preview: "playerSkipPreview",
} as const satisfies Record<Marker["kind"], Key>;

/**
 * The player's layout by window: `compact` is the phone board (PhonePlayer, 844 × 390 landscape, and any portrait
 * phone): sound and subtitles up top, big centre buttons, menus as bottom sheets. `wide` is DeskPlayer. TV builds take
 * `wide` at TV sizes.
 */
export const playerLayout = (width: number, height: number, tv: boolean): "compact" | "wide" =>
  !tv && (width < 768 || height < 500) ? "compact" : "wide";

/**
 * A phone turns the player to landscape while it is open (PG-8): its screen's short side is under 600 points, the
 * usual phone/tablet line. Tablets and TVs keep free rotation.
 */
export const landscapeLock = (screenWidth: number, screenHeight: number, tv: boolean): boolean =>
  !tv && Math.min(screenWidth, screenHeight) < 600;

/**
 * One native player for consecutive play screens (Video.tsx). AirPlay (to an Apple TV or a Sonos) belongs to the
 * AVPlayer that holds it: a next episode on a new player never reached the receiver and hung at 0:00 until AirPlay was
 * turned off and on again. So a screen `take`s the one player and swaps its item; `give` with nobody left clears it
 * (`idle`: the item goes, so Now Playing and the lock screen never offer a session the server already ended, while the
 * player and its AirPlay route stay) and frees it `graceMs` later unless a screen took it again, which covers the next
 * episode's screen loading its session after the last one left. `url` is the item the player holds ("" after idle),
 * so a screen with the same one does not load it again.
 */
export function onePlayer<P>(
  make: () => P,
  idle: (p: P) => void,
  free: (p: P) => void,
  graceMs = 30_000,
  schedule: (fn: () => void, ms: number) => unknown = setTimeout,
) {
  let held: { p: P; users: number; gen: number } | null = null;
  const ensure = () => {
    held ??= { p: make(), users: 0, gen: 0 };
    return held;
  };
  /** Frees `h` after the grace unless someone takes or gets it first. */
  const arm = (h: { p: P; users: number; gen: number }) => {
    const gen = ++h.gen;
    schedule(() => {
      if (held !== h || h.users > 0 || h.gen !== gen) return;
      held = null;
      pool.url = "";
      free(h.p);
    }, graceMs);
  };
  const pool = {
    url: "",
    /**
     * The player, made at the first call (during render: counting waits for `take`). Unused, it restarts the grace,
     * so the player a render got is still there when its effect takes it.
     */
    get(): P {
      const h = ensure();
      if (h.users === 0) arm(h);
      return h.p;
    },
    take(): P {
      const h = ensure();
      h.users++;
      h.gen++;
      return h.p;
    },
    give() {
      const h = held;
      if (!h || --h.users > 0) return;
      pool.url = "";
      idle(h.p);
      arm(h);
    },
  };
  return pool;
}

/**
 * Which HLS engine the web player uses (W8.3). hls.js wherever Media Source Extensions exist: it retries a 503 or a
 * slow segment with backoff, where Chrome's own HLS (since 2025) fed a 503 to its demuxer and failed
 * (DEMUXER_ERROR_COULD_NOT_PARSE) and read each segment in several range requests. Safari keeps its own (AirPlay
 * hands the native element's URL to the Apple TV); a browser without MSE uses whatever it has.
 */
export const hlsEngine = (env: { mse: boolean; airplay: boolean }): "native" | "hls.js" =>
  env.mse && !env.airplay ? "hls.js" : "native";

/**
 * hls.js loading: the origin holds a segment request up to 15 s while the worker catches up, so the first byte may
 * take that long; a 5xx is retried with a growing pause (1, 2, 4, 8 s …) before hls.js gives up.
 */
export const hlsConfig = (startMs: number) => {
  const retry = { maxNumRetry: 6, retryDelayMs: 1000, maxRetryDelayMs: 8000, backoff: "exponential" as const };
  const load = { maxTimeToFirstByteMs: 20_000, maxLoadTimeMs: 60_000, timeoutRetry: retry, errorRetry: retry };
  return {
    startPosition: startMs / 1000,
    fragLoadPolicy: { default: load },
    playlistLoadPolicy: { default: { ...load, maxTimeToFirstByteMs: 10_000 } },
  };
};

/**
 * A fatal player error is retried at the same position a few times, with a growing pause, before the error screen
 * shows (the spinner meanwhile). `ok()` (playing again) starts the count over; a retry already waiting takes no
 * second one.
 */
export function recovery(max = 4, schedule: (fn: () => void, ms: number) => unknown = setTimeout) {
  let tries = 0;
  let waiting = false;
  return {
    fail(retry: () => void): boolean {
      if (waiting) return true;
      if (tries >= max) return false;
      waiting = true;
      schedule(
        () => {
          waiting = false;
          retry();
        },
        Math.min(8000, 1000 * 2 ** tries++),
      );
      return true;
    },
    ok() {
      tries = 0;
    },
  };
}

/**
 * How later starts of this playback ask after a player error that `refused` the format: `convert` (a file or copied
 * stream refused before its first frame: the server transcodes, reason `load-failed`, never the same stream again),
 * `stream` (a direct-play file refused after it began: the next start names no containers, so the server streams it
 * instead of handing out the same file), `safe` (a transcode refused before its first frame: Mayday's HEVC 4K on an
 * A10 iPad, "Cannot Open" after the playlists; the next start asks for H.264 up to 1080p and AAC, what every player
 * opens) or as before. Any other error keeps it as it was. It never steps back; a safe transcode that fails keeps the
 * usual retries and give-up. The TV's twin is apps/tv-web/src/play.ts.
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
  if (e.domain === "PlaybackException") return /^2\d{3}$/.test(e.nativeCode ?? "");
  const text = `${e.domain ?? ""} ${e.nativeCode ?? ""}; ${e.message ?? ""}`;
  return /NSURLErrorDomain/.test(text) || netCodes.test(text);
}
export type Fallback = "stream" | "convert" | "safe" | null;
/**
 * An end the player reports more than a minute before the item's end (or, with no known duration, before its first
 * frame) is a failure, not the end (ATV-12: ExoPlayer stopped a converted stream right after "Preparing the stream…"
 * and the player left for the title page without a message or a report). The player reports and recovers it as
 * `player.ended`.
 */
export const endedEarly = (posMs: number, durationMs: number, began: boolean) =>
  durationMs > 0 ? posMs < durationMs - 60_000 : !began;
export function fallbackAfter(
  was: Fallback,
  mode: Session["mode"],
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
  full: P,
  fallback: Fallback,
  refused: ReadonlySet<string> = new Set(),
): P => {
  const profile = refused.size
    ? {
        ...full,
        video: full.video.filter((v) => !refused.has(v.codec)),
        audio: full.audio.filter((a) => !refused.has(a.codec)),
      }
    : full;
  return fallback === "safe"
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
};

// What the decoder's MIME type names; never H.264 or AAC, what the safe fallback still needs.
const MIME_CODEC: Record<string, string> = {
  "audio/ac3": "ac3",
  "audio/eac3": "eac3",
  "audio/eac3-joc": "eac3",
  "audio/mpeg": "mp3",
  "audio/opus": "opus",
  "audio/flac": "flac",
  "video/hevc": "hevc",
  "video/x-vnd.on2.vp9": "vp9",
  "video/av01": "av1",
};
/**
 * The codec ExoPlayer's renderer failed on, from its error text ("MediaCodecAudioRenderer error, index=1,
 * format=Format(2, null, video/mp4, audio/ac3, …)": id, label, container, then the sample type), so later starts of
 * this playback leave it out of the profile and the server converts it. ATV-15: an Italian AC3 track on a TV without
 * a Dolby decoder failed three times with the same copied AC3, since a transcode's errors never stepped down.
 */
export function refusedCodec(message: string): string | undefined {
  const m = /MediaCodec(?:Audio|Video)Renderer error.*?format=Format\((?:[^,]*, ){3}([\w./-]+)/.exec(message);
  return m ? MIME_CODEC[m[1] ?? ""] : undefined;
}

export type NativeBuild = { version: string; build: string };
/**
 * The version and exact build every start sends, so its playback report names them: the native app's own
 * (modules/catodi-keys: CFBundleShortVersionString and the build number TestFlight shows, or versionName and
 * versionCode), else the package's version and the web bundle's commit (`EXPO_PUBLIC_CATODI_BUILD`, the image
 * build's CATODI_BUILD; `dev` outside it).
 */
export function appBuild(native: NativeBuild | null, web = process.env.EXPO_PUBLIC_CATODI_BUILD) {
  return {
    appVersion: (native?.version || pkg.version).slice(0, 40),
    appBuild: (native?.build || web || "dev").slice(0, 80),
  };
}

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
 * What the player does when the server answers a heartbeat or a segment with an error code. `playback.stopped` is an
 * expired session (idle too long), never a failure: open a new one at the position, or when the viewer paused, wait
 * for their next play. Only `playback.failed` says the conversion failed.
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
 * A cast session the server ended: what the sender does with the heartbeat's answer (the Default Media Receiver
 * cannot ask; on a dead stream it only goes idle). As on this device (`goneAction`), a forgotten or interrupted
 * session loads a new one on the receiver at the position after the budget's wait; a paused receiver waits for its
 * next play; a failed conversion, or the budget spent, ends on the failure line. `null`: nothing to do.
 */
export function castGone(
  code: string | undefined,
  paused: boolean,
  budget: ReturnType<typeof retryBudget>,
  posMs: number,
): { reloadInMs: number } | "wait" | "failed" | null {
  const what = goneAction(code, paused);
  if (what !== "reopen") return what;
  const wait = budget.next(posMs);
  return wait === null ? "failed" : { reloadInMs: wait };
}

/** The error screen's sentence when the retries are spent: a server that stayed away is "cannot reach", never a failed conversion. */
export const giveUpKey = (why: string) => (why === "start failed" ? "network" : "playback.failed");

/**
 * The stall watchdog: true once the position has not moved for `afterMs` while the picture should be playing
 * (`active`: started, not paused, not ended; a seek counts: its target position stands still while nothing arrives, W10b.4). Fires once per stall; movement or inactivity starts over.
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

type Shown = { visibilityState: string } & Pick<EventTarget, "addEventListener" | "removeEventListener">;

/**
 * Chrome stops decoding a hidden tab's video and, back in view, may keep the last picture while the sound runs on.
 * A seek to where it is makes it decode again from the keyframe before (every segment starts on one). Returns the
 * cleanup.
 */
export function refreshOnShow(doc: Shown, v: { currentTime: number; ended: boolean; readyState: number }) {
  let hidden = doc.visibilityState === "hidden";
  const on = () => {
    if (doc.visibilityState === "hidden") hidden = true;
    else if (hidden) {
      hidden = false;
      const at = v.currentTime;
      if (v.readyState > 0 && !v.ended) v.currentTime = at;
    }
  };
  doc.addEventListener("visibilitychange", on);
  return () => doc.removeEventListener("visibilitychange", on);
}

const OFFSET_KEY = "catodi.audioOffset.";

/**
 * The audio offset per title, kept on this device (W8.3; the Sound menu's stepper is W8.4): ±50 ms steps, at most
 * ±2000 ms, 0 stored as nothing.
 */
export function audioOffsets(kv: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> }) {
  return {
    async get(titleId: string): Promise<number> {
      const n = Number(await kv.get(OFFSET_KEY + titleId).catch(() => null));
      return Number.isFinite(n) ? clampOffset(n) : 0;
    },
    set: (titleId: string, ms: number) => kv.set(OFFSET_KEY + titleId, String(clampOffset(ms) || "")),
  };
}

type Kv = { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void> };

/** The Quality choice kept on this device until it is set back to Auto (W12.0): a height cap, none for Auto. */
export function qualityPref(kv: Kv) {
  return {
    async get(): Promise<number | null> {
      const n = Number(await kv.get("catodi.quality").catch(() => null));
      return Number.isInteger(n) && n >= 144 ? n : null;
    },
    set: (cap: number | null) => kv.set("catodi.quality", cap === null ? "" : String(cap)),
  };
}

/** Volume and mute kept on this device (W12.0, web). */
export function volumePref(kv: Kv) {
  return {
    async get(): Promise<{ volume: number; muted: boolean }> {
      const raw = await kv.get("catodi.volume").catch(() => null);
      const [v, m] = (raw ?? "").split(",");
      const volume = Number(v);
      return { volume: v !== "" && Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1, muted: m === "1" };
    },
    set: (volume: number, muted: boolean) =>
      kv.set("catodi.volume", `${Math.round(volume * 100) / 100},${muted ? 1 : 0}`),
  };
}

export type QualityRow = {
  cap: number | null;
  kind: "auto" | "original" | "step";
  /** 4K, FHD, HD, SD (`resolutionBadge`, for `playerRes*`): what Auto picked (null while a cap is set), the file's for
   * Original, the step's class. */
  badge: "4K" | "FHD" | "HD" | "SD" | null;
  bitrateKbps: number | null;
  selected: boolean;
};

/**
 * The Quality menu's rows (W12.0): Auto (naming what it picked while no cap is set), Original when the file plays
 * as it is, then the lower steps, the one in force selected. A cap is a quality class; Original caps at the file's own.
 */
export function qualityRows(q: Session["quality"]): QualityRow[] {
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

/** On the 50 ms grid within ±2000 ms. */
export const clampOffset = (ms: number) => Math.max(-2000, Math.min(2000, Math.round(ms / 50) * 50)) || 0;

/** A track title that says it is a commentary ("Commentary", "Director's commentary", "Kommentar", …). */
export const isCommentary = (title: string | null) => !!title && /comment|kommentar|commento|comentario/i.test(title);

export type TrackGroup<T> = { kind: "own" | "other" | "commentary"; tracks: T[] };
type Groupable = { language: string | null; title: string | null; forced?: boolean; hearingImpaired?: boolean };

/**
 * The sound and subtitle menus' groups (README build default 3): the profile's languages first in its order
 * (`mine`), then the other languages A–Z by `name`, unknown last; sound tracks whose title says commentary last in
 * their own group. Inside a language: normal, then signs only (forced), then for the hard of hearing (SDH); the
 * file's order otherwise. Empty groups are left out. The TV's twin is apps/tv-web/src/play.ts.
 */
export function trackGroups<T extends Groupable>(
  tracks: readonly T[],
  mine: readonly string[],
  name: (code: string) => string,
): TrackGroup<T>[] {
  const rank = (t: T) => (t.forced ? 1 : t.hearingImpaired ? 2 : 0);
  // By base language: a `pt-BR` track sits with a profile's `pt`, and the other way round.
  const base = (l: string) => l.split("-")[0] ?? l;
  const own = mine.map(base);
  const pos = (t: T) => (t.language ? own.indexOf(base(t.language)) : -1);
  const label = (t: T) => (t.language ? name(t.language) : "￿");
  const order = (a: T, b: T) => {
    const pa = pos(a);
    const pb = pos(b);
    if (pa !== pb) return pa < 0 ? 1 : pb < 0 ? -1 : pa - pb;
    return label(a).localeCompare(label(b)) || (a.language ?? "").localeCompare(b.language ?? "") || rank(a) - rank(b);
  };
  const groups: TrackGroup<T>[] = [
    { kind: "own", tracks: [] },
    { kind: "other", tracks: [] },
    { kind: "commentary", tracks: [] },
  ];
  for (const t of [...tracks].sort(order)) {
    const g = isCommentary(t.title) ? groups[2] : pos(t) >= 0 ? groups[0] : groups[1];
    g?.tracks.push(t);
  }
  return groups.filter((g) => g.tracks.length);
}

/** The language of a forced subtitle in the playing sound's language: those signs always show ("Aus" says so). */
export const forcedIn = (
  subs: readonly { language: string | null; forced: boolean }[],
  audio: readonly { language: string | null; selected: boolean }[],
) => {
  const lang = audio.find((a) => a.selected)?.language;
  return lang && subs.some((s) => s.forced && s.language === lang) ? lang : null;
};

/** The resume dialog's "Zur Titelseite" link: not for a guest, and not when the title page opened the player. */
export const titleLinkShown = (from: string | undefined, guest: boolean) => !guest && from !== "title";

/**
 * Back from the player (C1-18, owner 13 Dec): the playing item's title page in its place (an episode's: its series, on
 * its season), so a second Back goes on to where playback started; null when the title page opened it (or a guest):
 * back as before. tv-web's twin is apps/tv-web/src/play.ts `playerBack`.
 */
export function titleBack(
  from: string | undefined,
  guest: boolean,
  titleId: string | undefined,
  season: number | null | undefined,
): { ti: string; season?: string } | null {
  if (!titleId || !titleLinkShown(from, guest)) return null;
  return season == null ? { ti: titleId } : { ti: titleId, season: String(season) };
}

/** How close to the start counts as there: a seek lands on the keyframe before it, a few seconds early at most. */
const NEAR_MS = 5000;

/**
 * The resume point until playback really reached it (W8b.1): a player reports 0 before its first seek lands, and a
 * heartbeat from there must not overwrite the saved position. `at` is the position to report (the start until the
 * player got there), `moved` is the person seeking, after which the player's own position counts. The TV's twin is
 * apps/tv-web/src/play.ts `startGuard`.
 */
export function startGuard(startMs: number) {
  let reached = startMs <= 0;
  return {
    at(ms: number) {
      if (!reached && ms >= startMs - NEAR_MS) reached = true;
      return reached ? ms : startMs;
    },
    moved() {
      reached = true;
    },
  };
}

/** What a key does in the web player (owner 26 Nov; YouTube's keys). */
export type PlayerKey =
  | { seek: number }
  | { frame: -1 | 1 }
  | { chapter: -1 | 1 }
  | { volume: number }
  | { act: "toggle" | "fullscreen" | "mute" | "subtitles" | "pip" | "keys" };

/** The player's keys and what they do, in the order the `?` sheet lists them. */
export const PLAYER_KEYS: readonly { keys: string[]; label: Key; does: PlayerKey }[] = [
  { keys: ["Space", "K"], label: "keysPlayPause", does: { act: "toggle" } },
  { keys: ["←"], label: "keysBack10", does: { seek: -10_000 } },
  { keys: ["→"], label: "keysForward10", does: { seek: 10_000 } },
  { keys: ["↑"], label: "keysVolumeUp", does: { volume: 0.1 } },
  { keys: ["↓"], label: "keysVolumeDown", does: { volume: -0.1 } },
  { keys: ["M"], label: "keysMute", does: { act: "mute" } },
  { keys: ["F"], label: "keysFullscreen", does: { act: "fullscreen" } },
  { keys: ["C"], label: "keysSubtitles", does: { act: "subtitles" } },
  { keys: [","], label: "keysFrameBack", does: { frame: -1 } },
  { keys: ["."], label: "keysFrameForward", does: { frame: 1 } },
  { keys: ["PgUp"], label: "keysChapterPrev", does: { chapter: -1 } },
  { keys: ["PgDn"], label: "keysChapterNext", does: { chapter: 1 } },
  { keys: ["P"], label: "keysPip", does: { act: "pip" } },
  { keys: ["?"], label: "keysTitle", does: { act: "keys" } },
];
const BY_KEY: Record<string, PlayerKey> = {
  " ": { act: "toggle" },
  ArrowLeft: { seek: -10_000 },
  ArrowRight: { seek: 10_000 },
  ArrowUp: { volume: 0.1 },
  ArrowDown: { volume: -0.1 },
  PageUp: { chapter: -1 },
  PageDown: { chapter: 1 },
};
for (const k of PLAYER_KEYS) for (const c of k.keys) if (c.length === 1) BY_KEY[c.toLowerCase()] = k.does;

/**
 * The action of a key in the player, or null (the browser's): never with a modifier (Cmd + F, Ctrl + K stay the
 * browser's), never while typing. Arrows on a focused slider (the scrub bar) are the slider's own.
 */
export function playerKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  target: { typing: boolean; slider: boolean },
): PlayerKey | null {
  if (e.metaKey || e.ctrlKey || e.altKey || target.typing) return null;
  if (target.slider && e.key.startsWith("Arrow")) return null;
  return BY_KEY[e.key.length === 1 ? e.key.toLowerCase() : e.key] ?? null;
}

/**
 * Whether a key works in the native player (a hardware keyboard on a phone or tablet, src/keys.tsx): the volume is the
 * device's own buttons, and the picture has no fullscreen or picture-in-picture switch there.
 */
export const nativeKey = (k: PlayerKey) =>
  !("volume" in k) && !("act" in k && (k.act === "mute" || k.act === "fullscreen" || k.act === "pip"));

/**
 * What an Android TV remote does in the player (react-native-tvos `useTVEventHandler`; owner, 27 Nov: OK pauses at
 * once). With the controls hidden the player's focus catcher holds the focus, so OK (select) pauses or plays, left and
 * right seek 10 s (the TV bar has no ±10 s buttons, owner 6 Dec) and up and down bring the controls up. A seek brings
 * them up with the scrubber focused (`onScrubber`), where left and right keep seeking and OK plays or pauses, like the
 * TV web app's bar (ATV-7). With another control focused it gets select and the D-pad (OK on Play is Play's own press,
 * so it is not handled twice). The media keys are the media session's: it toggles the video itself, and a second
 * toggle here undid it. A held left or right (`hold-*` on its press, `let-go` on its release) seeks on and on, faster
 * the longer it is held (`seekStep`).
 */
export type TvAct = "toggle" | "show" | "back" | "fwd" | "hold-back" | "hold-fwd" | "let-go" | null;
/**
 * A remote event. Android TV sends a key once, on its release (`eventKeyAction` 1; react-native-tvos sends presses
 * only behind a native flag we leave off); a held key comes as `longSelect`, `longUp`… on press (0) and on release.
 */
export type TvEvent = { eventType: string; eventKeyAction?: number | string | null };
/**
 * One act per press, on its release; a held OK, up or down acts like a short one once it is let go. `ownPlayPause`:
 * the Apple TV, where no media session takes the remote's Play/Pause (expo-video registers none), so it toggles here,
 * controls up or not.
 */
export function tvKey(e: TvEvent, controlsUp: boolean, ownPlayPause = false, onScrubber = false): TvAct {
  const held = /^long(Left|Right)$/.exec(e.eventType);
  const seeks = !controlsUp || onScrubber;
  if (held && Number(e.eventKeyAction) === 0) return seeks ? (held[1] === "Left" ? "hold-back" : "hold-fwd") : null;
  if (e.eventKeyAction != null && Number(e.eventKeyAction) !== 1) return null;
  // The player ends a running hold with it, and ignores it without one.
  if (held) return "let-go";
  if (e.eventType === "playPause") return ownPlayPause ? "toggle" : null;
  if (!seeks) return null;
  // A held key (`longUp`) and, on the Apple TV, a swipe on the Siri Remote's touch surface (`swipeUp`, no key action)
  // count as the key itself: the first-generation remote has no arrow keys, only that surface.
  const key = e.eventType.replace(/^(?:long|swipe)(.)/, (_, c: string) => c.toLowerCase());
  if (key === "select") return "toggle";
  if (key === "left") return "back";
  if (key === "right") return "fwd";
  // On the scrubber up and down move the focus (native); hidden, they bring the controls up.
  if ((key === "up" || key === "down") && !controlsUp) return "show";
  return null;
}

/**
 * How far one step of a held left or right seeks (`HOLD_TICK_MS` apart): 10 s, growing the longer it is held, so a
 * two-hour film crosses in a few seconds. The TV web app's twin: apps/tv-web/src/play.ts `seekStep`.
 */
export const seekStep = (n: number) => (n < 4 ? 10_000 : n < 12 ? 30_000 : n < 24 ? 60_000 : 120_000);
/** A held left or right steps this often (Android TV sends no repeats, only the long press and its release). */
export const HOLD_TICK_MS = 200;

/**
 * A remote key that keeps the controls up (every key does while they show, like a touch): moving the focus between
 * buttons or holding ← / → on the scrubber restarts the hide count. Focus and blur are no keys (hiding the controls
 * blurs their button, which must not bring them back).
 */
export const tvAwake = (e: TvEvent, controlsUp: boolean) =>
  controlsUp && e.eventType !== "focus" && e.eventType !== "blur";

/** The controls hide after this long untouched while the picture plays. */
export const HUD_HIDE_MS = 4000;
/**
 * When the controls hide (ms from the last touch), or null: they stay. Paused, an open menu and a finger on the
 * scrubber hold them; the scrubber's release is a touch, so the count starts again from there. Phone, desktop and TV.
 */
export const hudHideIn = (s: { shown: boolean; playing: boolean; panel: boolean; scrubbing: boolean }) =>
  s.shown && s.playing && !s.panel && !s.scrubbing ? HUD_HIDE_MS : null;

/**
 * What a single touch tap on the picture does: an open menu closes first; showing controls hide, paused too, for a
 * clear look at the still (a tap on a control never reaches the picture); otherwise the controls come up. Touch only:
 * a mouse click plays or pauses.
 */
export const touchTap = (s: { panel: boolean; shown: boolean }) => (s.panel ? "close" : s.shown ? "hide" : "show");

/** One frame in ms: from the probe's frame rate, 1/24 s when it is unknown. */
export const frameMs = (fps?: number | null) => 1000 / (fps && fps > 0 ? fps : 24);

/** The volume one step up or down, on the 10 % grid within 0–1. */
export const stepVolume = (v: number, by: number) => Math.max(0, Math.min(1, Math.round((v + by) * 10) / 10));

/**
 * The subtitle `C` turns on, or null for off: off when one shows; else the one shown last, else the first of the menu
 * (the profile's languages first), leaving out signs-only tracks (those show with "Off" anyway).
 */
export function subtitleToggle<T extends Groupable & { index: number; selected: boolean }>(
  subs: readonly T[],
  last: number | null,
  mine: readonly string[],
  name: (code: string) => string,
): number | null {
  if (subs.some((x) => x.selected)) return null;
  if (last !== null && subs.some((x) => x.index === last)) return last;
  const all = trackGroups(subs, mine, name).flatMap((g) => g.tracks);
  return (all.find((x) => !x.forced) ?? all[0])?.index ?? null;
}

/** A second press within this long is a double click (fullscreen on desktop), not another play/pause. */
export const DOUBLE_MS = 300;

/** The up-next card shows this long before the end when the file has no credits marker (W13.3, V4). */
export const NEXT_LEAD_MS = 25_000;

export { retryBudget, unreachable, withSubtitles } from "@catodi/client/playback";
export { clockTime } from "@catodi/i18n";

/** When the title ends by the wall clock (epoch ms): what is left at the current speed, from `nowMs` (W14.1). */
export const endsAt = (nowMs: number, posMs: number, durationMs: number, rate = 1) =>
  nowMs + Math.max(0, durationMs - posMs) / (rate > 0 ? rate : 1);

/** The speeds of the "Mehr" menu; 1 is the start. A speed is for this title only and is not kept (DeskPlayerMore). */
export const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

/** "0,75×" in German, "0.75×" in English. */
export const speedLabel = (rate: number, lang: string) => `${rate.toLocaleString(lang)}×`;

/**
 * Where the up-next card appears (DeskPlayerEnd): when the credits part begins (the server's marker), else
 * NEXT_LEAD_MS before the end. A credits marker that starts in the first half is not the credits, so it is ignored.
 */
export function upNextAt(markers: readonly Marker[], durationMs: number): number {
  const credits = markers.find((m) => m.kind === "credits" && m.startMs >= durationMs / 2);
  return credits ? credits.startMs : Math.max(0, durationMs - NEXT_LEAD_MS);
}

/** Whether the up-next card shows: a next episode, not stopped by the viewer, and the position is past its start. */
export const upNextShown = (
  posMs: number,
  durationMs: number,
  markers: readonly Marker[],
  hasNext: boolean,
  cancelled: boolean,
) => hasNext && !cancelled && durationMs > 0 && posMs >= upNextAt(markers, durationMs);

/** The i18n key of each `trackNotes` note (packages/lang). The TV's twin is apps/tv-web/src/play.ts. */
export const noteKey = {
  signs: "playerTrackSigns",
  hearing: "playerTrackHearing",
  commentary: "playerTrackCommentary",
  image: "playerTrackImage",
} as const satisfies Record<TrackNote, Key>;
