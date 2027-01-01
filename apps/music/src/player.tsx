// The player of this device: one queue (queue.ts) and one audio element fed signed stream URLs
// (POST /api/v1/music/streams): an <audio> on the web, native-audio.ts (expo-audio) in the apps, each with a second
// one for gapless and crossfade (gapless.ts). Every track that
// ends, or is left after 10 s, is sent as a listen (PUT /api/v1/music/plays/{id}), which feeds history, Wrapped and
// the mixes.
// The queue is the person's one queue on the server (sync.ts): it loads on start without playing, every local change
// goes up, and a change from another device comes back through the event stream. One device makes the sound (the
// active one): starting playback here takes it over; another device taking it pauses this one; remote commands
// (play, pause, seek) arrive as events (events.ts; the apps read the stream over XHR).

import { useEvents } from "@catodi/account-ui/events";
import type { playback } from "@catodi/contract/music";
import { globalTimers } from "@catodi/upnp";
import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, Platform } from "react-native";
import type { z } from "zod";
import {
  ApiError,
  absolute,
  artUrl,
  deviceInput,
  errorKey,
  isWeb,
  music,
  type PlayEvent,
  type Stream,
  serverBase,
  type Track,
} from "./api.ts";
import {
  type CastDeps,
  type CastSession,
  type Lan,
  onLan,
  ownFailure,
  pickSpeaker,
  reattachCast,
  startCast,
  switchSpeaker,
} from "./cast.ts";
import { castNative, castTimers } from "./cast-native.ts";
import { type CastRemote, castRemote, endCast, exitReport } from "./cast-remote.ts";
import {
  accepts,
  type CastFrom,
  type CastState,
  type CastWant,
  handOverCast,
  playingNow,
  reduce,
  type TapKind,
} from "./cast-state.ts";
import { trackArtists } from "./credits.ts";
import {
  crossfadeMs,
  fadeGains,
  gainFactor,
  handOver,
  handoverPlan,
  loads,
  nextToWarm,
  preload,
  replan,
  retries,
  swapBack,
} from "./gapless.ts";
import { t } from "./i18n.ts";
import { lan } from "./lan.ts";
import { findHere } from "./lan-native.ts";
import { bare, isBare, known, lookup } from "./lists.ts";
import { NativeAudio } from "./native-audio.ts";
import { onOutboxTry, putLater, scopeOf } from "./outbox.ts";
import { isEpisode, pausedEpisode, resumeFrom } from "./podcasts.ts";
import {
  addSimilar,
  addToQueue,
  type Context,
  cleared,
  clearUpcoming,
  contextItems,
  dropSimilar,
  EMPTY,
  fill,
  grow,
  heard,
  type Item,
  isListen,
  jumpKind,
  jumpTo,
  key,
  markHeard,
  move,
  nextIndex,
  playNext,
  playNow,
  prevIndex,
  type Queue,
  type Repeat,
  reinsert,
  remove,
  setShuffle,
  skipsFailed,
  skipTarget,
  start,
  unclear,
} from "./queue.ts";
import type { RoomPresence } from "./rooms.ts";
import { useSession } from "./session.tsx";
import { keepPlaying } from "./similar.ts";
import { fadeGain, type Sleep, sleepLeftMs, stopAt, stopsAfter } from "./sleep.ts";
import { streamFault } from "./stream-fault.ts";
import {
  freshAfter,
  fromServer,
  opsFor,
  QUEUE_PROTOCOL,
  type Remote,
  remoteAt,
  remoteOf,
  reportedMs,
  resumesAfterReload,
  type Snapshot,
  shownActive,
  skipsThere,
} from "./sync.ts";
import { clampVolume, loadVolume, saveVolume } from "./volume.ts";

/** One report for the server log (principle 3), named with this phone; offline it waits in the outbox. */
function diagnose(scope: string, d: { message: string; stack?: string; kind?: "error" | "warning" }) {
  const { name, platform, appVersion } = deviceInput();
  const release = isWeb ? "" : ((Platform.constants as { Release?: string }).Release ?? Platform.Version);
  void putLater(scope, `diag|${key()}`, {
    path: "/api/v1/diagnostics",
    method: "POST",
    body: {
      kind: "warning",
      ...d,
      platform,
      appVersion,
      device: name,
      osVersion: release ? String(release) : undefined,
    },
  });
}

export type PresenceDevice = Snapshot["devices"][number];
type Prefs = z.output<typeof playback.PlaybackPrefs>;
/** How often this device says it is here, and the active one where it is (products/music/queue spec). */
const PRESENCE_MS = 30_000;
const POSITION_MS = 10_000;
/**
 * Songs the queue knows by ID only (lists.ts) are looked up in one go around the current one (the server takes 200 at
 * a time) once one of them is among the next `NEAR`: hours before it plays.
 */
const AROUND = { back: 50, on: 150 };
const NEAR = 50;
/** A crossfade's volume steps (20 a second: no audible steps, little work). */
const FADE_TICK_MS = 50;
/** A request that never reached the server, timed out or met a server fault: worth asking again. */
const unreachable = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status >= 500;

/** Gapless is the person's choice too: off, the renderer is not told the next track early. */
const castDeps = async (base: Pick<CastDeps, "stream" | "known">): Promise<CastDeps> => ({
  ...base,
  gapless: await music<{ gapless: boolean }>("GET", "/api/v1/me/music-playback")
    .then((p) => p.gapless)
    .catch(() => true),
});
/** The cast URL; on the server's LAN address when this device reaches the server there (SONOS-11). */
const castStream: CastDeps["stream"] = async (input) =>
  onLan(await music("POST", "/api/v1/music/cast-streams", input), serverBase());

/** The track on the apps' lock screen and in the media notification. */
const lockMeta = (tr: Track) => ({
  title: tr.title,
  artist: trackArtists(tr),
  albumTitle: tr.albumTitle,
  artworkUrl: artUrl(tr.art, 640) ?? undefined,
});

type Player = {
  queue: Queue<Track>;
  /** The server's queue has not answered yet (web, signed in): the queue column keeps room for rows, not "empty". */
  loading: boolean;
  current: Track | null;
  playing: boolean;
  /**
   * Asked to play and no sound yet (the stream on its way, the element filling its buffer), or, while casting, a tap the
   * speaker has not shown yet (play, pause, a seek, another track): the ▶ shows a spinner.
   */
  buffering: boolean;
  positionMs: number;
  durationMs: number;
  /** `rest`: what comes before and after `tracks` in a longer list, once it is known (lists.ts `restOf`). */
  play(
    tracks: readonly Track[],
    first: number,
    context: Context | null,
    opts?: { shuffle?: boolean; rest?: Promise<{ before: Track[]; after: Track[] } | null> },
  ): void;
  /** One item now with the queue kept (queue.ts `playNow`); the current one just goes on. */
  playNow(t: Track): void;
  toggle(): void;
  next(): void;
  previous(): void;
  seek(ms: number): void;
  /** `fromMs`: start the item there (dislike's undo returns to the place it was left). */
  jump(index: number, fromMs?: number): void;
  playNext(...t: Track[]): void;
  addToQueue(...t: Track[]): void;
  /** Looks up the songs of these places (`from` to before `to`) that the queue knows by ID only. */
  look(from: number, to: number): void;
  remove(index: number): void;
  /** Undo of a remove: the same item back at `index` (queue.ts `reinsert`). */
  restore(item: Item<Track>, index: number): void;
  move(from: number, to: number): void;
  clear(): void;
  /** Undo of a clear: `before` is the queue as it was (queue.ts `unclear`). */
  unclear(before: Queue<Track>): void;
  setShuffle(on: boolean): void;
  setRepeat(r: Repeat): void;
  /** This session, the person's devices that are here, and the one that makes the sound. */
  deviceId: string | null;
  /** Whose queue this is (the server's snapshot): rooms and take-overs are per profile, compared with this. */
  profileId: string | null;
  devices: PresenceDevice[];
  activeDeviceId: string | null;
  /** Hands playback to another of the person's devices (or back to this one). */
  playOn(deviceId: string): void;
  /** The speaker this device casts to (UPnP), if any; its volume is the speaker's own (null: it has none). */
  casting: { id: string; name: string; volume: CastRemote["volume"] } | null;
  /** Moves playback to a renderer this device can reach; false when it cannot (not found on the network). */
  castTo(rendererId: string): Promise<boolean>;
  /** Stops the speaker and carries on here from where it was. */
  takeBack(): Promise<void>;
  /**
   * The speaker that stopped answering while it cast, for the player's banner: it may still play (SONOS-9), so this
   * device stays quiet until the person takes the music back (`takeBack`); cleared once it answers again.
   */
  castLost: string | null;
  /** What the speaker gets while casting (SONOS-6), for the quality badge; null while this device plays. */
  castQuality: Track["quality"] | null;
  dismissCastLost(): void;
  /** The last item whose stream could not start: the message for the shell's toast (a new object every time). */
  failed: { text: string } | null;
  /** A podcast's speed (1 = normal); music always plays at 1. */
  rate: number;
  setRate(r: number): void;
  /** The sleep timer (null: none). It fades the last 20 s and pauses; "track" stops at the end of this track, "album" at the end of its album. */
  sleep: Sleep | null;
  setSleep(s: Sleep | null): void;
  /** 0..1, remembered on this device (volume.ts). */
  volume: number;
  setVolume(v: number): void;
};

