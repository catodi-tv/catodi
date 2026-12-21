import { expect, test } from "bun:test";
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
import { nextIndex, type Queue } from "./queue.ts";

const el = (src = "") => ({
  src,
  preload: "none",
  error: null as unknown,
  readyState: 4,
  loads: 0,
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  },
  load() {
    this.loads++;
  },
});

test("the spare holding the next item takes over and the playing element becomes the spare", () => {
  const a = el("http://s/t/one.flac");
  const b = el();
  const audio = { current: a };
  const spare = { current: b };
  preload(b, "http://s/t/two.flac");
  expect(b.preload).toBe("auto");
  expect(handOver(audio, spare, "k2", "k2")).toBe(b);
  expect(audio.current).toBe(b);
  expect(spare.current).toBe(a);
  // The old element plays out its last milliseconds: its source stays until the next preload.
  expect(a.src).toBe("http://s/t/one.flac");
  preload(spare.current, "http://s/t/three.flac");
  expect(a.src).toBe("http://s/t/three.flac");
});

test("no handover when the spare waits for another item, holds nothing, or there is no spare", () => {
  const a = el("one");
  const b = el("two");
  expect(handOver({ current: a }, { current: b }, "k2", "k3")).toBeNull();
  expect(handOver({ current: a }, { current: b }, null, "k3")).toBeNull();
  expect(handOver({ current: a }, { current: el() }, "k2", "k2")).toBeNull();
  const audio = { current: a };
  expect(handOver(audio, { current: null }, "k2", "k2")).toBeNull();
  expect(audio.current).toBe(a);
});

test("a spare that failed or has no data yet is not handed over", () => {
  const a = el("one");
  const broken = { ...el("two"), error: { code: 4 } };
  const loading = { ...el("two"), readyState: 1 };
  const audio = { current: a };
  expect(handOver(audio, { current: broken }, "k2", "k2")).toBeNull();
  expect(handOver(audio, { current: loading }, "k2", "k2")).toBeNull();
  expect(audio.current).toBe(a);
});

test("a refused play swaps back and empties the spare, unless something moved on meanwhile", () => {
  const a = el("one");
  const b = el("two");
  const audio = { current: a };
  const spare = { current: b };
  expect(handOver(audio, spare, "k2", "k2")).toBe(b);
  expect(swapBack(audio, spare, b)).toBe(true);
  expect(audio.current).toBe(a);
  expect(spare.current).toBe(b);
  expect(b.src).toBe("");
  // Already swapped back (or another handover since): nothing changes.
  expect(swapBack(audio, spare, b)).toBe(false);
  expect(audio.current).toBe(a);
});

test("emptying the spare stops its download; an empty or missing spare is left alone", () => {
  const b = el("two");
  preload(b, null);
  expect(b.src).toBe("");
  expect(b.loads).toBe(1);
  preload(b, null);
  expect(b.loads).toBe(1);
  preload(null, "x");
});

test("levelling only turns down", () => {
  expect(gainFactor(null)).toBe(1);
  expect(gainFactor(6)).toBe(1);
  expect(gainFactor(-20)).toBeCloseTo(0.1);
});

const tr = (id: string, albumId: string, discNumber: number, trackNumber: number | null, durationMs = 240_000) => ({
  id,
  albumId,
  discNumber,
  trackNumber,
  durationMs,
});

test("MU-1: no crossfade within a gapless album: the next number, or the next disc's first", () => {
  expect(crossfadeMs(6, tr("tr_1", "al_a", 1, 3), tr("tr_2", "al_a", 1, 4))).toBe(0);
  expect(crossfadeMs(6, tr("tr_1", "al_a", 1, 12), tr("tr_2", "al_a", 2, 1))).toBe(0);
  // Unknown numbers on the same album: kept gapless, to be safe.
  expect(crossfadeMs(6, tr("tr_1", "al_a", 1, null), tr("tr_2", "al_a", 1, 4))).toBe(0);
  // The same album out of order (shuffle), and another album: the fade.
  expect(crossfadeMs(6, tr("tr_1", "al_a", 1, 3), tr("tr_2", "al_a", 1, 7))).toBe(6000);
  expect(crossfadeMs(6, tr("tr_1", "al_a", 1, 3), tr("tr_2", "al_b", 1, 4))).toBe(6000);
});

