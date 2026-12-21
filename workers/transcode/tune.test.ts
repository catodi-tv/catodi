// The self-tuning controller (spec.md "Self-tuning"): ramps up while the per-attempt rate holds and the kind is
// full, steps down when it falls, halves on trouble, holds in the band between (no flapping), stays in bounds.
import { expect, test } from "bun:test";
import { type Change, COOL_MS, createTuner, HOLD_MS, MEM_HARD, MEM_SOFT, SEEN_MS, WARM_MS, WINDOW } from "./tune.ts";

function tuner(cpus = 4) {
  let clock = 1_000_000;
  const changes: Change[] = [];
  const t = createTuner({ cpus, now: () => clock, onChange: (c) => changes.push(c) });
  /** One window of finished trickplay attempts at the current limit, each reading 10 MB in `ms`. */
  const window = (ms: number, full = true) => {
    clock += ms; // every attempt of the window started after the last change
    const n = Math.max(WINDOW, t.limit("trickplay") ?? 0);
    for (let i = 0; i < n; i++) t.sample("trickplay", { ms, bytes: 10_000_000, full });
  };
  return { t, changes, window, tick: (ms: number) => (clock += ms) };
}

test("starts at the old caps, never above twice the CPUs", () => {
  expect(tuner(4).t.limits()).toEqual({ trickplay: 2, keyframes: 8, fingerprint: 3 });
  expect(tuner(1).t.limits()).toEqual({ trickplay: 2, keyframes: 2, fingerprint: 2 });
  expect(createTuner({ cpus: 4, kinds: ["trickplay", "probe"] }).limits()).toEqual({ trickplay: 2 });
});

test("ramps up one step per window while the per-attempt rate holds, up to the ceiling", () => {
  const { t, changes, window } = tuner(4);
  for (let i = 0; i < 20; i++) window(3000);
  expect(t.limit("trickplay")).toBe(8);
  expect(changes.map((c) => c.to)).toEqual([3, 4, 5, 6, 7, 8]);
  expect(changes[0]).toMatchObject({ kind: "trickplay", from: 2, to: 3, reason: "steady per attempt", samples: 6 });
});

test("does not grow while the kind is not kept full: no evidence more would help", () => {
  const { t, window } = tuner();
  for (let i = 0; i < 5; i++) window(3000, false);
  expect(t.limit("trickplay")).toBe(2);
});

test("a level where each attempt gets markedly slower steps back, and stays there for HOLD_MS", () => {
  const { t, changes, window, tick } = tuner();
  window(3000); // 2 → 3
  window(3000); // 3 → 4
  window(7000); // 4: each attempt takes over twice as long → back to 3
  expect(t.limit("trickplay")).toBe(3);
  expect(changes.at(-1)).toMatchObject({ from: 4, to: 3, reason: "slower per attempt" });
  // Fine again at 3, but no step up before the hold ends: no 3 → 4 → 3 → 4 flapping.
  for (let i = 0; i < 5; i++) window(3000);
  expect(t.limit("trickplay")).toBe(3);
  tick(HOLD_MS);
  window(3000);
  expect(t.limit("trickplay")).toBe(4);
});

test("between the two thresholds the level holds (hysteresis)", () => {
  const { t, window } = tuner();
  window(3000); // 2 → 3
  for (let i = 0; i < 10; i++) window(4500); // two thirds of the reference rate: neither grow nor shrink
  expect(t.limit("trickplay")).toBe(3);
});

test("bytes per second, not time, is the rate: a bigger file taking longer is no slowdown", () => {
  const { t, tick } = tuner();
  tick(3000);
  for (let i = 0; i < WINDOW; i++) t.sample("trickplay", { ms: 3000, bytes: 10_000_000, full: true });
  tick(9000);
  for (let i = 0; i < WINDOW; i++) t.sample("trickplay", { ms: 9000, bytes: 30_000_000, full: true });
  expect(t.limit("trickplay")).toBe(4);
});

test("trouble halves the kind once per cool-down, never below 1", () => {
  const { t, changes, window, tick } = tuner();
  for (let i = 0; i < 6; i++) window(3000);
  expect(t.limit("trickplay")).toBe(8);
  t.trouble("trickplay", "read timed out");
  t.trouble("trickplay", "read timed out"); // the same episode
  expect(t.limit("trickplay")).toBe(4);
  tick(COOL_MS);
  t.trouble("trickplay", "read timed out");
  tick(COOL_MS);
  t.trouble("trickplay", "read timed out");
  tick(COOL_MS);
  t.trouble("trickplay", "read timed out");
  expect(t.limit("trickplay")).toBe(1);
  expect(changes.at(-1)).toMatchObject({ from: 2, to: 1, reason: "read timed out" });
  expect(t.limit("keyframes")).toBe(8); // other kinds untouched
});

