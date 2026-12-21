// Gapless on the web (MUSIC-30): swapping one <audio>'s source at a track's end leaves the new track loading in
// silence (40-50 ms on loopback, ~200 ms over a LAN). So the web player keeps a second element: the next track's
// stream loads into it while this one plays, and at the end the two swap roles, the spare starting at once. The
// old one plays out its last milliseconds; the next preload replaces its source.
// The apps do the same with two native players (native-audio.ts), handing the lock screen over with the sound.
import { isEpisode } from "./podcasts.ts";
import { nextIndex, type Queue } from "./queue.ts";

/** Levelling as a volume factor (the stream answer's `gainDb`): an element can only turn down. */
export const gainFactor = (gainDb: number | null) => (gainDb == null ? 1 : Math.min(1, 10 ** (gainDb / 20)));

type El = { src: string; preload: string; removeAttribute(name: string): void; load(): void };
type Ref<T> = { current: T };

/** Loads the next track's stream into the spare (null: empties it, nothing waits). */
export function preload(spare: El | null, url: string | null) {
  if (!spare) return;
  if (url) {
    // A paused track restored at a page load fetches nothing (preload "none"); a spare always buffers.
    spare.preload = "auto";
    spare.src = url;
  } else if (spare.src) {
    spare.removeAttribute("src");
    spare.load();
  }
}

/** The item whose stream waits in the spare while `q`'s current plays (its index), or null: none, itself or an episode. */
export function nextToWarm(q: Queue<{ id: string }>) {
  const n = nextIndex(q, false);
  return n === null || n === q.at || isEpisode(q.items[n]?.track.id ?? "") ? null : n;
}

/**
 * At a track's end: when the spare holds the next item (`waiting` is the key it was loaded for) and has data to play,
 * the two elements swap and the one now in `audio` is returned for the caller to start. Null: nothing waits, or the
 * spare failed or is still loading; the caller loads the next track as before.
 */
export function handOver<E extends El & { error: unknown; readyState: number }>(
  audio: Ref<E | null>,
  spare: Ref<E | null>,
  waiting: string | null,
  next: string,
) {
  const a = audio.current;
  const b = spare.current;
  // readyState 2: data for the current position (HAVE_CURRENT_DATA).
  if (!a || !b || waiting !== next || !b.src || b.error || b.readyState < 2) return null;
  audio.current = b;
  spare.current = a;
  return b;
}

/**
 * The handed-over element would not start (`play()` refused: an iOS Safari element no gesture started, a broken
 * stream): the two swap back and the spare is emptied, so the caller loads the item into the main element. False
 * when `b` no longer plays (something moved on meanwhile).
 */
export function swapBack<E extends El>(audio: Ref<E | null>, spare: Ref<E | null>, b: E) {
  const a = spare.current;
  if (audio.current !== b || !a) return false;
  audio.current = a;
  spare.current = b;
  preload(b, null);
  return true;
}

// Crossfade (MU-1): the same handover, started `fadeMs` before the end; the old element turns down while the new one
// turns up (equal power, so the sum stays as loud), then pauses. The apps do it with their two native players too.

/** How early before a track's end its handover is planned: the end is timed from the position seen this close. */
const LEAD_MS = 500;

/**
 * When to hand over, seen `leftMs` before the end with a crossfade of `fadeMs` (0: gapless, at the end): `inMs` from
 * now, and the fade that still fits (a seek into the last seconds shortens it). Null: too early, look again later.
 */
export function handoverPlan(leftMs: number, fadeMs: number) {
  if (!(leftMs - fadeMs < LEAD_MS) || leftMs < 0) return null;
  return { inMs: Math.max(0, leftMs - fadeMs), fadeMs: Math.max(0, Math.min(fadeMs, leftMs)) };
}

type Tr = { id: string; albumId: string; discNumber: number; trackNumber: number | null; durationMs: number };

/**
 * The crossfade between `cur` and `next` in ms (0: none). Never within a gapless album: the next track of the same
 * album (the next number, or the next disc's first) plays on without a fade, as does a track of that album whose
 * number is unknown. Never for an episode, and never more than half of either track.
 */
export function crossfadeMs(seconds: number, cur: Tr, next: Tr) {
  if (seconds <= 0 || isEpisode(cur.id) || isEpisode(next.id)) return 0;
  if (cur.albumId === next.albumId) {
    const c = cur.trackNumber;
    const n = next.trackNumber;
    if (c === null || n === null) return 0;
    if (next.discNumber === cur.discNumber && n === c + 1) return 0;
    if (next.discNumber === cur.discNumber + 1 && n === 1) return 0;
  }
  return Math.max(0, Math.round(Math.min(seconds * 1000, cur.durationMs / 2, next.durationMs / 2)));
}

