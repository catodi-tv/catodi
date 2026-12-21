// Trickplay without reading the whole file (docs/reports/worker-speed.md §7.7): the container index (keyindex.ts)
// says where each keyframe's bytes are, so only the keyframes the sheets show are fetched, one range each, and fed to
// ffmpeg as a minimal Matroska stream (https://www.matroska.org/technical/elements.html): the track with its codec
// setup (CodecPrivate, or the MP4 sample entry's avcC, hvcC or av1C, which are the same bytes), then one Cluster
// per keyframe stamped with its time. The samples go in nearly unchanged (ISO/IEC 14496-15 length-prefixed NAL units
// for H.264 and HEVC): `track` adds what makes each keyframe leave the decoder in time order, whatever came before it
// in the file (open GOPs, B-frame delay).
import { idrSample, paramSets } from "./h264.ts";
import { CLUSTER, children, header, type Key, type KeyIndex, type Reader, uint, vint } from "./keyindex.ts";

/** The Matroska track for a source's video, and what each keyframe's sample needs to decode on its own. */
export type Track = { codecId: string; init: Uint8Array | null; sample(s: Uint8Array): Uint8Array };

const CODEC: Record<string, string> = {
  avc1: "V_MPEG4/ISO/AVC",
  avc3: "V_MPEG4/ISO/AVC",
  hvc1: "V_MPEGH/ISO/HEVC",
  hev1: "V_MPEGH/ISO/HEVC",
  dvh1: "V_MPEGH/ISO/HEVC",
  dvhe: "V_MPEGH/ISO/HEVC",
  av01: "V_AV1",
  vp09: "V_VP9",
  vp08: "V_VP8",
};
const TAKEN = new Set(["V_MPEG4/ISO/AVC", "V_MPEGH/ISO/HEVC", "V_AV1", "V_VP9", "V_VP8"]);

export function track(ix: Pick<KeyIndex, "container" | "codec" | "init">): Track | null {
  const codecId = ix.container === "mp4" ? CODEC[ix.codec] : ix.codec;
  if (!codecId || !TAKEN.has(codecId)) return null;
  // VP9's vpcC is not Matroska's CodecPrivate; VP8 and VP9 keyframes need none.
  if (codecId === "V_VP9" || codecId === "V_VP8") return { codecId, init: null, sample: (x) => x };
  const init = ix.init;
  if (codecId === "V_AV1") return { codecId, init, sample: (x) => x };
  // avcC byte 4 and hvcC byte 21 hold the NAL length size minus one (14496-15 §5.3.3, §8.3.3).
  const at = codecId === "V_MPEG4/ISO/AVC" ? 4 : 21;
  if (!init || init.length <= at || init[0] !== 1) return null;
  const len = ((init[at] ?? 0) & 3) + 1;
  if (len === 3) return null;
  if (codecId === "V_MPEG4/ISO/AVC") {
    // End of sequence (NAL type 10) behind each keyframe: the decoder outputs it before the next one.
    const eos = new Uint8Array(len + 1);
    eos[len - 1] = 1;
    eos[len] = 0x0a;
    // The NAL lengths must add up (as for HEVC below): bytes that are no sample, from a broken index, fail here.
    // Open-GOP keyframes (non-IDR I pictures) become IDR pictures (h264.ts), or the job decodes the whole file.
    const ps = paramSets(init);
    return { codecId, init, sample: (x) => cat(idrSample(x, len, nals(x, len), ps), eos) };
  }
  return { codecId, init, sample: (x) => blaFromCra(x, len) };
}

/**
 * HEVC open-GOP keyframes are CRA pictures (NAL type 21). One after another they come out in picture order count
 * order, which is not time order once the frames between are gone; behind an end of sequence the decoder drops the
 * one before (a CRA then implies no output of prior pictures, H.265 C.5.2.2). Relabelled BLA_N_LP (type 18), as a
 * splicer does (same slice syntax, §7.4.2.2), each starts a new sequence and the pictures before are output first.
 */
export function blaFromCra(sample: Uint8Array, lenSize: number): Uint8Array {
  let out = sample;
  for (const p of nals(sample, lenSize)) {
    const h = sample[p] ?? 0;
    if (((h >> 1) & 0x3f) === 21) {
      if (out === sample) out = sample.slice();
      out[p] = (18 << 1) | (h & 0x81);
    }
  }
  return out;
}