test("an event-loop stall halves every tuned kind", () => {
  const { t } = tuner();
  t.stalled(900);
  expect(t.limits()).toEqual({ trickplay: 1, keyframes: 4, fingerprint: 2 });
});

test("memory near the limit stops growth; at the hard mark it halves", () => {
  const { t, window } = tuner();
  t.memory(MEM_SOFT + 0.01);
  for (let i = 0; i < 5; i++) window(3000);
  expect(t.limit("trickplay")).toBe(2);
  t.memory(MEM_HARD);
  expect(t.limits()).toEqual({ trickplay: 1, keyframes: 4, fingerprint: 2 });
  t.memory(undefined); // no limit known: as if there were room
  expect(t.limit("trickplay")).toBe(1);
});

// Staging, 28 Nov: a fresh worker took three trickplay attempts at once (a 4K one holds about 450 MB, the container
// 2 GB), read 91 % five seconds later and was killed before the halving mattered.
test("a fresh worker takes one tuned attempt at a time until a reading shows what one holds", () => {
  const { t } = tuner();
  const run = (id: string, kind: "trickplay" | "fingerprint" | "keyframes", ageMs: number) => ({ id, kind, ageMs });
  t.memory(0.01, []); // at start: the worker alone
  expect(t.room("trickplay", [])).toBe(true);
  // One claimed, not yet seen in a reading: no tuned kind starts beside it; untuned ones (probe) do.
  const young = [run("a", "trickplay", 100)];
  t.memory(0.02, young);
  expect(["trickplay", "fingerprint", "keyframes"].map((k) => t.room(k as "trickplay", young))).toEqual([
    false,
    false,
    false,
  ]);
  expect(t.room("probe", young)).toBe(true);
  // Warm, it reads 23 % over the base: that is one trickplay attempt.
  const warm = [run("a", "trickplay", WARM_MS)];
  t.memory(0.24, warm);
  // A second fits (24 + 23 = 47 %), and a third beside a young second (24 + 23 + 23 = 70 %), not a fourth.
  expect(t.room("trickplay", warm)).toBe(true);
  const two = [...warm, run("b", "trickplay", 10)];
  expect(t.room("trickplay", two)).toBe(true);
  expect(t.room("trickplay", [...two, run("c", "trickplay", 10)])).toBe(false);
  // fingerprint has no estimate yet: it may start (one at a time), and holds the rest back while it is unknown.
  expect(t.room("fingerprint", two)).toBe(true);
  const fp = [...two, run("f", "fingerprint", SEEN_MS)];
  t.memory(0.5, fp);
  expect(t.room("trickplay", fp)).toBe(false);
  // Its attempt ends before it is warm: what the readings saw it hold beside the known ones is its estimate.
  // (50 - 1 - 2 × 23 = 3 %): with both trickplay attempts warm another fits (50 + 3).
  t.ended("f");
  expect(t.room("fingerprint", [...warm, run("b", "trickplay", WARM_MS)])).toBe(true);
});

// Review, 28 Nov: the supervisor reads right after each claim, so a first attempt that ended before the next reading
// (a missing file failing at once, a stop, a 4K trailer) taught 1 % and the next claims took the whole cap again.
test("a first attempt teaches nothing from a reading at its start, nor when it did not do its work", () => {
  const { t } = tuner();
  const run = (id: string, ageMs: number) => ({ id, kind: "trickplay" as const, ageMs });
  t.memory(0.01, []);
  // Seen only just after its claim, then done: still unknown, so the next one runs alone again.
  t.memory(0.01, [run("a", 5)]);
  t.ended("a");
  expect(t.room("trickplay", [run("b", 10)])).toBe(false);
  // Seen at 1 s holding 20 %, then failed: unknown still.
  t.memory(0.21, [run("b", SEEN_MS)]);
  t.ended("b", false);
  expect(t.room("trickplay", [run("c", 10)])).toBe(false);
  // Seen at 1 s holding 20 %, then done: that is its estimate (1 + 20 + 20 + 20 ≤ 75, a fourth not).
  t.memory(0.21, [run("c", SEEN_MS)]);
  t.ended("c");
  t.memory(0.01, []);
  expect(t.room("trickplay", [run("d", 10), run("e", 10)])).toBe(true);
  expect(t.room("trickplay", [run("d", 10), run("e", 10), run("f", 10)])).toBe(false);
});

