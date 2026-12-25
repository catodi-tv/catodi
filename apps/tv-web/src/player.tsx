// The TV player (spec.md "Player"; TvPlayer board since W6.3): the player screen (copies, defaults, resume, next), a
// playback session with this TV's device profile, `<video>` with native HLS first and hls.js only when the probe says
// no, the OSD (title, Scrubber, controls) with audio and subtitle menus as a right-side panel ("Gemerkt für …"),
// "Report a problem", the skip button while a marker runs, heartbeats, and the next-episode card. ES2019 only.
// W8.4 (README "Build defaults" 3, 4, 6, 11): the track menus grouped by the profile's languages, the audio offset
// stepper in the Sound menu. W9.5 (boards TvPlayerBar, TvAudio, TvSubs, TvResume, TvError): Ton and Untertitel are one
// right-hand panel (panel.tsx) with two tabs and word labels, codecs only under the error's Details, no technical
// status in the bar; the resume and error screens are whole screens on the title's backdrop.
import {
  errorNote,
  nextUp,
  type OtherSubtitle,
  otherFileSubtitles,
  playbackQuality,
  playTarget,
  reportKeptBy,
  resumeRewind,
  seekRow,
  startTurns,
  upNextItem,
} from "@catodi/client/playback";
import type { Key } from "@catodi/i18n";
import { languageName, qualityBadge } from "@catodi/lang/streams";
import { focus, focusFirst, isBack, isOk, keyDir, mediaKey, rectOf, TIZEN_MEDIA_KEYS, toPage } from "@catodi/ui-tv";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { type ApiError, call, errorKey, type S } from "./api.ts";
import { Icon } from "./icons.tsx";
import { Panel, PanelRow } from "./panel.tsx";
import {
  activeMarker,
  audioSub,
  type Bar,
  barKey,
  type CopyPick,
  chapterAt,
  chapterStep,
  clearLoading,
  clock,
  copyPick,
  createRun,
  cueLines,
  DEFAULT_PLAYBACK,
  detach,
  errorBody,
  eventLog,
  type Fallback,
  failKey,
  fallbackAfter,
  forcedIn,
  giveUpKey,
  goneAction,
  hintSize,
  hintSum,
  keepsSeekRow,
  keptPick,
  loadScript,
  markerAction,
  playerCaption,
  playWith,
  pointerAt,
  pointerWake,
  pressGuard,
  previewAt,
  qualityRows,
  reasonText,
  retryBudget,
  rowSub,
  screenWithDefaults,
  seekStep,
  sessionWithDefaults,
  signedClock,
  signedMs,
  skipKey,
  stallWatch,
  startGuard,
  startProfile,
  subLift,
  subtitleWords,
  type TrackGroup,
  trackDetail,
  trackGroups,
  trackLabel,
  trickFrame,
  unreachable,
  withSubtitles,
} from "./play.ts";
import { browserProbe, deviceProfile } from "./profile.ts";
import { offsets, QualityButton, quality } from "./quality.tsx";
import { REMOTE_EVENT, report as reportState, steered, type TvCommand } from "./remote.ts";
import { art, episodesPath, type Screens, titlePath } from "./screens.ts";
import { left, playLang } from "./title.ts";
import { Episodes } from "./titleview.tsx";
import "./player.css";

type T = (key: Key, vars?: Record<string, string | number>) => string;
type Session = S["PlaybackSession"];
type Screen = S["PlayerScreen"];
/** The few parts of hls.js (its UMD build sets `window.Hls`) the player uses. */
type HlsJs = {
  loadSource(url: string): void;
  attachMedia(v: HTMLVideoElement): void;
  on(
    event: string,
    fn: (e: string, d: { fatal: boolean; type: string; details: string; response?: { code: number } }) => void,
  ): void;
  destroy(): void;
};
type HlsCtor = { new (config: object): HlsJs; isSupported(): boolean; Events: { ERROR: string } };

type Phase =
  | { at: "loading" }
  | { at: "ask"; screen: Screen }
  | { at: "playing" }
  | { at: "next"; up: UpNext; left: number; of: number }
  | { at: "still"; up: UpNext; show: string; n: number }
  /** `kept`: a report of it reached the server (play error heartbeat accepted, or a refusal of `reportKeptBy`). */
  | { at: "failed"; message: string; code: string; kept: boolean; away: boolean }
  | { at: "stopped" };
type Menu = "audio" | "subtitles" | "quality" | null;
const SUB_SIZE = { s: "subSizeS", m: "subSizeM", l: "subSizeL" } as const;
/** What plays after this item (the next episode, else the queue's next title) and the queue left after it. */
type UpNext = { item: S["Item"]; queue: string[] };

/** The cues' own bottom: the safe area's (player.css `.cues`, ui-tv tokens `--tv-safe-y`). */
const cueFoot = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tv-safe-y")) || 0;
/** OSD stays this long after the last key while playing. */
const OSD_MS = 5000;
/** …and this long after the Magic Remote's pointer last moved (owner, 27 Nov). */
const POINTER_MS = 3000;
/** A row of Left or Right presses with the bar hidden settles into one seek after this pause (`seekRow`). 400 ms
 *  made every press of a steady row its own seek on the C1 (C1-1: 49 seeks, each a new conversion run). */
const SEEK_SETTLE_MS = 700;
/** Left and right on the hidden OSD, and the remote's rewind and forward keys. */
const SEEK_MS = 10_000;
const FORWARD_MS = 30_000;
/** The hint of a seek with the bar hidden (TvSeekHint) stays this long; seeks within it add up. */
const HINT_MS = 1500;
/** A start that has not shown a frame after this long says so in words (and that Back leaves). */
const START_SLOW_MS = 8000;
/** A seek or stall still loading after this long names where it goes on (TV-28); the seek hint has gone by then. */
const SEEK_SLOW_MS = HINT_MS;
/** An audio offset change waits this long for the next step before the stream restarts with it. */
const OFFSET_SETTLE_MS = 700;

/** The account's playback settings (W14.2), kept between episodes so the next one starts with them at once. */
const prefs = { v: DEFAULT_PLAYBACK };
/** Episodes in a row that ended without a key: "Schaust du noch?" after the setting's number. */
const run = createRun(() => prefs.v.stillWatchingAfter);