/** Where each length-prefixed NAL unit of a sample starts (its header byte); throws when the lengths do not fit. */
export function nals(sample: Uint8Array, lenSize: number): number[] {
  const out: number[] = [];
  for (let p = 0; p + lenSize < sample.length; ) {
    let n = 0;
    for (let i = 0; i < lenSize; i++) n = n * 256 + (sample[p + i] ?? 0);
    p += lenSize;
    if (n === 0 || p + n > sample.length) throw new Error("NAL unit runs past the sample");
    out.push(p);
    p += n;
  }
  if (!out.length) throw new Error("no NAL unit in the sample");
  return out;
}

/**
 * The keyframes the sheets show: for tick n the last one before (n + ½)·interval, as the `fps` filter rounds
 * (nearest, halves up). Fed only these, the filters pick the same pictures as from every keyframe of the file;
 * a keyframe two ticks share is read once and held by `fps`. `ms` ascending.
 */
export function pickKeys(ms: number[], ticks: number, intervalMs: number): number[] {
  const out: number[] = [];
  let i = -1;
  for (let n = 0; n < ticks; n++) {
    const limit = (n + 0.5) * intervalMs;
    while (i + 1 < ms.length && (ms[i + 1] ?? 0) < limit) i++;
    if (i >= 0 && out.at(-1) !== i) out.push(i);
  }
  return out;
}

/**
 * What a header read fetches: the Cluster's start and, usually, the keyframe block's header right behind it. The
 * block's body then comes in one more range of exactly its size, so a small keyframe costs little more than itself.
 */
const PEEK = 4096;

/** One keyframe's sample bytes: the MP4 sample, or the payload of the MKV block the Cues point at. */
export async function readSample(r: Reader, ix: KeyIndex, k: Key): Promise<Uint8Array> {
  if (k.at < 0) throw new Error("index without a position");
  if (ix.container === "mp4") {
    const b = await r.read(k.at, k.size ?? 0, 0);
    if (!b.length || b.length !== k.size) throw new Error("sample cut short");
    return b;
  }
  const ch = header(await r.read(k.at, 16, PEEK), 0);
  if (ch?.id !== CLUSTER) throw new Error("no Cluster where the Cues point");
  const body = k.at + ch.data;
  if (k.rel !== undefined) {
    const b = await mkvBlock(r, ix, body + k.rel, undefined, k.t);
    if (!b) throw new Error("the cued block is not this track's");
    return b;
  }
  // No CueRelativePosition: the Cluster's first block of this track at the cued time.
  const end = ch.size === null ? r.size : Math.min(r.size, body + ch.size);
  let tc: number | undefined;
  for (let p = body, n = 0; p < end && n < 4096; n++) {
    const h = header(await r.read(p, 16, PEEK), 0);
    if (!h || h.size === null || h.id === CLUSTER) break;
    if (h.id === 0xe7) tc = uint(await r.read(p + h.data, h.size), 0, h.size);
    else if (h.id === 0xa3 || h.id === 0xa0) {
      const b = await mkvBlock(r, ix, p, tc, k.t);
      if (b) return b;
    }
    p = p + h.data + h.size;
  }
  throw new Error("no keyframe block in the cued Cluster");
}

/** How far a keyframe's time may be from the Cues' or a block's (ms rounding, six-decimal start times). */
const EPS = 0.0015;

/**
 * Where the keyframe at `t` (s) is when the Cues list only some keyframes: its cue, else the last Cluster that starts
 * at or before it, found by walking Cluster headers (64 bytes each) from the cue before, or from `from` (the previous
 * keyframe's Cluster) when that is further on. `readSample` then walks that Cluster to the block.
 */
export async function keyAt(r: Reader, ix: KeyIndex, t: number, from = -1): Promise<Key> {
  let cue: Key | undefined;
  for (const k of ix.keys) {
    if (k.t > t + EPS) break;
    cue = k;
  }
  if (cue && Math.abs(cue.t - t) <= EPS) return cue;
  let at = Math.max(cue?.at ?? -1, from);
  if (at < 0) throw new Error("no Cluster before the keyframe");
  for (let p = at, n = 0; p < r.size && n < 100_000; n++) {
    const b = await r.read(p, 64, 64);
    const h = header(b, 0);
    if (!h || h.size === null) break;
    if (h.id === CLUSTER) {
      // The Timestamp comes first, or behind a CRC-32 (ffmpeg writes one).
      let ts = header(b, h.data);
      if (ts?.id === 0xbf && ts.size !== null) ts = header(b, ts.data + ts.size);
      if (ts?.id !== 0xe7 || ts.size === null || ts.data + ts.size > b.length) break;
      if ((uint(b, ts.data, ts.size) * ix.scale) / 1e9 > t + EPS) break;
      at = p;
    }
    p += h.data + h.size;
  }
  return { t, at };
}