test("MU-1: off, an episode, or a short track: no fade, or at most half of either track", () => {
  expect(crossfadeMs(0, tr("tr_1", "al_a", 1, 1), tr("tr_2", "al_b", 1, 1))).toBe(0);
  expect(crossfadeMs(12, tr("ep_1", "al_a", 1, 1), tr("tr_2", "al_b", 1, 1))).toBe(0);
  expect(crossfadeMs(12, tr("tr_1", "al_a", 1, 1), tr("ep_2", "al_b", 1, 1))).toBe(0);
  expect(crossfadeMs(12, tr("tr_1", "al_a", 1, 1, 10_000), tr("tr_2", "al_b", 1, 1))).toBe(5000);
  expect(crossfadeMs(12, tr("tr_1", "al_a", 1, 1), tr("tr_2", "al_b", 1, 1, 8_000))).toBe(4000);
});

test("the handover is planned from 0.5 s before it: at the end (gapless) or the fade's length before it", () => {
  expect(handoverPlan(800, 0)).toBeNull();
  expect(handoverPlan(420, 0)).toEqual({ inMs: 420, fadeMs: 0 });
  expect(handoverPlan(6800, 6000)).toBeNull();
  expect(handoverPlan(6400, 6000)).toEqual({ inMs: 400, fadeMs: 6000 });
  // A seek into the last seconds: the fade starts now and fits what is left.
  expect(handoverPlan(2000, 6000)).toEqual({ inMs: 0, fadeMs: 2000 });
  expect(handoverPlan(Number.NaN, 0)).toBeNull();
  expect(handoverPlan(-5, 0)).toBeNull();
});

test("a crossfade's volumes on an injected clock: equal power, from all old to all new", () => {
  const steps = [0, 1500, 3000, 4500, 6000, 9000].map((ms) => fadeGains(ms, 6000));
  expect(steps[0]).toEqual({ out: 1, in: 0 });
  expect(steps[4]?.in).toBe(1);
  expect(steps[4]?.out).toBe(0);
  expect(steps[5]).toEqual(steps[4] as { out: number; in: number });
  for (const g of steps) expect(g.out ** 2 + g.in ** 2).toBeCloseTo(1, 9);
  // Half way both play at -3 dB, not -6: no dip in the middle.
  expect(steps[2]?.in).toBeCloseTo(Math.SQRT1_2, 9);
  for (let i = 1; i < steps.length; i++) expect(steps[i]?.in ?? 0).toBeGreaterThanOrEqual(steps[i - 1]?.in ?? 0);
  expect(fadeGains(0, 0)).toEqual({ out: 0, in: 1 });
});

// Android with the screen off may run no React render between two handovers (staging, 10 Dec 2026: the music stopped
// two songs after locking the phone). Each handover moves the queue on and warms the item after it from the player's
// own event, so the queue keeps going on handovers alone, past the end with repeat.
test("handovers alone keep the queue going: each warms the item after the new current", () => {
  const items = ["a", "b", "c"].map((id) => ({ key: `k-${id}`, track: { id }, origin: "context" as const }));
  let q: Queue<{ id: string }> = { items, at: 0, shuffle: false, repeat: "all", context: null, plain: null };
  const audio = { current: el("a") };
  const spare = { current: el() };
  let waiting = items[nextToWarm(q) ?? -1]?.key ?? null;
  preload(spare.current, `${waiting}.flac`);
  const played = [q.items[q.at]?.track.id];
  for (let i = 0; i < 7; i++) {
    const n = nextIndex(q, true) as number;
    expect(handOver(audio, spare, waiting, items[n]?.key ?? "")).not.toBeNull();
    q = { ...q, at: n };
    played.push(q.items[q.at]?.track.id);
    const w = nextToWarm(q);
    waiting = w === null ? null : (items[w]?.key ?? null);
    preload(spare.current, `${waiting}.flac`);
  }
  expect(played).toEqual(["a", "b", "c", "a", "b", "c", "a", "b"]);
});