export function Player(props: {
  t: T;
  base: string;
  token: string;
  screens: Screens;
  itemId: string;
  /** 0: start over without asking (the title page's "Von vorn"); "resume": at the resume point without asking. */
  from?: 0 | "resume";
  /** The titles that play after this one (APP-4: a collection in order, a person's titles). */
  queue?: string[];
  /** The title page's Quality pick: this playback only (undefined: the TV's kept choice). */
  quality?: number | null;
  /** The copy picked on the title page's language tabs: sent as `copyPick: "chosen"` (the server remembers it). */
  copy?: string;
  /** The title page's Version pick (a file of `copy`): sent as `versionId` while that copy plays. */
  version?: { id: string; copy: string };
  /** A series' language picked on the title page: this episode's copy in it, as a pick; none has it: the default. */
  lang?: string;
  /** `then`: it follows on from this one (autoplay, Next): at its resume point, with this playback's Quality pick. */
  next: (itemId: string, queue: string[], then?: { quality?: number | null }) => void;
  close: () => void;
  /** "Zur Titelseite" on the resume screen; absent when the player was opened from the title page. */
  toTitle?: (titleId: string) => void;
  /** The playing item, once its screen is there: Back goes to its title page (library.tsx, play.ts `playerBack`). */
  onItem?: (item: S["Item"]) => void;
  /** Started from a phone (Play on TV): at the resume point without asking, in the phone's copy, with a toast. */
  remote?: { copyId?: string; by: string };
}) {
  const { t, base, token } = props;
  const video = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<Phase>({ at: "loading" });
  const [session, setSession] = useState<Session | null>(null);
  const [screen, setScreen] = useState<Screen | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [osd, setOsd] = useState<Bar>("bar");
  const [now, setNow] = useState({ pos: 0, paused: true });
  const [sent, setSent] = useState("");
  /** T2: what a seek did, "−10 s · 0:32", for a moment (also while the bar is hidden). */
  const [hint, setHint] = useState<{ ms: number; to: number } | null>(null);
  const hintTimer = useRef(0);
  const hintSoFar = useRef<{ ms: number; at: number } | null>(null);
  /** TvSeek: where the focused bar's Left and Right moved the preview to (the picture plays on); null: no preview. */
  const [scrub, setScrubState] = useState<number | null>(null);
  const preview = useRef<number | null>(null);
  /** The preview follows the pointer (W14.9), not the d-pad: no "OK" in its caption. */
  const pointing = useRef(false);
  const setScrub = (ms: number | null) => {
    preview.current = ms;
    setScrubState(ms);
  };
  /** The trickplay sheets loaded so far (true) or loading (false). */
  const sheets = useRef<Record<string, boolean>>({});
  const [, setSheetsLoaded] = useState(0);
  /** A seek or a stall is under way: the last picture stays, a small ring turns (T1, T2, T5, V9). */
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState(prefs.v);
  /** The profile's languages, first in the track menus: sound, and subtitles (its subtitle languages, then sound). */
  const [mine, setMine] = useState({ audio: [] as string[], subtitles: [] as string[] });
  /** The profile's subtitle look (core/profiles "Subtitle look"), changed from the subtitle panel; player.css draws it. */
  /** `keep`: the profile saves a change; a locked (shared demo) account keeps it for this playback only. */
  const [look, setLook] = useState<{ id: string; size: S["SubtitleSize"]; box: boolean; keep: boolean } | null>(null);
  const [offset, setOffset] = useState(0);
  const [details, setDetails] = useState(false);
  /** From the title's screen: its backdrop (resume and error screens) and original language (the Ton panel). */
  const [info, setInfo] = useState<{ backdrop: string; original: string | null } | null>(() => {
    // Played before: both screens are kept, so the start screen has its picture in the first frame.
    const ps = props.screens.peek<Screen>(`/api/v1/screens/player/${props.itemId}`);
    const ts = ps && props.screens.peek<S["TitleScreen"]>(titlePath(ps.item.titleId));
    return ts ? { backdrop: art(base, ts.title.backdrop), original: ts.title.originalLanguage } : null;
  });
  /** The first frame of this session is on screen; until then the start screen (backdrop, name, a moving line). */
  const [pictured, setPictured] = useState(false);
  /** The start or a seek or stall has taken a while: say so in words (TV-28: a far seek can reload for seconds). */
  const [slow, setSlow] = useState(false);
  /** An episode's season (its title screen), for the episode row under the bar (TV-2); null for a film. */
  const [eps, setEps] = useState<S["TitleScreen"] | null>(null);
  /** The episode row is open (Down from the controls); the bar stays up meanwhile. */
  const [row, setRowState] = useState(false);
  const rowRef = useRef(false);
  const setRow = (on: boolean) => {
    rowRef.current = on;
    setRowState(on);
  };
  /** Copies the server answered `playback.unsupported` for on this TV: greyed out, offered no more. */
  const [unplayable, setUnplayable] = useState<string[]>([]);
  // Mutable state the media and timer callbacks read: the session, hls.js, the event log, stall flag.
  // Starts replace each other (`startTurns`): a stale start's session is ended as soon as it arrives.
  const [turns] = useState(() =>
    startTurns((id) => api(`/api/v1/playback-sessions/${id}`, { method: "DELETE" }).catch(() => undefined)),
  );
  // This playback's Quality (`playbackQuality`): the title page's pick, else the kept choice; with every start of it.
  const [cap] = useState(() => playbackQuality(quality, props.quality));
  /** The next episode or title follows on (owner, 13 Dec: ATV-21, and the Quality pick carries on). */
  const followOn = (up: UpNext) => props.next(up.item.id, up.queue, { quality: cap.carried() });
  const [asked, setAsked] = useState<number | null>(null);
  const [startAt, setStartAt] = useState(0);
  const live = useRef({
    session: null as Session | null,
    hls: null as HlsJs | null,
    log: eventLog(),
    stalled: false,
    /** The session expired while paused: the next play opens a new one (`goneAction`). */
    expired: false,
    /** When the picture was paused (0: playing): a resume after a long pause steps back (TV-3, `resumeRewind`). */
    pausedAt: 0,
    gone: false,
    /** Recovery (W10b.1): the tries left (play.ts `retryBudget`), the one waiting, and whether a start is one. */
    budget: retryBudget(),
    retry: 0,
    /** The waiting try itself: the network coming back (`online`) runs it at once (TV-N14). */
    retryNow: null as (() => void) | null,
    recovering: false,
    /** The session the recovery replaces: the new one's start names it, so its report says the player went on. */
    broke: undefined as string | undefined,
    /** The copy's file this playback plays since a subtitle of it was picked (PLAY-11), and that subtitle until the
     *  first start on it (the server keeps it for the title then). */
    file: undefined as { versionId: string; subtitle?: S["SubtitleChoice"] } | undefined,
    /** The picture played since the last attach (the stall watch only counts from then). */
    played: false,
    /** The position at the last `timeupdate` (the "Loading…" overlay ends when it rises). */
    lastMs: 0,
    /** Playback failed or the server ended it: the media is detached and its late errors are ignored. */
    over: false,
    /** The admin stopped the session: "stopped" stays on screen, a late player error must not replace it. */
    adminStopped: false,
    /** The position when the media was detached (an element without a source reads 0). */
    heldMs: 0,
    /** The player failed on this playback's stream: every later start streams or converts (`fallbackAfter`). */
    fallback: null as Fallback,
    /** This failure's report reached the server (the error screen's line); reset by Retry and another copy. */
    kept: false,
    /** The copy the last start asked for and how the person picked it, so a retry after a failed start keeps it. */
    copyId: undefined as string | undefined,
    /** The picked version; dropped once the server could not play it, or another copy plays. */
    version: props.version,
    copyPick: undefined as CopyPick | undefined,
    osdTimer: 0,
    offsetTimer: 0,
    /** The Magic Remote's pointer is over the bar: it stays up (W14.9). */
    pointerOver: false,
    /** The pointer brought the bar up (it hides after `POINTER_MS`); any key ends it. */
    pointer: false,
    /** Real pointer moves, not twitches (play.ts `pointerWake`). */
    wake: pointerWake(),
    /** webOS sends one OK press as a click and a keydown, in either order: only the first acts (play.ts `pressGuard`). */
    press: pressGuard(),
    /**
     * An OK keydown that acted and left its default to the browser, until its keyup: the one click that default makes
     * on the focused element is the same action (not a second press), whatever its `detail`.
     */
    okClick: false,
    /** Left and Right on the hidden bar, gathered into one seek (`seekRow`). */
    batch: seekRow(),
    batchTimer: 0,
    /** Back or Stop closed the player here (`leave`): the last heartbeat carries it before the session ends. */
    leave: null as { ms: number; paused: boolean } | null,
    /** Where the pointer last was: the move that brings the bar up lands before the scrubber is there to hear it. */
    at: null as { x: number; y: number } | null,
    /** OK or Play/Pause paused (or played) from a hidden or peeking bar: it comes up with Play focused, not the
     * scrubber (whose ring read as "OK jumps there" on the C1). */
    focusPlay: false,
    /** The resume point until playback reached it (play.ts `startGuard`). */
    guard: startGuard(0),
  });
  /** The player screen, for callbacks bound before it arrived. */
  const screenRef = useRef<Screen | null>(null);
  const upNext = useRef<UpNext | null>(null);
  const [up, setUpState] = useState<UpNext | null>(null);
  const setUp = (x: UpNext) => {
    upNext.current = x;
    setUpState(x);
  };
  const api = <R,>(path: string, opts: { body?: unknown; method?: "PATCH" | "DELETE" } = {}) =>
    call<R>(base, path, { token, ...opts });
  const raw = () => (video.current ? video.current.currentTime * 1000 : 0);
  /** The position to report and restart from: the resume point until playback really got there; once leaving, where
   *  it left (C1-13: the element's unload logged a pause at 0 after Back). */
  const pos = () => {
    const l = live.current;
    return l.leave ? l.leave.ms : l.over ? l.heldMs : l.guard.at(raw());
  };

  // --- session life ---------------------------------------------------------------------------------------------
  /** `away`: the server could not be reached (`unreachable`): no other copy is offered, and `online` tries again. */
  function fail(message: string, code: string, away = false) {
    halt();
    setMenu(null);
    setOsd("bar");
    setDetails(false);
    setPhase({ at: "failed", message, code, kept: live.current.kept, away });
  }
  /** No more media requests (play.ts `detach`). */
  function halt() {
    const l = live.current;
    if (!l.over) l.heldMs = pos();
    l.over = true;
    if (video.current) detach(video.current, l.hls);
    l.hls = null;
  }
  /** The error in plain words; a refusal's reasons name codecs, so they go to Details (`fail`'s code). */
  const errorText = (e: ApiError) => t(failKey(e.code, errorKey(e)));
  const errorCode = (e: ApiError) => {
    const reasons = ((e.params || {}).reasons || []) as Session["reasons"];
    return [e.code].concat(reasons.map((r) => reasonText(t, r))).join("\n");
  };

  function attach(s: Session, atMs: number) {
    const v = video.current as HTMLVideoElement;
    const l = live.current;
    if (l.hls) l.hls.destroy();
    l.hls = null;
    l.over = false;
    l.played = false;
    const url = base + s.url;
    // The session's start: the asked position (clamped) for a file, the first segment's start for a stream.
    const startMs = s.startMs || atMs;
    const startS = startMs / 1000;
    l.guard = startGuard(startMs);
    if (playWith(s.mode, browserProbe().canPlay("application/vnd.apple.mpegurl") !== "") === "src") {
      v.src = url; // the media events below seek to the start (again) until it holds
      v.play().catch(refused); // a refused autoplay shows the paused OSD; OK plays
      return;
    }
    loadScript("hls.js").then(
      () => {
        if (l.gone) return;
        const Hls = (window as unknown as { Hls: HlsCtor }).Hls;
        const h = new Hls({ startPosition: startS });
        l.hls = h;
        h.on(Hls.Events.ERROR, (_e, d) => {
          // A 410 is final (the session ended): hls.js would retry the segment several times before giving up.
          if (l.over || (!d.fatal && !(d.response && d.response.code === 410))) return;
          l.log.add("error", pos(), `hls.js ${d.type} ${d.details}`.slice(0, 200));
          playerError(`hls.${d.details}`, `${d.type}: ${d.details}`);
        });
        h.loadSource(url);
        h.attachMedia(v);
        v.play().catch(refused);
      },
      () => playerError("hls.load", "hls.js did not load"),
    );
  }

  /** Autoplay refused: no frame plays until OK, so the paused bar shows instead of the start screen. */
  function refused(e: Error) {
    if (e && e.name === "NotAllowedError") setPictured(true);
  }

  /** A new session from `atMs`; the player screen's default subtitle unless another copy was picked. */
  function start(atMs: number, more: { copyId?: string; pick?: CopyPick } = {}) {
    // A newer start (a Quality pick while loading) makes this one stale: its late session is ended as it arrives.
    const turn = turns.next();
    setPhase({ at: "loading" });
    setPictured(false);
    live.current.copyId = more.copyId;
    live.current.copyPick = more.pick;
    const sc = screenRef.current;
    const subtitle = sc && !more.copyId ? sc.defaults.subtitle : undefined;
    const picked = live.current.version;
    const version = picked && (!more.copyId || more.copyId === picked.copy) ? picked : undefined;
    const audioOffsetMs = sc ? offsets.get(sc.item.titleId) : 0;
    const maxHeight = cap.get();
    setAsked(maxHeight);
    setStartAt(atMs);
    const started = api<Session>("/api/v1/playback-sessions", {
      body: {
        itemId: props.itemId,
        ...copyPick(more.copyId || (version && version.copy), more.pick),
        versionId: version && version.id,
        subtitle,
        startMs: Math.round(atMs),
        deviceProfile: startProfile(
          {
            ...deviceProfile(browserProbe()),
            ...(maxHeight ? { maxHeight } : {}),
          },
          live.current.fallback,
        ),
        audioOffsetMs: audioOffsetMs || undefined,
        recovers: live.current.recovering ? live.current.broke : undefined,
        ...live.current.file,
      },
    });
    turns.watch(turn, started);
    started.then(
      (raw) => {
        if (!turns.current(turn)) return;
        const s = sessionWithDefaults(raw);
        if (live.current.gone) return void endSession(s);
        live.current.session = s;
        const f = live.current.file;
        if (f) live.current.file = { versionId: f.versionId };
        setSession(s);
        setOffset(s.audioOffsetMs);
        live.current.recovering = false;
        setPhase({ at: "playing" });
        attach(s, atMs);
        // TV-N5: the server dropped a burned-in subtitle that never showed a picture.
        if (s.subtitleDropped) toast(t("playerSubtitleDropped"));
        // The picked version is gone or does not play here: another file of the copy plays, and the player says so.
        if (s.versionDropped) {
          live.current.version = undefined;
          toast(t("playerVersionDropped"));
        }
      },
      (e: ApiError) => {
        if (live.current.gone || !turns.current(turn)) return;
        if (reportKeptBy(e.code, e.status)) live.current.kept = true;
        // A new session after a broken stream, the server still away or restarting: wait and try again.
        if (live.current.recovering && (!e.status || e.status >= 500)) return recover("start failed", unreachable(e));
        live.current.recovering = false;
        const copy = more.copyId || (sc && sc.defaults.copyId);
        if (e.code === "playback.unsupported" && copy) setUnplayable((u) => u.concat(copy));
        fail(errorText(e), errorCode(e), unreachable(e));
      },
    );
  }

  function endSession(s: Session | null) {
    if (s) api(`/api/v1/playback-sessions/${s.id}`, { method: "DELETE" }).catch(() => undefined);
  }

  /**
   * A Quality pick before the first frame (owner, 6 Dec; 7 Dec: this playback only): the start under way is dropped,
   * a session without a frame yet ends, and a new one starts at the same position with the new cap.
   */
  function restartQuality(c: number | null) {
    cap.pick(c);
    restart();
  }

  /** A subtitle of another file of the copy (PLAY-11): a new session on that file here, kept for later starts. */
  function toFile(x: OtherSubtitle) {
    setMenu(null);
    live.current.file = { versionId: x.versionId, subtitle: x.choice };
    restart();
  }

  function restart() {
    const l = live.current;
    const [copyId, pick] = again();
    clearTimeout(l.retry);
    l.retry = 0;
    l.retryNow = null;
    halt();
    endSession(l.session);
    l.session = null;
    setSession(null);
    start(l.heldMs, { copyId, pick });
  }

  /** Sends a heartbeat; resolves with the server's error code when it refused one (it handled that already). */
  function heartbeat(error?: ReturnType<typeof errorBody>): Promise<string | undefined> {
    const l = live.current;
    const s = l.session;
    const v = video.current;
    if (!s || !v) return Promise.resolve(undefined);
    return api<S["PlaybackHeartbeatAnswer"]>(`/api/v1/playback-sessions/${s.id}`, {
      method: "PATCH",
      body: { positionMs: Math.round(pos()), paused: v.paused, buffering: l.stalled, events: l.log.take(), error },
    }).then(
      (a) => {
        if (error) l.kept = true; // the error reached the server: its report is kept
        if (a.stop === "admin") stopped();
        else if (l.session === s) {
          // The sprites were made after the session started: the scrubber's frames pop in from now on; a subtitle
          // picked while its file was being made shows now (TV-N2).
          const n = withSubtitles(
            a.trickplay && !s.trickplay ? { ...s, trickplay: a.trickplay } : s,
            s.id,
            a.subtitles,
          );
          if (n && n !== s) {
            l.session = n;
            setSession(n);
          }
        }
        return undefined;
      },
      (e: ApiError) => {
        if (reportKeptBy(e.code, e.status)) l.kept = true;
        const what = goneAction(e.code, !error && v.paused);
        if (what === "reopen") recover(e.code === "playback.interrupted" ? e.code : "session gone");
        else if (what === "wait") l.expired = true;
        // The server ended the session because its conversion failed (the report is kept): say so at once.
        else if (what === "failed") {
          l.session = null;
          fail(errorText(e), e.code);
        }
        return e.code;
      },
    );
  }

  /** The session expired (never a failure): a new one at the same position, same copy; the server keeps the tracks. */
  function reopen(atMs?: number) {
    const l = live.current;
    l.expired = false;
    halt();
    if (atMs !== undefined) l.heldMs = atMs;
    setMenu(null);
    switchCopy(...again());
  }

  /** The copy and pick of a new session in the same playback (`keptPick`): a failed start's own, else the session's. */
  function again(): [string | undefined, CopyPick | undefined] {
    const l = live.current;
    return l.session ? [l.session.copyId, keptPick(l.copyPick)] : [l.copyId, l.copyPick];
  }

  /**
   * The stream broke or stood still (W10b.1): a new session at the position, same copy, after a growing wait, the
   * spinner meanwhile; when the budget is spent, the error screen. The first heartbeat of the new session carries
   * the event log, and the one that saw the error reported it (a report is kept).
   */
  function recover(why: string, away = false) {
    const l = live.current;
    if (l.retry || l.gone) return; // one try is already waiting
    const wait = l.budget.next(pos(), away);
    if (wait === null) {
      l.recovering = false;
      return fail(t(giveUpKey(why)), why, away);
    }
    l.recovering = true;
    l.expired = false;
    l.log.add("error", pos(), ("recover: " + why).slice(0, 200));
    halt();
    setMenu(null);
    setPhase({ at: "loading" });
    const [copyId, pick] = again();
    if (l.session) l.broke = l.session.id;
    endSession(l.session);
    l.session = null;
    setSession(null);
    l.retryNow = () => {
      clearTimeout(l.retry);
      l.retry = 0;
      l.retryNow = null;
      if (!l.gone) start(l.heldMs, { copyId, pick });
    };
    l.retry = window.setTimeout(l.retryNow, wait);
  }

  function stopped() {
    const l = live.current;
    l.session = null; // the server ended it; no DELETE
    l.adminStopped = true;
    halt();
    setMenu(null);
    setPhase({ at: "stopped" });
  }

  /**
   * The media element or hls.js gave up. A stream's segments answer 410 once the server ended the session, so the
   * server says first whether its conversion failed ("the conversion failed", not "the TV cannot play this").
   */
  function playerError(code: string, message: string) {
    const l = live.current;
    if (l.over) return;
    const body = errorBody(code, message);
    // Offline (TV-N14): the network broke the stream, not the format; the wait for it spends no tries.
    const offline = navigator.onLine === false;
    if (l.session && !offline) l.fallback = fallbackAfter(l.fallback, l.session.mode, body, l.played);
    halt();
    heartbeat(body).then((answer) => {
      // Failed, stopped by an admin (no session left) or already recovering (the heartbeat saw a gone session): done.
      if (
        l.gone ||
        l.adminStopped ||
        !l.session ||
        answer === "playback.failed" ||
        goneAction(answer, false) === "reopen"
      )
        return;
      recover(code, offline); // the server knows the session, or is away, and the stream broke: a new session
    });
  }

  // The player screen, then resume or start.
  useEffect(() => {
    const l = live.current;
    props.screens.load<Screen>(`/api/v1/screens/player/${props.itemId}`).then(
      (r) => {
        if (l.gone) return;
        const body = screenWithDefaults(r.body);
        screenRef.current = body;
        setScreen(body);
        if (props.onItem) props.onItem(body.item);
        // What plays after this one, ready before the end: the next episode, else the queue's next title.
        nextUp(body.next, props.queue || [], (ti) =>
          props.screens.load<S["TitleScreen"]>(titlePath(ti)).then((r) => playTarget(r.body)),
        ).then((n) => {
          if (!n || l.gone) return;
          if (body.next && n.itemId === body.next.id) setUp({ item: body.next, queue: n.queue });
          else
            props.screens.load<Screen>(`/api/v1/screens/player/${n.itemId}`).then(
              (r) => !l.gone && setUp({ item: upNextItem(r.body), queue: n.queue }),
              () => undefined,
            );
        });
        const remote = props.remote;
        if (props.from === "resume") startWith(body, body.resume ? body.resume.positionMs : 0);
        else if (remote) {
          screenRef.current = body;
          setScreen(body);
          start(body.resume ? body.resume.positionMs : 0, remote.copyId ? { copyId: remote.copyId, pick: "once" } : {});
        } else if (props.from !== 0 && body.resume && body.resume.positionMs > 0) setPhase({ at: "ask", screen: body });
        else startWith(body, 0);
        // Usually kept from the title page already: the cache answers at once or with a 304.
        const toInfo = (ts: S["TitleScreen"]) =>
          !l.gone && setInfo({ backdrop: art(base, ts.title.backdrop), original: ts.title.originalLanguage });
        const kept = props.screens.peek<S["TitleScreen"]>(titlePath(body.item.titleId));
        if (kept) toInfo(kept); // the start screen has its picture in the same frame
        props.screens.load<S["TitleScreen"]>(titlePath(body.item.titleId)).then(
          (ts) => toInfo(ts.body),
          () => undefined, // no picture: the screens stay on ink
        );
        // An episode's season for the episode row (TV-2); without it Down from the controls does nothing.
        const sn = body.item.season;
        if (body.item.kind === "episode" && sn !== null)
          props.screens.load<S["TitleScreen"]>(titlePath(body.item.titleId, sn)).then(
            (ts) => {
              const show = () => !l.gone && setEps(ts.body);
              const season = ts.body.season;
              // The row opens on the episode playing: one past the screen's first episodes needs the whole season.
              if (season && season.total > season.items.length && !season.items.some((x) => x.id === body.item.id))
                props.screens.load(episodesPath(body.item.titleId, sn)).then(show, show);
              else show();
            },
            () => undefined,
          );
      },
      (e: ApiError) => !l.gone && fail(errorText(e), errorCode(e)),
    );
    // The profile's languages for the track menus; without them the menus simply list every language A–Z.
    Promise.all([api<S["Me"]>("/api/v1/me"), api<{ items: S["Profile"][] }>("/api/v1/profiles")]).then(
      ([me, list]) => {
        // No chosen profile yet is the first one, as on the server (core/profiles `active`): without this fallback
        // the profile's own language sat under "Other languages" on the C1 (W8b.1).
        const p = list.items.filter((x) => !!me.profile && x.id === me.profile.id)[0] || list.items[0];
        if (p && !l.gone) {
          setMine({ audio: p.audioLanguages, subtitles: p.subtitleLanguages.concat(p.audioLanguages) });
          setLook({ id: p.id, size: p.subtitleSize, box: p.subtitleBox, keep: !me.locked });
        }
      },
      () => undefined,
    );
    // The account's playback settings (W14.2); the defaults stand until they arrive or when the server is away.
    api<S["PlaybackSettings"]>("/api/v1/me/playback-settings").then(
      (r) => {
        prefs.v = r;
        if (!l.gone) setSettings(r);
      },
      () => undefined,
    );
    const tizen = (window as unknown as { tizen?: { tvinputdevice: { registerKey(k: string): void } } }).tizen;
    if (tizen)
      for (const k of TIZEN_MEDIA_KEYS)
        try {
          tizen.tvinputdevice.registerKey(k);
        } catch {}
    return () => {
      l.gone = true;
      clearTimeout(l.batchTimer);
      clearTimeout(l.retry);
      clearTimeout(l.osdTimer);
      clearTimeout(l.offsetTimer);
      if (l.hls) l.hls.destroy();
      const s = l.session;
      const at = l.leave;
      if (s && at)
        api(`/api/v1/playback-sessions/${s.id}`, {
          method: "PATCH",
          body: { positionMs: Math.round(at.ms), paused: at.paused, buffering: false, events: l.log.take() },
        })
          .catch(() => undefined)
          .then(() => endSession(s));
      else endSession(s);
    };
  }, []);
  const startWith = (sc: Screen, atMs: number) => {
    screenRef.current = sc;
    setScreen(sc);
    const inLang = props.lang ? sc.copies.filter((c) => c.audioLanguage === props.lang)[0] : undefined;
    const copyId = props.copy || (inLang && inLang.id);
    start(atMs, copyId ? { copyId, pick: "chosen" } : {});
  };
  // Media callbacks are bound once; they call the latest props through this.
  const p = useRef(props);
  p.current = props;

  // Heartbeats while a session is open.
  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => heartbeat(), session.heartbeatS * 1000);
    return () => clearInterval(timer);
  }, [session && session.id]);

  /** OK pressed, no frame yet (or a new session after a broken stream): the start screen shows. */
  const starting = phase.at === "loading" || (phase.at === "playing" && !pictured);
  const waiting = starting || (phase.at === "playing" && busy);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), starting ? START_SLOW_MS : SEEK_SLOW_MS);
    return () => clearTimeout(timer);
  }, [waiting, starting]);

  // Media events into the log and the OSD clock.
  useEffect(() => {
    const v = video.current as HTMLVideoElement;
    const l = live.current;
    // A pending row of seeks shows its target, not the old position the picture still plays at.
    const tick = () => setNow({ pos: l.batch.shown(pos()), paused: v.paused });
    const on: Record<string, () => void> = {
      play: () => {
        const at = pos();
        l.log.add("play", at);
        const to = l.pausedAt ? resumeRewind(Date.now() - l.pausedAt, at) : at;
        l.pausedAt = 0;
        if (l.expired) reopen(to);
        else if (to < at) seekTo(to);
      },
      pause: () => {
        // The wait ends for the report here: `playing` comes only after the pause, which would count as a freeze.
        if (l.stalled) l.log.add("stall-end", pos());
        l.stalled = false;
        l.log.add("pause", pos());
        if (!v.ended) l.pausedAt = Date.now();
      },
      seeking: () => {
        l.log.add("seek", pos());
        setBusy(true);
      },
      // C1-2: a seek into a stream that reloads ends before anything can play; the ring stays until it can
      // (`canplay`, `playing`), or it went away for seconds while still stalled.
      seeked: () => setBusy(v.readyState < 3),
      waiting: () => {
        l.stalled = true;
        l.log.add("stall", pos());
        setBusy(true);
      },
      // The C1 drops a seek made before it can play: seek until the start holds (play.ts `startGuard`).
      loadedmetadata: () => seekToStart(v),
      canplay: () => {
        seekToStart(v);
        if (v.paused) setBusy(false); // a paused picture never gets `playing`
      },
      playing: () => {
        setBusy(false);
        setPictured(true);
        seekToStart(v);
        if (l.stalled) l.log.add("stall-end", pos());
        l.stalled = false;
        l.played = true;
        armOsd(); // the OSD hides on its own once playback starts or resumes, without a key
      },
      // …and if it dropped the seek made on `playing` too, on the first few `timeupdate`s (play.ts `tick`).
      timeupdate: () => {
        const to = l.guard.tick(v.currentTime * 1000);
        if (to !== null && v.readyState > 0) v.currentTime = to / 1000;
        const was = l.lastMs;
        l.lastMs = pos();
        l.budget.played(l.lastMs);
        l.batch.played(l.lastMs, !v.seeking && !l.stalled && !v.paused && v.readyState >= 3);
        setPhase((ph) => clearLoading(ph, was, l.lastMs, !!l.session) as Phase);
        tick();
      },
      ended: () => {
        l.log.add("ended", pos());
        heartbeat();
        const sc = screenRef.current;
        const up = upNext.current;
        if (!sc || !up) p.current.close();
        else if (run.ended()) setPhase({ at: "still", up, show: sc.titleName || sc.item.name, n: run.count });
        else setPhase({ at: "next", up, left: prefs.v.autoplayNextSeconds, of: prefs.v.autoplayNextSeconds });
      },
      error: () => {
        if (l.hls || l.over) return; // hls.js reports its own fatal errors; a detached element's are late
        const err = v.error;
        const code = err ? `media.${err.code}` : "media";
        l.log.add("error", pos(), code);
        playerError(code, (err && err.message) || code);
      },
    };
    for (const k of Object.keys(on)) v.addEventListener(k, on[k] as () => void);
    v.addEventListener("play", tick);
    v.addEventListener("pause", tick);
    // A picture that stands still while it should play, and no error comes (the server forgot the session): ask the
    // server and open a new session at the position (W10b.1).
    const watch = stallWatch();
    const watchdog = setInterval(() => {
      const still = watch(Date.now(), v.currentTime * 1000, l.played && !l.over && !v.paused && !v.ended);
      if (still) {
        l.log.add("error", pos(), "stall");
        playerError("stall", "the picture stood still");
      }
    }, 1000);
    return () => {
      clearInterval(watchdog);
      for (const k of Object.keys(on)) v.removeEventListener(k, on[k] as () => void);
      v.removeEventListener("play", tick);
      v.removeEventListener("pause", tick);
    };
  }, []);

  // Next episode countdown.
  useEffect(() => {
    if (phase.at !== "next" || phase.of === 0) return; // 0 seconds: the card waits for OK
    if (phase.left <= 0) return followOn(phase.up);
    const timer = setTimeout(() => setPhase({ ...phase, left: phase.left - 1 }), 1000);
    return () => clearTimeout(timer);
  }, [phase]);

  // The selected text subtitle: the browser reads it (a hidden track) and the player draws its cues (C1-3: the
  // C1's Chromium 79 draws no `::cue` box; C1-4: inside the safe area), each line on its own box.
  const sub = session ? session.subtitles.filter((s) => s.selected)[0] : undefined;
  const [cues, setCues] = useState<string[]>([]);
  useEffect(() => {
    const v = video.current;
    setCues([]);
    if (!v) return;
    const tracks: TextTrack[] = [];
    const show = () => {
      let lines: string[] = [];
      for (const tr of tracks) {
        const on = tr.activeCues;
        if (on) for (let i = 0; i < on.length; i++) lines = lines.concat(cueLines((on[i] as VTTCue).text));
      }
      setCues(lines);
    };
    for (let i = 0; i < v.textTracks.length; i++) {
      const tr = v.textTracks[i] as TextTrack;
      tr.mode = "hidden";
      tr.addEventListener("cuechange", show);
      tracks.push(tr);
    }
    show();
    return () => {
      for (const tr of tracks) tr.removeEventListener("cuechange", show);
    };
  }, [sub && sub.url]);

  // --- keys -----------------------------------------------------------------------------------------------------
  /** (Re)starts the hide timer: on every key and whenever the video starts or resumes playing. */
  const armOsd = () => {
    const l = live.current;
    clearTimeout(l.osdTimer);
    l.osdTimer = setTimeout(
      () => {
        const v = video.current;
        if (v && !v.paused && !menuRef.current && !l.pointerOver && !rowRef.current) {
          setOsd("hidden");
          setScrub(null);
        }
      },
      l.pointer ? POINTER_MS : OSD_MS,
    ) as unknown as number;
  };
  /**
   * The pointer moved for real: the whole bar comes up with nothing focused (no preview, no pause; a bar the D-pad
   * already focuses stays as it is) and hides 3 s after the last move.
   */
  const pointerShow = () => {
    live.current.pointer = true;
    setOsd((o) => (o === "bar" ? "bar" : "pointer"));
    armOsd();
  };
  /** Shows the bar: `peek` after a seek (no control focused; an already focused bar stays), `bar` otherwise. */
  const showOsd = (to: "peek" | "bar" = "bar") => {
    // A pointer's click (Play, ±10 s, the scrubber) keeps the pointer's bar: no focus moves.
    if (live.current.pointer) return pointerShow();
    setOsd((o) => (to === "peek" && o === "bar" ? "bar" : to));
    armOsd();
  };
  const menuRef = useRef<Menu>(null);
  menuRef.current = menu;
  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => undefined);
    else v.pause();
  };
  /** Left and Right held down: how many key repeats so far (play.ts `seekStep`). */
  const held = useRef(0);
  /** The picture jumps to `ms`: the last frame stays until the new one is there (the ring turns meanwhile). */
  const seekTo = (ms: number) => {
    const v = video.current;
    if (!v) return;
    // Any other seek replaces a pending row of them; the next row counts from here until the picture is there.
    clearTimeout(live.current.batchTimer);
    live.current.batch.sought(ms);
    live.current.guard.moved();
    live.current.pausedAt = 0; // a jump while paused is where it goes on
    v.currentTime = ms / 1000;
    setNow({ pos: ms, paused: v.paused });
  };
  /** The pending row of seeks, now (before OK pauses, a click, another seek's base). */
  const flushSeek = () => {
    const l = live.current;
    clearTimeout(l.batchTimer);
    const to = l.batch.take();
    if (to !== null) seekTo(to);
  };
  /**
   * Back or Stop closes the player (owner, 27 Nov): a pending row of seeks is where it stopped, for the resume point,
   * and the picture is not sought there on the way out.
   */
  const leave = () => {
    const l = live.current;
    const v = video.current;
    clearTimeout(l.batchTimer);
    const to = l.batch.take();
    l.leave = { ms: to === null ? l.batch.shown(pos()) : to, paused: !!v && v.paused };
  };
  /**
   * A seek by `ms` with the bar hidden or peeking (TvSeekHint): the hint and the times at once, the picture once the
   * presses settle (one seek for a row of them, `seekRow`).
   */
  const seekBy = (ms: number) => {
    const v = video.current;
    const l = live.current;
    if (!v) return;
    const max = v.duration && Number.isFinite(v.duration) ? v.duration * 1000 - 1000 : Number.POSITIVE_INFINITY;
    // From the pending target, else where the last seek went (or the resume point) while the picture is not there.
    const from = l.batch.shown(pos());
    const to = l.batch.add(pos(), ms, max);
    setNow({ pos: to, paused: v.paused });
    clearTimeout(l.batchTimer);
    l.batchTimer = window.setTimeout(flushSeek, SEEK_SETTLE_MS);
    hintSoFar.current = hintSum(hintSoFar.current, to - from, Date.now(), HINT_MS);
    setHint({ ms: hintSoFar.current.ms, to });
    clearTimeout(hintTimer.current);
    hintTimer.current = window.setTimeout(() => setHint(null), HINT_MS);
  };
  /** TvSeek: Left and Right on the focused bar move the preview only; OK jumps there, Back lets it go. */
  const movePreview = (ms: number) => {
    const dur = (live.current.session && live.current.session.durationMs) || 0;
    setScrub(previewAt(preview.current === null ? pos() : preview.current, ms, dur));
  };
  /** The pointer's time on the bar (play.ts `pointerAt`), for a mouse event on the scrubber. */
  const pointerMs = (e: { clientX: number; currentTarget: EventTarget | null }) => {
    const r = rectOf(e.currentTarget as HTMLElement);
    return pointerAt(
      toPage(e.clientX),
      r.left,
      r.width,
      (live.current.session && live.current.session.durationMs) || 0,
    );
  };
  /** The pointer moves along the scrubber: the time (and the frame) at that point, above it; the bar stays up. */
  const pointerMove = (e: { clientX: number; currentTarget: EventTarget | null }) => {
    pointing.current = true;
    const ms = pointerMs(e);
    if (preview.current !== ms) setScrub(ms);
  };
  /** The pointer leaves the scrubber: the preview goes. */
  const pointerLeave = () => {
    if (pointing.current) {
      pointing.current = false;
      setScrub(null);
    }
  };
  /** The pointer leaves the bar: it hides after the pointer's time unless paused. */
  const pointerOff = () => {
    live.current.pointerOver = false;
    armOsd();
  };
  /** A click on the bare picture plays or pauses, like OK (not when the same press already came as OK). */
  const pictureClick = (e: MouseEvent) => {
    const el = e.target as HTMLElement;
    if (phase.at !== "playing" || menu) return;
    if (el !== video.current && !(el.classList && el.classList.contains("osd"))) return;
    flushSeek();
    toggle();
    pointerShow();
  };
  /** A click on the bar seeks there, by the same path as the d-pad's OK. */
  const pointerClick = (e: MouseEvent) => {
    const ms = pointerMs(e);
    if ((live.current.session && live.current.session.durationMs) || 0) seekTo(ms);
    setScrub(null);
    showOsd();
  };
  function seekToStart(v: HTMLVideoElement) {
    const to = live.current.guard.pending(v.currentTime * 1000);
    if (to !== null && v.readyState > 0) v.currentTime = to / 1000;
  }

  // A layout effect: the handler follows the state in the same frame, a key right after a render sees the new bar.
  useLayoutEffect(() => {
    // Capture: the player sees keys before the library's focus and Back handlers.
    const onKey = (e: KeyboardEvent) => {
      run.key(); // a key press: "Schaust du noch?" counts from here
      if (phase.at !== "playing") return;
      // Before the first frame the start screen's Quality button and its panel take OK and the arrows; Back and Stop
      // still close the player.
      if (starting && !isBack(e.keyCode) && mediaKey(e.keyCode) !== "stop") return;
      const l = live.current;
      // The second half of a press the pointer's click already acted on: nothing (not even its default click).
      if (isOk(e.keyCode) && !e.repeat && !l.press("key", Date.now())) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (isOk(e.keyCode)) l.okClick = !e.repeat;
      // Any key is D-pad mode again: the pointer no longer holds the bar up. On the focused bar the key takes the
      // pointer's preview over; anywhere else the preview goes (a peek never offers "OK jumps there").
      l.pointer = false;
      l.pointerOver = false;
      if (pointing.current && osd !== "bar") setScrub(null);
      pointing.current = false;
      const media = mediaKey(e.keyCode);
      const dir = keyDir(e.keyCode);
      // The episode row (TV-2): Up or Back gives the bar back with Play focused; Left, Right and OK are the row's own.
      if (row && (dir === "up" || isBack(e.keyCode))) {
        e.preventDefault();
        e.stopPropagation();
        setRow(false);
        const play = document.querySelector(".osd .controls .round") as HTMLElement | null;
        if (play) focus(play);
        return armOsd();
      }
      // Down from the controls opens it, on the episode playing now.
      if (dir === "down" && osd === "bar" && !menu && !row && eps && eps.season && eps.season.items.length > 1) {
        const at = document.activeElement as HTMLElement | null;
        if (at && at.closest && at.closest(".osd .controls")) {
          e.preventDefault();
          e.stopPropagation();
          setRow(true);
          return armOsd();
        }
      }
      if ((isBack(e.keyCode) && !menu && preview.current === null) || media === "stop") leave();
      // Left and Right, rewind and forward add to a row of seeks; every other key makes it first.
      if (!keepsSeekRow({ dir, media })) flushSeek();
      const focused = document.activeElement as HTMLElement | null;
      // A held OK or Play/Pause counts once: the remote repeats the key, and every repeat flipped play and pause.
      if (e.repeat && (isOk(e.keyCode) || media === "playpause")) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (media) {
        e.preventDefault();
        e.stopPropagation();
        const v = video.current;
        if (media === "play" && v) v.play().catch(() => undefined);
        else if (media === "pause" && v) v.pause();
        else if (media === "playpause") toggle();
        else if (media === "rewind") seekBy(-SEEK_MS);
        else if (media === "forward") seekBy(FORWARD_MS);
        else if (media === "stop") props.close();
        if (media === "play" || media === "pause" || media === "playpause") l.focusPlay = osd !== "bar";
        showOsd(media === "rewind" || media === "forward" ? "peek" : "bar");
        return;
      }
      if (isBack(e.keyCode) && menu) {
        e.preventDefault();
        e.stopPropagation();
        setMenu(null);
        return;
      }
      // Back on a preview lets it go and leaves the bar as it is (TvSeek).
      if (isBack(e.keyCode) && preview.current !== null) {
        e.preventDefault();
        e.stopPropagation();
        setScrub(null);
        return;
      }
      // Left and Right, held or not, step through (W12.1); the first press is 10 s.
      const step = () => {
        held.current = e.repeat ? held.current + 1 : 0;
        return seekStep(held.current);
      };
      // The bar's scrubber focused (TvSeek): Left and Right move the preview (W12.1's seek step, growing while held), OK
      // jumps there, or plays and pauses without a preview, Back lets it go, Up gives the picture back, Down goes to Play.
      if (osd === "bar" && !menu && (document.activeElement as HTMLElement).getAttribute("data-key") === "scrub") {
        const d = keyDir(e.keyCode);
        if (d === "left" || d === "right" || d === "up" || d === "down" || isOk(e.keyCode)) {
          e.preventDefault();
          e.stopPropagation();
          if (d === "left") movePreview(-step());
          else if (d === "right") movePreview(step());
          else if (d === "up" || d === "down") {
            setScrub(null);
            const play = document.querySelector(".osd .controls .round") as HTMLElement | null;
            if (d === "up") return setOsd("hidden");
            if (play) focus(play);
          } else if (preview.current !== null) {
            seekTo(preview.current);
            setScrub(null);
          } else toggle();
          armOsd();
          return;
        }
      }
      // A hidden or peeking bar (play.ts `barKey`): Left and Right seek at once and keep seeking (the bar peeks with
      // no control focused), Up, Down and OK bring it up with Play focused, OK in a marker skips it. OK on the shown
      // bar presses the focused control here, not by the browser's default click: a Magic Remote press may make none
      // (its pointer click is then swallowed as the same press), and OK on Play after an OK pause did not play again.
      const inBar = !!(focused && focused !== document.body && focused.closest && focused.closest(".osd"));
      const act = menu
        ? null
        : barKey(osd, { dir: keyDir(e.keyCode), ok: isOk(e.keyCode), back: isBack(e.keyCode) }, !!marker, inBar);
      if (act) {
        e.preventDefault();
        e.stopPropagation();
        if (act === "press") {
          (focused as HTMLElement).click(); // its click passes the guard as this keydown's own (`okClick`)
          return armOsd();
        }
        if (act === "skip") return skip();
        if (act === "toggle") {
          l.focusPlay = true;
          toggle();
          // The bar comes up with Play focused: the paused bar, or the playing one (already up: focused here).
          const play = osd === "bar" && (document.querySelector(".osd .controls .round") as HTMLElement | null);
          if (play) focus(play);
          return showOsd("bar");
        }
        if (act === "back") seekBy(-step());
        else if (act === "forward") seekBy(step());
        showOsd(act === "focus" ? "bar" : "peek");
        return;
      }
      if (keyDir(e.keyCode) || isOk(e.keyCode)) showOsd();
    };
    // After every handler: an OK that one of them handled itself makes no click of its own.
    const afterKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) live.current.okClick = false;
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (isOk(e.keyCode)) live.current.okClick = false;
    };
    // The pointer's click of a press whose OK keydown already acted is swallowed before any handler sees it. The click
    // the keydown itself made (OK on a focused button, aimed at that button) is that same action and passes. Not told
    // apart by `detail`: a webOS pointer click may carry 0 too.
    const onClick = (e: MouseEvent) => {
      if (phase.at !== "playing" || starting) return;
      const l = live.current;
      if (l.okClick && e.target === document.activeElement && e.target !== document.body) {
        l.okClick = false;
        return;
      }
      if (l.press("click", Date.now())) return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("keydown", afterKey);
    document.addEventListener("keyup", onKeyUp, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keydown", afterKey);
      document.removeEventListener("keyup", onKeyUp, true);
      document.removeEventListener("click", onClick, true);
    };
  });

  // The episode row opened: focus the episode playing now (else the first).
  useLayoutEffect(() => {
    if (!row) return;
    const r = document.querySelector(".osd .prow") as HTMLElement | null;
    const el = r && ((r.querySelector("[data-current]") || r.querySelector("[data-focusable]")) as HTMLElement | null);
    if (el) focus(el);
  }, [row]);

  // webOS hides the cursor after a while and then gives keyboard focus back: the pointer's preview goes with it.
  useEffect(() => {
    const onCursor = (e: Event) => {
      const d = (e as CustomEvent<{ visibility?: boolean }>).detail;
      if (d && d.visibility === false) {
        live.current.pointer = false;
        pointerLeave();
        pointerOff();
      }
    };
    document.addEventListener("cursorStateChange", onCursor);
    return () => document.removeEventListener("cursorStateChange", onCursor);
  });

  // Focus lands on the primary control of whatever is shown (Play, Resume, Retry); an open panel focuses itself and
  // keeps focus on its tab when the tab changes. A layout effect: the next OK meets the new focus (568f669f).
  const opened = useRef<Menu>(null);
  useLayoutEffect(() => {
    // A closed panel gives focus back to the bar's button it was opened from, not the scrubber (TV-N17).
    const from = opened.current;
    opened.current = menu && (from || menu);
    if (menu) return;
    const back =
      from && osd === "bar" && (document.querySelector(`.player .foot [data-key="${from}"]`) as HTMLElement | null);
    if (back) return void focus(back);
    if (osd === "pointer") return; // the pointer's bar never moves the D-pad's focus
    if (osd === "peek") {
      // Nothing focused, so the next Left or Right seeks instead of moving between the controls.
      const el = document.activeElement as HTMLElement | null;
      if (el && el.blur) el.blur();
      return;
    }
    const root = document.querySelector(".player");
    const play = live.current.focusPlay && osd === "bar";
    live.current.focusPlay = false;
    const el = root && (root.querySelector(play ? ".osd .controls .round" : "[data-primary]") as HTMLElement | null);
    if (el) focus(el);
    else if (root) focusFirst(root);
  }, [phase.at, menu, osd, starting]);

  // The move that brought the pointer's bar up came before its scrubber existed: a pointer already resting on the
  // scrubber shows its time at once, not only on the next move (seen on the C1).
  useLayoutEffect(() => {
    const at = live.current.at;
    if (osd !== "pointer" || !at) return;
    const el = document.elementFromPoint(at.x, at.y);
    const bar = el && (el.closest(".osd .scrub") as HTMLElement | null);
    if (bar) pointerMove({ clientX: at.x, currentTarget: bar });
  }, [osd]);

  // --- tracks and copies ----------------------------------------------------------------------------------------
  function switchTracks(body: {
    audio?: number;
    subtitle?: number | null;
    audioOffsetMs?: number;
    maxHeight?: number | null;
  }) {
    const s = live.current.session;
    if (!s) return;
    const at = pos();
    // The offset's stepper stays open for the next step; a track pick closes the menu.
    if (body.audioOffsetMs === undefined) setMenu(null);
    if (body.maxHeight !== undefined) cap.keep(body.maxHeight);
    api<Session>(`/api/v1/playback-sessions/${s.id}/tracks`, { body: { ...body, positionMs: Math.round(at) } }).then(
      (raw) => {
        const n = sessionWithDefaults(raw);
        live.current.log.add(
          "track",
          at,
          body.audio !== undefined
            ? `audio ${body.audio}`
            : body.audioOffsetMs !== undefined
              ? `offset ${body.audioOffsetMs}`
              : body.maxHeight !== undefined
                ? `quality ${body.maxHeight ? `${body.maxHeight}p` : "auto"}`
                : `subtitle ${body.subtitle}`,
        );
        live.current.session = n;
        // A sound switch is the person's pick now (the server remembered it): later sessions follow the memory.
        if (body.audio !== undefined) live.current.copyPick = undefined;
        setSession(n);
        if (n.url !== s.url) attach(n, at);
      },
      (e: ApiError) => fail(errorText(e), errorCode(e)),
    );
  }

  /** The audio offset (README build default 4): kept for this title on this TV at once, sent once the steps settle. */
  function changeOffset(ms: number) {
    const sc = screenRef.current;
    if (!sc) return;
    const l = live.current;
    const next = Math.max(-2000, Math.min(2000, ms));
    setOffset(next);
    offsets.set(sc.item.titleId, next);
    clearTimeout(l.offsetTimer);
    l.offsetTimer = setTimeout(() => switchTracks({ audioOffsetMs: next }), OFFSET_SETTLE_MS) as unknown as number;
  }

  /**
   * Ends the running session and starts a new one on `copyId` (the server's default copy when undefined), with how
   * the person picked it (`copyPick`).
   */
  function switchCopy(copyId: string | undefined, pick?: CopyPick) {
    const at = pos();
    setMenu(null);
    live.current.kept = false;
    endSession(live.current.session);
    live.current.session = null;
    setSession(null);
    start(at, { copyId, pick });
  }

  /** The error screen's retry: same copy as the one that failed (a pick that failed to start stays one). */
  function retry() {
    switchCopy(...again());
  }

  function report() {
    const s = session;
    if (!s) return;
    api<S["ReportSent"]>(`/api/v1/playback-sessions/${s.id}/report`, { body: {} }).then(
      (r) => toast(t("tvReportSent", { names: r.sentTo.join(", ") })),
      (e: ApiError) => toast(e.code === "report.gone" ? t("tvReportGone") : t(errorKey(e))),
    );
  }
  function toast(text: string) {
    setSent(text);
    setTimeout(() => !live.current.gone && setSent(""), OSD_MS * 2);
  }

  // The network is back (TV-N14): the waiting try runs now, and a playback that gave up on the server goes on.
  useEffect(() => {
    const onOnline = () => {
      const l = live.current;
      if (l.retry && l.retryNow) l.retryNow();
      else if (phase.at === "failed" && phase.away) retry();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  });

  // Play on TV: "Started from <phone>" once the picture runs.
  const told = useRef(false);
  useEffect(() => {
    if (phase.at !== "playing" || !props.remote || told.current) return;
    told.current = true;
    toast(props.remote.by ? t("remoteStartedFrom", { name: props.remote.by }) : t("remoteStarted"));
  }, [phase.at]);
  // A phone's pause, resume, seek and stop; re-bound each render, like the keys, for the latest closures.
  useEffect(() => {
    const onRemote = (e: Event) => {
      const c = (e as CustomEvent<TvCommand>).detail;
      const v = video.current;
      if (c.action === "stop") {
        leave();
        return props.close();
      }
      if (phase.at !== "playing" || !v) return;
      if (c.action === "pause") v.pause();
      else if (c.action === "resume") v.play().catch(() => undefined);
      else if (c.action === "seek") seekBy(c.byMs);
      showOsd(c.action === "seek" ? "peek" : "bar");
    };
    document.addEventListener(REMOTE_EVENT, onRemote);
    return () => document.removeEventListener(REMOTE_EVENT, onRemote);
  });
  // What plays, for the phone's remote screen: every 2 s while a phone steers this TV, and "nothing" on the way out.
  useEffect(() => {
    if (!session) return;
    const send = () => {
      const v = video.current;
      if (!steered.on || !v) return;
      const l = live.current;
      reportState(base, token, {
        itemId: props.itemId,
        positionMs: Math.max(0, Math.round(l.batch.shown(pos()))),
        durationMs: session.durationMs === null ? null : Math.round(session.durationMs),
        paused: v.paused,
      });
    };
    send();
    const timer = setInterval(send, 2000);
    return () => clearInterval(timer);
  }, [session && session.id]);
  useEffect(
    () => () => {
      if (steered.on) reportState(base, token, { itemId: null, positionMs: 0, durationMs: null, paused: true });
    },
    [],
  );

  const found = session ? activeMarker(session.markers, now.pos) : null;
  /** What the account's settings make of the marker: off shows nothing, auto jumps past it, else the button. */
  const act = found ? markerAction(settings, found.kind, screen ? screen.item.number : null) : "none";
  const marker = act === "button" ? found : null;
  const autoSkipped = useRef(-1);
  const autoSkip = act === "skip" ? found : null;
  useEffect(() => {
    if (!autoSkip || autoSkipped.current === autoSkip.startMs) return;
    autoSkipped.current = autoSkip.startMs; // once: a seek back into it is the person's own
    seekTo(autoSkip.endMs);
  }, [autoSkip && autoSkip.startMs]);
  /** Jumps past the running marker; the OSD comes up as after any key. */
  const skip = () => {
    const v = video.current;
    if (!v || !marker) return showOsd();
    seekTo(marker.endMs);
    showOsd();
  };

  // --- drawing --------------------------------------------------------------------------------------------------
  const reportButton = session && (
    <button type="button" data-focusable onClick={report}>
      <Icon name="flag" />
      {t("tvReport")}
    </button>
  );
  const duration = session && session.durationMs ? session.durationMs : 0;
  const trick = session && session.trickplay;
  const frame = scrub !== null && trick ? trickFrame(trick, scrub) : null;
  const sheetUrl = frame ? base + frame.url : "";
  /** The frame at the preview, its sheet scaled so one tile is the 320 × 180 slot; only once the sheet loaded. */
  const tile =
    frame && trick && sheets.current[sheetUrl]
      ? {
          backgroundImage: `url("${sheetUrl}")`,
          backgroundSize: `${320 * trick.cols}px ${180 * trick.rows}px`,
          backgroundPosition: `-${(frame.x / trick.width) * 320}px -${(frame.y / trick.height) * 180}px`,
        }
      : null;
  // A sheet not loaded yet (or not made yet) shows the time alone, never an empty frame; the frame pops in on load.
  useEffect(() => {
    if (!sheetUrl || sheetUrl in sheets.current) return;
    sheets.current[sheetUrl] = false;
    const img = new Image();
    img.onload = () => {
      sheets.current[sheetUrl] = true;
      if (!live.current.gone) setSheetsLoaded((n) => n + 1);
    };
    img.onerror = () => {
      delete sheets.current[sheetUrl]; // asked again on the next frame
    };
    img.src = sheetUrl;
  }, [sheetUrl]);

  // T8: subtitles sit above the bar's foot and the preview while they are up, back on the safe area's bottom when
  // they go (play.ts `subLift`; a transform on the cues in player.css, so a cue on screen moves too). Measured
  // again when the frame pops into the preview (its sheet loaded): the time alone is far lower (C1, fa2ede4).
  useLayoutEffect(() => {
    const v = video.current;
    const root = v && (v.parentElement as HTMLElement | null);
    if (!v || !root) return;
    const tops: number[] = [];
    const els = root.querySelectorAll(".osd .foot, .osd .preview");
    for (let i = 0; i < els.length; i++) tops.push(rectOf(els[i] as HTMLElement).top);
    root.style.setProperty("--sub-lift", `${subLift(rectOf(v).bottom, tops, cueFoot())}px`);
  }, [osd, menu, scrub !== null, !!tile, phase.at]);
  const chapters = session ? session.chapters : [];
  const chapter = chapterAt(chapters, now.pos);
  /** The seek's pill (TvSeekHint) is up. */
  const hinted = phase.at === "playing" && !!hint && osd !== "bar" && !menu;
  /** The Quality button's badge: the picture the session sends now (a step-down is a new session). */
  // The picture that plays, else the cap in force, else "Auto": never a gear (owner, 7 Dec).
  const badge = session ? qualityBadge(session.quality, session.quality.cap) : null;
  /** A chapter step: the bar peeks as after any seek. */
  const stepChapter = (dir: 1 | -1) => {
    flushSeek();
    const to = chapterStep(chapters, pos(), dir);
    if (to === null) return;
    seekTo(to);
    showOsd();
  };
  /** The other copies worth a row: not refused, and not the same language as a sound track here (the same file in
   * another library, C1 run: "Italiano" twice). */
  const otherCopies =
    screen && session
      ? screen.copies.filter(
          (c) =>
            c.id !== session.copyId &&
            unplayable.indexOf(c.id) < 0 &&
            (!!c.edition || !session.audio.some((a) => a.language === c.audioLanguage)),
        )
      : [];
  /** After a refusal: the copies not refused yet, to try instead; none when the server cannot be reached (TV-N14). */
  const tryCopies =
    screen && phase.at === "failed" && !phase.away
      ? screen.copies.filter((c) => unplayable.indexOf(c.id) < 0 && (!session || c.id !== session.copyId))
      : [];
  const copyLabel = (c: { audioLanguage: string | null; edition: string | null }) =>
    (c.audioLanguage ? languageName(c.audioLanguage) : t("tvUntagged")) + (c.edition ? ` · ${c.edition}` : "");

  const playingCopy = screen && session ? screen.copies.filter((c) => c.id === session.copyId)[0] : undefined;
  const nextLang = playingCopy ? playingCopy.audioLanguage : null;
  const ask = phase.at === "ask" ? phase.screen : null;
  const resumeMs = ask && ask.resume ? ask.resume.positionMs : 0;
  /** The copy the resume screen will play, said in words ("Deutsch · Director's Cut"). */
  const askCopy = ask ? ask.copies.filter((c) => c.id === ask.defaults.copyId)[0] : undefined;
  const title = screen ? screen.titleName || screen.item.name : "";
  const item = screen ? screen.item : null;
  const episode = (it: S["Item"] | null) =>
    it && it.kind === "episode" && it.season !== null && it.number !== null
      ? `${t("playerEpisodeShort", { season: it.season, n: it.number })} · ${it.name}`
      : "";
  /** The title's own picture behind the whole-screen resume and error screens (TV rules: never small boxes on black). */
  const backdrop = info && info.backdrop && <img class="pbg" src={info.backdrop} alt="" />;
  const audioGroups = session ? trackGroups(session.audio, mine.audio) : [];
  const subGroups = session ? trackGroups(session.subtitles, mine.subtitles) : [];
  const subWords = session ? subtitleWords(t, session.subtitles) : () => ({ name: "", sub: "" });
  const fileSubs = session ? otherFileSubtitles(session) : [];
  const fileWords = subtitleWords(t, fileSubs);
  const signs = session ? forcedIn(session.subtitles, session.audio) : null;
  /** A group head: the profile's languages, the others, commentary; a lone group of others needs none. */
  /** A look row's pick shows at once; the profile keeps it for every device (back to before when refused). */
  const changeLook = (change: { size?: S["SubtitleSize"]; box?: boolean }) => {
    if (!look) return;
    const before = look;
    setLook({ ...look, size: change.size || look.size, box: change.box === undefined ? look.box : change.box });
    if (!look.keep) return;
    const body = change.size ? { subtitleSize: change.size } : { subtitleBox: change.box };
    api(`/api/v1/profiles/${look.id}`, { method: "PATCH", body }).then(undefined, () => setLook(before));
  };
  const head = (g: TrackGroup<unknown>, alone: boolean) =>
    g.kind === "commentary" ? (
      <p class="pgroup overline" key="hc">
        {t("playerTracksCommentary")}
      </p>
    ) : g.kind === "own" ? (
      <p class="pgroup overline" key="ho">
        {t("tvYourLanguages")}
      </p>
    ) : alone ? null : (
      <p class="pgroup overline" key="hx">
        {t("playerTracksOther")}
      </p>
    );
  const playing = session ? session.audio.filter((a) => a.selected)[0] : undefined;
  // Codecs, the playback mode and the reasons are Details only (TV rules: no technical status in the player).
  const errorLines =
    phase.at === "failed"
      ? [
          phase.code,
          session ? `${session.mode} · session ${session.id}` : "",
          session ? session.reasons.map((r) => reasonText(t, r)).join("\n") : "",
          playing ? trackDetail(playing) : "",
        ]
          .filter(Boolean)
          .join("\n")
      : "";
  const skipButton = marker && (
    <button type="button" data-focusable onClick={skip}>
      <Icon name="skip" />
      {t(skipKey[marker.kind])}
    </button>
  );
  const wall = (ms = 0) => new Date(Date.now() + ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the Magic Remote's pointer only brings the bar up; keys have their own handler
    // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the picture is the pointer's OK; the key handler above has OK
    <div
      class={`player${menu ? " side" : ""}${look ? ` sub-${look.size}${look.box ? "" : " sub-bare"}` : ""}`}
      onMouseMove={(e) => {
        live.current.at = { x: e.clientX, y: e.clientY };
        if (phase.at === "playing" && !menu && live.current.wake(toPage(e.clientX), toPage(e.clientY), Date.now()))
          pointerShow();
      }}
      onClick={pictureClick}
    >
      {/* biome-ignore lint/a11y/useMediaCaption: the session's text subtitles are the tracks, added when chosen */}
      <video ref={video} crossOrigin="anonymous">
        {sub && sub.url && <track key={sub.url} kind="subtitles" src={base + sub.url} srcLang={sub.language || ""} />}
      </video>
      {sub && cues.length > 0 && (
        <div class="cues" aria-hidden="true">
          {cues.map((c, i) => (
            <div key={i}>
              <span>{c}</span>
            </div>
          ))}
        </div>
      )}
      {/* From OK to the first frame (and while a broken stream reconnects): the title's picture, its name and a line
          that moves, never a black screen; words once it takes long. */}
      {starting && (
        <div class="pscreen pstart">
          <div role="status">
            {backdrop}
            <div class="pveil" />
            <section class="pbody">
              {title && <h1 class="tv-hero">{title}</h1>}
              {episode(item) && <p class="tv-title">{episode(item)}</p>}
              <span class="pwait" aria-hidden="true">
                <i />
              </span>
              <p class="tv-caption sand">
                {t(slow ? "tvStartSlow" : live.current.recovering ? "tvReconnecting" : "tvStarting")}
              </p>
            </section>
          </div>
          {/* The bar while the picture loads (owner, 7 Dec): as it will be, the rest greyed; Quality where it always
              is, saying what this start asked for, focused first. */}
          <div class="osd pload">
            <header />
            <div class="foot">
              <p class="times">
                <span class="mono">{clock(startAt)}</span>
                <span class="mono" />
              </p>
              <div class="scrub" aria-hidden="true">
                <div class="bar-track" />
              </div>
              <div class="controls" data-focus-group>
                <button type="button" class="round" disabled aria-label={t("tvPlay")}>
                  <Icon name="play" />
                </button>
                <button type="button" disabled>
                  <Icon name="sound" />
                  {t("tvAudio")}
                </button>
                {/* TV-N5: a subtitle that holds the start up can be turned off before the first frame. */}
                {session && session.subtitles.length ? (
                  <button type="button" data-focusable data-key="presubtitles" onClick={() => setMenu("subtitles")}>
                    <Icon name="sub" />
                    {t("tvSubtitles")}
                  </button>
                ) : (
                  <button type="button" disabled>
                    <Icon name="sub" />
                    {t("tvSubtitles")}
                  </button>
                )}
                <QualityButton
                  t={t}
                  bar
                  width={session ? session.quality.sourceWidth : null}
                  height={session ? session.quality.sourceHeight : null}
                  original={session ? session.quality.original : undefined}
                  cap={asked}
                  onPick={restartQuality}
                />
              </div>
            </div>
          </div>
        </div>
      )}
      {/* TvResume: a whole screen on the title's backdrop. */}
      {ask && ask.resume && (
        <div class="pscreen resume" role="dialog" aria-label={t("playerResumeTitle")}>
          {backdrop}
          <div class="pveil" />
          <section class="pbody">
            <p class="overline glow">{t("tvKeepWatching")}</p>
            <h1 class="tv-hero">{ask.titleName || ask.item.name}</h1>
            {episode(ask.item) && <p class="tv-title">{episode(ask.item)}</p>}
            {ask.item.runtimeMs ? (
              <div class="pprog">
                <span class="track">
                  <span
                    class="fill"
                    style={{ width: `${Math.round(Math.min(1, resumeMs / ask.item.runtimeMs) * 100)}%` }}
                  />
                </span>
                <span class="tv-caption sand">
                  {left(t, resumeMs, (ask.resume && ask.resume.durationMs) || ask.item.runtimeMs)}
                </span>
              </div>
            ) : null}
            {askCopy && <p class="tv-caption sand">{copyLabel(askCopy)}</p>}
            {ask.resume.startOver && <p class="note tv-caption">{t("playStartOverNote")}</p>}
            <div class="actions">
              <button type="button" data-focusable data-primary onClick={() => startWith(ask, resumeMs)}>
                <Icon name="play" />
                {t(ask.resume.startOver ? "tvResumeAbout" : "tvResumeAt", { time: clock(resumeMs) })}
              </button>
              <button type="button" data-focusable onClick={() => startWith(ask, 0)}>
                {t("tvStartOver")}
              </button>
              {props.toTitle && (
                <button
                  type="button"
                  data-focusable
                  onClick={() => (props.toTitle as (ti: string) => void)(ask.item.titleId)}
                >
                  {t("tvToTitle")}
                </button>
              )}
            </div>
          </section>
        </div>
      )}
      {/* TvError: what happened and what still works, on the title's dimmed backdrop; the technical lines fold out. */}
      {(phase.at === "failed" || phase.at === "stopped") && (
        <div class="pscreen perror" role="alert">
          {backdrop}
          <div class="pveil" />
          <section class="pbody">
            <p class="overline danger">{t("tvErrorOver")}</p>
            <h1 class="tv-hero">{phase.at === "failed" ? t("tvErrorTitle") : t("tvStopped")}</h1>
            {phase.at === "failed" && (
              <p class="tv-body">
                {phase.message}
                {tryCopies.length > 0 ? ` ${t("playerErrorOthers")}` : ""}
              </p>
            )}
            <div class="actions">
              {phase.at === "failed" && (
                <button type="button" data-focusable data-primary onClick={retry}>
                  {t("retry")}
                </button>
              )}
              {tryCopies.map((c) => (
                <button type="button" key={c.id} data-focusable onClick={() => switchCopy(c.id, "once")}>
                  {t("tvPlayCopy", { name: copyLabel(c) })}
                </button>
              ))}
              {phase.at === "failed" && reportButton}
              {phase.at === "failed" ? (
                <button type="button" data-focusable aria-expanded={details} onClick={() => setDetails(!details)}>
                  {t("playerErrorDetails")}
                </button>
              ) : (
                <button type="button" data-focusable data-primary onClick={props.close}>
                  {t("tvBack")}
                </button>
              )}
            </div>
            {sent && <p class="tv-caption">{sent}</p>}
            {phase.at === "failed" && (
              <p class="tv-caption dust">
                {t(errorNote(phase.kept) === "playerErrorAdmin" ? "tvErrorBack" : "tvErrorBackLater")}
              </p>
            )}
            {details && phase.at === "failed" && <pre>{errorLines}</pre>}
          </section>
        </div>
      )}
      {/* TvStillWatching: after a few episodes in a row without a key; the next one waits for an answer. */}
      {phase.at === "still" && (
        <Still
          t={t}
          base={base}
          show={phase.show}
          next={phase.up.item}
          n={phase.n}
          go={() => followOn(phase.up)}
          stop={props.close}
        />
      )}
      {phase.at === "next" && (
        <NextCard
          t={t}
          base={base}
          next={phase.up.item}
          left={phase.left}
          of={phase.of}
          lang={nextLang}
          go={() => followOn(phase.up)}
          cancel={props.close}
        />
      )}
      {/* TvSeekHint: what the seek did and where it went, over the picture; the narrow bar below shows the new time. */}
      {hinted && (
        <div class="seekhint" role="status">
          <span class="jump">
            <span class={hint.ms < 0 ? "flip" : ""}>
              <Icon name="skip" size={44} />
            </span>
            {hintSize(t, hint.ms)}
          </span>
          <span class="mono sand">→ {clock(hint.to)}</span>
        </div>
      )}
      {/* Seeking and stalls keep the last picture; only a small ring turns (never a full-screen "Loading…"), not while
          the seek's pill is up in the same place (C1-7). */}
      {phase.at === "playing" && busy && !starting && !hinted && (
        <div class="ring" role="status" aria-label={t("loading")} />
      )}
      {/* TV-28: a far seek can reload the stream for seconds; after a moment the ring says where it will go on. */}
      {phase.at === "playing" && busy && !starting && slow && (
        <p class="ringwait tv-caption" role="status">
          {t("tvSeekWait", { time: clock(live.current.batch.shown(pos())) })}
        </p>
      )}
      {phase.at === "playing" && sent && (
        <p class="toast" role="status">
          {sent}
        </p>
      )}
      {phase.at === "playing" && session && osd === "hidden" && !menu && skipButton && (
        <div class="skip">{skipButton}</div>
      )}
      {/* TvPlayerBar: title and what plays at the top, the clock; the time, the bar and the controls at the bottom.
          Not over the start screen: it comes with the first frame. */}
      {phase.at === "playing" && session && !starting && (osd !== "hidden" || menu) && (
        // A click never takes the D-pad's focus (it would ring a button or the scrubber the pointer touched).
        // biome-ignore lint/a11y/noStaticElementInteractions: only keeps focus where it is; no action
        <div class={osd === "peek" && !menu ? "osd peek" : "osd"} onMouseDown={(e) => e.preventDefault()}>
          <header>
            <div class="grow">
              <p class="tv-title clamp">{title}</p>
              <p class="tv-caption sand clamp">
                {playerCaption(t, item, session)}
                {chapter && chapter.title ? ` · ${chapter.title}` : ""}
              </p>
            </div>
            <p class="tv-label sand">{wall()}</p>
          </header>
          {!menu && (
            // biome-ignore lint/a11y/noStaticElementInteractions: the pointer resting on the bar keeps it up; no action
            <div
              class="foot"
              onMouseMove={() => {
                live.current.pointerOver = true;
              }}
              onMouseLeave={pointerOff}
            >
              {/* TvSeek: the picture and the time at the preview, above the knob; the film plays on meanwhile. */}
              {scrub !== null && duration > 0 && (
                <div
                  class="preview"
                  style={{ left: `calc(24px + (100% - 48px) * ${Math.min(0.9, Math.max(0.1, scrub / duration))})` }}
                >
                  {tile && <div class="pframe" style={tile} />}
                  <span class="ptime mono">{clock(scrub)}</span>
                  <span class="tv-caption">
                    {signedClock(scrub - now.pos)}
                    {pointing.current || osd !== "bar" ? "" : ` · ${t("tvSeekOk")}`}
                  </span>
                </div>
              )}
              <p class="times">
                <span class="mono">{clock(now.pos)}</span>
                <span class="tv-caption sand">
                  {duration && !now.paused ? t("tvEndsAt", { time: wall(duration - now.pos) }) : ""}
                </span>
                <span class="mono">{duration ? `−${clock(Math.max(0, duration - now.pos))}` : ""}</span>
              </p>
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: the d-pad's keys are the document handler above (OK seeks); click is the Magic Remote's pointer */}
              <div
                class="scrub"
                tabIndex={0}
                data-focusable
                data-primary
                data-key="scrub"
                role="slider"
                onMouseMove={pointerMove}
                onMouseLeave={pointerLeave}
                onClick={pointerClick}
                aria-label={t("tvSeek")}
                aria-valuemin={0}
                aria-valuemax={Math.round(duration / 1000)}
                aria-valuenow={Math.round(now.pos / 1000)}
              >
                <div class="bar-track">
                  {scrub !== null && (
                    <div
                      class="bar-fill ghost"
                      style={{ transform: `scaleX(${duration ? Math.min(1, now.pos / duration) : 0})` }}
                    />
                  )}
                  <div
                    class="bar-fill"
                    style={{
                      transform: `scaleX(${duration ? Math.min(1, (scrub === null ? now.pos : scrub) / duration) : 0})`,
                    }}
                  />
                  {duration > 0 &&
                    chapters
                      .filter((c) => c.startMs > 0 && c.startMs < duration)
                      .map((c) => (
                        <span class="tick" key={c.startMs} style={{ left: `${(c.startMs / duration) * 100}%` }} />
                      ))}
                </div>
                <span
                  class="knob"
                  style={{
                    left: `calc(24px + (100% - 48px) * ${duration ? Math.min(1, (scrub === null ? now.pos : scrub) / duration) : 0})`,
                  }}
                />
              </div>
              <div class="controls" data-focus-group>
                <div class="track">
                  {skipButton}
                  <button
                    type="button"
                    class="round"
                    data-focusable
                    aria-label={t(now.paused ? "tvPlay" : "tvPause")}
                    onClick={toggle}
                  >
                    <Icon name={now.paused ? "play" : "pause"} />
                  </button>
                  {chapters.length > 1 && (
                    <button type="button" data-focusable onClick={() => stepChapter(-1)}>
                      <span class="flip">
                        <Icon name="chapter" />
                      </span>
                      {t("tvChapterPrev")}
                    </button>
                  )}
                  {chapters.length > 1 && (
                    <button type="button" data-focusable onClick={() => stepChapter(1)}>
                      <Icon name="chapter" />
                      {t("tvChapterNext")}
                    </button>
                  )}
                  <button type="button" data-focusable data-key="audio" onClick={() => setMenu("audio")}>
                    <Icon name="sound" />
                    {t("tvAudio")}
                  </button>
                  <button type="button" data-focusable data-key="subtitles" onClick={() => setMenu("subtitles")}>
                    <Icon name="sub" />
                    {t("tvSubtitles")}
                  </button>
                  <button
                    type="button"
                    data-focusable
                    data-key="quality"
                    aria-label={t("playerQualityIs", {
                      quality: badge ? t(`playerResName${badge}`) : t("playerQualityAuto"),
                    })}
                    onClick={() => setMenu("quality")}
                  >
                    <span class="res">{badge ? t(`playerRes${badge}`) : t("playerQualityAuto")}</span>
                  </button>
                  {up && (
                    <button type="button" data-focusable onClick={() => followOn(up)}>
                      <Icon name="skip" />
                      {t(up.item.kind === "episode" ? "tvNextEpisode" : "playerUpNext")}
                    </button>
                  )}
                  <span class="grow" />
                  {reportButton}
                </div>
              </div>
              {row && eps && eps.season && (
                <Episodes
                  t={t}
                  base={base}
                  screens={props.screens}
                  screen={eps}
                  season={eps.season}
                  lang={playLang(eps)}
                  start={`episode/${props.itemId}`}
                  current={props.itemId}
                  class="prow"
                  label={t("playerEpisodes")}
                  onPlay={(it) => (it.id === props.itemId ? setRow(false) : props.next(it.id, []))}
                />
              )}
            </div>
          )}
        </div>
      )}
      {/* TvAudio and TvSubs: one panel with two tabs; words only, codecs are Details; the offset stepper inside. */}
      {phase.at === "playing" && session && menu === "quality" && (
        <Panel label={t("playerQuality")} close={() => setMenu(null)}>
          {qualityRows(session.quality).map((r) => (
            <PanelRow
              key={`q${r.cap}`}
              dataKey={`quality/${r.cap === null ? "auto" : r.cap}`}
              name={
                r.kind === "auto"
                  ? r.badge
                    ? t("playerQualityAutoNow", { quality: t(`playerRes${r.badge}`) })
                    : t("playerQualityAuto")
                  : t(r.kind === "original" ? "playerQualityOriginal" : "playerQualityStep", {
                      quality: r.badge ? t(`playerRes${r.badge}`) : "",
                    })
              }
              sub={r.bitrateKbps ? t("playerQualityRate", { mbps: Math.round(r.bitrateKbps / 100) / 10 }) : undefined}
              on={r.selected}
              primary={r.selected}
              onClick={() => (r.selected ? setMenu(null) : switchTracks({ maxHeight: r.cap }))}
            />
          ))}
        </Panel>
      )}
      {phase.at === "playing" && session && (menu === "audio" || menu === "subtitles") && (
        <Panel
          label={t(menu === "audio" ? "tvAudio" : "tvSubtitles")}
          close={() => setMenu(null)}
          head={[
            <span class="ptitle" key="t">
              {t(menu === "audio" ? "tvAudio" : "tvSubtitles")}
            </span>,
            <span class="grow" key="g" />,
            <button
              type="button"
              key="a"
              class={menu === "audio" ? "tvtab on" : "tvtab"}
              data-focusable
              data-key="tab/audio"
              aria-pressed={menu === "audio"}
              onClick={() => setMenu("audio")}
            >
              {t("tvAudio")}
            </button>,
            <button
              type="button"
              key="s"
              class={menu === "subtitles" ? "tvtab on" : "tvtab"}
              data-focusable
              data-key="tab/subtitles"
              aria-pressed={menu === "subtitles"}
              onClick={() => setMenu("subtitles")}
            >
              {t("tvSubtitles")}
            </button>,
          ]}
        >
          {menu === "audio" &&
            audioGroups.map((g) => [
              head(g, audioGroups.length === 1),
              g.tracks.map((a) => (
                <PanelRow
                  key={`a${a.index}`}
                  dataKey={`audio/${a.index}`}
                  name={trackLabel(t, a)}
                  sub={rowSub(t, a, session.audio, (y) => audioSub(t, y, info ? info.original : null))}
                  on={a.selected}
                  primary={a.selected}
                  onClick={() => (a.selected ? setMenu(null) : switchTracks({ audio: a.index }))}
                />
              )),
            ])}
          {menu === "audio" && otherCopies.length > 0 && <p class="pgroup overline">{t("titleLanguagePick")}</p>}
          {menu === "audio" &&
            otherCopies.map((c) => (
              <PanelRow
                key={c.id}
                dataKey={`copy/${c.id}`}
                name={copyLabel(c)}
                onClick={() => switchCopy(c.id, "chosen")}
              />
            ))}
          {menu === "audio" && (
            <div class="poffset">
              <p class="pgroup overline">{t("playerOffset")}</p>
              <div class="stepper">
                <button
                  type="button"
                  data-focusable
                  aria-label={t("playerOffsetEarlier")}
                  disabled={offset <= -2000}
                  onClick={() => changeOffset(offset - 50)}
                >
                  −
                </button>
                <span class="val" aria-live="polite">
                  {signedMs(offset)}
                  <small>{offset === 0 ? t("playerOffsetSync") : " "}</small>
                </span>
                <button
                  type="button"
                  data-focusable
                  aria-label={t("playerOffsetLater")}
                  disabled={offset >= 2000}
                  onClick={() => changeOffset(offset + 50)}
                >
                  +
                </button>
                <button
                  type="button"
                  class="reset"
                  hidden={offset === 0}
                  data-focusable={offset !== 0 || undefined}
                  onClick={() => changeOffset(0)}
                >
                  {t("playerOffsetReset")}
                </button>
              </div>
              <p class="tv-caption dust">{t("tvOffsetNote")}</p>
            </div>
          )}
          {menu === "subtitles" && (
            <PanelRow
              dataKey="subtitle/off"
              name={t("tvSubtitlesOff")}
              sub={signs ? t("playerForcedAlways", { lang: languageName(signs) }) : undefined}
              on={!sub}
              primary={!sub}
              onClick={() => (sub ? switchTracks({ subtitle: null }) : setMenu(null))}
            />
          )}
          {menu === "subtitles" &&
            subGroups.map((g) => [
              head(g, false),
              g.tracks.map((x) => (
                <PanelRow
                  key={`s${x.index}`}
                  dataKey={`subtitle/${x.index}`}
                  name={subWords(x).name}
                  sub={subWords(x).sub || undefined}
                  on={x.selected}
                  primary={x.selected}
                  onClick={() => (x.selected ? setMenu(null) : switchTracks({ subtitle: x.index }))}
                />
              )),
            ])}
          {menu === "subtitles" &&
            fileSubs.length > 0 && [
              <p class="pgroup overline" key="hf">
                {t("playerSubtitlesOtherFile")}
              </p>,
              fileSubs.map((x, i) => (
                <PanelRow
                  key={`f${i}`}
                  dataKey={`subtitle-file/${i}`}
                  name={fileWords(x).name}
                  sub={fileWords(x).sub || undefined}
                  on={false}
                  onClick={() => toFile(x)}
                />
              )),
            ]}
          {menu === "subtitles" &&
            look && [
              <p class="pgroup overline" key="hl">
                {t("subLook")}
              </p>,
              (["s", "m", "l"] as const).map((size) => (
                <PanelRow
                  key={`l${size}`}
                  dataKey={`subtitle-size/${size}`}
                  name={t(SUB_SIZE[size])}
                  on={look.size === size}
                  onClick={() => changeLook({ size })}
                />
              )),
              <PanelRow
                key="lbox"
                dataKey="subtitle-box"
                name={t("subBox")}
                on={look.box}
                onClick={() => changeLook({ box: !look.box })}
              />,
            ]}
        </Panel>
      )}
    </div>
  );
}

