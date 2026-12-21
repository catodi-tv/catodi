// While casting on Android, the cast service (modules/catodi-cast) is the lock screen's and the notification's media
// session (one service for the whole cast: a remote that takes over from another keeps it, `handOver`): it shows the track on the speaker, sends its buttons here, and keeps JS awake with the screen off so the
// queue goes on (src/cast.ts polls and hands over the next track on JS timers). Its remote volume makes the phone's
// volume keys move the speaker, one step a press, and the system's volume panel shows the speaker's volume. Its
// `sleep` backs the cast's timers (`nativeTimers`): React Native's own stall with the screen off.
import { globalTimers, type Timers, type VolumeControl } from "@catodi/upnp";

type Sub = { remove(): void };
/** modules/catodi-cast (CatodiCastModule.kt). */
export type CastNative = {
  show(info: CastShown): Promise<void>;
  stop(): Promise<void>;
  /** 0-100; null gives the volume keys back to the phone. */
  setRemoteVolume(volume: number | null): Promise<void>;
  /** Why the app's process before this one ended (Android's exit reason, a crash's stack), once; null: nothing new. */
  lastExit(): Promise<AppExit | null>;
  /** Resolves after `ms` on a native Handler, not on React Native's frame-driven timers. */
  sleep(ms: number): Promise<void>;
  addListener(event: "onAction", fn: (e: { action: string }) => void): Sub;
  addListener(event: "onVolume", fn: (e: { kind: "adjust" | "set"; direction?: number; volume?: number }) => void): Sub;
};
export type AppExit = {
  reason?: number;
  description?: string | null;
  importance?: number;
  /** The exit status (an exit code) or, for "signaled", the signal number. */
  status?: number;
  /** Whether this device tells a low-memory kill apart; without it such a kill shows as "signaled" with 9 (SIGKILL). */
  lmkReported?: boolean;
  at?: number;
  stack?: string | null;
  casting: boolean;
};

// Android's ApplicationExitInfo reasons, by their numbers.
const EXIT_REASONS = [
  "unknown",
  "exit-self",
  "signaled",
  "low-memory",
  "crash",
  "crash-native",
  "anr",
  "initialization-failure",
  "permission-change",
  "excessive-resource-use",
  "user-requested",
  "user-stopped",
  "dependency-died",
  "other",
  "freezer",
  "package-state-change",
  "package-updated",
];

/**
 * The report of an exit worth one (principle 3): any that ended a cast (the speaker then stops after its last track),
 * and every crash. Null for an ordinary end with no cast.
 */
export function exitReport(x: AppExit | null): { message: string; stack?: string } | null {
  if (!x) return null;
  const reason = x.reason === undefined ? "crash" : (EXIT_REASONS[x.reason] ?? `reason-${x.reason}`);
  const crashed = !!x.stack || reason.startsWith("crash") || reason === "anr";
  if (!x.casting && !crashed) return null;
  const at = x.at ? ` at ${new Date(x.at).toISOString()}` : "";
  const what = [
    reason,
    x.description,
    x.status === undefined ? null : reason === "signaled" ? `signal ${x.status}` : `status ${x.status}`,
    x.importance ? `importance ${x.importance}` : null,
    x.lmkReported === false ? "no low-memory reporting" : null,
  ]
    .filter(Boolean)
    .join(", ");
  return {
    message: `app ended${x.casting ? " while casting" : ""}: ${what}${at}`,
    ...(x.stack ? { stack: x.stack.slice(0, 8000) } : {}),
  };
}

/**
 * setTimeout/clearTimeout on the module's `sleep`. React Native on Android fires JS timers on screen frames
 * (JavaTimerManager posts them on the Choreographer), and with the screen off frames stop, a headless task or not:
 * the cast's polls and waits stalled while fetch and native events still ran (19 Dec 2026). A cleared timer's sleep
 * still runs out; its callback is just not called. A failed sleep falls back to the global timer.
 */
export function nativeTimers(sleep: (ms: number) => Promise<void>): Timers {
  const live = new Set<number>();
  let ids = 0;
  return {
    setTimeout(fn, ms) {
      const id = ++ids;
      live.add(id);
      void sleep(Math.max(0, Math.round(ms)))
        .catch(() => new Promise<void>((r) => setTimeout(r, ms)))
        .then(() => {
          if (live.delete(id)) fn();
        });
      return id;
    },
    clearTimeout: (id) => void live.delete(id as number),
  };
}

export type CastShown = {
  title: string;
  text: string;
  album: string | null;
  artUrl: string | null;
  playing: boolean;
  positionMs: number;
  durationMs: number | null;
  /** play, pause, previous, next, channel: translated. */
  labels: Record<string, string>;
};
export type CastAction = "play" | "pause" | "next" | "previous";

export type CastRemote = ReturnType<typeof castRemote>;

/** The speaker's volume is read this often, so a change made on it (its buttons, its own app) shows here (SONOS-4). */
export const VOLUME_POLL_MS = 3000;
/** A position this far from where the last one shown would be now is a seek: the lock screen gets it. */
export const JUMP_MS = 2000;

/**
 * Starts the remote side of a cast; `volume` is the speaker's, wrapped so every change (keys, panel, the app's own
 * buttons and sliders) also updates what the system shows, once no other change waits. Changes go one at a time, each
 * from what the speaker has then; of sets that wait (a drag on a slider), only the newest runs.
 */