test("nothing to warm at the queue's end, for a single repeated item or for an episode", () => {
  const item = (id: string) => ({ key: `k-${id}`, track: { id }, origin: "context" as const });
  const q = (ids: string[], at: number, repeat: "off" | "all" = "off"): Queue<{ id: string }> => ({
    items: ids.map(item),
    at,
    shuffle: false,
    repeat,
    context: null,
    plain: null,
  });
  expect(nextToWarm(q(["a", "b"], 0))).toBe(1);
  expect(nextToWarm(q(["a", "b"], 1))).toBeNull();
  expect(nextToWarm(q(["a"], 0, "all"))).toBeNull();
  expect(nextToWarm(q(["a", "ep_1"], 0))).toBeNull();
});

// MUSIC-54: with gapless off (or a spare that failed) there is nothing to hand over, so a track's end loads the next
// item from the player's own event. Two ends with no render between them each load the next item; the render that
// comes at unlock loads nothing again.
test("gapless off: each end loads the next item from the event, the later render loads nothing", () => {
  const items = ["a", "b", "c"].map((id) => ({ key: `k-${id}`, track: { id }, origin: "context" as const }));
  let q: Queue<{ id: string }> = { items, at: 0, shuffle: false, repeat: "off", context: null, plain: null };
  const audio = { current: el("a") };
  const spare = { current: el() };
  const loader = loads();
  const started: string[] = [];
  const jobs: { key: string; gone: boolean }[] = [];
  // The player's `ended`: no handover (nothing warmed), so the next item loads at once.
  const ended = () => {
    const n = nextIndex(q, true);
    const it = n === null ? undefined : items[n];
    if (n === null || !it) return false;
    expect(handOver(audio, spare, null, it.key)).toBeNull();
    q = { ...q, at: n };
    started.push(it.key);
    jobs.push(loader.start(it.key));
    return true;
  };
  expect(ended()).toBe(true);
  expect(ended()).toBe(true);
  expect(started).toEqual(["k-b", "k-c"]);
  // b's answer came too late: c took over, b's is dropped.
  expect(jobs[0]?.gone).toBe(true);
  expect(jobs[1]?.gone).toBe(false);
  // The render at unlock: the current item is already on its way.
  expect(loader.busy(items[q.at]?.key ?? "")).toBe(true);
  loader.done(jobs[1] as { key: string });
  expect(loader.busy("k-c")).toBe(false);
  // The queue's end with repeat off: nothing more loads.
  expect(ended()).toBe(false);
  // A stop (no item, a cast) drops the load under way.
  const job = loader.start("k-a");
  loader.drop();
  expect(job.gone).toBe(true);
  expect(loader.busy("k-a")).toBe(false);
});

/** A fake clock: `go(ms)` moves time and runs the timers due. */
function fakeClock() {
  let t = 0;
  let timers: { at: number; f: () => void; id: number }[] = [];
  let ids = 0;
  const clock = {
    now: () => t,
    set: ((f: () => void, ms: number) => {
      timers.push({ at: t + ms, f, id: ++ids });
      return ids;
    }) as unknown as typeof setTimeout,
    clear: ((id: number) => {
      timers = timers.filter((x) => x.id !== id);
    }) as unknown as typeof clearTimeout,
  };
  const go = (ms: number) => {
    t += ms;
    for (const x of timers.filter((x) => x.at <= t)) {
      timers = timers.filter((y) => y !== x);
      x.f();
    }
  };
  return { clock, go, pending: () => timers.length };
}

test("a failed stream request is asked again after 1, 2, 4 s while it is still wanted, then stops when done", () => {
  const { clock, go } = fakeClock();
  const runs: string[] = [];
  const r = retries(
    (k) => runs.push(k),
    () => true,
    clock,
  );
  r.failed("a");
  go(999);
  expect(runs).toEqual([]);
  go(1);
  expect(runs).toEqual(["a"]);
  r.failed("a");
  go(1999);
  r.now(); // the network is back: at once
  expect(runs).toEqual(["a", "a"]);
  go(5000); // in flight: nothing more until its answer
  expect(runs).toEqual(["a", "a"]);
  r.failed("a");
  go(4000);
  expect(runs).toEqual(["a", "a", "a"]);
  r.done("a");
  go(60_000);
  r.now();
  expect(runs.length).toBe(3);
});