test("the estimates follow the readings: up at once, down halfway and only with every attempt warm", () => {
  const { t } = tuner();
  const run = (id: string, ageMs: number) => ({ id, kind: "trickplay" as const, ageMs });
  t.memory(0, []);
  t.memory(0.1, [run("a", WARM_MS)]); // one holds 10 %
  // Two warm ones read 60 %: each holds 30 % now, so a third does not fit (60 + 30 > 75).
  const two = [run("a", WARM_MS), run("b", WARM_MS)];
  t.memory(0.6, two);
  expect(t.room("trickplay", two)).toBe(false);
  // A young one beside them says nothing about less: still held at 30 %.
  t.memory(0.2, [...two, run("c", 10)]);
  expect(t.room("trickplay", two)).toBe(true); // 20 + 30 ≤ 75: the reading itself is low now
  // All warm at 20 %: each holds 10 % against 30 % predicted, so halfway down to 20 %: one young beside them still
  // fits (20 + 20 + 20), two do not (20 + 40 + 20); all the way down to 10 % both would.
  t.memory(0.2, two);
  expect(t.room("trickplay", [...two, run("c", 10)])).toBe(true);
  expect(t.room("trickplay", [...two, run("c", 10), run("d", 10)])).toBe(false);
});

test("without a memory limit the room check never holds anything back", () => {
  const { t } = tuner();
  t.memory(undefined, []);
  expect(t.room("trickplay", [{ id: "a", kind: "trickplay", ageMs: 0 }])).toBe(true);
});

test("the memory share rides on every change and is there to send with claims", () => {
  const { t, changes } = tuner();
  expect(t.memoryPct()).toBeUndefined();
  t.memory(0.953);
  expect(t.memoryPct()).toBe(95);
  expect(changes.at(-1)).toMatchObject({ reason: "memory at 95 %", memoryPct: 95 });
});

test("at the floor the reference follows what one attempt gets today, so a slower NAS does not pin it there", () => {
  const { t, window, tick } = tuner();
  window(3000); // ref ~3.3 MB/s, 2 → 3
  window(9000); // 3: a third of it → 2
  window(9000); // 2 → 1
  expect(t.limit("trickplay")).toBe(1);
  tick(HOLD_MS);
  // Alone at 9 s: the reference moves halfway toward it each window, until 9 s is "steady" and it grows again.
  for (let i = 0; i < 4; i++) window(9000);
  expect(t.limit("trickplay")).toBe(2);
});

test("a trickplay sample without bytes is dropped, not mixed in as attempts per second", () => {
  const { t, window } = tuner();
  window(3000); // 2 → 3, ref ~3.3 MB/s
  // Four of six read nothing (or reported NaN): as attempts per second they would sit a million times under the ref.
  for (let i = 0; i < 4; i++) t.sample("trickplay", { ms: 3000, bytes: i % 2 ? 0 : Number.NaN, full: true });
  for (let i = 0; i < 2; i++) t.sample("trickplay", { ms: 3000, bytes: 10_000_000, full: true });
  expect(t.limit("trickplay")).toBe(3);
});

test("keyframes are rated per attempt, not by index bytes: a run of MP4s with big sample tables is no speed-up", () => {
  const { t, changes, tick } = tuner(8);
  const run = (bytes: number) => {
    tick(1000);
    const n = Math.max(WINDOW, t.limit("keyframes") ?? 0);
    for (let i = 0; i < n; i++) t.sample("keyframes", { ms: 1000, bytes, full: true });
  };
  run(20_000); // MKV Cues: the reference, 8 → 9
  run(2_000_000); // MP4 sample tables, same time: same rate, 9 → 10
  run(20_000); // back to MKV: as bytes per second this would be a hundredth of the reference → a step down
  expect(changes.filter((c) => c.kind === "keyframes").map((c) => c.to)).toEqual([9, 10, 11]);
});

test("a window that was not kept full neither sets nor raises the reference", () => {
  const { t, window } = tuner();
  window(1000, false); // the queue ran dry: one at a time, each fast; no reference yet
  window(3000); // the first full window sets it: 2 → 3
  window(1000, false); // fast again with fewer at once: must not lift the reference
  window(3000); // the same full rate as before: holds or grows, never steps back
  expect(t.limit("trickplay")).toBe(4);
});

