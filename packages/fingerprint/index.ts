// Audio fingerprints and the search for a stretch two of them share (intro and credits markers, W6.11). Written from
// the public description of the band-energy hash in Haitsma and Kalker, "A Highly Robust Audio Fingerprinting
// System" (ISMIR 2002): per frame, the energy of 33 log-spaced bands between 300 and 2000 Hz; bit m is the sign of
// the energy difference between bands m and m+1, minus the same difference one frame earlier. Pure: PCM in, hashes
// out; the worker decodes the audio (ffmpeg, mono s16le at RATE) and the server compares.

/** Sample rate the worker decodes to, mono. */
export const RATE = 5512;
/** Samples per frame (0.37 s) and between frame starts (46 ms; a stretch never lines up with the grid exactly). */
export const FRAME = 2048;
export const HOP = 256;
const BANDS = 33;
const LOW_HZ = 300;
const HIGH_HZ = 2000;
/** Frames quieter than this (RMS of full scale, about -60 dBFS) hash to 0, which never matches: silence is not a match. */
const SILENT = 0.001;

/** Where frame `i`'s middle sits, in ms from the start of the decoded audio. */
export const frameMs = (i: number) => ((i * HOP + FRAME / 2) / RATE) * 1000;

// Bit-reversal order and twiddles for the radix-2 FFT, built once.
const LOG2 = Math.log2(FRAME);
const REV = new Uint16Array(FRAME);
for (let i = 0; i < FRAME; i++) {
  let r = 0;
  for (let b = 0; b < LOG2; b++) r |= ((i >> b) & 1) << (LOG2 - 1 - b);
  REV[i] = r;
}
const COS = new Float64Array(FRAME / 2);
const SIN = new Float64Array(FRAME / 2);
for (let i = 0; i < FRAME / 2; i++) {
  COS[i] = Math.cos((2 * Math.PI * i) / FRAME);
  SIN[i] = -Math.sin((2 * Math.PI * i) / FRAME);
}
const HANN = new Float64Array(FRAME);
for (let i = 0; i < FRAME; i++) HANN[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
/** FFT bin where each band edge starts; band b is bins [EDGE[b], EDGE[b + 1]). */
const EDGE = Array.from({ length: BANDS + 1 }, (_, b) =>
  Math.round(((LOW_HZ * (HIGH_HZ / LOW_HZ) ** (b / BANDS)) / RATE) * FRAME),
);

const at = (a: ArrayLike<number>, i: number) => a[i] as number;

function fft(re: Float64Array, im: Float64Array) {
  for (let i = 0; i < FRAME; i++) {
    const j = at(REV, i);
    if (j > i) {
      const t = at(re, i);
      re[i] = at(re, j);
      re[j] = t;
    }
  }
  im.fill(0);
  for (let size = 2; size <= FRAME; size *= 2) {
    const half = size / 2;
    const step = FRAME / size;
    for (let s = 0; s < FRAME; s += size) {
      for (let k = 0; k < half; k++) {
        const c = at(COS, k * step);
        const n = at(SIN, k * step);
        const a = s + k;
        const b = a + half;
        const tr = at(re, b) * c - at(im, b) * n;
        const ti = at(re, b) * n + at(im, b) * c;
        re[b] = at(re, a) - tr;
        im[b] = at(im, a) - ti;
        re[a] = at(re, a) + tr;
        im[a] = at(im, a) + ti;
      }
    }
  }
}

/** One 32-bit hash per frame (signed int32), 0 for a silent frame. Short input (under one frame) gives none. */
export function fingerprint(pcm: Int16Array): number[] {
  const out: number[] = [];
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  let prev = new Float64Array(BANDS);
  let energy = new Float64Array(BANDS);
  for (let start = 0; start + FRAME <= pcm.length; start += HOP) {
    let sq = 0;
    for (let i = 0; i < FRAME; i++) {
      const x = at(pcm, start + i) / 32768;
      sq += x * x;
      re[i] = x * at(HANN, i);
    }
    fft(re, im);
    for (let b = 0; b < BANDS; b++) {
      let e = 0;
      for (let k = at(EDGE, b); k < at(EDGE, b + 1); k++) e += at(re, k) ** 2 + at(im, k) ** 2;
      energy[b] = e;
    }
    let h = 0;
    for (let m = 0; m < BANDS - 1; m++) {
      const d = at(energy, m) - at(energy, m + 1) - (at(prev, m) - at(prev, m + 1));
      if (d > 0) h |= 1 << m;
    }
    // 0 is reserved for silence; a real frame that hashes to 0 becomes 1 (one bit off, still matches).
    out.push(Math.sqrt(sq / FRAME) < SILENT ? 0 : h || 1);
    [prev, energy] = [energy, prev];
  }
  return out;
}

const bits = (x: number) => {
  let v = x >>> 0;
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

/** Frames of the moving average that judges a match (about 1 s). */
const WINDOW = 21;
/** A frame matches when, averaged over WINDOW, fewer bits than this differ (bit error rate 0.35, as in the paper). */
const MAX_BITS = 0.35 * 32;
/** Index keys (16-bit halves) found more often than this in one print say nothing (silence-like, a steady tone). */
const COMMON = 24;

/** The stretch two prints share: frame ranges `[start, end]` (inclusive) in each, `frames` long. */
export type Shared = { a: [number, number]; b: [number, number]; frames: number };

/** The longest run at offset `d` (frame i of a against i + d of b) whose averaged bit errors stay under MAX_BITS. */
function runAt(a: readonly number[], b: readonly number[], d: number): Shared | null {
  const from = Math.max(0, -d);
  const to = Math.min(a.length, b.length - d);
  if (to - from < WINDOW) return null;
  const err = new Float64Array(to - from);
  for (let i = from; i < to; i++) {
    const x = at(a, i);
    const y = at(b, i + d);
    err[i - from] = x === 0 || y === 0 ? 32 : bits(x ^ y);
  }
  // Prefix sums: the window centred on k is [k - half, k + half], clamped to the overlap.
  const sum = new Float64Array(err.length + 1);
  for (let k = 0; k < err.length; k++) sum[k + 1] = at(sum, k) + at(err, k);
  const half = WINDOW >> 1;
  let best: [number, number] | null = null;
  let runStart = -1;
  for (let k = 0; k <= err.length; k++) {
    const lo = Math.max(0, k - half);
    const hi = Math.min(err.length, k + half + 1);
    const good = k < err.length && (at(sum, hi) - at(sum, lo)) / (hi - lo) < MAX_BITS;
    if (good && runStart < 0) runStart = k;
    if (!good && runStart >= 0) {
      if (!best || k - 1 - runStart > best[1] - best[0]) best = [runStart, k - 1];
      runStart = -1;
    }
  }
  if (!best) return null;
  const s = best[0] + from;
  const e = best[1] + from;
  return { a: [s, e], b: [s + d, e + d], frames: e - s + 1 };
}

/**
 * The longest stretch of audio prints `a` and `b` share, at least `minFrames` long, or null. Candidate offsets come
 * from votes of equal 16-bit hash halves (a few bits off still leaves one half intact), then each candidate and its
 * neighbours are checked frame by frame.
 */
export function shared(a: readonly number[], b: readonly number[], minFrames: number): Shared | null {
  const index = new Map<number, number[]>();
  const keys = (h: number) => [(h >>> 16) | 0x10000, h & 0xffff];
  b.forEach((h, j) => {
    if (h === 0) return;
    for (const k of keys(h)) {
      const list = index.get(k);
      if (!list) index.set(k, [j]);
      else if (list.length <= COMMON) list.push(j);
    }
  });
  const votes = new Int32Array(a.length + b.length);
  a.forEach((h, i) => {
    if (h === 0) return;
    for (const k of keys(h)) {
      const list = index.get(k);
      if (list && list.length <= COMMON)
        for (const j of list) votes[j - i + a.length] = at(votes, j - i + a.length) + 1;
    }
  });
  // The three best offsets, each with its neighbours (a stretch between two grid steps splits its votes).
  const ranked = [...votes.keys()].filter((o) => at(votes, o) >= 2).sort((x, y) => at(votes, y) - at(votes, x));
  const picked: number[] = [];
  for (const o of ranked) {
    if (picked.length === 3) break;
    if (picked.every((p) => Math.abs(p - o) > 2)) picked.push(o);
  }
  let best: Shared | null = null;
  for (const p of picked)
    for (let o = p - 2; o <= p + 2; o++) {
      const r = runAt(a, b, o - a.length);
      if (r && r.frames >= minFrames && (!best || r.frames > best.frames)) best = r;
    }
  return best;
}
