// Keyframe times from the container's own index: Matroska Cues
// (https://www.matroska.org/technical/elements.html) and the MP4 sample tables stss, stts, ctts and the edit list
// (ISO/IEC 14496-12). Only the index bytes are read (0.1 to 4 MB instead of the whole file over the NAS). Null when
// the file has no usable index; the caller then scans the packets.
import { open } from "node:fs/promises";

/**
 * Random access to a local file or, for a worker without the mount, the signed URL (HTTP range requests). `read`
 * fetches at least `ahead` bytes (one chunk by default), so a header read can bring the body along.
 */
export type Reader = { size: number; read(off: number, n: number, ahead?: number): Promise<Uint8Array>; bytes: number };

/**
 * Bigger than any index element we read in one go is refused (the moov of a 4 h film is about 15 MB): a broken or
 * hostile file never fills memory, with up to 8 `keyframes` attempts at once (PER_KIND).
 */
const MAX_READ = 32 * 1024 * 1024;
/** Small reads are rounded up to one chunk, so walking element headers costs one request per chunk. */
const CHUNK = 64 * 1024;

/** A range request that takes longer than this is a stalled server. */
const REQUEST_TIMEOUT_MS = 60_000;

/** `signal` aborts the HTTP reads (a stalled server must not hold the attempt); a local read cannot be aborted. */
export async function openReader(
  input: string,
  signal?: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Reader & { close(): Promise<void> }> {
  const limit = () => AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  let fetchRange: (off: number, n: number) => Promise<Uint8Array>;
  let size: number;
  let close = async () => {};
  if (/^https?:\/\//.test(input)) {
    fetchRange = async (off, n) => {
      const res = await fetch(input, {
        headers: { range: `bytes=${off}-${off + n - 1}` },
        signal: limit(),
      });
      if (res.status !== 206) {
        await res.body?.cancel();
        throw new Error(`range request answered ${res.status}`);
      }
      return new Uint8Array(await res.arrayBuffer());
    };
    // The size probe too: a server that never answers must not hold the job until it is cancelled.
    const res = await fetch(input, { headers: { range: "bytes=0-0" }, signal: limit() });
    await res.body?.cancel();
    size = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? Number.NaN);
    if (res.status !== 206 || !Number.isFinite(size)) throw new Error("no range support");
  } else {
    const fh = await open(input, "r");
    size = (await fh.stat()).size;
    close = () => fh.close();
    fetchRange = async (off, n) => {
      const buf = new Uint8Array(n);
      const { bytesRead } = await fh.read(buf, 0, n, off);
      return buf.subarray(0, bytesRead);
    };
  }
  let cache: { off: number; buf: Uint8Array } = { off: 0, buf: new Uint8Array(0) };
  const r = {
    size,
    bytes: 0,
    close,
    async read(off: number, n: number, ahead = CHUNK) {
      if (n < 0 || n > MAX_READ || off < 0) throw new Error("index read out of bounds");
      n = Math.min(n, size - off);
      if (n <= 0) return new Uint8Array(0);
      const end = cache.off + cache.buf.length;
      if (off >= cache.off && off + n <= end) return cache.buf.subarray(off - cache.off, off - cache.off + n);
      // Starts inside the cached bytes: only the rest is fetched (a block whose header came with the last read).
      const from = off >= cache.off && off < end ? end : off;
      const more = await fetchRange(from, Math.min(Math.max(off + n - from, ahead - (from - off)), size - from));
      r.bytes += more.length;
      let buf = more;
      if (from > off) {
        buf = new Uint8Array(from - off + more.length);
        buf.set(cache.buf.subarray(off - cache.off));
        buf.set(more, from - off);
      }
      cache = { off, buf };
      return buf.subarray(0, n);
    },
  };
  return r;
}

/** ffprobe prints times with six decimals; the index's exact times are rounded the same way so both lists agree. */
const six = (s: number) => Math.round(s * 1e6) / 1e6;

