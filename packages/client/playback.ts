// What both video apps do the same way around playback (W14.2, APP-2/APP-4): the account's playback settings at a
// marker, "Schaust du noch?", what ▶︎ plays for a title, and the play queue across titles. Pure, ES2019 (the TV's
// Chromium 79 bundles it too); the apps fetch, this decides.
import { qualityClass, resolutionBadge } from "@catodi/lang/streams";
import type { components } from "./catodi.gen.ts";

type S = components["schemas"];
type Settings = S["PlaybackSettings"];

/** The account's playback settings until the server's arrive, and when it cannot be reached (or for a guest). */
export const DEFAULT_PLAYBACK: Settings = {
  intro: "button",
  recap: "button",
  credits: "button",
  autoplayNextSeconds: 10,
  stillWatchingAfter: 3,
};

/**
 * What the player does at a marker (twin of products/video/playback/settings.ts `skipAction`): `skip` at once, show
 * the `button`, or `none`. A preview always has its button. Episode 1 is the first of its series.
 */
export function markerAction(
  settings: Settings,
  kind: S["Marker"]["kind"],
  episodeNumber: number | null,
): "skip" | "button" | "none" {
  if (kind === "preview") return "button";
  const mode = settings[kind];
  if (mode === "off") return "none";
  if (mode === "auto" || (mode === "auto-not-first" && episodeNumber !== 1)) return "skip";
  return "button";
}

/**
 * Episodes that ended since the last key or touch ("Schaust du noch?"). Every key starts the count over; when the
 * count reaches the setting (0 is never), the next episode waits for an answer instead of starting. Keep one per app
 * (module level): the player remounts for every episode.
 */
export function createRun(after: () => number) {
  let n = 0;
  return {
    key() {
      n = 0;
    },
    /** An episode ended without a key press: true when the person should be asked. */
    ended(): boolean {
      n += 1;
      const a = after();
      return a > 0 && n >= a;
    },
    get count() {
      return n;
    },
  };
}

/**
 * The item ▶︎ plays for a title: a film's first copy; a series' next-up episode (the screen's `nextUp`), else the
 * first available episode of the season the title screen shows (the same rule as the title page's play button).
 * null: nothing to play.
 */
export function playTarget(screen: Pick<S["TitleScreen"], "title" | "copies" | "nextUp" | "season">): string | null {
  if (screen.title.kind === "movie") return screen.copies.length ? (screen.copies[0] as S["Copy"]).itemId : null;
  if (screen.nextUp) return screen.nextUp.item.id;
  const first = (screen.season ? screen.season.items : []).filter((e) => e.available)[0];
  return first ? first.id : null;
}

/**
 * A play queue (APP-4: a collection "der Reihe nach", a person's "Alle abspielen"): the titles after `start`, in the
 * list's order. A start not in the list queues the whole list after it.
 */
export function queueAfter(titleIds: readonly string[], start: string): string[] {
  return titleIds.slice(titleIds.indexOf(start) + 1).filter((ti) => ti !== start);
}

/** The most titles a queue holds: an address stays short, and a hand-made link cannot make the player fetch more. */
export const QUEUE_MAX = 200;
/**
 * A title id (`ti_` and lowercase letters or digits, packages/ids). Anything else in an address is dropped: a queued
 * id goes into an API path, so `ti_x/../..` must never reach one.
 */
const TITLE_ID = /^ti_[0-9a-z]{1,32}$/;

/** The queue in an address (`queue=ti_a,ti_b`) and back; empty is none. */
export const queueParam = (queue: readonly string[]) => queue.slice(0, QUEUE_MAX).join(",");
/** A player address's `queue` parameter, none for an empty queue: every way into the player passes it on. */
export const queueParams = (queue: readonly string[] | undefined): { queue?: string } =>
  queue && queue.length ? { queue: queueParam(queue) } : {};
