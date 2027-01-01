// Casting to a UPnP/DLNA renderer (standard AVTransport and RenderingControl only, packages/upnp). This device is the
// controller: it asks the server for a signed cast URL per track (the renderer fetches it itself), hands the renderer
// the current track and, when the device can, the next one (gapless), and follows what the renderer reports. Pure
// logic with no React, so it runs against tools/fake-renderer. Finding renderers needs UDP and plain-HTTP LAN calls,
// which a browser cannot do: `lan.ts` holds what the native SSDP search found (Android only; Apple devices cast with AirPlay, D33).
import { privatePrefix } from "@catodi/account";
import {
  chooseStream,
  createRenderer,
  createVolume,
  type DeviceDescription,
  type DeviceProfile,
  type Fetch,
  globalTimers,
  type RendererState,
  type Timers,
  type TrackMeta,
  type VolumeControl,
} from "@catodi/upnp";
import type { Track } from "./api.ts";
import { type CastFrom, type CastState, type CastWant, castFrom, reduce, type TapKind } from "./cast-state.ts";
import { trackArtists } from "./credits.ts";
import { nextIndex, type Queue } from "./queue.ts";
import { type CastStream, castOnLaunch, type RoomPresence } from "./rooms.ts";

export type Lan = { description: DeviceDescription; profile: DeviceProfile; fetch: Fetch };
export type CastDeps = {
  /** POST /api/v1/music/cast-streams */
  stream(input: {
    rendererId: string;
    trackId: string;
    format: "original" | "opus" | "aac" | "mp3" | "flac";
    maxSampleRate?: number;
  }): Promise<CastStream>;
  /** The song behind one known by its ID only (`lists.ts`). */
  known(tr: Track): Promise<Track>;
  pollMs?: number;
  /** The person's "play without a pause" setting; false: the next track goes to the renderer only once this one ends. */
  gapless?: boolean;
  /** How long state reads must keep failing before the speaker counts as gone (`LOST_AFTER_MS`; tests pass less). */
  lostAfterMs?: number;
  /** How long a command may go unconfirmed once it answered (`CONFIRM_MS`; tests pass less). */
  confirmMs?: number;
  /** Every poll and wait of the cast (the globals by default; Android passes the module's, cast-native.ts). */
  timers?: Timers;
};

/**
 * A speaker counts as gone only after its state reads failed this many times in a row and for `LOST_AFTER_MS`. One
 * slow reply is normal: a Sonos took over 5 s to answer GetPositionInfo while TRANSITIONING (29 Nov), and a phone
 * waking from sleep loses its Wi-Fi for a moment. Taking back on the first failure stopped the music.
 */
export const WATCH_ERRORS = 3;
export const LOST_AFTER_MS = 30_000;
export type CastEvents = {
  /** The cast's one state (cast-state.ts), after every tap, answer and fresh read: all the player shows. */
  onState(s: CastState): void;
  /** The renderer moved on to another queue item (gapless or at a track's end). */
  onAdvance(itemKey: string): void;
  /**
   * The speaker does not answer (its reads kept failing): it may still play (SONOS-9: the phone's own Wi-Fi dropped),
   * so the cast goes on and keeps reading it; the person chooses whether to carry on here.
   */
  onError(e: Error): void;
  /** It answers again after `onError`. */
  onBack?(): void;
  /**
   * A tap the speaker refused or did not show in time ("{room} did not answer"), or whose command failed with `e`
   * (an `ApiError`: the server did not give the cast URL, MUSIC-29, so the speaker is not to blame).
   */
  onFailed?(e?: unknown): void;
  /** The sleep timer ends with `q`'s current track: the speaker is given no next one (asked at each hand-over). */
  stopsHere?(q: Queue<Track>): boolean;
  /** That track ended and the speaker stopped. */
  onStopped?(): void;
};
export type Settled = "shown" | "failed" | "replaced" | "dropped";
/** Past this after the command answered, an unconfirmed tap is a failure ("{room} did not answer"). */
export const CONFIRM_MS = 8000;
/** While a tap waits, the speaker is read this often instead of every `pollMs`, so the button follows at once. */
export const CONFIRM_READ_MS = 250;