/** One keyframe: its time in seconds as the demuxer stamps it, and where its bytes are. */
export type Key = {
  t: number;
  /** MKV: the Cluster's file offset; MP4: the sample's. */
  at: number;
  /** MKV: CueRelativePosition, the block's offset in the Cluster's body, when the muxer wrote it. */
  rel?: number;
  /** MP4: the sample's size. */
  size?: number;
};

/** The first video track's index: what trickplay needs to read only the keyframes (keyread.ts). */
export type KeyIndex = {
  container: "mkv" | "mp4";
  /** MKV CodecID (`V_MPEG4/ISO/AVC`) or the MP4 sample entry (`avc1`, `hvc1`, `av01`, …). */
  codec: string;
  /** MKV CodecPrivate or the MP4 sample entry's config box body (avcC, hvcC, av1C); null without one. */
  init: Uint8Array | null;
  width: number;
  height: number;
  /** MKV: the track number its blocks carry. */
  track: number;
  /** MKV: ns per cluster timestamp tick. */
  scale: number;
  /** MKV: the track's blocks are compressed or stripped (ContentEncodings): not readable as they are. */
  encoded: boolean;
  /** The file's size when indexed: a file that changed since has other bytes where the keys point. */
  size: number;
  /** Ascending by time. */
  keys: Key[];
};

/** The first video track's keyframe times in seconds as the demuxer would stamp them; null without a usable index. */
export async function indexTimes(r: Reader): Promise<number[] | null> {
  return keyTimes(await keyIndex(r));
}
export const keyTimes = (ix: KeyIndex | null) => (ix?.keys.length ? ix.keys.map((k) => six(k.t)) : null);

/** The first video track's index with the keyframes' positions; null without a usable one. */
export async function keyIndex(r: Reader): Promise<KeyIndex | null> {
  const head = await r.read(0, 12);
  const ix = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3 ? await mkv(r) : await mp4(r);
  return ix?.keys.length ? ix : null;
}

// --- Matroska ---------------------------------------------------------------------------------------------------

/** An EBML variable-length integer at `i`: its value (the ID keeps its marker bit) and length; null when invalid. */
export function vint(
  b: Uint8Array,
  i: number,
  keepMarker: boolean,
): { v: number; len: number; unknown: boolean } | null {
  const c = b[i];
  if (c === undefined || c === 0) return null;
  const len = Math.clz32(c) - 23;
  if (len > 8 || i + len > b.length) return null;
  let v = keepMarker ? c : c & (0xff >> len);
  let ones = v === 0xff >> len;
  for (let k = 1; k < len; k++) {
    const x = b[i + k] ?? 0;
    ones &&= x === 0xff;
    v = v * 256 + x;
  }
  return { v, len, unknown: !keepMarker && ones };
}

type El = { id: number; data: number; size: number | null };

/** The element header at `p` in `b`. */
export function header(b: Uint8Array, p: number): El | null {
  const id = vint(b, p, true);
  if (!id) return null;
  const sz = vint(b, p + id.len, false);
  if (!sz) return null;
  return { id: id.v, data: p + id.len + sz.len, size: sz.unknown ? null : sz.v };
}

/** The children of an in-memory element body [from, to). */
export function* children(b: Uint8Array, from: number, to: number): Generator<El & { size: number }> {
  let p = from;
  while (p < to) {
    const h = header(b, p);
    if (!h || h.size === null || h.data + h.size > to) return;
    yield { ...h, size: h.size };
    p = h.data + h.size;
  }
}

export const uint = (b: Uint8Array, from: number, size: number) => {
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + (b[from + i] ?? 0);
  return v;
};

const SEGMENT = 0x18538067;
const SEEKHEAD = 0x114d9b74;
export const INFO = 0x1549a966;
export const TRACKS = 0x1654ae6b;
export const CUES = 0x1c53bb6b;
export const CLUSTER = 0x1f43b675;

/** The element at file offset `p`, header and body. */
export async function element(r: Reader, p: number) {
  const h = header(await r.read(p, 16), 0);
  if (!h || h.size === null) return null;
  return { id: h.id, body: await r.read(p + h.data, h.size) };
}

/**
 * Where the Segment's body starts and its level-1 elements (by ID: the first of each) sit, from the elements before
 * the first Cluster and the SeekHeads; null when the file is no Matroska.
 */
