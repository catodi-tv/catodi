// Self-tuning parallelism for the light analysis kinds (spec.md "Self-tuning"): per kind, one more attempt at once
// while the per-attempt rate holds and the kind is kept full, one fewer when it falls markedly, half on trouble
// (a read that stalls or times out, an event-loop stall, memory near the container's limit), and no claim of a kind
// whose next attempt would not fit in memory (`room`). Nothing is stored: a restart starts again from today's caps. Live work stays on top of it (supervisor.ts `claimable`, `toPreempt`).
import type { JobKind } from "@catodi/transcode";

/** The kinds the worker tunes, with where each starts (the old fixed caps, worker-speed.md §4.4). */
export const TUNED: Partial<Record<JobKind, number>> = { trickplay: 2, keyframes: 8, fingerprint: 3 };
/**
 * Kinds whose rate is bytes read per second: trickplay reads one keyframe per tick, so its bytes follow its work;
 * fingerprint decodes a fixed span of audio, so its bytes follow the file's bitrate (a remux's 300 s head reads ten
 * times an episode's: 2.5 to 91 s per attempt on staging, pure noise as attempts per second). `keyframes` is rated in
 * attempts per second: `keyframes` spends its time in two short ffprobe windows, and its
 * index bytes follow the container (MKV Cues are tiny, an MP4's sample tables large), not the work.
 */
const BY_BYTES = new Set<JobKind>(["trickplay", "fingerprint"]);
/** Finished attempts a verdict needs at a level: at least this many, and at least the level itself. */
export const WINDOW = 6;
/** Grow while the window's median per-attempt rate is at least this share of the reference. */
export const GROW_AT = 0.8;
/** One step down when it falls below this share; between the two the level holds (hysteresis). */
export const SHRINK_AT = 0.55;
/** After any step down, no step up for this long: at most one up-and-down per 5 minutes at a boundary. */
export const HOLD_MS = 5 * 60_000;
/** Trouble within this long after a halving is the same episode: halved once, not to the floor. */
export const COOL_MS = 30_000;
/** Memory use of the container's limit: no growth above the first, halved above the second. */
export const MEM_SOFT = 0.75;
export const MEM_HARD = 0.9;
/**
 * An attempt's memory shows in the readings once it ran this long: ffprobe, the index and the decoder's setup come
 * first. Under the reading interval (supervisor.ts `MEMORY_EVERY_MS`, 5 s), so the first reading after it counts. One 4K HEVC 10-bit keyframe read holds
 * about 450 MB (ffmpeg's decoder 340 MB, the keyframes on the worker's side 100 MB), a 1080p one far less.
 */
export const WARM_MS = 4000;
/**
 * A reading of an attempt younger than this says nothing about it: the supervisor reads right after every claim, so
 * without it every attempt that ended before the next 5 s reading taught "1 %" and opened the burst again.
 */
export const SEEN_MS = 1000;
/** The least a tuned attempt is taken to hold (share of the limit): no kind is ever "free". */
const MIN_EST = 0.01;

/** A running attempt as the memory estimate sees it (supervisor.ts passes every one, tuned or not). */
export type Running = { id: string; kind: JobKind; ageMs: number };

export type Sample = {
  ms: number;
  /** Bytes the attempt read: the rate of a `BY_BYTES` kind (a sample of one without them is dropped). */
  bytes?: number;
  /** The kind ran at its limit when this attempt ended: only then does a good window say "more would help". */
  full: boolean;
};

export type Change = {
  kind: JobKind;
  from: number;
  to: number;
  reason: string;
  /** The window's median per-attempt rate and the reference it was held against (per second). */
  rate?: number;
  ref?: number;
  samples?: number;
  /** Memory in use of the container's limit when it changed, in percent (absent without a limit). */
  memoryPct?: number;
};

type State = {
  limit: number;
  ref?: number;
  window: Sample[];
  holdUntil: number;
  coolUntil: number;
  /** When the limit last changed: an attempt that started before it ran at the old level. */
  changedAt: number;
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
};
const rateOf = (kind: JobKind, s: Sample) => ((BY_BYTES.has(kind) ? (s.bytes ?? 0) : 1) / Math.max(1, s.ms)) * 1000;