// Staging, 28 Nov 03:28: trickplay 1 → 2 at :03 and 2 → 3 at :11. The second verdict came from attempts that had
// started before the first step: they say nothing about the new level.
test("a verdict counts only attempts that started at the current level", () => {
  const { t, changes, tick } = tuner();
  t.stalled(900); // trickplay 2 → 1
  tick(HOLD_MS);
  const at = (n: number, ms: number) => {
    for (let i = 0; i < n; i++) t.sample("trickplay", { ms, bytes: ms * 10_000, full: true });
  };
  tick(3000);
  at(WINDOW, 3000); // 1 → 2
  expect(t.limit("trickplay")).toBe(2);
  tick(1000);
  at(WINDOW, 3000); // finished 1 s after the step, 3 s long: started at 1, not at 2
  expect(t.limit("trickplay")).toBe(2);
  tick(3000);
  at(WINDOW, 3000); // started after it: a real verdict at 2
  expect(t.limit("trickplay")).toBe(3);
  expect(changes.filter((c) => c.reason === "steady per attempt")).toHaveLength(2);
});

// Staging, 28 Nov 03:22–03:29 (bytes per second): at the floor the reference was replaced by each window's rate,
// 4.8 M → 3.0 M → 10.0 M from one lucky window, then a normal 5.7 M at 3 looked "slower" and it fell back to 1.
test("at the floor the reference moves halfway, so one lucky window does not double it", () => {
  const { t, changes, tick } = tuner();
  const win = (rate: number) => {
    tick(10_000);
    const n = Math.max(WINDOW, t.limit("trickplay") ?? 0);
    for (let i = 0; i < n; i++) t.sample("trickplay", { ms: 1000, bytes: rate, full: true });
  };
  win(4_809_498); // the reference, 2 → 3
  t.stalled(900); // 3 → 2
  tick(COOL_MS);
  t.stalled(900); // 2 → 1
  win(2_985_680); // alone today: the reference moves toward it
  tick(HOLD_MS);
  win(10_046_036); // 1 → 2
  win(11_356_185); // 2 → 3
  win(5_675_021); // a normal window at 3: within the band, it holds
  expect(t.limit("trickplay")).toBe(3);
  expect(changes.at(-1)).toMatchObject({ from: 2, to: 3 });
});

// Staging, 28 Nov 03:15–03:33: fingerprint attempts took 2.5 to 91 s (a 300 s head window of a remux reads ten
// times the bytes of an episode's), and as attempts per second the kind went 2 → 1 → 2 → 1 → 2 → 3 → 4 → 3 → 2 on
// that mix alone, logged as rate 0 / ref 0. Its rate is bytes per second, like trickplay's.
test("fingerprint is rated in bytes per second: big and small files mixed are no slowdown", () => {
  const { t, changes, tick } = tuner();
  const mixed = () => {
    tick(100_000);
    const n = Math.max(WINDOW, t.limit("fingerprint") ?? 0);
    for (let i = 0; i < n; i++) {
      const big = i % 2 === 1 || (i > 2 && i % 3 === 0);
      t.sample(
        "fingerprint",
        big ? { ms: 50_000, bytes: 2_000_000_000, full: true } : { ms: 4000, bytes: 160_000_000, full: true },
      );
    }
  };
  mixed(); // the reference, 3 → 4
  for (let i = 0; i < 4; i++) mixed();
  expect(changes.filter((c) => c.kind === "fingerprint" && c.reason === "slower per attempt")).toEqual([]);
  // A fingerprint sample without bytes has no rate: dropped.
  for (let i = 0; i < 20; i++) t.sample("fingerprint", { ms: 90_000, full: true });
  expect(changes.filter((c) => c.reason === "slower per attempt")).toEqual([]);
  expect(changes.find((c) => c.kind === "fingerprint")?.rate).toBe(40_000_000);
});

test("the log line keeps a small rate readable instead of rounding it to 0", () => {
  const { t, changes, tick } = tuner(8);
  tick(20_000);
  for (let i = 0; i < 8; i++) t.sample("keyframes", { ms: 20_000, full: true });
  expect(changes[0]).toMatchObject({ kind: "keyframes", rate: 0.05, ref: 0.05 });
});