export async function mkvLayout(r: Reader): Promise<{ seg: number; at: Map<number, number> } | null> {
  // EBML header, then the Segment; positions in a SeekHead count from the Segment's body.
  const first = await r.read(0, 64);
  const ebml = header(first, 0);
  if (!ebml || ebml.size === null) return null;
  const sh = header(await r.read(ebml.data + ebml.size, 16), 0);
  if (!sh || sh.id !== SEGMENT) return null;
  const seg = ebml.data + ebml.size + sh.data;
  const at = new Map<number, number>();
  const seekHeads: number[] = [];
  // The level-1 elements before the first Cluster (SeekHead, Info, Tracks, sometimes Cues).
  for (let p = seg, n = 0; p < r.size && n < 64; n++) {
    const h = header(await r.read(p, 16), 0);
    if (!h || h.size === null || h.id === CLUSTER) break;
    if (h.id === SEEKHEAD) seekHeads.push(p);
    else if (!at.has(h.id)) at.set(h.id, p);
    p += h.data + h.size;
  }
  // The SeekHead points at the rest (Cues usually sit at the end), and at most one more SeekHead.
  for (let i = 0; i < seekHeads.length && i < 2; i++) {
    const e = await element(r, seekHeads[i] ?? 0);
    if (!e) continue;
    for (const s of children(e.body, 0, e.body.length)) {
      if (s.id !== 0x4dbb) continue;
      let id = 0;
      let pos = -1;
      for (const f of children(e.body, s.data, s.data + s.size)) {
        if (f.id === 0x53ab) id = uint(e.body, f.data, f.size);
        if (f.id === 0x53ac) pos = uint(e.body, f.data, f.size);
      }
      if (pos < 0) continue;
      if (id === SEEKHEAD && !seekHeads.includes(seg + pos)) seekHeads.push(seg + pos);
      else if (!at.has(id)) at.set(id, seg + pos);
    }
  }
  return { seg, at };
}

/** The first video track's entry in the Tracks element at `tracksAt`; null without one. */
async function mkvVideo(r: Reader, tracksAt: number) {
  const tracks = await element(r, tracksAt);
  if (tracks?.id !== TRACKS) return null;
  const tb = tracks.body;
  for (const e of children(tb, 0, tb.length)) {
    if (e.id !== 0xae) continue;
    const t = { codec: "", init: null as Uint8Array | null, width: 0, height: 0, track: -1, encoded: false };
    let type: number | undefined;
    for (const f of children(tb, e.data, e.data + e.size)) {
      if (f.id === 0xd7) t.track = uint(tb, f.data, f.size);
      else if (f.id === 0x83) type = uint(tb, f.data, f.size);
      else if (f.id === 0x86)
        t.codec = new TextDecoder().decode(tb.subarray(f.data, f.data + f.size)).replace(/\0+$/, "");
      else if (f.id === 0x63a2) t.init = tb.slice(f.data, f.data + f.size);
      else if (f.id === 0x6d80) t.encoded = true;
      else if (f.id === 0xe0)
        for (const g of children(tb, f.data, f.data + f.size)) {
          if (g.id === 0xb0) t.width = uint(tb, g.data, g.size);
          if (g.id === 0xba) t.height = uint(tb, g.data, g.size);
        }
    }
    if (type === 1) return t;
  }
  return null;
}

/**
 * Whether a Matroska file carries its HEVC setup with version byte 0, as mkvmerge wrote it until 2014 while the format
 * was a draft. ffmpeg decodes it but its MP4 muxer writes an empty hvcC box from it, with no error, and ExoPlayer
 * crashes on that ("Unexpected IllegalArgumentException"). Reads only the file's head.
 */
export async function draftHevc(r: Reader): Promise<boolean> {
  const tracksAt = (await mkvLayout(r))?.at.get(TRACKS);
  const v = tracksAt === undefined ? null : await mkvVideo(r, tracksAt);
  return v?.codec === "V_MPEGH/ISO/HEVC" && v.init?.[0] === 0 && (v.init[1] ?? 0) !== 0;
}