/**
 * A cast track; `offsetSeek`: a transcode (levelling, another codec) has no byte ranges, so it seeks by a new URL.
 * `quality`: what the speaker gets (SONOS-6: the player showed the file's 24/192 while the Move got 48 kHz).
 */
export type CastMeta = TrackMeta & { offsetSeek: boolean; quality: Track["quality"] };

/** The track's quality as a cast stream carries it: another codec, another rate, a lossy one without a bit depth. */
export function castQuality(q: Track["quality"], s: Pick<CastStream, "format" | "sampleRate">): Track["quality"] {
  if (s.format === "original") return { ...q, sampleRate: s.sampleRate ?? q.sampleRate };
  const lossless = s.format === "flac";
  return {
    ...q,
    codec: s.format,
    lossless,
    bitDepth: lossless ? q.bitDepth : null,
    sampleRate: s.sampleRate ?? q.sampleRate,
    bitrateKbps: null,
  };
}

/** The cast URL to ask for, per track: the profile picks the format and the highest sample rate (never a vendor rule). */
const streamInput = (lan: Lan, t: Track) => {
  const c = chooseStream(lan.profile, t.quality);
  return {
    rendererId: lan.description.udn,
    trackId: t.id,
    format: c.format,
    ...(c.maxSampleRate ? { maxSampleRate: c.maxSampleRate } : {}),
  };
};

/**
 * A switch asks the server for the current track's cast URL before it leaves the playing target (MUSIC-29): a server
 * that does not answer fails here, with the phone or the old speaker playing on as before. Answers `deps` that hand
 * this answer to the new session's first load, so it is not asked for twice.
 */
export async function askFirst(lan: Lan, deps: CastDeps, t: Track): Promise<CastDeps> {
  const want = streamInput(lan, await deps.known(t));
  let first: CastStream | null = await deps.stream(want);
  return {
    ...deps,
    stream(i) {
      const s = first;
      first = null;
      return s && i.trackId === want.trackId && i.format === want.format ? Promise.resolve(s) : deps.stream(i);
    },
  };
}

/**
 * The cast URL on the server's LAN address when this device reached the server there (SONOS-11): a speaker at home then
 * plays without the internet line (the public URL went out through the router's hairpin NAT). Anything else as it is.
 */
export function onLan(s: CastStream, base: string): CastStream {
  let host = "";
  try {
    host = new URL(base).hostname;
  } catch {}
  if (!privatePrefix(host) || !s.url.startsWith("/") || !s.absoluteUrl.endsWith(s.url)) return s;
  const pub = s.absoluteUrl.slice(0, -s.url.length);
  const lan = (u: string) => (u.startsWith(pub) ? base.replace(/\/$/, "") + u.slice(pub.length) : u);
  return { ...s, absoluteUrl: lan(s.absoluteUrl), artUrl: s.artUrl && lan(s.artUrl) };
}

export async function metaFor(lan: Lan, deps: CastDeps, key: string, t: Track, n: number): Promise<CastMeta> {
  const s = await deps.stream(streamInput(lan, t));
  return {
    itemId: key,
    url: s.absoluteUrl,
    mimeType: s.mimeType,
    title: t.title,
    artist: trackArtists(t) || null,
    album: t.albumTitle,
    artUrl: s.artUrl,
    durationMs: s.durationMs || t.durationMs,
    trackNumber: t.trackNumber ?? n,
    offsetSeek: s.seek === "offset",
    quality: castQuality(t.quality, s),
  };
}

/**
 * `m` from `positionMs`: an original by a standard Seek after loading, a transcode by asking the server to start there
 * (`?t=`, outside the signature). The renderer then counts from 0 of a shorter track, so `offsetMs` is added back.
 */
