// Generated test audio at RATE, mono s16: music-like (a few tones that change every quarter to half second, over a
// little noise), the same for the same seed. Tests only (here and in the worker's fixture episodes).
import { RATE } from "./index.ts";

/** mulberry32: a small seeded PRNG. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function music(seed: number, seconds: number, rate = RATE): Int16Array {
  const r = rng(seed);
  const out = new Int16Array(Math.round(seconds * rate));
  let i = 0;
  while (i < out.length) {
    const len = Math.round((0.25 + r() * 0.25) * rate);
    const tones = [0, 1, 2].map(() => ({ f: 200 + r() * 1800, a: 0.05 + r() * 0.2, p: r() * 6.28 }));
    for (let k = 0; k < len && i < out.length; k++, i++) {
      let x = (r() - 0.5) * 0.02;
      for (const t of tones) x += t.a * Math.sin(t.p + (2 * Math.PI * t.f * k) / rate);
      out[i] = Math.round(Math.max(-1, Math.min(1, x)) * 32767);
    }
  }
  return out;
}

export const silence = (seconds: number, rate = RATE) => new Int16Array(Math.round(seconds * rate));