/** TvPlayer's next-episode card: still, season and episode, name, length, the two buttons and the countdown line. */
function NextCard(p: {
  t: T;
  base: string;
  next: S["Item"];
  left: number;
  /** The countdown's length; 0: no countdown, the card waits for OK. */
  of: number;
  /** The language this episode is played in; the next one is offered in it. */
  lang: string | null;
  go: () => void;
  cancel: () => void;
}) {
  const { t, next } = p;
  const episode = next.kind === "episode";
  return (
    <>
      <div class="next-veil" />
      <section class="next" role="dialog" aria-label={t(episode ? "tvNextEpisode" : "playerUpNext")}>
        <p class="tv-label sand">
          {p.of
            ? t(episode ? "tvNextIn" : "playerUpNextIn", { n: p.left })
            : t(episode ? "tvNextEpisode" : "playerUpNext")}
        </p>
        <div class="next-row">
          {next.still ? <img src={p.base + next.still.url} alt="" width={320} height={180} /> : <div class="noart" />}
          <div>
            {next.season !== null && next.number !== null && (
              <p class="tv-caption glow">{t("playerEpisodeShort", { season: next.season, n: next.number })}</p>
            )}
            <p class="tv-title clamp">{next.name}</p>
            {next.runtimeMs ? (
              <p class="tv-caption sand">
                {t("tvMinutes", { n: Math.round(next.runtimeMs / 60000) })}
                {p.lang ? ` · ${languageName(p.lang)}` : ""}
              </p>
            ) : null}
          </div>
        </div>
        <div class="actions">
          <button type="button" data-focusable data-primary onClick={p.go}>
            <Icon name="skip" />
            {t(episode ? "tvNextEpisode" : "play")}
          </button>
          <button type="button" data-focusable onClick={p.cancel}>
            {t("cancel")}
          </button>
        </div>
        {p.of > 0 && (
          <div class="bar-track">
            <div class="bar-fill" style={{ transform: `scaleX(${Math.min(1, Math.max(0, 1 - p.left / p.of))})` }} />
          </div>
        )}
      </section>
    </>
  );
}