export const parseQueue = (param: string | string[] | null | undefined): string[] =>
  (Array.isArray(param) ? param.join(",") : param || "")
    .split(",")
    .filter((ti) => TITLE_ID.test(ti))
    .slice(0, QUEUE_MAX);

/** A queued title's item for the up-next card: a film's item has no name of its own, the title's stands in. */
export const upNextItem = (screen: Pick<S["PlayerScreen"], "item" | "titleName">): S["Item"] =>
  screen.item.kind === "episode" || screen.item.name ? screen.item : { ...screen.item, name: screen.titleName };

/**
 * What plays after an item: the next episode (the queue waits behind the series), else the queue's first title that
 * has something to play (`target` resolves a title, usually through its screen and `playTarget`; a title that fails
 * or has nothing is passed over). null: the end.
 */
export async function nextUp(
  nextEpisode: { id: string; available: boolean } | null | undefined,
  queue: readonly string[],
  target: (titleId: string) => Promise<string | null>,
): Promise<{ itemId: string; queue: string[] } | null> {
  if (nextEpisode && nextEpisode.available) return { itemId: nextEpisode.id, queue: queue.slice() };
  for (let i = 0; i < queue.length; i++) {
    const it = await target(queue[i] as string).then(
      (x) => x,
      () => null,
    );
    if (it) return { itemId: it, queue: queue.slice(i + 1) };
  }
  return null;
}

/**
 * Refusals after which the server holds a report of the failure (principle 3, video.playback spec): every start it
 * refused while deciding (`unsupported`, `analysing`, `unreadable`, `no-worker`, `no-space`), a conversion it failed, a worker
 * that went away. Anything else (`network` and `timeout` never reached it, a forgotten session, a 404) kept none.
 */
const KEPT_BY = [
  "playback.unsupported",
  "playback.analysing",
  "playback.unreadable",
  "playback.no-worker",
  "playback.no-space",
  "playback.failed",
  "playback.interrupted",
];

/** Whether the server's refusal (`code`, HTTP `status`) means it kept a report of this failure. */
export const reportKeptBy = (code: string | undefined, status: number): boolean =>
  status >= 400 && !!code && KEPT_BY.indexOf(code) >= 0;

/**
 * The error screen's last line: "Your admin already sees the error." only when a report reached the server (an
 * accepted error heartbeat, or a refusal of `reportKeptBy`), else a neutral "Try again in a moment.".
 */
export const errorNote = (kept: boolean): "playerErrorAdmin" | "playerErrorLater" =>
  kept ? "playerErrorAdmin" : "playerErrorLater";

/**
 * How far a resume after a pause steps back, so the scene is caught again (TV-3): nothing for a short pause, 5 s
 * after a minute, 10 s after ten minutes, never before the start. Netflix and the Apple TV app document no such rule;
 * Plex rewinds on every resume by a chosen 1–30 s and Kodi 5 s after 30 s paused. No setting (principle 2).
 */
export function resumeRewind(pausedMs: number, positionMs: number): number {
  const back = pausedMs >= 600_000 ? 10_000 : pausedMs >= 60_000 ? 5_000 : 0;
  return Math.max(0, positionMs - back);
}

/**
 * Starts that replace each other (a newer start, a Quality pick while the picture loads, owner 6 Dec; closing): only
 * the newest turn's answer is taken, and the session of an older one is ended as soon as it arrives, so no transcode
 * runs on for nobody. ES2019 (tv-web).
 */
export function startTurns(end: (sessionId: string) => unknown) {
  let n = 0;
  return {
    /** A new start's turn; every older one is stale from now on. */
    next: () => ++n,
    /** Whether `turn` is still the newest start (nothing newer, not cancelled). */
    current: (turn: number) => turn === n,
    /** Drops the start under way: its answer is not taken. */
    cancel: () => {
      n++;
    },
    /** Ends `started`'s session when it arrives after its turn went stale. */
    watch(turn: number, started: Promise<{ id: string }>) {
      started.then(
        (s) => {
          if (turn !== n) end(s.id);
        },
        () => undefined,
      );
    },
  };
}

