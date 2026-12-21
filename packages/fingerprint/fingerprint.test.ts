import { expect, test } from "bun:test";
import { FRAME, fingerprint, frameMs, HOP, RATE, shared } from "./index.ts";
import { music, silence } from "./testkit.ts";

const join = (...parts: Int16Array[]) => {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const MIN = Math.round((15 * RATE) / HOP);

test("frame times sit at the frame's middle", () => {
  expect(frameMs(0)).toBeCloseTo((FRAME / 2 / RATE) * 1000, 6);
  expect(frameMs(10) - frameMs(9)).toBeCloseTo((HOP / RATE) * 1000, 6);
  expect(fingerprint(new Int16Array(FRAME - 1))).toEqual([]);
});

test("a shared intro at offsets off the frame grid is found in both, within half a second", () => {
  const intro = music(7, 40);
  // Cold opens of 7.3 s and 21.77 s: neither a multiple of the 46 ms hop.
  const a = fingerprint(join(music(1, 7.3), intro, music(2, 60)));
  const b = fingerprint(join(music(3, 21.77), intro, music(4, 60)));
  const s = shared(a, b, MIN);
  expect(s).not.toBeNull();
  if (!s) return;
  expect(Math.abs(frameMs(s.a[0]) - 7300)).toBeLessThan(500);
  expect(Math.abs(frameMs(s.a[1]) - 47300)).toBeLessThan(500);
  expect(Math.abs(frameMs(s.b[0]) - 21770)).toBeLessThan(500);
  expect(Math.abs(frameMs(s.b[1]) - 61770)).toBeLessThan(500);
});

test("unrelated audio, silence and a stretch shorter than the minimum share nothing", () => {
  expect(shared(fingerprint(music(1, 60)), fingerprint(music(2, 60)), MIN)).toBeNull();
  // Silence hashes to 0, and 0 never matches.
  const quiet = fingerprint(silence(30));
  expect(quiet.every((h) => h === 0)).toBe(true);
  expect(
    shared(fingerprint(join(music(1, 5), silence(30))), fingerprint(join(music(2, 9), silence(30))), MIN),
  ).toBeNull();
  const short = music(9, 8);
  expect(
    shared(fingerprint(join(music(1, 5), short, music(2, 30))), fingerprint(join(short, music(3, 30))), MIN),
  ).toBeNull();
  expect(shared([], [], MIN)).toBeNull();
});

test("quieter and slightly noisy copies of the same intro still match", () => {
  const intro = music(7, 30);
  const softer = intro.map((x, i) => Math.round(x * 0.5 + (((i * 7919) % 601) - 300)));
  const s = shared(
    fingerprint(join(music(1, 3), intro)),
    fingerprint(join(music(2, 11), Int16Array.from(softer))),
    MIN,
  );
  expect(s?.frames ?? 0).toBeGreaterThan((25 * RATE) / HOP);
});