async function mkv(r: Reader): Promise<KeyIndex | null> {
  const layout = await mkvLayout(r);
  if (!layout) return null;
  const { seg, at } = layout;
  const cuesAt = at.get(CUES);
  const tracksAt = at.get(TRACKS);
  if (cuesAt === undefined || tracksAt === undefined) return null;

  let scale = 1_000_000; // TimestampScale: ns per tick
  const infoAt = at.get(INFO);
  if (infoAt !== undefined) {
    const info = await element(r, infoAt);
    for (const c of info?.id === INFO ? children(info.body, 0, info.body.length) : [])
      if (c.id === 0x2ad7b1) scale = uint(info?.body ?? new Uint8Array(), c.data, c.size);
  }
  const video = await mkvVideo(r, tracksAt);
  if (!video) return null;
  const cues = await element(r, cuesAt);
  if (cues?.id !== CUES) return null;
  const keys: Key[] = [];
  const cb = cues.body;
  for (const p of children(cb, 0, cb.length)) {
    if (p.id !== 0xbb) continue;
    let time: number | undefined;
    let key: Omit<Key, "t"> | undefined;
    for (const f of children(cb, p.data, p.data + p.size)) {
      if (f.id === 0xb3) time = uint(cb, f.data, f.size);
      if (f.id !== 0xb7 || key) continue;
      let mine = false;
      const k: Omit<Key, "t"> = { at: -1 };
      for (const g of children(cb, f.data, f.data + f.size)) {
        if (g.id === 0xf7) mine = uint(cb, g.data, g.size) === video.track;
        if (g.id === 0xf1) k.at = seg + uint(cb, g.data, g.size);
        if (g.id === 0xf0) k.rel = uint(cb, g.data, g.size);
      }
      if (mine) key = k;
    }
    if (time !== undefined && key) keys.push({ t: (time * scale) / 1e9, ...key });
  }
  return { container: "mkv", ...video, scale, size: r.size, keys: keys.sort((a, b) => a.t - b.t) };
}

// --- MP4 ----------------------------------------------------------------------------------------------------------

type Box = { type: string; from: number; to: number };

/** A view on exactly these bytes, without copying them out of the read buffer. */
const view = (u: Uint8Array) => new DataView(u.buffer, u.byteOffset, u.byteLength);

function* boxes(b: DataView, from: number, to: number): Generator<Box> {
  let p = from;
  while (p + 8 <= to) {
    let size = b.getUint32(p);
    let hdr = 8;
    if (size === 1 && p + 16 <= to) {
      size = Number(b.getBigUint64(p + 8));
      hdr = 16;
    } else if (size === 0) size = to - p;
    if (size < hdr || p + size > to) return;
    const type = String.fromCharCode(b.getUint8(p + 4), b.getUint8(p + 5), b.getUint8(p + 6), b.getUint8(p + 7));
    yield { type, from: p + hdr, to: p + size };
    p += size;
  }
}

const child = (b: DataView, box: Box | undefined, type: string) =>
  box ? [...boxes(b, box.from, box.to)].find((x) => x.type === type) : undefined;
const path = (b: DataView, box: Box | undefined, ...types: string[]) =>
  types.reduce<Box | undefined>((x, t) => child(b, x, t), box);

/** A full box's timescale (mvhd, mdhd): after version, flags and the creation and modification times. */
const timescale = (b: DataView, box: Box) => b.getUint32(box.from + (b.getUint8(box.from) === 1 ? 20 : 12));