test("a retry is dropped once the queue moved on", () => {
  const { clock, go, pending } = fakeClock();
  let want = "a";
  const runs: string[] = [];
  const r = retries(
    (k) => runs.push(k),
    (k) => k === want,
    clock,
  );
  r.failed("a");
  want = "b";
  go(1000);
  expect(runs).toEqual([]);
  r.now();
  expect(runs).toEqual([]);
  expect(pending()).toBe(0);
});

test("MUS-12: an unreachable stream is tried again with backoff until it plays, never given up", () => {
  const { clock, go } = fakeClock();
  // A fake audio element: its source fails while the server is out of reach, plays once it answers.
  let up = false;
  let paused = true;
  let wants = true;
  const at: number[] = [];
  let t = 0;
  const r = retries(
    (k) => {
      at.push(t);
      // The stream request answers (the API is up); the bytes fail or play.
      if (up) paused = false;
      else r.failed(k);
    },
    () => wants && paused,
    { ...clock, now: () => t },
  );
  const step = (ms: number) => {
    for (let i = 0; i < ms / 500; i++) {
      t += 500;
      go(500);
    }
  };
  r.failed("a");
  step(60_000);
  // 1, 2, 4, 8, then every 10 s: 1, 3, 7, 15, 25, 35, 45, 55 s.
  expect(at).toEqual([1000, 3000, 7000, 15_000, 25_000, 35_000, 45_000, 55_000]);
  step(10 * 60_000);
  expect(at.length).toBe(68); // still trying after ten minutes
  // The network is back (`online`): at once, not at the next 10 s.
  up = true;
  t += 2000;
  go(2000);
  const n = at.length;
  r.now();
  expect(at.length).toBe(n + 1);
  expect(paused).toBe(false);
  r.done("a");
  step(60_000);
  expect(at.length).toBe(n + 1);
  // Paused by the person meanwhile: a waiting retry is dropped.
  wants = false;
  r.failed("b");
  step(60_000);
  expect(at.length).toBe(n + 1);
});

test("MUS-12: a retry whose answer never comes is made again, not waited on for good", () => {
  const { clock, go } = fakeClock();
  const runs: string[] = [];
  const r = retries(
    (k) => runs.push(k), // the answer is dropped: neither done nor failed
    () => true,
    clock,
  );
  r.failed("a");
  go(1000);
  expect(runs).toEqual(["a"]);
  r.now(); // in flight: no second request at once
  expect(runs).toEqual(["a"]);
  go(15_000);
  expect(runs).toEqual(["a", "a"]);
});

test("a due retry runs from a position update when no timer fires (Android, screen off)", () => {
  const { clock } = fakeClock();
  let t = 0;
  const runs: string[] = [];
  const r = retries(
    (k) => runs.push(k),
    () => true,
    { ...clock, now: () => t, set: (() => 0) as unknown as typeof setTimeout },
  );
  r.failed("a");
  t = 500;
  r.tick();
  expect(runs).toEqual([]);
  t = 1000;
  r.tick();
  r.tick();
  expect(runs).toEqual(["a"]);
});

test("MUS-14: a crossfade turned on while the next track waits fades that very transition", () => {
  const q: Queue<ReturnType<typeof tr>> = {
    items: [
      { key: "qi_1", track: tr("tr_1", "al_a", 1, 3), origin: "context" },
      { key: "qi_2", track: tr("tr_2", "al_b", 1, 4), origin: "context" },
    ],
    at: 0,
    shuffle: false,
    repeat: "off",
    context: null,
    plain: null,
  };
  // Warmed gapless (crossfade off), then 3 s set: the waiting track takes it.
  expect(replan(q, { key: "qi_2" }, { gapless: true, crossfade: 3 })).toEqual({ fadeMs: 3000 });
  // Turned off again: gapless, no fade.
  expect(replan(q, { key: "qi_2" }, { gapless: true, crossfade: 0 })).toEqual({ fadeMs: 0 });
  // Neither wanted any more: the waiting track is let go.
  expect(replan(q, { key: "qi_2" }, { gapless: false, crossfade: 0 })).toBe("drop");
  // Nothing waited (both off before): now asked for.
  expect(replan(q, null, { gapless: false, crossfade: 3 })).toBe("warm");
  expect(replan(q, null, { gapless: false, crossfade: 0 })).toBeNull();
  // The last item: nothing follows.
  expect(replan({ ...q, at: 1 }, null, { gapless: true, crossfade: 3 })).toBeNull();
});