/**
 * The Quality of one playback (owner, 7 Dec): a height cap, null for Auto. It starts from the pick that came with the
 * playback (the title page's), else from the device's kept choice, and goes with every start of this playback
 * (recoveries, a reopened session, a restart). A pick before the picture is for this playback only; one while playing
 * is kept on the device too (W12.0). `kept` is the app's `qualityPref` (async) or tv-web's `tvQuality`. ES2019.
 */
export function playbackQuality<K>(kept: { get(): K; set(cap: number | null): unknown }, picked?: number | null) {
  let cap = picked;
  return {
    /** The cap for the next start: this playback's, else the kept choice. */
    get: (): K | number | null => (cap === undefined ? kept.get() : cap),
    /** Before the picture: this playback only; the kept choice stays. */
    pick: (c: number | null) => {
      cap = c;
    },
    /** While playing: this playback and the kept choice. */
    keep: (c: number | null) => {
      cap = c;
      kept.set(c);
    },
    /** What the next item that follows on its own (autoplay, Next) carries: this playback's pick, undefined for none. */
    carried: () => cap,
  };
}

/**
 * How often the player opens a new session by itself, and the wait before each: 3 tries (1, 3, 8 s) until playback
 * really moves on again, then the error screen. A try counts until the position got `playedMs` past where it was
 * asked: a sliding time window let a stream that never plays retry every 40 s forever (staging, 27 Nov, El Dorado on
 * the C1: a new session every ~50 s for 7 minutes). `next(posMs)` is the wait in ms, or null when spent; `played(posMs)`
 * on every position update.
 *
 * A server that cannot be reached (`next(posMs, true)`, see `unreachable`: Wi-Fi gone, the server restarting) spends
 * none of those tries (TV-N14): it is asked again after 1, 2, 4, 8, then every 10 s, for `awayMs` (5 min) since it
 * first went away, then the error screen; a second of playback starts that clock again. ES2019 (tv-web).
 */
export function retryBudget(
  max = 3,
  waits = [1000, 3000, 8000],
  playedMs = 30000,
  awayMs = 300_000,
  now: () => number = () => Date.now(),
) {
  let tries = 0;
  let from = -1;
  let away = 0;
  let since: number | null = null; // when the server went away (null: it answers)
  return {
    next(posMs: number, unreachable = false): number | null {
      if (unreachable) {
        if (since === null) since = now();
        if (now() - since >= awayMs) return null;
        from = posMs;
        return Math.min(10_000, 1000 * 2 ** away++);
      }
      if (tries >= max) return null;
      tries++;
      from = posMs;
      return waits[tries - 1] || 8000;
    },
    played(posMs: number) {
      if (since !== null && posMs - from >= 1000) {
        since = null;
        away = 0;
      }
      if (tries && posMs - from >= playedMs) tries = 0;
    },
  };
}

/**
 * Whether a failed call never reached the server (TV-N14): no answer at all (offline, a time limit: status 0 or
 * none), or a proxy's 502-504 without our error code (the server restarting behind it). The player waits for it longer and
 * offers no other copy then: another language cannot help when nothing answers. ES2019.
 */
export const unreachable = (e: unknown): boolean => {
  const x = (e || {}) as { status?: number; code?: unknown };
  // Our codes have a dot ("playback.no-worker": the server answered); a proxy's page has none ("http", "").
  return !x.status || (x.status >= 502 && x.status <= 504 && (typeof x.code !== "string" || x.code.indexOf(".") < 0));
};

/**
 * A heartbeat's `subtitles` (TV-N2): the files of text subtitles extracted after the session started, so one picked
 * while its file was still being made shows now. The same session when nothing is new (no re-render), or when the
 * answer is for another session `ps`.
 */