async function mp4(r: Reader): Promise<KeyIndex | null> {
  // Top-level boxes, skipping mdat by its size, until moov.
  let moov: { from: number; size: number } | undefined;
  for (let p = 0, n = 0; p + 8 <= r.size && n < 1000; n++) {
    const h = view(await r.read(p, 16));
    if (h.byteLength < 8) break;
    let size = h.getUint32(0);
    let hdr = 8;
    if (size === 1 && h.byteLength >= 16) {
      size = Number(h.getBigUint64(8));
      hdr = 16;
    } else if (size === 0) size = r.size - p;
    const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
    if (size < hdr || !/^[\x20-\x7e]{4}$/.test(type)) return null;
    if (type === "moov") {
      moov = { from: p + hdr, size: size - hdr };
      break;
    }
    p += size;
  }
  if (!moov) return null;
  const b = view(await r.read(moov.from, moov.size));
  const root: Box = { type: "moov", from: 0, to: b.byteLength };
  // Fragmented MP4 keeps its sample flags in every moof: not an index we can read cheaply.
  if (child(b, root, "mvex")) return null;
  const mvhd = child(b, root, "mvhd");
  const trak = [...boxes(b, 0, b.byteLength)].find((t) => {
    const hdlr = t.type === "trak" ? path(b, t, "mdia", "hdlr") : undefined;
    return !!hdlr && b.getUint32(hdlr.from + 8) === 0x76696465; // 'vide'
  });
  const mdhd = path(b, trak, "mdia", "mdhd");
  const stbl = path(b, trak, "mdia", "minf", "stbl");
  const stss = child(b, stbl, "stss");
  const stts = child(b, stbl, "stts");
  // No stss: every sample is a sync sample (all-intra). Sample groups can mark open-GOP pictures as random access
  // too, which ffmpeg counts as keyframes: both left to the packet scan.
  if (!mvhd || !mdhd || !stss || !stts || child(b, stbl, "sgpd")) return null;
  const ts = timescale(b, mdhd);
  if (!ts) return null;
  const n = b.getUint32(stss.from + 4);
  if (!n || stss.from + 8 + 4 * n > stss.to) return null;
  const sync: number[] = [];
  for (let i = 0; i < n; i++) sync.push(b.getUint32(stss.from + 8 + 4 * i));
  for (let i = 1; i < n; i++) if ((sync[i] ?? 0) <= (sync[i - 1] ?? 0)) return null;

  // Decode times of the sync samples (1-based sample numbers), walking the stts runs alongside.
  const dts: number[] = [];
  {
    const runs = b.getUint32(stts.from + 4);
    if (stts.from + 8 + 8 * runs > stts.to) return null;
    let k = 0;
    let first = 1;
    let t = 0;
    for (let i = 0; i < runs && k < n; i++) {
      const count = b.getUint32(stts.from + 8 + 8 * i);
      const delta = b.getUint32(stts.from + 12 + 8 * i);
      while (k < n && (sync[k] ?? 0) < first + count) dts.push(t + ((sync[k++] ?? 0) - first) * delta);
      t += count * delta;
      first += count;
    }
    if (dts.length !== n) return null;
  }
  // Composition offsets (signed, as ffmpeg reads them in either version).
  const ctts = child(b, stbl, "ctts");
  const cts = new Array<number>(n).fill(0);
  if (ctts) {
    const runs = b.getUint32(ctts.from + 4);
    if (ctts.from + 8 + 8 * runs > ctts.to) return null;
    let k = 0;
    let first = 1;
    for (let i = 0; i < runs && k < n; i++) {
      const count = b.getUint32(ctts.from + 8 + 8 * i);
      const off = b.getInt32(ctts.from + 12 + 8 * i);
      while (k < n && (sync[k] ?? 0) < first + count) cts[k++] = off;
      first += count;
    }
  }
  // Edit list: empty edits delay the track, the first real edit's media time is where it starts. More than one real
  // edit, or one at another rate, goes to the packet scan.
  let shift = 0;
  const elst = path(b, trak, "edts", "elst");
  if (elst) {
    const v1 = b.getUint8(elst.from) === 1;
    const entries = b.getUint32(elst.from + 4);
    const step = v1 ? 20 : 12;
    if (elst.from + 8 + step * entries > elst.to) return null;
    const mts = timescale(b, mvhd);
    let empty = 0;
    let real = 0;
    for (let i = 0; i < entries; i++) {
      const p = elst.from + 8 + step * i;
      const dur = v1 ? Number(b.getBigUint64(p)) : b.getUint32(p);
      const mt = v1 ? Number(b.getBigInt64(p + 8)) : b.getInt32(p + 4);
      const rate = b.getInt16(p + (v1 ? 16 : 8));
      if (mt === -1) {
        if (real) return null;
        empty += mts ? dur / mts : 0;
        continue;
      }
      if (real++ || rate !== 1) return null;
      shift = empty - mt / ts;
    }
  }
  const at = sampleOffsets(b, stbl, sync);
  const entry = stbl && sampleEntry(b, stbl);
  if (!at || !entry) return null;
  const keys = dts.map((d, i) => ({
    t: (d + (cts[i] ?? 0)) / ts + shift,
    at: at[i]?.[0] ?? -1,
    size: at[i]?.[1] ?? 0,
  }));
  const sorted = keys.sort((x, y) => x.t - y.t);
  return { container: "mp4", ...entry, track: 0, scale: 0, encoded: false, size: r.size, keys: sorted };
}

