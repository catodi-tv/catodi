import { expect, test } from "bun:test";
import { medians, parseGfx, threadTicks } from "./jank.ts";

const OUT = `** Graphics info for pid 1234 [tv.catodi.app] **

Stats since: 123ns
Total frames rendered: 812
Janky frames: 97 (11.95%)
Janky frames (legacy): 120 (14.78%)
50th percentile: 9ms
90th percentile: 21ms
95th percentile: 32ms
99th percentile: 69ms
Number Missed Vsync: 30
Number High input latency: 2
Number Slow UI thread: 41
Number Slow bitmap uploads: 3
Number Slow issue draw commands: 12
Number Frame deadline missed: 88
`;

test("parseGfx reads the app-wide frame stats", () => {
  expect(parseGfx(OUT)).toEqual({
    frames: 812,
    jankyPct: 11.95,
    p50: 9,
    p90: 21,
    p95: 32,
    p99: 69,
    slowUi: 41,
    slowBitmap: 3,
    slowDraw: 12,
    deadlineMissed: 88,
  });
});

test("a missing line reads 0, never NaN", () => {
  expect(parseGfx("nothing").frames).toBe(0);
});

test("medians are field-wise", () => {
  const a = parseGfx(OUT);
  const m = medians([a, { ...a, p50: 30, jankyPct: 1 }, { ...a, p50: 5, jankyPct: 50 }]);
  expect(m.p50).toBe(9);
  expect(m.jankyPct).toBe(11.95);
});

test("threadTicks sums utime and stime per thread name, names with spaces included", () => {
  const stat = [
    "5568 (tv.catodi.app) S 300 300 0 0 -1 4194624 1 0 0 0 283 52 0 0",
    "5601 (mqt_v_js) S 300 300 0 0 -1 4194624 1 0 0 0 86 8 0 0",
    "5602 (binder:5568 2) S 300 300 0 0 -1 4194624 1 0 0 0 5 2 0 0",
  ].join("\n");
  expect(threadTicks(stat)).toEqual({ "tv.catodi.app": 335, mqt_v_js: 94, "binder:5568 2": 7 });
});