export function createTuner(o: {
  cpus: number;
  kinds?: JobKind[];
  now?: () => number;
  onChange?: (c: Change) => void;
}) {
  const now = o.now ?? Date.now;
  /** Floor 1; ceiling twice the CPUs: the CPUs bound these kinds, not the encoder's units. */
  const ceiling = Math.max(1, 2 * Math.ceil(o.cpus));
  const state = new Map<JobKind, State>();
  for (const [k, start] of Object.entries(TUNED) as [JobKind, number][])
    if (!o.kinds || o.kinds.includes(k))
      state.set(k, { limit: Math.min(start, ceiling), window: [], holdUntil: 0, coolUntil: 0, changedAt: 0 });
  /** The newest memory reading (share of the limit; undefined: no limit known). */
  let mem: number | undefined;
  /** The reading with nothing running: what the worker itself holds. */
  let base: number | undefined;
  /** Per tuned kind, the memory one attempt holds (share of the limit), learned from the readings. */
  const est = new Map<JobKind, number>();
  /** The attempts of a kind without an estimate yet, with the most each was seen to hold. */
  const first = new Map<string, { kind: JobKind; peak: number }>();
  const sum = (rs: Running[]) => rs.reduce((n, r) => n + (est.get(r.kind) ?? 0), 0);
  /** A kind's first measured attempt sets its estimate, when it is old enough to show or when it ends. */
  const settle = (id: string) => {
    const x = first.get(id);
    if (!x) return;
    first.delete(id);
    if (!est.has(x.kind)) est.set(x.kind, Math.max(MIN_EST, x.peak));
  };
  /**
   * What a reading says about each kind. A kind without an estimate gets what the known ones do not explain (it runs
   * alone among the unknown ones: `room`); known ones follow the reading in proportion: up at once, down halfway, and
   * down only with every attempt warm (a young one does not show what it will hold yet).
   * ponytail: one share for all kinds present scales them alike; per-attempt RSS if a light kind gets held back.
   */
  const learn = (share: number, running: Running[]) => {
    if (!running.length) base = share;
    const excess = Math.max(0, share - (base ?? share));
    const tuned = running.filter((r) => state.has(r.kind));
    const known = tuned.filter((r) => est.has(r.kind));
    const unknown = tuned.filter((r) => !est.has(r.kind));
    if (unknown.length) {
      const per = Math.max(0, excess - sum(known)) / unknown.length;
      for (const r of unknown) {
        if (r.ageMs < SEEN_MS) continue;
        first.set(r.id, { kind: r.kind, peak: Math.max(first.get(r.id)?.peak ?? 0, per) });
        if (r.ageMs >= WARM_MS) settle(r.id);
      }
      return;
    }
    const predicted = sum(known);
    if (!(predicted > 0)) return;
    const f = excess / predicted;
    if (f < 1 && known.some((r) => r.ageMs < WARM_MS)) return;
    for (const k of new Set(known.map((r) => r.kind)))
      est.set(k, Math.max(MIN_EST, (est.get(k) ?? MIN_EST) * (f >= 1 ? f : (1 + f) / 2)));
  };
  const memoryPct = () => (mem === undefined ? undefined : Math.round(mem * 100));

  const set = (
    kind: JobKind,
    s: State,
    to: number,
    reason: string,
    m?: Omit<Change, "kind" | "from" | "to" | "reason">,
  ) => {
    const from = s.limit;
    s.window = [];
    if (to === from) return;
    s.limit = to;
    s.changedAt = now();
    if (to < from) s.holdUntil = now() + HOLD_MS;
    const pct = memoryPct();
    o.onChange?.({ kind, from, to, reason, ...m, ...(pct === undefined ? {} : { memoryPct: pct }) });
  };

  /** Halves a kind (not below 1), once per `COOL_MS`. */
  const halve = (kind: JobKind, reason: string) => {
    const s = state.get(kind);
    if (!s || now() < s.coolUntil) return;
    s.coolUntil = now() + COOL_MS;
    set(kind, s, Math.max(1, Math.ceil(s.limit / 2)), reason);
  };

  return {
    ceiling,
    limit: (kind: JobKind) => state.get(kind)?.limit,
    /** The current limit of every tuned kind (sent with each claim, so the server keeps enough queued). */
    limits: () => Object.fromEntries([...state].map(([k, s]) => [k, s.limit])) as Partial<Record<JobKind, number>>,

    /** A finished attempt that ran undisturbed (no pause, no live work beside it, not the heavy full read). */
    sample(kind: JobKind, x: Sample) {
      const s = state.get(kind);
      // A trickplay attempt that read nothing (or reported NaN) has no rate; mixed with bytes it would pull the median.
      if (!s || !(x.ms >= 0) || (BY_BYTES.has(kind) && !((x.bytes ?? 0) > 0))) return;
      // Started before the last change: it ran (mostly) at the old level and says nothing about this one.
      if (now() - x.ms < s.changedAt) return;
      s.window.push(x);
      if (s.window.length < Math.max(WINDOW, s.limit)) return;
      const rate = median(s.window.map((w) => rateOf(kind, w)));
      // No rate, no verdict: a zero reference would make every comparison pass.
      if (!(rate > 0)) {
        s.window = [];
        return;
      }
      const full = s.window.filter((w) => w.full).length * 2 >= s.window.length;
      const samples = s.window.length;
      // The reference is what an attempt gets with the kind kept full: a window with fewer at once (the queue ran
      // dry) is faster per attempt and would ratchet it up, until the full level looked slow and stepped down.
      if (!full && s.ref === undefined) {
        s.window = [];
        return;
      }
      s.ref ??= rate;
      const ref = s.ref;
      // Three significant digits: fingerprint's or keyframes' attempts per second are well under 1.
      const m = { rate: Number(rate.toPrecision(3)), ref: Number(ref.toPrecision(3)), samples };
      if (rate < ref * SHRINK_AT && s.limit > 1) return set(kind, s, s.limit - 1, "slower per attempt", m);
      // At the floor the reference moves halfway toward what an attempt gets alone today (another disk, a busier NAS),
      // so a slower NAS does not pin the kind at 1; replacing it let one lucky window of cached files double it
      // (staging, 28 Nov: 3.0 M → 10.0 M, then a normal window at 3 looked slower and it fell back to 1).
      if (s.limit === 1 || (rate > ref && full)) s.ref = (ref + rate) / 2;
      if (rate >= ref * GROW_AT && full && s.limit < ceiling && now() >= s.holdUntil && (mem ?? 0) < MEM_SOFT)
        return set(kind, s, s.limit + 1, "steady per attempt", m);
      s.window = [];
    },

    /** A read of this kind stalled or timed out, or the attempt failed in the worker itself. */
    trouble: (kind: JobKind, reason: string) => halve(kind, reason),

    /** The event loop stalled: every tuned kind halves (more attempts, more steering on the one thread). */
    stalled(ms: number) {
      for (const k of state.keys()) halve(k, `event loop stalled ${ms} ms`);
    },

    /** Memory use as a share of the container's limit (undefined: no limit known), and what runs now. */
    memory(share: number | undefined, running: Running[] = []) {
      mem = share;
      if (share !== undefined) learn(share, running);
      if ((mem ?? 0) >= MEM_HARD) for (const k of state.keys()) halve(k, `memory at ${memoryPct()} %`);
    },
    /** The newest memory reading in percent of the limit (sent with each claim, shown on the worker list). */
    memoryPct,

    /**
     * Whether one more attempt of a tuned kind fits in memory now: the newest reading, plus what the young attempts
     * will still take, plus this kind's estimate, stays under `MEM_SOFT`. While an attempt of a kind without an
     * estimate runs, no tuned kind starts: a fresh worker (whose first reading sees nothing running) takes one at a
     * time until the readings show what one holds, instead of every cap at once. Alone it always may (under
     * `MEM_HARD`), so a kind larger than the headroom still runs. No limit known: always.
     */
    room(kind: JobKind, running: Running[]) {
      if (mem === undefined || !state.has(kind)) return true;
      const tuned = running.filter((r) => state.has(r.kind));
      if (!tuned.length) return mem < MEM_HARD;
      if (tuned.some((r) => !est.has(r.kind))) return false;
      const e = est.get(kind);
      if (e === undefined) return mem < MEM_SOFT;
      return mem + sum(tuned.filter((r) => r.ageMs < WARM_MS)) + e <= MEM_SOFT;
    },
    /**
     * An attempt ended: a kind's first one that never got old enough to show still sets its estimate, if it did its
     * work (`done`): one that failed, was stopped or lost early held less than the next one will.
     */
    ended: (id: string, done = true) => (done ? settle(id) : void first.delete(id)),
  };
}

export type Tuner = ReturnType<typeof createTuner>;