export function withSubtitles<T extends { id: string; subtitles: S["SubtitleTrack"][] }>(
  s: T | null,
  ps: string,
  files: S["PlaybackHeartbeatAnswer"]["subtitles"],
): T | null {
  if (!s || !files || s.id !== ps) return s;
  const url = (t: S["SubtitleTrack"]) => t.url || (files.filter((f) => f.index === t.index)[0] || { url: null }).url;
  return s.subtitles.some((t) => url(t) !== t.url)
    ? { ...s, subtitles: s.subtitles.map((t) => ({ ...t, url: url(t) })) }
    : s;
}

/**
 * Whether a player error says the device refused the format (PLAY-6), not that the network or the session broke: the
 * media element's decode or source errors (`media.3`, `media.4`), hls.js refusing the codecs, AVPlayer's
 * AVFoundation/CoreMedia format and decode codes ("Cannot Open" is AVFoundationErrorDomain -11828) and ExoPlayer's
 * 4xxx decoder and format codes, or its parser crashing (`parseCrash`). Network and session errors (hls.js load errors
 * and timeouts, NSURLErrorDomain, ExoPlayer's other 2xxx, stalls) are not: they keep the usual retries. A native error without a code (an older expo-video
 * patch) counts as not refused, so a passing hiccup never downgrades the whole playback; the retries still give up.
 */
/**
 * ExoPlayer's load thread died on what it read ("Unexpected IllegalArgumentException", its UnexpectedLoaderException),
 * filed under the I/O code 2000 though the bytes arrived: the same stream fails the same way every time.
 */
const parseCrash = (e: { nativeCode?: string; message?: string }) =>
  e.nativeCode === "2000" && /\bUnexpected \w+(Exception|Error)\b/.test(e.message || "");

// -15517: HLS with no variant whose CODECS the device decodes ("no alternates with valid codecs" in the iPad's log,
// Mayday's HEVC 3840x1606 on an A10 iPad); it can sit under a generic outer code, so every code in the text counts.
const avRefusals = new Set(["-11821", "-11828", "-11829", "-11833", "-12642", "-15517"]);
export function refused(e: { code: string; domain?: string; nativeCode?: string; message?: string }): boolean {
  if (e.code === "player.ended") return true; // `endedEarly`: the player could not read the stream to its end
  if (/^media\.[34]$/.test(e.code)) return true;
  if (/^hls\.(bufferAppendError|manifestIncompatibleCodecsError|bufferAddCodecError)$/.test(e.code)) return true;
  if (e.code !== "player.native" || !e.nativeCode) return false;
  if (e.domain === "PlaybackException") return /^4\d{3}$/.test(e.nativeCode) || parseCrash(e);
  const av = ((e.message || "").match(/(?:AVFoundation|CoreMedia)ErrorDomain -\d+/g) || []).map((m) =>
    m.slice(m.lastIndexOf(" ") + 1),
  );
  if (e.domain === "AVFoundationErrorDomain" || e.domain === "CoreMediaErrorDomain") av.push(e.nativeCode);
  return av.some((c) => avRefusals.has(c));
}

type FileSub = Pick<S["SubtitleTrack"], "language" | "title" | "forced" | "hearingImpaired" | "image">;
/** A subtitle of another file of the copy (PLAY-11): picking it plays that file (`versionId`) with it (`choice`). */
export type OtherSubtitle = FileSub & { versionId: string; choice: NonNullable<S["SubtitleChoice"]> };

/**
 * The subtitles of the copy's other files (PLAY-11) that the playing file lacks (by language, forced and hearing
 * impaired), each once, the first file's first: the subtitle menus offer them below the file's own. ES2019.
 */