export function castRemote(
  native: CastNative | null,
  volume: VolumeControl | null,
  onAction: (a: CastAction) => void,
  o: {
    now?: () => number;
    pollMs?: number;
    /** For the volume poll (`nativeTimers` on Android). */
    timers?: Timers;
    /**
     * The cast service did not start (Android refuses a foreground service started from the background): nothing
     * keeps the app's process, and so the cast, going with the screen off. Told once (principle 3).
     */
    report?: (e: unknown) => void;
  } = {},
) {
  const { now = Date.now, pollMs = VOLUME_POLL_MS, report, timers = globalTimers } = o;
  let reported = false;
  type Level = { volume: number; muted: boolean };
  let chain: Promise<unknown> = Promise.resolve();
  let stopped = false;
  // Jobs queued or running: the system is told only when the last one is done, so the panel does not jump back.
  let busy = 0;
  // The app's sliders, told of the same settled levels as the system panel (keys, panel, the app's own changes).
  const listeners = new Set<(r: Level) => void>();
  let told = "";
  const tell = (r: Level) => {
    if (stopped || busy !== 0) return r;
    told = `${r.volume}|${r.muted}`;
    void native?.setRemoteVolume(r.volume).catch(() => {});
    for (const fn of listeners) fn(r);
    return r;
  };
  const run = (job: () => Promise<Level>): Promise<Level> => {
    busy++;
    const p = chain.then(job).finally(() => busy--);
    chain = p.catch(() => {});
    return p.then(tell, (e) => {
      // A failed change leaves the panel where the speaker really is.
      if (busy === 0 && volume)
        void volume
          .read()
          .then(tell)
          .catch(() => {});
      throw e;
    });
  };
  let wanted = 0;
  let waiting: Promise<Level> | null = null;
  const v: (VolumeControl & { onLevel(fn: (r: Level) => void): () => void }) | null = volume && {
    read: () => volume.read().then(tell),
    set(x) {
      wanted = x;
      waiting ??= run(() => {
        waiting = null;
        return volume.set(wanted);
      });
      return waiting;
    },
    step: (d) => run(() => volume.step(d)),
    setMuted: (m) => volume.setMuted(m),
    /** Each settled level, whoever changed it; returns the unsubscribe. */
    onLevel(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  const subs: Sub[] = native
    ? [
        native.addListener("onAction", (e) => {
          if (e.action === "play" || e.action === "pause" || e.action === "next" || e.action === "previous")
            onAction(e.action);
        }),
        native.addListener("onVolume", (e) => {
          if (!v) return;
          if (e.kind === "adjust" && (e.direction === 1 || e.direction === -1))
            void v.step(e.direction).catch(() => {});
          else if (e.kind === "set" && typeof e.volume === "number") void v.set(e.volume).catch(() => {});
        }),
      ]
    : [];
  if (native) void v?.read().catch(() => {});
  // Only a level that moved goes on: each setRemoteVolume hands the system a volume provider again, and the app's
  // sliders render again; every 3 s for the whole cast was wasted work on the phone.
  let poll: unknown;
  const tick = () => {
    poll = timers.setTimeout(() => {
      void volume
        ?.read()
        .then((r) => (`${r.volume}|${r.muted}` === told ? r : tell(r)))
        .catch(() => {});
      if (!stopped) tick();
    }, pollMs);
  };
  if (v) tick();
  const handOver = () => {
    if (stopped) return false;
    stopped = true;
    timers.clearTimeout(poll);
    for (const s of subs) s.remove();
    return true;
  };
  let last = "";
  let sent = { positionMs: 0, at: 0, playing: false };
  return {
    volume: v,
    /** The track on the speaker, playing or not: only a change, or a jump in its position, goes to the service. */
    show(info: CastShown) {
      if (!native || stopped) return;
      const key = JSON.stringify([info.title, info.text, info.album, info.artUrl, info.playing, info.durationMs]);
      const t = now();
      const there = sent.positionMs + (sent.playing ? t - sent.at : 0);
      if (key === last && Math.abs(info.positionMs - there) <= JUMP_MS) return;
      last = key;
      sent = { positionMs: info.positionMs, at: t, playing: info.playing };
      void native.show(info).catch((e) => {
        if (reported) return;
        reported = true;
        report?.(e);
      });
    },
    /** The cast ended: the keys and the lock screen go back to the phone, JS may sleep again. */
    stop() {
      if (!handOver()) return;
      void native?.setRemoteVolume(null).catch(() => {});
      void native?.stop().catch(() => {});
    },
    /**
     * Another remote takes over (a speaker switch, a reattach): this one stops listening, but the cast service, its
     * lock screen card, the keys and the headless task stay as they are for the next one. Stopping the service and
     * starting it again failed whenever this ran in the background: Android 12+ refuses that start, and nothing kept
     * the process (and so the cast) going any more (19 Dec 2026). Answers false when it had stopped already.
     */
    handOver,
  };
}

type Ref<T> = { current: T };
/**
 * Casting ended (player.tsx handBack): the keys and the lock screen go back to this device. With a place left on the
 * speaker (`back`), this device carries on from there: a fresh stream of that item, at that position, playing if the
 * speaker was; its nowPlaying takes the lock screen again (native-audio.test.ts).
 */
export function endCast(
  s: {
    remote: Ref<{ stop(): void } | null>;
    stream: Ref<unknown>;
    autoplay: Ref<boolean>;
    resumeAt: Ref<{ key: string; ms: number } | null>;
  },
  back: { itemKey: string | null; positionMs: number; playing: boolean } | null,
) {
  s.remote.current?.stop();
  s.remote.current = null;
  if (!back) return;
  s.stream.current = null;
  s.autoplay.current = back.playing;
  if (back.itemKey) s.resumeAt.current = { key: back.itemKey, ms: back.positionMs };
}