export function startAt(m: CastMeta, positionMs: number): { meta: TrackMeta; seekMs: number; offsetMs: number } {
  if (!m.offsetSeek || positionMs <= 0) return { meta: m, seekMs: positionMs, offsetMs: 0 };
  const url = `${m.url}${m.url.includes("?") ? "&" : "?"}t=${positionMs / 1000}`;
  return {
    meta: { ...m, url, durationMs: m.durationMs === null ? null : Math.max(0, m.durationMs - positionMs) },
    seekMs: 0,
    offsetMs: positionMs,
  };
}

export type CastSession = ReturnType<typeof startCast>;

/** Bumped by every switch: only the newest of two quick taps keeps its speaker (one player per app). */
let switches = 0;
/** The take-back of the speaker being left, shared with a newer switch that starts before it finished. */
let leaving: Promise<unknown> | null = null;

/**
 * Moves the cast to another speaker. The old session leaves `ref` before its take-back, so a queue change meanwhile
 * reaches neither speaker (a load on the old one would start it again after its Stop). Answers the new session (null
 * when it could not start; the old speaker is stopped either way) and where the old one was (`back`), for this device
 * to carry on from when the new one failed. A newer switch made meanwhile wins: this one answers "superseded" and
 * stops the speaker it opened, so two quick taps never leave two speakers playing. Taking the cast back to this device
 * is a switch too, with an `open` that answers null: it races other switches by the same rule.
 */
export async function switchSpeaker<S extends { takeBack(): Promise<unknown> }>(
  ref: { current: S | null },
  open: () => Promise<S | null>,
): Promise<{ session: S | null; back: Awaited<ReturnType<S["takeBack"]>> | null } | "superseded"> {
  const my = ++switches;
  const old = ref.current;
  ref.current = null;
  // A newer switch finds `ref` empty while the old speaker stops: it waits for that same take-back and its place.
  if (old) leaving = old.takeBack().catch(() => null);
  const back = ((await leaving) ?? null) as Awaited<ReturnType<S["takeBack"]>> | null;
  if (my !== switches) return "superseded";
  const s = await open().catch(() => null);
  if (my !== switches) {
    await s?.takeBack().catch(() => {});
    return "superseded";
  }
  leaving = null;
  ref.current = s;
  return { session: s, back };
}

/**
 * A session's own failure (`onError`) ends the cast only while that session is the live one in `ref`: a speaker that
 * fails just as a switch leaves it must not take back, and so cancel, the switch to the new one.
 */
export const ownFailure =
  <S>(ref: { current: S | null }, self: () => S | null, fn: () => void) =>
  () => {
    if (ref.current !== null && ref.current === self()) fn();
  };