const Ctx = createContext<Player | null>(null);
export const usePlayer = () => useContext(Ctx) as Player;

/** A tap to the speaker: the ▶ spins until the speaker's own state shows `w` (cast-state.ts, owner 5 Dec 2026). */
const castTap = (c: CastSession, kind: TapKind, w: CastWant, cmd: Promise<unknown>) => void c.tap(kind, w, cmd);

/** Where the audio is, counting a transcode's start offset. */
const positionOf = (a: HTMLAudioElement, s: { offsetMs: number } | null) => (s?.offsetMs ?? 0) + a.currentTime * 1000;

type Listen = {
  key: string;
  trackId: string;
  startedAt: string;
  played: number;
  last: number;
  context: Context | null;
};

/** The place in an episode, for the resume on any device and "noch X Min." (a failed save is not worth a message). */
const saveEpisode = (id: string, positionMs: number, completed: boolean) =>
  void music("PUT", `/api/v1/me/episodes/${id}/progress`, {
    positionMs: Math.max(0, Math.round(positionMs)),
    completed,
    updatedAt: new Date().toISOString(),
  }).catch(() => {});

/** A listen starts with its track; `played` grows while it plays (queue.ts `heard`). */
function begin(listen: { current: Listen | null }, q: Queue<Track>) {
  const it = q.items[q.at];
  // A similar song that followed the queue was not played from the queue's album or playlist.
  const context = it?.origin === "autoplay" ? null : q.context;
  listen.current = it
    ? { key: it.key, trackId: it.track.id, startedAt: new Date().toISOString(), played: 0, last: 0, context }
    : null;
}