export function otherFileSubtitles(s: {
  subtitles: readonly FileSub[];
  otherVersions?: readonly { id: string; subtitles: readonly FileSub[] }[];
}): OtherSubtitle[] {
  const key = (x: FileSub) => `${x.language || ""}|${x.forced}|${x.hearingImpaired}`;
  const seen: Record<string, true> = {};
  for (const x of s.subtitles) seen[key(x)] = true;
  const out: OtherSubtitle[] = [];
  for (const v of s.otherVersions || [])
    for (const x of v.subtitles) {
      if (seen[key(x)]) continue;
      seen[key(x)] = true;
      out.push({
        versionId: v.id,
        language: x.language,
        title: x.title,
        forced: x.forced,
        hearingImpaired: x.hearingImpaired,
        image: x.image,
        choice: { lang: x.language, forced: x.forced, hearingImpaired: x.hearingImpaired },
      });
    }
  return out;
}

/**
 * A row of relative seeks (a TV remote's Left and Right, rewind and forward; C1-1), gathered into one seek: `add` moves
 * the target from the pending one, else from where the last seek went while the picture has not got there yet (a
 * converted stream that reloads reports positions far off, and the next row counted from those), else from the
 * position. `take` hands the target over once the presses settle (or at once before another key; never dropped),
 * `sought` notes any other seek, and `played` (each time update) lets the position count again once the picture
 * moved on past the target, or plays steadily anywhere (`steady`: not seeking, not stalled, data there; a seek the
 * element dropped, or a position set by someone else). `shown` is what the clock and the heartbeat say meanwhile. ES2019.
 */
export function seekRow(nearMs = 30_000) {
  let target: number | null = null;
  let landing: number | null = null;
  const base = (posMs: number) => (target !== null ? target : landing !== null ? landing : posMs);
  return {
    add(posMs: number, deltaMs: number, maxMs: number): number {
      target = Math.max(0, Math.min(maxMs, base(posMs) + deltaMs));
      return target;
    },
    get pending(): number | null {
      return target;
    },
    shown: base,
    take(): number | null {
      const t = target;
      target = null;
      if (t !== null) landing = t;
      return t;
    },
    sought(ms: number) {
      target = null;
      landing = ms;
    },
    played(posMs: number, steady = false) {
      if (landing !== null && (steady || (posMs > landing && posMs - landing < nearMs))) landing = null;
    },
  };
}

/**
 * Whether a player error is the network's (only retried, never a step down): the media element's MEDIA_ERR_NETWORK
 * and abort, hls.js load errors and timeouts, NSURLErrorDomain anywhere in a native text, CoreMedia's HTTP and
 * timeout codes (-12938 HTTP 404, -12660 HTTP 403, -12645 HTTP failure, -12889 no response in time, -12888 playlist
 * unchanged) and ExoPlayer's 2xxx I/O codes, but for its parser crashing (`parseCrash`).
 */
const netCodes = /CoreMediaErrorDomain (-12938|-12660|-12645|-12889|-12888)\b/;
export function network(e: { code: string; domain?: string; nativeCode?: string; message?: string }): boolean {
  if (/^media\.[12]$/.test(e.code) || /^hls\..*(Load|TimeOut|Timeout)/.test(e.code)) return true;
  if (e.domain === "PlaybackException") return /^2\d{3}$/.test(e.nativeCode || "") && !parseCrash(e);
  const text = `${e.domain || ""} ${e.nativeCode || ""}; ${e.message || ""}`;
  return /NSURLErrorDomain/.test(text) || netCodes.test(text);
}

export type Fallback = "stream" | "convert" | "safe" | null;
/**
 * How later starts of this playback ask after a player error that `refused` the format: `convert` (a file or copied
 * stream refused before its first frame: the server transcodes, reason `load-failed`, never the same stream again),
 * `stream` (a direct-play file refused after it began: the next start names no containers, so the server streams it
 * instead of handing out the same file), `safe` (a transcode refused before its first frame: Mayday's HEVC 4K on an
 * A10 iPad, "Cannot Open" after the playlists; the next start asks for H.264 up to 1080p and AAC, what every player
 * opens) or as before. Any other error keeps it as it was. It never steps back; a safe transcode that fails keeps the
 * usual retries and give-up.
 */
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