export function startCast(lan: Lan, deps: CastDeps, ev: CastEvents, from?: CastFrom) {
  const timers = deps.timers ?? globalTimers;
  const r = createRenderer(lan.description, { fetch: lan.fetch, profile: lan.profile, pollMs: deps.pollMs, timers });
  const volume: VolumeControl | null = createVolume(lan.description, { fetch: lan.fetch });
  let queue: Queue<Track> | null = null;
  let loaded: string | null = null;
  let stopWatching: (() => void) | null = null;
  let last: RendererState | null = null;
  // The track on the renderer, the one handed over as next, and where a transcode started (startAt).
  let current: CastMeta | null = null;
  let next: CastMeta | null = null;
  let offsetMs = 0;
  /**
   * Where a track loaded without Play waits (a paused hand-over of an original): a Sonos keeps no Seek while STOPPED
   * (real Sonos Move, 5 Dec 2026), so the place is kept here and Play starts the track there.
   */
  let parked: number | null = null;
  /**
   * The speaker cannot be read (gone, or this phone off its Wi-Fi): where it would be now by its last read, counting the
   * time it played since (SONOS-9: a take-back after 30 s offline started from where the speaker had been).
   */
  const guess = (s: RendererState | null): RendererState | null =>
    s?.transport === "playing"
      ? { ...s, positionMs: Math.min(s.positionMs + Date.now() - s.at, s.durationMs ?? Number.POSITIVE_INFINITY) }
      : s;
  /** Where the speaker is in the track, counting a transcode's start and a parked place. */
  const place = (s: RendererState) =>
    parked !== null && s.transport !== "playing" && s.transport !== "transitioning" ? parked : s.positionMs + offsetMs;
  // While a track is being handed over the renderer passes through STOPPED: that is no end of a track.
  let loading = false;
  /**
   * When the newest load finished: a read begun before it is stale. A Sonos answers GetPositionInfo seconds late while
   * it changes tracks, so a poll begun mid-load lands after a confirming read saw the new track play, and its STOPPED
   * read as that track's end loaded the one after it (a next tap skipped a track).
   */
  let loadedAt = 0;
  // One command at a time, in order: a burst of "next" taps or queue changes
  // loads only the newest. Staging, 29 Nov: five loads at once each asked for a cast URL and handed it to the Sonos,
  // which fetched every one (a transcode each), until the server's transcode cap answered 503 and the music stopped.
  let chain: Promise<unknown> = Promise.resolve();
  /** Bumped by take-back: every job queued before it is dropped (a speaker that is gone would time out on each). */
  let gen = 0;
  const run = <T>(job: () => Promise<T>): Promise<T | undefined> => {
    const g = gen;
    const p = chain.then(() => (g === gen ? job() : undefined));
    chain = p.catch(() => {});
    return p;
  };
  /** Bumped by every load and take-back: a queued load that is no longer the newest does nothing. */
  let loads = 0;
  /** Bumped by every queue change: only the newest refreshes the next track. */
  let follows = 0;
  let seeks = 0;
  let taps = 0;
  let failing: { since: number; n: number; told: boolean } | null = null;

  // The person's setting, changed while casting too (SONOS-5).
  let gaplessOn = deps.gapless !== false;
  const gapless = () => lan.profile.capabilities.gapless && gaplessOn;
  // Jobs run later in the chain, when `queue` may be a newer one: they take the queue they were given.
  const meta = async (q: Queue<Track>, i: number) => {
    const it = q.items[i] as NonNullable<(typeof q.items)[number]>;
    // In a long list the next song may be an ID only so far: no title for the speaker, no codec to choose a format by.
    return metaFor(lan, deps, it.key, await deps.known(it.track), i + 1);
  };
  /** The track after the current one goes to the renderer, so it can start it without a gap. */
  async function queueNext() {
    if (!queue || !gapless()) return;
    const n = ev.stopsHere?.(queue) ? null : nextIndex(queue, false);
    // Already handed over (the advance below, then the player's follow): no second cast URL, no second SetNext.
    if (n !== null && n !== queue.at && next?.itemId === queue.items[n]?.key) return;
    next = n === null || n === queue.at ? null : await meta(queue, n);
    await r.setNext(next);
  }
  async function loadAt(m: CastMeta, positionMs: number, play: boolean) {
    const s = startAt(m, positionMs);
    current = m;
    next = null;
    offsetMs = s.offsetMs;
    parked = !play && s.seekMs > 0 ? s.seekMs : null;
    loading = true;
    try {
      await r.load(s.meta, { play, positionMs: play ? s.seekMs : 0 });
    } finally {
      loading = false;
      loadedAt = Date.now();
      last = null;
    }
  }
  async function atEnd(s: RendererState) {
    // A device without gapless stops at the end of a track: the next one is loaded now.
    const ended = !loading && last?.transport === "playing" && s.transport === "stopped" && s.durationMs !== null;
    if (!ended) return;
    // It waits at its start (as on this device), not where a transcode's stream began: Play loads it from 0.
    parked = 0;
    const q = queue;
    if (q && ev.stopsHere?.(q)) return ev.onStopped?.();
    if (!q || gapless()) return;
    const n = nextIndex(q, true);
    if (n === null) return;
    const my = ++loads;
    await run(async () => {
      if (my !== loads) return;
      loaded = q.items[n]?.key ?? null;
      await loadAt(await meta(q, n), 0, true);
      if (loaded) ev.onAdvance(loaded);
    });
  }
  // Where it starts: the item, place and play/pause state this device had (a paused hand-over stays paused).
  let state: CastState = castFrom(from ?? { itemKey: null, positionMs: 0, playing: false });
  /** Taps waiting for the speaker to show them, by id: each settles once. */
  const waits = new Map<number, (r: Settled) => void>();
  const settle = (id: number, r: Settled) => {
    waits.get(id)?.(r);
    waits.delete(id);
  };
  const dispatch = (e: Parameters<typeof reduce>[1]) => {
    const was = state;
    state = reduce(state, e);
    if (was.pending && was.pending.id !== state.pending?.id)
      settle(was.pending.id, e.type === "read" ? "shown" : e.type === "tap" ? "replaced" : "failed");
    if (state !== was) ev.onState(state);
  };
  /** A state read (the watch's or a confirming one): what moved on, and the cast's state. */
  function seen(s: RendererState) {
    if (failing?.told) ev.onBack?.();
    failing = null;
    if (s.at < loadedAt) return;
    const mine = s.itemId && queue?.items.some((i) => i.key === s.itemId) ? s.itemId : null;
    // Only the next track handed over for gapless counts as moving on by itself (its start). Any other item is one the
    // speaker still shows from before a load (a burst of next taps): taking that as an advance put the queue back.
    if (mine && mine !== loaded && next?.itemId === mine) {
      loaded = mine;
      [current, next, offsetMs] = [next, null, 0];
      // The one after it goes over from here, not only from the player's follow: with the screen off Android may run
      // no React render until the phone is unlocked, and the speaker stopped after the one track it had (19 Dec 2026).
      const at = queue ? queue.items.findIndex((i) => i.key === mine) : -1;
      if (queue && at >= 0) queue = { ...queue, at };
      ev.onAdvance(mine);
      if (at >= 0) void run(queueNext).catch(() => {});
    }
    if (s.transport === "playing") parked = null;
    void atEnd(s).catch((e) => ev.onError(e));
    last = s;
    dispatch({
      type: "read",
      read: {
        transport: s.transport,
        itemKey: mine,
        positionMs: place(s),
        durationMs: s.durationMs === null ? null : s.durationMs + offsetMs,
        at: s.at,
      },
    });
  }
  function watch() {
    stopWatching = r.watch(seen, (e) => {
      const now = Date.now();
      failing ??= { since: now, n: 0, told: false };
      failing.n++;
      if (failing.told || failing.n < WATCH_ERRORS || now - failing.since < (deps.lostAfterMs ?? LOST_AFTER_MS)) return;
      failing.told = true;
      ev.onError(e);
    });
  }

  return {
    rendererId: lan.description.udn,
    name: lan.description.friendlyName,
    volume,
    /** Hands the renderer the queue's current track (from `positionMs`), then the next. Only the newest of a burst runs. */
    async load(q: Queue<Track>, positionMs: number, play: boolean) {
      queue = q;
      const my = ++loads;
      await run(async () => {
        if (my !== loads) return;
        loaded = q.items[q.at]?.key ?? null;
        await loadAt(await meta(q, q.at), positionMs, play);
        // A newer load arrived meanwhile: it hands over its own next, from its queue.
        if (my === loads) await queueNext();
      });
      if (!stopWatching && my === loads) watch();
    },
    /** The queue changed (an item added or removed, shuffle): the "next" may be another track now. */
    async follow(q: Queue<Track>) {
      queue = q;
      const my = ++follows;
      await run(async () => {
        if (my === follows) await queueNext();
      });
    },
    /**
     * A transcode (no byte ranges) starts again where it was paused, by a new URL: the real Sonos Move loses such a
     * stream while paused and took Play for the end of the track, starting the next one (5 Dec 2026).
     */
    play: () =>
      run(async () => {
        if (!current || (parked === null && !current.offsetSeek)) return r.play();
        const now = await r.read().catch(() => last);
        if (now?.transport === "playing") return;
        await loadAt(current, now ? place(now) : (parked ?? offsetMs), true);
        await queueNext();
      }),
    pause: () => run(() => r.pause()),
    /** "Play without a pause" changed (SONOS-5): off takes back the next track handed over, on hands it over now. */
    setGapless(on: boolean) {
      if (gaplessOn === on) return Promise.resolve();
      gaplessOn = on;
      return run(async () => {
        if (on) return queueNext();
        if (!next) return;
        next = null;
        await r.setNext(null);
      });
    },
    /** The track as the speaker gets it (format and rate), or null before the first load. */
    sent: () => current,
    async seek(ms: number) {
      const my = ++seeks;
      await run(async () => {
        if (my !== seeks) return;
        // Parked (loaded without Play): it waits at the new place.
        if (parked !== null) {
          parked = ms;
          return;
        }
        if (!current?.offsetSeek) return r.seek(ms);
        // A transcode cannot seek in place: the renderer gets the same track starting there, playing only if it did.
        const now = await r.read().catch(() => last);
        await loadAt(current, ms, now?.transport === "playing" || now?.transport === "transitioning");
        if (my === seeks) await queueNext();
      });
    },
    /**
     * After the app restarted while it cast (5 Dec 2026): reads the speaker once and, when it holds an item of `q`,
     * takes it on as it is (item, place, playing or paused: the confirmed state) and watches it. Never a play, load or
     * stop; only the next track is handed over again for gapless. Answers the item it holds, or null (not ours, or not
     * `holds` it: left alone, nothing watched). Throws when the speaker does not answer.
     */
    async reattach(q: Queue<Track>, holds: (s: RendererState) => boolean = holding): Promise<string | null> {
      r.adopt(q.items.map((i) => i.key));
      const s = await r.read();
      const at = s.itemId ? q.items.findIndex((i) => i.key === s.itemId) : -1;
      if (at < 0 || !holds(s)) return null;
      queue = { ...q, at };
      loaded = s.itemId;
      // The track as it was handed over (a cast URL from the server, nothing sent to the speaker): a transcode that
      // started later (`?t=`, startAt) counts from there, and resumes by a new URL as before the restart.
      current = await meta(queue, at).catch(() => null);
      const t = current?.offsetSeek ? /[?&]t=([\d.]+)/.exec(s.uri)?.[1] : undefined;
      offsetMs = t ? Math.round(Number(t) * 1000) || 0 : 0;
      seen(s);
      watch();
      await run(queueNext).catch(() => {});
      return loaded;
    },
    /** The cast's state now (cast-state.ts). */
    state: () => state,
    /**
     * A tap: pending (the spinner) until the speaker's own state shows `w` after `cmd` (a play, pause, seek or load).
     * "shown" once a read shows it, "failed" when the command failed or nothing showed it within `CONFIRM_MS` of its
     * answer (then the speaker's real state shows again and `onFailed` tells). Once the command answered the speaker
     * is read every `CONFIRM_READ_MS`, not only at the next poll. A newer tap "replaced" this one; a take-back
     * "dropped" it.
     */
    tap(kind: TapKind, w: CastWant, cmd: Promise<unknown>): Promise<Settled> {
      const id = ++taps;
      const done = new Promise<Settled>((resolve) => waits.set(id, resolve));
      dispatch({ type: "tap", id, kind, want: w, at: Date.now() });
      const mine = () => state.pending?.id === id;
      const fail = (e?: unknown) => {
        if (!mine()) return;
        dispatch({ type: "failed", id });
        ev.onFailed?.(e);
      };
      cmd.then(async () => {
        if (!mine()) return;
        dispatch({ type: "answered", id, at: Date.now() });
        const end = Date.now() + (deps.confirmMs ?? CONFIRM_MS);
        while (mine() && stopWatching !== null && Date.now() < end) {
          const s = await r.read().catch(() => null);
          if (s && stopWatching !== null) seen(s);
          if (mine()) await new Promise<void>((t) => timers.setTimeout(t, CONFIRM_READ_MS));
        }
        if (stopWatching !== null) fail();
      }, fail);
      return done;
    },
    /** Lets go of the speaker without a command (another session drives it now): no watch, no taps, nothing queued. */
    detach() {
      stopWatching?.();
      stopWatching = null;
      for (const id of [...waits.keys()]) settle(id, "dropped");
      gen++;
      loads++;
    },
    /**
     * The person went (a sign-out, another profile): the speaker stops if it still holds an item of this cast; one
     * that plays something else by now is left alone.
     */
    async leave(): Promise<void> {
      this.detach();
      // One command already running finishes first, so the Stop comes after it.
      await chain;
      const s = await r.read().catch(() => null);
      if (s && holding(s) && queue?.items.some((i) => i.key === s.itemId)) await r.stop().catch(() => {});
    },
    /** Stops the speaker and answers where it was, for this device to carry on from. */
    async takeBack(): Promise<{ itemKey: string | null; positionMs: number; playing: boolean }> {
      stopWatching?.();
      stopWatching = null;
      for (const id of [...waits.keys()]) settle(id, "dropped");
      // Nothing queued runs any more; one already running finishes first, so the Stop comes after it.
      gen++;
      loads++;
      await chain;
      const s = await r.read().catch(() => guess(last));
      // A play or pause still on its way counts: the person asked for it.
      const asked = state.pending?.want.playing;
      const here = {
        itemKey: loaded,
        positionMs: s ? place(s) : (parked ?? offsetMs),
        playing: asked ?? (s ? s.transport === "playing" || s.transport === "transitioning" : state.playing),
      };
      await r.stop().catch(() => {});
      return here;
    },
  };
}