/**
 * The frame in the SimpleBlock or BlockGroup at `p`; null when it is another track's (or, with the Cluster's
 * timestamp `tc` known, another time's). Throws when it is this track's but not a whole keyframe (laced, or a
 * BlockGroup with a ReferenceBlock).
 */
async function mkvBlock(r: Reader, ix: KeyIndex, p: number, tc: number | undefined, t: number) {
  const h = header(await r.read(p, 16, PEEK), 0);
  if (!h || h.size === null) throw new Error("broken block header");
  let at = p + h.data;
  let size = h.size;
  let ref = false;
  if (h.id === 0xa0) {
    const g = await r.read(at, size, 0);
    let block: { data: number; size: number } | undefined;
    for (const c of children(g, 0, g.length)) {
      if (c.id === 0xa1) block = c;
      if (c.id === 0xfb) ref = true;
    }
    if (!block) throw new Error("a BlockGroup without a Block");
    at += block.data;
    size = block.size;
  } else if (h.id !== 0xa3) throw new Error("no block where the Cues point");
  const head = await r.read(at, 12, PEEK);
  const track = vint(head, 0, false);
  if (!track || track.len + 3 > size) throw new Error("broken block header");
  if (track.v !== ix.track) return null;
  const rel = ((head[track.len] ?? 0) << 8) | (head[track.len + 1] ?? 0);
  const flags = head[track.len + 2] ?? 0;
  if (tc !== undefined && Math.abs(((tc + ((rel << 16) >> 16)) * ix.scale) / 1e9 - t) > EPS) return null;
  // Only now: walking the Cluster passes this track's other frames before the keyframe.
  if (ref) throw new Error("a BlockGroup with a reference is no keyframe");
  if (h.id === 0xa3 && !(flags & 0x80)) throw new Error("the cued block is no keyframe");
  if (flags & 0x06) throw new Error("laced video block");
  const b = await r.read(at + track.len + 3, size - track.len - 3, 0);
  if (b.length !== size - track.len - 3) throw new Error("block cut short");
  return b;
}

/** An EBML element: ID, an eight-byte size, the body. */
export function el(id: number, body: Uint8Array | number | string): Uint8Array {
  let data: Uint8Array;
  if (typeof body === "number") {
    const b: number[] = [];
    for (let v = body; b.length === 0 || v > 0; v = Math.floor(v / 256)) b.unshift(v % 256);
    data = new Uint8Array(b);
  } else data = typeof body === "string" ? new TextEncoder().encode(body) : body;
  const idb: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) idb.unshift(v % 256);
  const out = new Uint8Array(idb.length + 8 + data.length);
  out.set(idb);
  out[idb.length] = 0x01;
  for (let i = 0, n = data.length; i < 7; i++, n = Math.floor(n / 256)) out[idb.length + 7 - i] = n % 256;
  out.set(data, idb.length + 8);
  return out;
}

const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** The stream's start: EBML header, a Segment of unknown size (it is written as it goes), Info (ms) and the track. */
export function mkvHead(t: Track, width: number, height: number): Uint8Array {
  const ebml = el(
    0x1a45dfa3,
    cat(
      el(0x4286, 1),
      el(0x42f7, 1),
      el(0x42f2, 4),
      el(0x42f3, 8),
      el(0x4282, "matroska"),
      el(0x4287, 4),
      el(0x4285, 2),
    ),
  );
  const entry = cat(
    el(0xd7, 1),
    el(0x73c5, 1),
    el(0x83, 1),
    el(0x86, t.codecId),
    ...(t.init ? [el(0x63a2, t.init)] : []),
    el(0xe0, cat(el(0xb0, width), el(0xba, height))),
  );
  const segment = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  return cat(ebml, segment, el(0x1549a966, el(0x2ad7b1, 1_000_000)), el(0x1654ae6b, el(0xae, entry)));
}

/** One keyframe as its own Cluster at `ms`: a SimpleBlock of track 1 with the keyframe flag. */
export function mkvFrame(t: Track, ms: number, sample: Uint8Array): Uint8Array {
  const block = cat(new Uint8Array([0x81, 0, 0, 0x80]), t.sample(sample));
  return el(CLUSTER, cat(el(0xe7, Math.max(0, Math.round(ms))), el(0xa3, block)));
}