/**
 * The playback settings changed while a track plays (MUS-14: a crossfade turned on only reached the transition after
 * next). What the next handover does now: the next track already waiting (`waiting`) gets the new crossfade, or is let
 * go when neither gapless nor a crossfade is wanted any more ("drop"); with nothing waiting and either one wanted now,
 * the next track is asked for ("warm"). Null: nothing to change.
 */
export function replan<T extends Tr>(
  q: Queue<T>,
  waiting: { key: string } | null,
  prefs: { gapless: boolean; crossfade: number },
): { fadeMs: number } | "drop" | "warm" | null {
  const cur = q.items[q.at]?.track;
  const n = nextToWarm(q);
  const next = waiting ? q.items.find((i) => i.key === waiting.key) : n === null ? undefined : q.items[n];
  if (!cur || !next) return null;
  const fadeMs = crossfadeMs(prefs.crossfade, cur, next.track);
  const wanted = prefs.gapless || fadeMs > 0;
  if (waiting) return wanted ? { fadeMs } : "drop";
  return wanted ? "warm" : null;
}

/** The two volumes `elapsedMs` into a fade of `fadeMs`, 0..1 (equal power: out² + in² = 1). */
export function fadeGains(elapsedMs: number, fadeMs: number) {
  const x = fadeMs > 0 ? Math.min(1, Math.max(0, elapsedMs / fadeMs)) : 1;
  return x >= 1 ? { out: 0, in: 1 } : { out: Math.cos((x * Math.PI) / 2), in: Math.sin((x * Math.PI) / 2) };
}

/**
 * The one stream load under way (MUSIC-54): a track's end with no spare ready starts it from the player's own event
 * (with the screen off Android may run no render until unlock), a new current item from the stream effect. The render
 * that follows the event finds its item `busy` and loads nothing; a newer load or a stop drops the older answer (`gone`).
 */
export function loads() {
  let cur: { key: string; gone: boolean } | null = null;
  return {
    start(key: string) {
      if (cur) cur.gone = true;
      cur = { key, gone: false };
      return cur;
    },
    busy: (key: string) => cur?.key === key,
    done(job: { key: string }) {
      if (cur === job) cur = null;
    },
    drop() {
      if (cur) cur.gone = true;
      cur = null;
    },
  };
}

/** The wait before try `n` (from 0): 1, 2, 4, 8 s, then every 10 s for as long as the item is wanted (MUS-12). */
const backoff = (n: number) => Math.min(10_000, 1000 * 2 ** n);
/** A try whose answer never came (dropped by a newer load, a request that hangs) is made again after this. */
const IN_FLIGHT_MS = 15_000;

/**
 * A stream request that failed because the server was out of reach (the next item's warm-up, the current item's load),
 * asked again after 1, 2, 4, 8, then every 10 s while `wanted(key)` still holds (the queue did not move on, the person
 * still wants it), and at once on `now` (`online`, the outbox's minute). `tick` runs a due one from the player's
 * position updates: with the screen off Android may run no JS timer (MUSIC-53). `run` asks again; its answer reports
 * `done` or `failed`, and one that never reports is asked again after `IN_FLIGHT_MS` (MUS-12: it stopped for good).
 */
export function retries(
  run: (key: string) => void,
  wanted: (key: string) => boolean,
  clock: { now: () => number; set: typeof setTimeout; clear: typeof clearTimeout } = {
    now: Date.now,
    set: setTimeout,
    clear: clearTimeout,
  },
) {
  let cur: { key: string; n: number; at: number; flying: boolean; timer: ReturnType<typeof setTimeout> } | null = null;
  const plan = (key: string, n: number, ms: number, flying: boolean) => {
    clock.clear(cur?.timer);
    cur = { key, n, flying, at: clock.now() + ms, timer: clock.set(fire, ms) };
  };
  const fire = () => {
    const c = cur;
    if (!c) return;
    clock.clear(c.timer);
    if (!wanted(c.key)) {
      cur = null;
      return;
    }
    // Planned before the run: an answer that reports at once replaces it.
    plan(c.key, c.n, IN_FLIGHT_MS, true);
    run(c.key);
  };
  return {
    failed(key: string) {
      const n = cur?.key === key ? cur.n + 1 : 0;
      plan(key, n, backoff(n), false);
    },
    done(key: string) {
      if (cur?.key !== key) return;
      clock.clear(cur.timer);
      cur = null;
    },
    tick() {
      if (cur && clock.now() >= cur.at) fire();
    },
    /** The network may be back: a waiting try goes at once (one in flight waits for its answer). */
    now() {
      if (cur && !cur.flying) fire();
    },
  };
}