/**
 * At launch (5 Dec 2026): the speaker this device cast the profile's queue to, taken on as it is (`reattach`: read
 * once, never a play, load or stop). First the one the server's rooms name for this device; with none (a report lives
 * 2 min, so an app dead longer finds none), any speaker on the network that holds an item of the queue, except one
 * another controller reports. Answers the session and its item, or null.
 */
/**
 * A speaker still holds a cast while it plays or pauses it. Stopped it only keeps the URI (SONOS-8: after "Continue on
 * this phone" the Move stayed STOPPED on the old track, and picking it again adopted that and lost the phone's place).
 */
export const holding = (s: RendererState) =>
  s.transport === "playing" || s.transport === "paused" || s.transport === "transitioning";

export async function reattachCast(d: {
  rooms: readonly Pick<RoomPresence, "rendererId" | "controllerDeviceId" | "startedBy">[];
  profileId: string | null;
  deviceId: string | null;
  /** The network search (lan-native `findHere`), which fills `lanOf` and `lans`. */
  find(): Promise<unknown>;
  lanOf(id: string): Lan | undefined;
  lans(): Lan[];
  open(l: Lan): CastSession;
  queue(): Queue<Track>;
  /** A switch made since the launch began (a speaker picked, a take-back), with its speaker (null: this device). */
  newer(): { rendererId: string | null } | null;
}): Promise<{ session: CastSession; itemKey: string } | null> {
  const id = castOnLaunch(d.rooms, d.profileId, d.deviceId);
  if (!id || !d.lanOf(id)) await d.find();
  const reported = new Set(d.rooms.map((r) => r.rendererId));
  const candidates = id ? [d.lanOf(id)] : d.lans().filter((l) => !reported.has(l.description.udn));
  for (const l of candidates) {
    if (!l || d.newer()) return null;
    const session = d.open(l);
    const k = await session.reattach(d.queue()).catch(() => null);
    if (!k) continue;
    const w = d.newer();
    if (!w) return { session, itemKey: k };
    // A newer switch wins. Picked again, the speaker is its now: this session only lets go. Anywhere else (another
    // speaker, this device), it is stopped, as the person asked.
    if (w.rendererId === session.rendererId) session.detach();
    else await session.takeBack().catch(() => {});
    return null;
  }
  return null;
}