/** `turn` changes when the person or profile it plays for is left (app/_layout.tsx): then its cast ends with it. */
export function PlayerProvider({ children, turn }: { children: ReactNode; turn: RefObject<number> }) {
  const [queue, setQueue] = useState<Queue<Track>>(EMPTY);
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPosition] = useState(0);
  const [durationMs, setDuration] = useState(0);
  /** The element that plays; a second one (`spare`) loads the next track (gapless.ts). */
  const audio = useRef<HTMLAudioElement | null>(null);
  const spare = useRef<HTMLAudioElement | null>(null);
  const listen = useRef<Listen | null>(null);
  const stream = useRef<{ key: string; offsetMs: number; seek: Stream["seek"]; url: string } | null>(null);
  const cast = useRef<CastSession | null>(null);
  /** The queue item the renderer holds now (it moves on by itself); a different current item is loaded onto it. */
  const castLoaded = useRef<string | null>(null);
  /** The cast's lock screen, notification and volume keys (Android: modules/catodi-cast). */
  const remote = useRef<CastRemote | null>(null);
  const [casting, setCasting] = useState<Player["casting"]>(null);
  /**
   * The cast's one state (cast-state.ts), null while this device plays itself: all the player shows while casting
   * (play/pause as the speaker confirmed it, the spinner while a tap waits, item and place). Set from the moment a
   * move to a speaker starts until playback is back here; only the newest switch's session writes it (`castGen`).
   */
  const [castState, setCastState] = useState<CastState | null>(null);
  const castRef = useRef<CastState | null>(null);
  castRef.current = castState;
  const castGen = useRef(0);
  /** Bumped by every switch tap: a switch whose server answer came after a newer tap's gives way (MUSIC-29). */
  const castAsks = useRef(0);
  /** The speaker the newest switch tap went to (null: this device), for a launch's reattach that it overtook. */
  const castTarget = useRef<string | null>(null);
  const [castLost, setCastLost] = useState<string | null>(null);
  const [failed, setFailed] = useState<Player["failed"]>(null);
  /** The item whose stream failed; ▶ on it asks again (`attempt` re-runs the stream effect). */
  const failedKey = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [waiting, setWaiting] = useState(false);
  /** Items that failed one after another: past a few the player stops skipping (a server-wide fault, not a file). */
  const failStreak = useRef(0);
  /** The item whose element failed once and got a fresh stream URL (a signed URL expires after hours of pause). */
  const renewed = useRef<string | null>(null);
  const [rate, setRateState] = useState(1);
  const rateRef = useRef(1);
  rateRef.current = rate;
  const [sleep, setSleepState] = useState<Sleep | null>(null);
  const [volume, setVolumeState] = useState(loadVolume);
  const volumeRef = useRef(volume);
  /** The sleep timer's fade, 0..1; the element plays at volume × fade. */
  const fade = useRef(1);
  /** Levelling: the track's gain as a volume factor (the stream answer's `gainDb`); an element can only turn down. */
  const level = useRef(1);
  const setFade = useCallback((f: number) => {
    fade.current = f;
    if (audio.current) audio.current.volume = volumeRef.current * f * level.current;
  }, []);
  /**
   * The next track's stream, asked for while this one plays (gapless: nothing to wait for at the end), and the
   * crossfade into it (ms, 0: none).
   */
  const warm = useRef<{ key: string; stream: Stream; fadeMs: number } | null>(null);
  /** The next item's stream asked for (`warmNext`): its key, so an answer for a queue that moved on is dropped. */
  const warming = useRef<string | null>(null);
  /** A change that must not wait for a render (with the screen off Android may run none): `latest` has it at once. */
  const change = useRef((f: (q: Queue<Track>) => Queue<Track>) => {
    latest.current = f(latest.current);
    setQueue(f);
  });
  const looking = useRef(new Set<string>());
  /** The rest of the list just started, while it is on its way (`play`); a clear sends it away. */
  const joining = useRef<Promise<unknown> | null>(null);
  const look = useRef((from: number, to: number) => {
    const ids = latest.current.items
      .slice(Math.max(0, from), to)
      .flatMap((i) => (isBare(i.track) && !looking.current.has(i.track.id) ? [i.track.id] : []));
    const ask = new Set(ids);
    if (!ask.size) return;
    for (const id of ask) looking.current.add(id);
    lookup(ids)
      .then((tracks) => change.current((q) => fill(q, tracks, ask)))
      // Out of reach: the next song or queue change asks again.
      .catch(() => {})
      .finally(() => {
        for (const id of ask) looking.current.delete(id);
      });
  });
  const lookAhead = useRef((q: Queue<Track>) => {
    const missing = (from: number, to: number) => q.items.slice(Math.max(0, from), to).some((i) => isBare(i.track));
    if (missing(q.at - 1, q.at + NEAR)) look.current(q.at - AROUND.back, q.at + AROUND.on);
    // Repeat goes on at the start of the queue.
    if (q.repeat === "all" && q.at + NEAR > q.items.length && missing(0, NEAR)) look.current(0, AROUND.on);
  });
  /** Asks for the stream of the item after `q`'s current and loads it into the spare (gapless, crossfade). */
  const warmNext = useRef((q: Queue<Track>, prefs?: Prefs) => {
    lookAhead.current(q);
    const n = nextToWarm(q);
    const next = n === null ? null : q.items[n];
    const cur = q.items[q.at]?.track;
    if (!next || !cur || warm.current?.key === next.key || warming.current === next.key) return;
    warming.current = next.key;
    let fadeMs = 0;
    Promise.all([prefs ?? music<Prefs>("GET", "/api/v1/me/music-playback"), known(cur), known(next.track)])
      .then(([p, from, to]) => {
        fadeMs = crossfadeMs(p.crossfade, from, to);
        return p.gapless || fadeMs > 0
          ? music<Stream>("POST", "/api/v1/music/streams", { trackId: next.track.id })
          : null;
      })
      .then((stream) => {
        warmRetry.done(next.key);
        if (warming.current !== next.key) return;
        warming.current = null;
        if (!stream) return;
        warm.current = { key: next.key, stream, fadeMs };
        const url = absolute(stream.url);
        if (fading.current) fading.current.pending = url;
        else preload(spare.current, url);
      })
      .catch((e: unknown) => {
        if (warming.current !== next.key) return;
        warming.current = null;
        // Out of reach (a dropped connection, the phone asleep): asked again, else the next track starts from nothing.
        if (unreachable(e)) warmRetry.failed(next.key);
      });
  });
  /** The next item's stream asked again after a failure, while it is still the one after the current item. */
  const [warmRetry] = useState(() =>
    retries(
      () => warmNext.current(latest.current),
      (key) => {
        const q = latest.current;
        const n = nextToWarm(q);
        return autoplay.current && !cast.current && n !== null && q.items[n]?.key === key;
      },
    ),
  );
  /** The current item's stream asked again after it failed out of reach, while it is still current and wanted. */
  const [loadRetry] = useState(() =>
    retries(
      (key) => {
        const it = latest.current.items[latest.current.at];
        if (it?.key === key) loadItem.current(key, it.track);
      },
      // Failed, or its retry's answer never came (no stream yet): still current and wanted.
      (key) =>
        autoplay.current &&
        !cast.current &&
        (failedKey.current === key || stream.current === null) &&
        latest.current.items[latest.current.at]?.key === key,
    ),
  );
  /**
   * Similar songs once the queue ends (similar.ts): only the device that plays adds them, and it asks from the player's
   * and the speaker's own events, as with the screen off Android may run no render (MUSIC-54).
   */
  const similar = useRef(
    keepPlaying<Track>({
      queue: () => latest.current,
      sleep: () => sleepRef.current,
      plays: () =>
        !joining.current && (cast.current ? cast.current.state().playing : !!audio.current && !audio.current.paused),
      on: async () => (await music<Prefs>("GET", "/api/v1/me/music-playback")).keepPlaying,
      radio: async (seed) =>
        (await music<{ tracks: unknown[] }>("POST", "/api/v1/me/radio", { seed, count: 25 })).tracks as Track[],
      add(items) {
        change.current((q) => addSimilar(q, items));
        if (cast.current) cast.current.follow(latest.current).catch(() => {});
        else warmNext.current(latest.current);
      },
      unreachable,
    }),
  );
  // The outbox's tries (`online`, every minute) are when the network may be back: a waiting retry goes at once.
  useEffect(
    () =>
      onOutboxTry(() => {
        warmRetry.now();
        loadRetry.now();
      }),
    [warmRetry, loadRetry],
  );
  /** A crossfade under way: the element turning down (now the spare), and the preload that waits until it is quiet. */
  const fading = useRef<{
    el: HTMLAudioElement;
    timer: ReturnType<typeof setInterval>;
    /** One volume step; the interval and the new element's position updates both take it (MUSIC-53). */
    step: () => void;
    pending?: string | null;
  } | null>(null);
  /** Ends a crossfade at once (a pause, a skip, its end): the old element stops and the spare takes its preload. */
  const stopFade = useCallback(() => {
    const f = fading.current;
    if (!f) return;
    fading.current = null;
    clearInterval(f.timer);
    if (f.el !== spare.current) return;
    f.el.pause();
    if (f.pending !== undefined) preload(f.el, f.pending);
  }, []);
  const sleepRef = useRef<Sleep | null>(null);
  sleepRef.current = sleep;
  /** The sleep timer ends with `q`'s current track ("end of the track" or of the album). */
  const stopsHere = useCallback((q: Queue<Track>) => {
    const asleep = sleepRef.current;
    return !!asleep && asleep.kind !== "time" && stopsAfter(asleep, q.items[q.at + 1]?.track ?? null);
  }, []);
  const latest = useRef(queue);
  latest.current = queue;
  const { me } = useSession();
  const scopeRef = useRef("");
  scopeRef.current = scopeOf(me);
  const deviceId = me?.deviceId ?? null;
  const [devices, setDevices] = useState<PresenceDevice[]>([]);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [serverActive, setActive] = useState<string | null>(null);
  // AND-13: at the start (cold start, reload, sign-in) this device is the output (sync.ts `freshAfter`).
  const [fresh, setFresh] = useState<string | null>(null);
  useEffect(() => {
    if (deviceId) setFresh((f) => freshAfter(f, { start: deviceId }));
  }, [deviceId]);
  useEffect(() => setFresh((f) => freshAfter(f, { active: serverActive })), [serverActive]);
  // Principle 3: why the app's last process ended, when that ended a cast (the speaker stopped after its last track)
  // or was a crash. Once per exit; it waits in the outbox like any report.
  useEffect(() => {
    if (!deviceId) return;
    castNative
      ?.lastExit()
      .then((x) => {
        const r = exitReport(x);
        if (r) diagnose(scopeRef.current, { ...r, kind: "error" });
      })
      .catch(() => {});
  }, [deviceId]);
  const activeDeviceId = shownActive(serverActive, deviceId, fresh);
  /** The server's queue version this device has; the last queue it sent or loaded (never sent back). */
  const version = useRef(0);
  const synced = useRef<Queue<Track> | null>(null);
  const [loaded, setLoaded] = useState(false);
  /** False after a load from the server: a new current item is made ready, not played. */
  const autoplay = useRef(true);
  const resumeAt = useRef<{ key: string; ms: number } | null>(null);
  const durationMsRef = useRef(0);
  const positionRef = useRef(0);
  /** The latest actions, for the lock screen's next and previous (the element's listeners outlive a render). */
  const controls = useRef<Player | null>(null);
  const current = queue.items[queue.at]?.track ?? null;
  const currentKey = queue.items[queue.at]?.key ?? null;
  /** Another device that is here makes the sound (sync.ts `remoteOf`); shown only for the item this queue shows. */
  const [remoteState, setRemote] = useState<Remote | null>(null);
  const away =
    remoteState && activeDeviceId !== deviceId && remoteState.itemId === currentKey && !castState ? remoteState : null;
  // Next and Previous go to the other device while it is the output, playing or paused, even before this queue caught up.
  const skipRemote = skipsThere(remoteState, activeDeviceId, deviceId, !!castState);
  // Its place moves on the screen while it plays (MUS-16).
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!away?.playing) return;
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [away]);
  // While casting, the speaker's state is what plays, and while another device plays, that device's: the same names,
  // so everything below reads one source.
  const shownPlaying = castState ? castState.playing : away ? away.playing : playing;
  const shownPosition = castState ? castState.positionMs : away ? remoteAt(away, Date.now(), durationMs) : positionMs;
  const shownDuration = castState ? (castState.durationMs ?? queue.items[queue.at]?.track.durationMs ?? 0) : durationMs;
  durationMsRef.current = shownDuration;
  positionRef.current = shownPosition;

  const sendListen = useCallback((completed: boolean) => {
    const l = listen.current;
    listen.current = null;
    // An episode keeps its place instead of a listen (history and Wrapped are about music).
    if (l && isEpisode(l.trackId)) return saveEpisode(l.trackId, l.last, completed);
    if (!l || !isListen(l.played, completed)) return;
    setQueue((q) => markHeard(q, l.key));
    const body: PlayEvent = {
      trackId: l.trackId,
      startedAt: l.startedAt,
      playedMs: Math.round(l.played),
      completed,
      context: l.context ? { kind: l.context.kind, id: l.context.id, title: l.context.title } : null,
    };
    // Offline, the listen waits in the outbox and goes out later (outbox.ts).
    const id = key();
    void putLater(scopeRef.current, `play|${id}`, { path: `/api/v1/music/plays/${id}`, body });
  }, []);

  /**
   * The current item could not play (its stream was refused, or the element could not load or decode it): the reason
   * as a toast, and the next item starts by itself while the person was listening (principle 2), unless the server is
   * out of reach or several failed in a row (`skipsFailed`). ▶ on the failed item asks for it again (MUSIC-29).
   */
  const failCurrent = useCallback((reason: string, code: string) => {
    const q = latest.current;
    const it = q.items[q.at];
    if (!it) return;
    const listening = autoplay.current;
    audio.current?.pause();
    audio.current?.removeAttribute("src");
    stream.current = null;
    setPlaying(false);
    setWaiting(false);
    failedKey.current = it.key;
    // Nothing waits to play after an item that did not start (a late preload included).
    warm.current = null;
    warming.current = null;
    // A crossfade ends with it (the pause above stops it, and this empties its element).
    preload(spare.current, null);
    failStreak.current += 1;
    const skip = listening && skipsFailed(code, failStreak.current) && skipTarget(q) !== "end";
    setFailed({
      text: skip ? t("musicPlayFailedSkip", { title: it.track.title, reason }) : t("musicPlayFailed", { reason }),
    });
    // Principle 3: the server log keeps why (no URL, no token: the item id and the code only). Offline it waits in the
    // outbox, with the time it happened, and names the phone (the Android model, the OS version).
    diagnose(scopeRef.current, {
      message: `stream could not start: ${it.track.id} ${code} at ${new Date().toISOString()}`,
    });
    if (skip) controls.current?.next();
  }, []);

  /**
   * A command the speaker did not take (play, pause, seek, a track change): said, never silent. A server that gave no
   * cast URL (MUSIC-29) is said as that, not as the speaker's fault.
   */
  const castName = useRef("");
  castName.current = casting?.name ?? "";
  const castFailed = useCallback(
    (e?: unknown) =>
      setFailed({
        text: e instanceof ApiError ? t(errorKey(e)) : t("musicCastCommandFailed", { room: castName.current }),
      }),
    [],
  );

  // One audio element for the whole app, and a spare that swaps in at a track's end (or a crossfade before it). Each
  // listens, and only the one playing (`audio.current`) is heard.
  useEffect(() => {
    const wire = (a: HTMLAudioElement) => {
      a.preload = "auto";
      const pos = () => positionOf(a, stream.current);
      const on = (f: () => void) => () => {
        if (a === audio.current) f();
      };
      /**
       * Gapless: the next track waits loaded in the spare; it starts now, before React hears of it. With `fadeMs` it
       * starts silent and turns up while this one turns down (crossfade), and this one stops at the fade's end.
       */
      const handNext = (fadeMs = 0) => {
        // A fade still going (a seek near the end) ends first; its spare then holds no ready next track.
        stopFade();
        const q = latest.current;
        const n = nextIndex(q, true);
        const it = n === null || n === q.at || stopsHere(q) ? undefined : q.items[n];
        const w = warm.current;
        const b = it && w ? handOver(audio, spare, w.key, it.key) : null;
        if (!b || !it || !w || n === null) return false;
        sendListen(true);
        warm.current = null;
        const was = level.current;
        level.current = gainFactor(w.stream.gainDb);
        b.volume = fadeMs > 0 ? 0 : volumeRef.current * fade.current * level.current;
        b.defaultPlaybackRate = b.playbackRate = 1;
        stream.current = { key: it.key, offsetMs: 0, seek: w.stream.seek, url: absolute(w.stream.url) };
        // The apps: the lock screen and the notification move to the player that now plays.
        if (b instanceof NativeAudio) {
          b.nowPlaying(lockMeta(it.track));
          (a as unknown as NativeAudio).yieldLockScreen();
        }
        if (fadeMs > 0) {
          const t0 = Date.now();
          const step = () => {
            const g = fadeGains(Date.now() - t0, fadeMs);
            a.volume = volumeRef.current * fade.current * was * g.out;
            b.volume = volumeRef.current * fade.current * level.current * g.in;
            if (g.in >= 1) stopFade();
          };
          fading.current = { el: a, timer: setInterval(step, FADE_TICK_MS), step };
        }
        // Refused (not stopped by a pause): back to the main element, which loads the item afresh (the stream
        // effect, `attempt`).
        void b.play().catch((e: unknown) => {
          if ((e as Error | null)?.name === "AbortError") return;
          stopFade();
          if (!swapBack(audio, spare, b)) return;
          stream.current = null;
          autoplay.current = true;
          setAttempt((x) => x + 1);
        });
        setPosition(0);
        // Its metadata came while it waited (and was not heard): a file's own length is exact.
        const exact = w.stream.seek === "bytes" && Number.isFinite(b.duration) ? b.duration * 1000 : 0;
        setDuration(exact || w.stream.durationMs || it.track.durationMs);
        // The queue moves on here, not at the next render (which may not come while the screen is off).
        latest.current = { ...q, at: n };
        begin(listen, latest.current);
        autoplay.current = true;
        setQueue((cur) => ({ ...cur, at: n }));
        warmNext.current(latest.current);
        return true;
      };
      // `ended` comes ~10 ms after the last sound, so the spare starts at the end the clock says; starting a paused
      // element takes a few ms, which closes the gap without an overlap (measured: MUSIC-30). `ended` is the fallback.
      // A crossfade starts its length before the end. The native engine's clock runs on between its status ticks.
      // Android stops JS timers while the app is in the background (MUSIC-53): a position update past the planned
      // time hands over instead, and steps a fade under way.
      let early: { timer: ReturnType<typeof setTimeout>; at: number; fadeMs: number } | undefined;
      const handEarly = () => {
        if (!early) return;
        clearTimeout(early.timer);
        const { fadeMs } = early;
        early = undefined;
        const q = latest.current;
        // Still this track, playing at its end (not paused, sought back or skipped meanwhile).
        const same = stream.current !== null && stream.current.key === q.items[q.at]?.key;
        const left = (a.duration - a.currentTime) * 1000;
        if (a === audio.current && same && !a.paused && left - fadeMs < 50)
          handNext(Math.min(fadeMs, Math.max(0, left)));
      };
      const onTime = () => {
        fading.current?.step();
        warmRetry.tick();
        void similar.current.tick();
        // Sounding again: its retries end here, not at the stream's answer (the element may still fail, MUS-12).
        if (!a.paused && stream.current) loadRetry.done(stream.current.key);
        loadRetry.tick();
        const now = pos();
        const l = listen.current;
        if (l && !a.paused) l.played = heard(l.played, l.last, now);
        if (l) l.last = now;
        setPosition(now);
        // Native has no `playing` event: a position that moves while playing is the sound.
        if (!a.paused) {
          setWaiting(false);
          failStreak.current = 0;
        }
        const left = (a.duration - a.currentTime) * 1000;
        // Only a file's own length is exact; with a transcode's guess the spare waits for `ended` (and no crossfade:
        // ponytail, a transcode's server length would do for a fade if originals ever stop being the rule).
        const exact = stream.current?.seek === "bytes" && Number.isFinite(a.duration);
        if (early) {
          if (Date.now() >= early.at) handEarly();
          return;
        }
        const plan = exact && warm.current ? handoverPlan(left, warm.current.fadeMs) : null;
        if (a.paused || !plan) return;
        early = { timer: setTimeout(handEarly, plan.inMs), at: Date.now() + plan.inMs, fadeMs: plan.fadeMs };
      };
      const onEnded = () => {
        if (handNext()) return;
        sendListen(true);
        if (stopsHere(latest.current)) {
          // "End of the track" or of the album: stay on the next item, paused.
          setFade(1);
          setSleepState(null);
          const q = latest.current;
          const n = nextIndex(q, true);
          if (n !== null && n !== q.at) {
            autoplay.current = false;
            setQueue((cur) => ({ ...cur, at: n }));
          }
          setPlaying(false);
          return;
        }
        const q = latest.current;
        const n = nextIndex(q, true);
        if (n === null) {
          setPlaying(false);
          setPosition(0);
          return;
        }
        if (n === q.at) {
          a.currentTime = 0;
          void a.play();
          begin(listen, q);
        } else {
          // No spare ready (gapless off, or it failed): the next item loads now, not at the next render (MUSIC-54).
          autoplay.current = true;
          latest.current = { ...q, at: n };
          setQueue((cur) => ({ ...cur, at: n }));
          const it = q.items[n];
          if (it) loadItem.current(it.key, it.track);
        }
      };
      const onPlay = () => {
        setPlaying(true);
        setWaiting(true);
      };
      const onSound = () => {
        setWaiting(false);
        failStreak.current = 0;
        renewed.current = null;
      };
      const onStall = () => setWaiting(true);
      const onPause = () => {
        stopFade();
        setPlaying(false);
        setWaiting(false);
        // Pausing an episode keeps the place (the end is saved as completed by `sendListen`), only while the
        // element holds that episode's stream: not the audio it is leaving (MUSIC-29). Only the element in
        // `audio.current` gets here (`on`).
        const id = pausedEpisode(stream.current?.key ?? null, latest.current.items[latest.current.at]);
        if (id && !a.ended && pos() > 0) saveEpisode(id, pos(), false);
      };
      // Only a file's own length is exact; a transcode's is a guess (or unknown), the server's durationMs stays.
      const onMeta = () => {
        if (Number.isFinite(a.duration) && stream.current?.seek === "bytes") setDuration(a.duration * 1000);
      };
      // The apps' lock screen, media notification and media keys: the same next/previous as the buttons.
      const onNext = () => controls.current?.next();
      const onPrevious = () => controls.current?.previous();
      // A broken spare is dropped: nothing waits, the next item loads into the main element at the end. The main
      // element failing to load or decode its stream fails the item (an abort is a new source, not a failure).
      const onError = () => {
        if (!a.src) return;
        if (a === spare.current) {
          warm.current = null;
          warming.current = null;
          preload(a, null);
          return;
        }
        const code = a.error?.code;
        if (a !== audio.current || !stream.current || code === 1) return;
        // First a fresh stream URL from where it was (an expired signature, a dropped connection); a second failure
        // of the same item is the file's.
        const it = latest.current.items[latest.current.at];
        if (it && renewed.current !== it.key) {
          renewed.current = it.key;
          resumeAt.current = { key: it.key, ms: pos() };
          stream.current = null;
          setAttempt((n) => n + 1);
          return;
        }
        const at = pos();
        const out = () => {
          failCurrent(t("network"), "network");
          // It plays once the stream answers again, from where it stopped, never skipped for it (MUS-12).
          if (!it || !autoplay.current) return;
          if (at > 0) resumeAt.current = { key: it.key, ms: at };
          loadRetry.failed(it.key);
        };
        if (code === 2) return out();
        // A second failure: the file's only when its stream answers (MUS-12: a 502 or a dropped connection is code 4
        // too, and skipped two good songs in a second). Meanwhile nothing else may have started.
        const s = stream.current;
        void streamFault(a.src).then((fault) => {
          if (stream.current !== s || a !== audio.current) return;
          if (fault === "network") out();
          else failCurrent(t("musicPlayMediaError"), `media-${code ?? 0}`);
        });
      };
      a.addEventListener("error", onError);
      const listeners = Object.entries({
        timeupdate: onTime,
        ended: onEnded,
        play: onPlay,
        playing: onSound,
        waiting: onStall,
        pause: onPause,
        loadedmetadata: onMeta,
        nexttrack: onNext,
        previoustrack: onPrevious,
      }).map(([type, f]) => [type, on(f)] as const);
      for (const [type, f] of listeners) a.addEventListener(type, f);
      return () => {
        clearTimeout(early?.timer);
        // Before the pause: what it would report belongs to a session that may be another person's by now.
        for (const [type, f] of listeners) a.removeEventListener(type, f);
        a.removeEventListener("error", onError);
        a.pause();
        a.removeAttribute("src");
      };
    };
    const make = () => (isWeb ? new Audio() : (new NativeAudio() as unknown as HTMLAudioElement));
    const both = [make(), make()] as const;
    audio.current = both[0];
    spare.current = both[1];
    both[0].volume = volumeRef.current * fade.current * level.current;
    const unwire = both.map(wire);
    return () => {
      stopFade();
      for (const u of unwire) u();
      for (const x of both) if (x instanceof NativeAudio) x.release();
    };
  }, [sendListen, setFade, failCurrent, stopFade, warmRetry, loadRetry, stopsHere]);

  /** The stream load under way, from the stream effect or a track's end (`loadItem`). */
  const [loader] = useState(loads);
  useEffect(() => () => loader.drop(), [loader]);
  /**
   * Loads `currentKey` into the main element: a fresh stream URL (or the one warmed for it), from the start. The stream
   * effect runs it for a new current item; a track's end with no spare ready runs it from the player's event (MUSIC-54).
   */
  const loadItem = useRef((_currentKey: string, _current: Track) => {});
  loadItem.current = (currentKey: string, current: Track) => {
    const a = audio.current;
    if (!a) return;
    // The old item's audio stops now: it must not play on under the new item while its stream is on its way, nor
    // after that stream failed (MUSIC-29: a podcast episode's 404 left the previous FLAC playing under its title).
    // The spare too: what it holds was the next item of the queue that was (a handover never gets here).
    stream.current = null;
    failedKey.current = null;
    stopFade();
    a.pause();
    a.removeAttribute("src");
    preload(spare.current, null);
    const job = loader.start(currentKey);
    setPosition(0);
    setDuration(current.durationMs);
    setWaiting(autoplay.current);
    // An episode opens where this profile left it (any device), unless a load from the server says otherwise.
    const place =
      isEpisode(current.id) && resumeAt.current?.key !== currentKey
        ? music<{ positionMs: number; completed: boolean }>("GET", `/api/v1/me/episodes/${current.id}/progress`)
            .then((p) => resumeFrom(p, current.durationMs))
            .catch(() => 0)
        : Promise.resolve(0);
    const ready = warm.current?.key === currentKey ? warm.current.stream : null;
    warm.current = null;
    warming.current = null;
    Promise.all([
      ready ?? music<Stream>("POST", "/api/v1/music/streams", { trackId: current.id }),
      place,
      known(current),
    ])
      .then(([s, fromProgress, track]) => {
        if (job.gone) return;
        loader.done(job);
        level.current = gainFactor(s.gainDb);
        a.volume = volumeRef.current * fade.current * level.current;
        if (fromProgress > 0) resumeAt.current = { key: currentKey, ms: fromProgress };
        stream.current = { key: currentKey, offsetMs: 0, seek: s.seek, url: absolute(s.url) };
        setDuration(s.durationMs || current.durationMs);
        // Opened where another device left it (a load from the server), else from the start.
        const resume = resumeAt.current?.key === currentKey ? resumeAt.current.ms : 0;
        resumeAt.current = null;
        // A paused track (restored at a page load) fetches nothing until it plays: each load used to start the
        // whole original and abort it.
        a.preload = autoplay.current ? "auto" : "none";
        if (resume > 0 && s.seek !== "bytes") {
          stream.current.offsetMs = resume;
          a.src = `${stream.current.url}${stream.current.url.includes("?") ? "&" : "?"}t=${Math.floor(resume / 1000)}`;
        } else a.src = stream.current.url;
        if (resume > 0 && s.seek === "bytes") a.currentTime = resume / 1000;
        // A new source starts at the default rate: a podcast keeps its speed, music plays at 1.
        a.defaultPlaybackRate = a.playbackRate = isEpisode(current.id) ? rateRef.current : 1;
        if (resume > 0) setPosition(resume);
        begin(listen, latest.current);
        // The apps: the track on the lock screen and in the media notification.
        if (a instanceof NativeAudio) {
          a.nowPlaying(lockMeta(track));
          // After a swap back the other player may still think it has it.
          if (spare.current instanceof NativeAudio) spare.current.yieldLockScreen();
        }
        // A cast started while the stream was on its way: the speaker plays, not this device.
        if (autoplay.current && !cast.current)
          void a.play().catch(() => {
            setPlaying(false);
            setWaiting(false);
          });
      })
      .catch((e: unknown) => {
        if (job.gone) return;
        loader.done(job);
        failCurrent(t(errorKey(e)), e instanceof ApiError ? e.code : "network");
        // The person was listening (a track's end with the screen off, MUSIC-54): it plays once the server answers.
        if (autoplay.current && unreachable(e)) loadRetry.failed(currentKey);
      });
  };

  // A new current item: a fresh stream URL, from the start (unless a track's end already asked for it).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is ▶'s retry of a failed stream
  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    if (!currentKey || !current) {
      loader.drop();
      a.pause();
      stream.current = null;
      warm.current = null;
      warming.current = null;
      stopFade();
      preload(spare.current, null);
      return;
    }
    if (casting) {
      loader.drop();
      return;
    }
    if (stream.current?.key === currentKey || loader.busy(currentKey)) return;
    loadItem.current(currentKey, current);
  }, [currentKey, current, casting, attempt, loader, stopFade]);

  // The settings changed here (Settings → Playback, MUS-14): the next handover follows them, not the ones the waiting
  // track was asked for with. Another device's change is read at the next track's warm-up.
  const prefs = useQuery({
    queryKey: ["music-playback"],
    queryFn: () => music<Prefs>("GET", "/api/v1/me/music-playback"),
    enabled: !!me?.deviceId,
  }).data;
  useEffect(() => {
    if (!prefs) return;
    // While casting, "play without a pause" applies at once (SONOS-5).
    if (cast.current) return void cast.current.setGapless(prefs.gapless).catch(() => {});
    const plan = replan(latest.current, warm.current, prefs);
    if (plan === "warm") {
      if (audio.current && !audio.current.paused) warmNext.current(latest.current, prefs);
    } else if (plan === "drop") {
      warm.current = null;
      if (fading.current) fading.current.pending = null;
      else preload(spare.current, null);
    } else if (plan && warm.current) warm.current.fadeMs = plan.fadeMs;
  }, [prefs]);

  // Repeat or the switch changed: similar songs may be asked for again, and with the switch off the ones still to come go.
  const keep = prefs?.keepPlaying;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of repeat counts too
  useEffect(() => {
    similar.current.reset();
    if (keep === false) change.current(dropSimilar);
  }, [keep, queue.repeat]);

  // Gapless and crossfade: once this track plays, the next one's stream is asked for, if the person wants either
  // (their settings). A crossfade still under way gets the spare once it is done. A handover asks for the one after
  // itself (`handNext`), from the player's own event: with the screen off Android may run no React render until the
  // phone is unlocked (staging, 10 Dec: the listen went out at a handover, the next preload never did), and the queue
  // must go on.
  useEffect(() => {
    if (casting) warming.current = null;
    else if (playing) warmNext.current(queue);
  }, [queue, playing, casting]);

  useEffect(() => lookAhead.current(queue), [queue]);

  // While casting, a different current item (next, previous, a tap in the queue) goes to the speaker; any other queue
  // change refreshes what it is told to play next, and so does a sleep timer set or taken off (`stopsHere`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sleep` changes what comes next
  useEffect(() => {
    const c = cast.current;
    if (!c || !casting) return;
    if (castLoaded.current !== currentKey) {
      castLoaded.current = currentKey;
      // Dislike's undo returns to the place it was left, on the speaker too.
      const from = resumeAt.current && resumeAt.current.key === currentKey ? resumeAt.current.ms : 0;
      if (from) resumeAt.current = null;
      castTap(c, "track", { itemKey: currentKey ?? undefined, playing: true }, c.load(queue, from, true));
    } else c.follow(queue).catch(() => {});
  }, [queue, currentKey, casting, sleep]);

  // While casting, the lock screen and the notification show the speaker's track (and keep the queue going with the
  // screen off: cast-remote.ts). A new track starts at 0 with its own length (the speaker's view still has the old
  // one's); every position goes in, cast-remote.ts sends only a jump (a seek) on top of a change.
  const shownKey = useRef<string | null>(null);
  useEffect(() => {
    if (!casting || !current) {
      shownKey.current = null;
      return;
    }
    const fresh = shownKey.current !== null && shownKey.current !== currentKey;
    shownKey.current = currentKey;
    remote.current?.show({
      title: current.title,
      text: [trackArtists(current), casting.name].filter(Boolean).join(" · "),
      album: current.albumTitle,
      artUrl: artUrl(current.art, 640),
      playing: shownPlaying,
      positionMs: fresh ? 0 : Math.round(shownPosition),
      durationMs: current.durationMs || null,
      labels: {
        play: t("musicPlayShort"),
        pause: t("musicPause"),
        previous: t("musicPrevious"),
        next: t("musicNext"),
        channel: t("musicPlayOn"),
      },
    });
  }, [casting, current, currentKey, shownPlaying, shownPosition]);

  // Who plays on which speaker, for the family's "what plays where" (every 30 s and on every change).
  useEffect(() => {
    if (!casting || !current) return;
    const tell = () =>
      music("POST", "/api/v1/music/rooms/report", {
        casts: [
          {
            rendererId: casting.id,
            trackId: current.id,
            playing: shownPlaying,
            positionMs: Math.round(positionRef.current),
          },
        ],
      }).catch(() => {});
    tell();
    const timer = setInterval(tell, PRESENCE_MS);
    return () => clearInterval(timer);
  }, [casting, current, shownPlaying]);

  // Principle 3: React Native's own timers stall with the screen off (cast-remote.ts nativeTimers). While a cast runs
  // on Android, a global 1 s timer that fires more than 20 s late says so once per stall, so a device test shows
  // whether the cast's own timers were all that kept it going.
  useEffect(() => {
    if (!casting || !castNative) return;
    let at = Date.now();
    const timer = setInterval(() => {
      const late = Date.now() - at - 1000;
      at = Date.now();
      if (late > 20_000)
        diagnose(scopeRef.current, {
          message: `JS timers stalled ${Math.round(late / 1000)} s while casting (${AppState.currentState})`,
        });
    }, 1000);
    return () => clearInterval(timer);
  }, [casting]);

  // The sleep timer: every second the volume follows the fade, and at zero the music pauses.
  // On a speaker it pauses the speaker instead; the end of a track or album is the session's (`stopsHere`).
  useEffect(() => {
    if (!sleep) return;
    if (casting)
      return sleep.kind === "time"
        ? stopAt(sleep.endsAt, castTimers ?? globalTimers, () => {
            const c = cast.current;
            // Between two speakers: `casting` changes once the new one plays, and this runs again.
            if (!c) return;
            setSleepState(null);
            if (playingNow(c.state(), { playing: false, waiting: false, autoplay: false }))
              castTap(c, "other", { playing: false }, c.pause());
          })
        : undefined;
    const timer = setInterval(() => {
      const a = audio.current;
      // On its way to a speaker: this effect starts again once it plays there.
      if (!a || castRef.current) return;
      const q = latest.current;
      const stopsHere = stopsAfter(sleep, q.items[q.at + 1]?.track ?? null);
      const left = sleepLeftMs(sleep, Date.now(), durationMsRef.current - positionRef.current, stopsHere);
      if (left <= 0 && sleep.kind === "time") {
        a.pause();
        setFade(1);
        setSleepState(null);
      } else setFade(fadeGain(left));
    }, 1000);
    return () => {
      clearInterval(timer);
      setFade(1);
    };
  }, [sleep, setFade, casting]);

  const go = useCallback(
    (index: number | null) => {
      const a = audio.current;
      sendListen(false);
      if (index === null) {
        a?.pause();
        return;
      }
      stream.current = null; // even the same item starts again
      autoplay.current = true;
      setQueue((q) => jumpTo(q, index));
    },
    [sendListen],
  );

  /** Casting ended: this device carries on from where the speaker was (`b`; null: no speaker was left, nothing to resume). */
  const handBack = useCallback((b: Awaited<ReturnType<CastSession["takeBack"]>> | null) => {
    endCast({ remote, stream, autoplay, resumeAt }, b);
    setCasting(null);
    setCastState(null);
    // Playing on the speaker: the spinner goes on here until this device sounds (no ▶ flash in between).
    if (b?.playing) setWaiting(true);
    // The stream effect loads it again from there, also when nothing else changed (SONOS-7: a hand-over from this
    // device that failed left it paused under an endless spinner).
    if (b) setAttempt((n) => n + 1);
    music("POST", "/api/v1/music/rooms/report", { casts: [] }).catch(() => {});
  }, []);

  /**
   * A cast session whose events feed this player; only the newest switch's (`gen`) writes the state. `from`: what this
   * device hands over (none for a reattach, which takes the speaker's own state).
   */
  const openCast = useCallback(
    (l: Lan, deps: CastDeps, gen: number, from?: CastFrom): CastSession => {
      const next: CastSession = startCast(
        l,
        castTimers ? { ...deps, timers: castTimers } : deps,
        {
          onState: (st) => {
            if (castGen.current === gen) setCastState(st);
            void similar.current.tick();
          },
          // The hand-over's own failure is castTo's answer (the sheet says it), not a second message.
          onFailed: (e) => {
            if (cast.current === next) castFailed(e);
          },
          onAdvance(k) {
            castLoaded.current = k;
            // The renderer moved on by itself: the track before ended, a listen for shuffle.
            change.current((q) => {
              const was = q.items[q.at]?.key;
              const h = was && was !== k ? markHeard(q, was) : q;
              return {
                ...h,
                at: Math.max(
                  0,
                  h.items.findIndex((i) => i.key === k),
                ),
              };
            });
          },
          stopsHere,
          // As here: it stays on the next item, paused. From the event, as no render may run with the screen off.
          onStopped() {
            if (cast.current !== next) return;
            sleepRef.current = null;
            setSleepState(null);
            // The speaker's item: after advances with the screen off `latest` may still be on an earlier one.
            const at = latest.current.items.findIndex((i) => i.key === castLoaded.current);
            const q = at < 0 ? latest.current : { ...latest.current, at };
            const n = nextIndex(q, true);
            const k = n === null ? undefined : q.items[n]?.key;
            if (n === null || n === q.at || !k) return;
            castLoaded.current = k;
            const on = (x: Queue<Track>) => ({ ...markHeard(x, q.items[q.at]?.key ?? ""), at: n });
            latest.current = on(q);
            setQueue(on);
            castTap(next, "track", { itemKey: k, playing: false }, next.load(latest.current, 0, false));
          },
          // Only the live session's failure is said. It is no take-back: the speaker may still play (SONOS-9).
          onError: ownFailure(
            cast,
            () => next,
            () => setCastLost(l.description.friendlyName),
          ),
          onBack: () => {
            if (cast.current === next) setCastLost(null);
          },
        },
        from,
      );
      return next;
    },
    [castFailed, stopsHere],
  );
  /** The speaker plays: this device is silent, and the lock screen, notification and volume keys drive the speaker. */
  const attachCast = useCallback((session: CastSession) => {
    // From the phone: a toggle or next while the speaker loaded may have started it again.
    audio.current?.pause();
    if (audio.current instanceof NativeAudio) audio.current.leaveLockScreen();
    // The cast service stays (`handOver`): a stop and a new start from the background is refused on Android 12+.
    remote.current?.handOver();
    remote.current = castRemote(
      castNative,
      session.volume,
      (a) => {
        const c = controls.current;
        // The lock screen's ▶/⏸ waits for the speaker like the app's own button.
        if (a === "play" || a === "pause") {
          if (c && c.playing !== (a === "play")) c.toggle();
        } else if (a === "next") c?.next();
        else c?.previous();
      },
      {
        timers: castTimers ?? undefined,
        report: (e) =>
          diagnose(scopeRef.current, {
            kind: "error",
            message: `cast service did not start (${AppState.currentState}): ${e instanceof Error ? e.message : String(e)}`,
          }),
      },
    );
    setCasting({ id: session.rendererId, name: session.name, volume: remote.current.volume });
    setCastLost(null);
  }, []);

  // The person went: a cast ends with this player. Only then: when Android drops the app's screens the speaker plays on.
  useEffect(() => {
    const mine = turn.current;
    return () => {
      if (turn.current === mine) return;
      castTarget.current = null;
      ++castAsks.current;
      ++castGen.current;
      const c = cast.current;
      cast.current = null;
      // A switch under way gives way to this one and stops the speaker it started.
      void switchSpeaker(cast, async () => null);
      void c?.leave();
      remote.current?.stop();
    };
  }, [turn]);

  /** A command to the device that plays (MUS-16); one it never got is said. */
  const remoteCommand = useCallback(
    (c: { command: "play" | "pause" | "next" | "previous" } | { command: "seek"; positionMs: number }) =>
      void music("POST", "/api/v1/music/queue/commands", c).catch((e: unknown) => setFailed({ text: t(errorKey(e)) })),
    [],
  );

  // True from the first paint, before the session gives a device and the server's queue answered.
  const loading = !loaded;
  const value = useMemo<Player>(
    () => ({
      queue,
      loading,
      current,
      playing: shownPlaying,
      buffering: castState ? castState.pending !== null : waiting,
      positionMs: shownPosition,
      durationMs: shownDuration,
      play(tracks, first, context, opts) {
        failStreak.current = 0;
        sendListen(false);
        stream.current = null;
        autoplay.current = true;
        const started = start(tracks, first, context, { shuffle: opts?.shuffle });
        change.current((q) => ({ ...started, repeat: q.repeat }));
        const mine = started.items[started.at]?.key;
        joining.current = opts?.rest ?? null;
        void opts?.rest?.then((rest) => {
          if (joining.current !== opts.rest) return;
          joining.current = null;
          if (!rest) return;
          const before = contextItems(rest.before);
          const after = contextItems(rest.after);
          // Something else was started meanwhile: that plays.
          change.current((q) => (q.items.some((i) => i.key === mine) ? grow(q, before, after) : q));
        });
      },
      playNow(t) {
        if (current?.id === t.id) {
          if (!shownPlaying) value.toggle();
          return;
        }
        sendListen(false);
        stream.current = null;
        failStreak.current = 0;
        autoplay.current = true;
        setQueue((q) => playNow(q, t));
      },
      toggle() {
        if (castState) {
          // Switching speakers (no session yet) or a tap still waiting: nothing.
          const c = cast.current;
          if (!c || !accepts(castState, "other")) return;
          const on = castState.playing;
          return castTap(c, "other", { playing: !on }, on ? c.pause() : c.play());
        }
        if (away?.playing) {
          // Another device plays (MUS-16): ⏸ pauses it there; ▶ while it is paused carries on here, from its place.
          remoteCommand({ command: "pause" });
          return setRemote({ ...away, playing: false, positionMs: shownPosition, at: Date.now() });
        }
        if (away && currentKey) {
          resumeAt.current = { key: currentKey, ms: away.positionMs };
          setRemote(null);
          autoplay.current = true;
          stream.current = null;
          return setAttempt((n) => n + 1);
        }
        const a = audio.current;
        if (!a || !current) return;
        if (!a.paused) return a.pause();
        // ▶ again while its stream is still on its way: it stays paused when that arrives.
        if (waiting) {
          autoplay.current = false;
          return setWaiting(false);
        }
        // A stream made ready by a load from the server may still be on its way.
        autoplay.current = true;
        if (a.src) void a.play();
        // Its stream failed: ▶ asks for it again (MUSIC-29).
        else if (failedKey.current === currentKey) setAttempt((n) => n + 1);
      },
      next() {
        if (castState && (!cast.current || !accepts(castState, "track"))) return;
        // Another device plays (MUS-16): it skips there.
        if (skipRemote) return remoteCommand({ command: "next" });
        const n = skipTarget(queue);
        if (n !== "end") return go(n);
        // The queue's end (the last track skipped or disliked): as when it ends by itself, paused at its start. A
        // stream still on its way must not start it either.
        sendListen(false);
        autoplay.current = false;
        const a = audio.current;
        const s = stream.current;
        const c = cast.current;
        if (c) castTap(c, "other", { playing: false, positionMs: 0 }, Promise.all([c.pause(), c.seek(0)]));
        else if (a) {
          a.pause();
          if (s && s.seek !== "bytes" && s.offsetMs) {
            s.offsetMs = 0;
            a.src = s.url;
          } else a.currentTime = 0;
        }
        // A speaker shows it once it reports it (castCommand).
        if (!c) setPlaying(false);
        setPosition(0);
      },
      previous() {
        if (castState && (!cast.current || !accepts(castState, "track"))) return;
        if (skipRemote) return remoteCommand({ command: "previous" });
        // A speaker still on its way to the track tapped to: back goes one further, not to that track's start.
        const i = prevIndex(queue, castState?.pending?.kind === "track" ? 0 : shownPosition);
        if (i === queue.at && audio.current) {
          sendListen(false);
          // On a speaker the restart is a track tap: a second Previous right after it goes to the track before (SONOS-3).
          const c = cast.current;
          if (castState && c) castTap(c, "track", { itemKey: currentKey ?? undefined, positionMs: 0 }, c.seek(0));
          else value.seek(0);
          begin(listen, queue);
        } else go(i);
      },
      seek(ms) {
        if (castState) {
          const c = cast.current;
          if (c && accepts(castState, "other")) castTap(c, "other", { positionMs: ms }, c.seek(ms));
          return;
        }
        if (away) {
          remoteCommand({ command: "seek", positionMs: Math.max(0, Math.round(ms)) });
          return setRemote({ ...away, positionMs: ms, at: Date.now() });
        }
        const a = audio.current;
        const s = stream.current;
        if (!a || !s) return;
        if (s.seek === "bytes") a.currentTime = ms / 1000;
        else {
          // A transcode seeks by asking the server to start later (`?t=`).
          s.offsetMs = ms;
          a.src = `${s.url}${s.url.includes("?") ? "&" : "?"}t=${Math.floor(ms / 1000)}`;
          void a.play();
        }
        if (listen.current) listen.current.last = ms;
        setPosition(ms);
      },
      jump(index, fromMs) {
        const kind = jumpKind(queue, index, fromMs);
        if (kind === "none") return;
        if (kind === "seek") {
          // Undo after the queue ended on this track: back to its place, playing, counted again (the end closed the
          // listen). Begun before the seek, so the listen starts at the place, not at 0.
          begin(listen, latest.current);
          autoplay.current = true;
          // Its stream still on its way: it opens at the place.
          const k = latest.current.items[index]?.key;
          if (!stream.current && k && fromMs) resumeAt.current = { key: k, ms: fromMs };
          value.seek(fromMs ?? 0);
          if (cast.current) castTap(cast.current, "other", { playing: true }, cast.current.play());
          else if (stream.current) void audio.current?.play().catch(() => setPlaying(false));
          return;
        }
        const k = latest.current.items[index]?.key;
        if (k && fromMs) resumeAt.current = { key: k, ms: fromMs };
        go(index);
      },
      playNext: (...t) => setQueue((q) => (q.at < 0 ? start(t, 0, null) : playNext(q, t))),
      addToQueue: (...t) => setQueue((q) => (q.at < 0 ? start(t, 0, null) : addToQueue(q, t))),
      look: (from, to) => look.current(from, to),
      remove(index) {
        if (index === queue.at) {
          sendListen(false);
          stream.current = null;
        }
        setQueue((q) => remove(q, index));
      },
      restore: (item, index) => setQueue((q) => reinsert(q, item, index)),
      move: (from, to) => setQueue((q) => move(q, from, to)),
      clear() {
        joining.current = null;
        change.current((q) => clearUpcoming(q));
        similar.current.endHere();
      },
      unclear: (before) => setQueue((q) => unclear(q, before)),
      setShuffle: (on) => setQueue((q) => setShuffle(q, on)),
      // Repeat goes round the person's own queue.
      setRepeat: (repeat) => setQueue((q) => ({ ...(repeat === "off" ? q : dropSimilar(q)), repeat })),
      deviceId,
      profileId,
      devices,
      activeDeviceId,
      playOn(target) {
        if (target !== deviceId) {
          audio.current?.pause();
          setFresh((f) => freshAfter(f, { picked: target, deviceId }));
        }
        music<Snapshot["playback"]>("POST", "/api/v1/music/queue/take-over", { deviceId: target })
          .then((p) => setActive(p.activeDeviceId))
          .catch(() => {});
      },
      casting,
      async castTo(rendererId) {
        const l = lan.get(rendererId);
        if (!l || !current) return false;
        // A newer tap meanwhile wins (pickSpeaker: the speaker's own state when it holds the current item, else the
        // server first, MUSIC-29, then this device's state carried over).
        castTarget.current = rendererId;
        const ask = ++castAsks.current;
        const switched = await pickSpeaker({
          ref: cast,
          lan: l,
          stream: castStream,
          known,
          gapless: () =>
            music<{ gapless: boolean }>("GET", "/api/v1/me/music-playback")
              .then((p) => p.gapless)
              .catch(() => true),
          queue: () => latest.current,
          // The state moves with playback (bug 3, 5 Dec 2026): paused stays paused, playing goes on, at the same
          // place. Playing here counts a stream still on its way to play; from a speaker, a tap still waiting counts.
          from: () => ({
            itemKey: currentKey,
            positionMs: positionRef.current,
            playing: playingNow(castState, { playing, waiting, autoplay: autoplay.current }),
          }),
          open: (x, d, from) => openCast(x, d, ++castGen.current, from),
          live: () => ask === castAsks.current,
          begin(from) {
            setCastState(handOverCast(from, Date.now()));
            audio.current?.pause();
          },
        });
        // A newer tap won: that switch owns the speaker, `casting` and the rooms.
        if (switched === "superseded") return true;
        // Nothing changed here: this device plays on, the sheet says the speaker did not answer.
        if (switched === "unreachable") return false;
        const session = switched.session;
        if (!session) {
          // The old speaker is stopped and the new one did not start: this device carries on from where it was.
          handBack(switched.back ?? switched.from);
          return false;
        }
        castLoaded.current = currentKey;
        attachCast(session);
        return true;
      },
      async takeBack() {
        castTarget.current = null;
        ++castAsks.current;
        // The speaker's session stops writing the state; the spinner shows until this device carries on.
        ++castGen.current;
        setCastState((st) => st && reduce(st, { type: "tap", id: -1, kind: "other", want: {}, at: Date.now() }));
        // A switch to this device: it races a speaker switch by the same rule (the newest tap wins, one end state).
        const r = await switchSpeaker(cast, async () => null);
        if (r !== "superseded") handBack(r.back);
      },
      castLost,
      dismissCastLost: () => setCastLost(null),
      castQuality: castState ? (cast.current?.sent()?.quality ?? null) : null,
      failed,
      rate,
      setRate(r) {
        setRateState(r);
        const a = audio.current;
        if (a && current && isEpisode(current.id)) a.defaultPlaybackRate = a.playbackRate = r;
      },
      sleep,
      setSleep: setSleepState,
      volume,
      setVolume(v) {
        const x = clampVolume(v);
        volumeRef.current = x;
        if (audio.current) audio.current.volume = x * fade.current * level.current;
        saveVolume(x);
        setVolumeState(x);
      },
    }),
    [
      queue,
      loading,
      current,
      currentKey,
      playing,
      waiting,
      castState,
      shownPlaying,
      shownPosition,
      shownDuration,
      openCast,
      attachCast,
      go,
      sendListen,
      deviceId,
      profileId,
      devices,
      activeDeviceId,
      casting,
      castLost,
      failed,
      rate,
      handBack,
      sleep,
      volume,
      away,
      skipRemote,
      remoteCommand,
    ],
  );
  controls.current = value;

  // --- The queue on the server (signed in) -------------------------------------------------------------------------

  /** Loads the snapshot: the devices, who plays, and the queue when it is newer than this device's. */
  const thisDevice = useRef(deviceId);
  thisDevice.current = deviceId;
  const load = useCallback(async (first: boolean) => {
    const s = await music<Snapshot>("GET", "/api/v1/music/queue", undefined, {
      have: first ? undefined : version.current,
    });
    setDevices(s.devices);
    setProfileId(s.profileId);
    setActive(s.playback.activeDeviceId);
    setRemote(remoteOf(s, thisDevice.current, Date.now()));
    if (!s.queue || (!first && s.queue.version <= version.current)) return s;
    version.current = s.queue.version;
    if (first && latest.current.at >= 0) {
      // Something started here before the server answered: this device's queue wins and goes up.
      synced.current = EMPTY;
      setQueue((q) => ({ ...q }));
      return s;
    }
    // Only what plays soon is looked up now; the rest as it comes near (`lookAhead`).
    const have = new Map(latest.current.items.flatMap((i) => (isBare(i.track) ? [] : [[i.track.id, i.track]])));
    const ids = s.queue.items.map((i) => i.trackId);
    const at = s.queue.items.findIndex((i) => i.id === s.queue?.currentId);
    const soon = new Set(ids.slice(Math.max(0, at - AROUND.back), at + AROUND.on).filter((id) => !have.has(id)));
    const got = await lookup([...soon]);
    const q = fromServer(s.queue, (id) => have.get(id) ?? got.get(id) ?? (soon.has(id) ? undefined : bare(id)));
    synced.current = q;
    const ended = cleared(latest.current, q);
    const current = q.items[q.at]?.key;
    // Kept playing when the current item stays; anything else is made ready here, not played.
    if (current !== latest.current.items[latest.current.at]?.key) {
      autoplay.current = first && resumesAfterReload(s.playback, thisDevice.current, current, isWeb);
      if (first && current && s.playback.itemId === current)
        resumeAt.current = { key: current, ms: s.playback.positionMs };
    }
    change.current(() => q);
    if (ended) similar.current.endHere();
    return s;
  }, []);

  /**
   * The app restarted while it cast (an update, the OS ending it): the speaker this device cast the profile's queue to
   * (the server's rooms) is found again and read once; when it still holds an item of the queue, the player shows its
   * own state (playing or paused, item, place) and drives it. Nothing is sent to it and nothing sounds here. A speaker
   * picked or a take-back meanwhile wins (`castGen`).
   */
  const reattach = useCallback(
    async (profile: string | null) => {
      // Only once per cast: a second launch effect (the session's device came back) must not open the speaker again.
      if (isWeb || !thisDevice.current || cast.current) return;
      const asks = castAsks.current;
      const rooms = await music<{ items: RoomPresence[] }>("GET", "/api/v1/music/rooms");
      const deps = await castDeps({ stream: castStream, known });
      let mine = 0;
      const r = await reattachCast({
        rooms: rooms.items,
        profileId: profile,
        deviceId: thisDevice.current,
        find: findHere,
        lanOf: lan.get,
        lans: lan.all,
        open: (l) => {
          mine = ++castGen.current;
          return openCast(l, deps, mine);
        },
        queue: () => latest.current,
        newer: () => (castAsks.current !== asks ? { rendererId: castTarget.current } : null),
      });
      if (!r) {
        // Only this launch's own read showed (a speaker that held none of the queue): nothing to show.
        if (mine && mine === castGen.current) setCastState(null);
        return;
      }
      if (cast.current) {
        r.session.detach();
        return;
      }
      cast.current = r.session;
      castLoaded.current = r.itemKey;
      setQueue((q) => ({
        ...q,
        at: Math.max(
          0,
          q.items.findIndex((i) => i.key === r.itemKey),
        ),
      }));
      attachCast(r.session);
    },
    [openCast, attachCast],
  );

  useEffect(() => {
    if (!deviceId) return;
    let gone = false;
    load(true)
      .then((s) => {
        if (!gone) void reattach(s.profileId).catch(() => {});
      })
      .catch(() => {
        if (!gone) synced.current = latest.current;
      })
      .finally(() => {
        if (!gone) setLoaded(true);
      });
    const here = () => music("PUT", "/api/v1/music/queue/presence").catch(() => {});
    here();
    const timer = setInterval(here, PRESENCE_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [deviceId, load, reattach]);

  // Every local change goes up (sync.ts `opsFor`); what came from the server is not sent back.
  // One at a time: a long queue still on its way up must not be overtaken by the skip after it.
  const sending = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (!deviceId || !synced.current || !opsFor(synced.current, queue).length) return;
    const up = async () => {
      const ops = opsFor(synced.current ?? EMPTY, latest.current);
      synced.current = latest.current;
      const send = (op: unknown) =>
        music<{ version: number; applied: boolean }>("POST", "/api/v1/music/queue/ops", {
          protocol: QUEUE_PROTOCOL,
          opId: key(),
          op,
        });
      try {
        for (const op of ops) {
          const r = await send(op);
          if (!r.applied) return void (await load(true));
          version.current = Math.max(version.current, r.version);
        }
      } catch {
        // The server may not have it: the next change sends the whole queue.
        synced.current = EMPTY;
      }
    };
    const timer = setTimeout(() => {
      sending.current = sending.current.then(up);
    }, 300);
    return () => clearTimeout(timer);
  }, [queue, deviceId, load]);

  // The active device says where it is: on play, pause, a track change, when the sound starts, after a seek and every
  // 10 s.
  const report = useCallback(() => {
    if (!deviceId) return;
    const q = latest.current;
    const now = q.items[q.at]?.track;
    // While casting the speaker is what plays: guests listening along follow it (music-playback.changed).
    const cs = castRef.current;
    const a = audio.current;
    const key = q.items[q.at]?.key ?? null;
    const at = cs
      ? cs.positionMs
      : reportedMs({
          currentKey: key,
          loadedKey: a && a.readyState > 0 ? (stream.current?.key ?? null) : null,
          elementMs: a ? positionOf(a, stream.current) : 0,
          resume: resumeAt.current,
          shownMs: positionRef.current,
        });
    const sounding = cs ? cs.playing : !!audio.current && !audio.current.paused;
    if (now && isEpisode(now.id) && sounding && at > 0) saveEpisode(now.id, at, false);
    music<Snapshot["playback"]>("PUT", "/api/v1/music/queue/playback", {
      itemId: q.items[q.at]?.key ?? null,
      positionMs: Math.max(0, Math.round(at)),
      playing: sounding,
    }).catch(() => {});
  }, [deviceId]);
  // Starting here takes playback over from whichever device had it. Only the element's own 'play' event counts: the
  // `playing` state lags a pause, so a device that just lost the role would otherwise grab it straight back.
  useEffect(() => {
    const els = [audio.current, spare.current].filter((x) => x !== null);
    if (!els.length || !deviceId || serverActive === deviceId) return;
    const take = () =>
      music<Snapshot["playback"]>("POST", "/api/v1/music/queue/take-over", {})
        .then((p) => setActive(p.activeDeviceId))
        .catch(() => {});
    for (const a of els) a.addEventListener("play", take);
    return () => {
      for (const a of els) a.removeEventListener("play", take);
    };
  }, [deviceId, serverActive]);
  // A track change reports while the new stream still loads (the element is paused, so "not playing"), and a seek
  // reports nothing by itself: say it again once the sound starts and when a seek lands, so a guest listening along
  // follows at once instead of at the next 10 s report.
  useEffect(() => {
    const els = [audio.current, spare.current].filter((x) => x !== null);
    if (!deviceId || serverActive !== deviceId) return;
    for (const a of els) for (const type of ["playing", "seeked"]) a.addEventListener(type, report);
    return () => {
      for (const a of els) for (const type of ["playing", "seeked"]) a.removeEventListener(type, report);
    };
  }, [deviceId, serverActive, report]);
  useEffect(() => {
    if (!deviceId || !current) return;
    if (serverActive !== deviceId) return;
    report();
    if (!shownPlaying) return;
    const timer = setInterval(report, POSITION_MS);
    return () => clearInterval(timer);
  }, [shownPlaying, serverActive, deviceId, current, report]);

  useEvents(
    ["music-queue.changed", "music-playback.changed", "music-devices.changed", "music-command.sent"],
    (e) => {
      if (e.type === "music-command.sent") {
        if (e.subject !== deviceId) return;
        const c = (e.data as { command?: { command: string; positionMs?: number } }).command;
        if (!c) return;
        // The player's own state, so a command reaches the speaker while casting (the element is paused then).
        if (c.command === "play") {
          if (!value.playing) value.toggle();
        } else if (c.command === "pause") {
          if (value.playing) value.toggle();
        } else if (c.command === "next") controls.current?.next();
        else if (c.command === "previous") controls.current?.previous();
        else if (c.command === "seek" && c.positionMs !== undefined) value.seek(c.positionMs);
        return;
      }
      if (e.type === "music-queue.changed" && (e.data as { deviceId?: string } | null)?.deviceId === deviceId) return;
      load(false)
        .then((s) => {
          // Another device took playback: this one stops making sound.
          const other = s.playback.activeDeviceId;
          if (e.type === "music-playback.changed" && other && other !== deviceId) audio.current?.pause();
        })
        .catch(() => {});
    },
    !!deviceId,
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