/** File offset and size of each sync sample (1-based numbers, ascending), from stsz, stsc and stco or co64. */
function sampleOffsets(b: DataView, stbl: Box | undefined, sync: number[]): [number, number][] | null {
  const stsz = child(b, stbl, "stsz");
  const stsc = child(b, stbl, "stsc");
  const co = child(b, stbl, "stco") ?? child(b, stbl, "co64");
  if (!stsz || !stsc || !co || stsz.from + 12 > stsz.to) return null;
  const fixed = b.getUint32(stsz.from + 4);
  const count = b.getUint32(stsz.from + 8);
  if (!fixed && stsz.from + 12 + 4 * count > stsz.to) return null;
  const sizeOf = (n: number) => (fixed ? fixed : b.getUint32(stsz.from + 12 + 4 * (n - 1)));
  const wide = co.type === "co64";
  const chunks = b.getUint32(co.from + 4);
  if (co.from + 8 + (wide ? 8 : 4) * chunks > co.to) return null;
  const runs = b.getUint32(stsc.from + 4);
  if (stsc.from + 8 + 12 * runs > stsc.to) return null;
  const out: [number, number][] = [];
  let k = 0;
  let sample = 1;
  for (let i = 0; i < runs && k < sync.length; i++) {
    const firstChunk = b.getUint32(stsc.from + 8 + 12 * i);
    const perChunk = b.getUint32(stsc.from + 12 + 12 * i);
    const lastChunk = i + 1 < runs ? b.getUint32(stsc.from + 20 + 12 * i) - 1 : chunks;
    if (firstChunk < 1 || lastChunk > chunks) return null;
    for (let c = firstChunk; c <= lastChunk && k < sync.length; c++) {
      // A chunk without a sync sample is skipped whole.
      if ((sync[k] ?? 0) >= sample + perChunk) {
        sample += perChunk;
        continue;
      }
      let off = wide ? Number(b.getBigUint64(co.from + 8 + 8 * (c - 1))) : b.getUint32(co.from + 8 + 4 * (c - 1));
      for (let j = 0; j < perChunk; j++, sample++) {
        if (sample > count) return null;
        const size = sizeOf(sample);
        if (sample === sync[k]) {
          out.push([off, size]);
          k++;
        }
        off += size;
      }
    }
  }
  return k === sync.length ? out : null;
}

/** The first sample entry: its four-character code, picture size and config box (avcC, hvcC, av1C, vpcC). */
function sampleEntry(b: DataView, stbl: Box) {
  const stsd = child(b, stbl, "stsd");
  // Full box header and entry count, then the entry; a visual sample entry's own fields take 78 bytes.
  const e = stsd ? [...boxes(b, stsd.from + 8, stsd.to)][0] : undefined;
  if (!e || e.from + 78 > e.to) return null;
  const cfg = [...boxes(b, e.from + 78, e.to)].find((x) => ["avcC", "hvcC", "av1C", "vpcC"].includes(x.type));
  return {
    codec: e.type,
    width: b.getUint16(e.from + 24),
    height: b.getUint16(e.from + 26),
    init: cfg ? new Uint8Array(b.buffer, b.byteOffset + cfg.from, cfg.to - cfg.from).slice() : null,
  };
}