/**
 * A tap on a speaker (`castTo`). One that already holds the current item (the one this device casts to, or one a
 * launch's reattach is still reading) is taken on as it is, playing at its place or paused (owner: moving to a speaker
 * keeps its real state): read once, nothing sent, no cast URL needed, so a server that does not answer leaves it
 * driven. Not while this device plays itself, nor when the speaker is stopped (`holding`, SONOS-8): then this device's
 * place wins. Any other: the server first (MUSIC-29: a cast URL, or this throws and what plays goes on), then the
 * switch, which carries this device's item, place and play/pause over (`from`, asked once the server answered).
 * Answers the switch's outcome with that `from`, "superseded" when a newer tap came meanwhile, or "unreachable" when
 * the speaker did not answer its first read (SONOS-7: nothing changed here, this device plays on).
 */
export async function pickSpeaker(p: {
  ref: { current: CastSession | null };
  lan: Lan;
  stream: CastDeps["stream"];
  known: CastDeps["known"];
  gapless(): Promise<boolean>;
  queue(): Queue<Track>;
  from(): CastFrom;
  /** A session whose events feed the player (its newest switch). */
  open(l: Lan, deps: CastDeps, from?: CastFrom): CastSession;
  /** Still the newest tap. */
  live(): boolean;
  /** The switch begins: the player shows the hand-over and this device goes quiet. */
  begin(from: CastFrom): void;
}): Promise<"superseded" | "unreachable" | { session: CastSession | null; back: CastFrom | null; from: CastFrom }> {
  const q = p.queue();
  const track = q.items[q.at]?.track;
  if (!track) throw new Error("nothing to cast");
  const gapless = await p.gapless();
  const own = p.ref.current;
  if (own?.rendererId === p.lan.description.udn) return { session: own, back: null, from: p.from() };
  const probe = p.open(p.lan, { stream: p.stream, known: p.known, gapless });
  const held = await probe.reattach(q, (s) => holding(s) && !p.from().playing).catch(() => undefined);
  if (held === undefined) {
    probe.detach();
    return "unreachable";
  }
  if (held !== null && held === q.items[q.at]?.key) {
    if (!p.live()) {
      probe.detach();
      return "superseded";
    }
    const switched = await switchSpeaker(p.ref, async () => probe);
    return switched === "superseded" ? switched : { ...switched, from: p.from() };
  }
  if (held !== null) probe.detach();
  const first = await askFirst(p.lan, { stream: p.stream, known: p.known }, track);
  const deps = { ...first, gapless };
  if (!p.live()) return "superseded";
  const from = p.from();
  p.begin(from);
  const switched = await switchSpeaker(p.ref, async () => {
    const next = p.open(p.lan, deps, from);
    const sent = next.load(p.queue(), from.positionMs, from.playing);
    void next.tap("track", { ...from, itemKey: from.itemKey ?? undefined }, sent);
    // A load that failed half-way (the next track's URL) may have started the speaker: it is stopped, not left.
    await sent.catch(async (e) => {
      await next.takeBack().catch(() => {});
      throw e;
    });
    return next;
  });
  return switched === "superseded" ? switched : { ...switched, from };
}