/** TvStillWatching: the next episode's picture dimmed, the question, two buttons; the screensaver answers for no one. */
function Still(p: { t: T; base: string; show: string; next: S["Item"]; n: number; go: () => void; stop: () => void }) {
  const { t, next } = p;
  const name =
    next.season !== null && next.number !== null
      ? `${p.show} · ${t("playerEpisodeShort", { season: next.season, n: next.number })}`
      : p.show;
  return (
    <div class="pscreen still" role="dialog" aria-label={t("tvStillTitle")}>
      {next.still && <img class="pbg" src={p.base + next.still.url} alt="" />}
      <div class="pveil" />
      <section class="stillbody">
        <p class="tv-caption sand">{t("tvStillPaused", { name })}</p>
        <h1 class="tv-hero">{t("tvStillTitle")}</h1>
        <p class="tv-caption sand">{t("tvStillCount", { n: p.n })}</p>
        <div class="actions">
          <button type="button" data-focusable data-primary onClick={p.go}>
            <Icon name="play" />
            {t("tvStillGo")}
          </button>
          <button type="button" data-focusable onClick={p.stop}>
            {t("tvStillStop")}
          </button>
        </div>
        <p class="tv-caption dust">{t("tvStillNote")}</p>
      </section>
    </div>
  );
}
