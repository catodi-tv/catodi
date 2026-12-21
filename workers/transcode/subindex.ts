// Text subtitles from the Matroska index (PLAY-4): muxers (mkvmerge, ffmpeg) put a CuePoint on every subtitle block, so
// a track's cues are read block by block where the Cues point (a few MB) instead of demuxing the whole file (minutes
// for a remux over the NAS). Each track comes out as a small Matroska file of its own, which ffmpeg converts to WebVTT
// exactly as it would the original. A track the index does not fully cover is left to the whole-file read.
import {
  CLUSTER,
  CUES,
  children,
  element,
  header,
  INFO,
  mkvLayout,
  type Reader,
  TRACKS,
  uint,
  vint,
} from "./keyindex.ts";
import { el } from "./keyread.ts";

const TAGS = 0x1254c367;
/** More cues than any real track has (a 4 h film with a cue per second): a broken index never fills memory. */
const MAX_CUES = 100_000;

/** `encodings`: the track's ContentEncodings element as it is (mkvmerge's zlib, header stripping), copied along. */
type Sub = { number: number; uid: number; codec: string; init: Uint8Array | null; encodings: Uint8Array | null };
type Cue = { ms: number; durMs?: number; cluster: number; rel: number };

/**
 * The text subtitle tracks `ordinals` (their place among the file's subtitle tracks, `0:s:<n>`) as small Matroska
 * files whose times are the original's minus `startS` (what ffmpeg subtracts from the original); a track missing from
 * the map is read the slow way: no Cues for it, no CueRelativePosition, a laced block, a block not where its cue
 * points, or an index not shown complete (`complete`).
 */
export async function subtitlesFromIndex(r: Reader, ordinals: number[], startS = 0): Promise<Map<number, Uint8Array>> {
  const out = new Map<number, Uint8Array>();
  const layout = await mkvLayout(r);
  const cuesAt = layout?.at.get(CUES);
  const tracksAt = layout?.at.get(TRACKS);
  if (!layout || cuesAt === undefined || tracksAt === undefined) return out;
  const { seg, at } = layout;

  let scale = 1_000_000;
  let app = "";
  const infoAt = at.get(INFO);
  const info = infoAt === undefined ? null : await element(r, infoAt);
  const ib = info?.body ?? new Uint8Array();
  for (const c of info?.id === INFO ? children(ib, 0, ib.length) : []) {
    if (c.id === 0x2ad7b1) scale = uint(ib, c.data, c.size);
    if (c.id === 0x4d80) app = new TextDecoder().decode(ib.subarray(c.data, c.data + c.size));
  }

  const tracks = await element(r, tracksAt);
  if (tracks?.id !== TRACKS) return out;
  const tb = tracks.body;
  const subs: Sub[] = [];
  for (const e of children(tb, 0, tb.length)) {
    if (e.id !== 0xae) continue;
    const t: Sub = { number: -1, uid: -1, codec: "", init: null, encodings: null };
    let type: number | undefined;
    for (const f of children(tb, e.data, e.data + e.size)) {
      if (f.id === 0xd7) t.number = uint(tb, f.data, f.size);
      else if (f.id === 0x73c5) t.uid = uint(tb, f.data, f.size);
      else if (f.id === 0x83) type = uint(tb, f.data, f.size);
      else if (f.id === 0x86)
        t.codec = new TextDecoder().decode(tb.subarray(f.data, f.data + f.size)).replace(/\0+$/, "");
      else if (f.id === 0x63a2) t.init = tb.slice(f.data, f.data + f.size);
      else if (f.id === 0x6d80) t.encodings = el(0x6d80, tb.slice(f.data, f.data + f.size));
    }
    if (type === 0x11) subs.push(t);
  }
  const wanted = new Map<number, { ordinal: number; sub: Sub; cues: Cue[] }>();
  for (const o of ordinals) {
    const sub = subs[o];
    if (sub && sub.number > 0) wanted.set(sub.number, { ordinal: o, sub, cues: [] });
  }
  if (!wanted.size) return out;

  const frames = await frameCounts(r, at.get(TAGS));
  const cues = await element(r, cuesAt);
  if (cues?.id !== CUES) return out;
  const cb = cues.body;
  const broken = new Set<number>();
  let n = 0;
  for (const p of children(cb, 0, cb.length)) {
    if (p.id !== 0xbb) continue;
    let time: number | undefined;
    const pos: { track: number; cluster: number; rel?: number; dur?: number }[] = [];
    for (const f of children(cb, p.data, p.data + p.size)) {
      if (f.id === 0xb3) time = uint(cb, f.data, f.size);
      if (f.id !== 0xb7) continue;
      const k = { track: -1, cluster: -1 } as (typeof pos)[number];
      for (const g of children(cb, f.data, f.data + f.size)) {
        if (g.id === 0xf7) k.track = uint(cb, g.data, g.size);
        if (g.id === 0xf1) k.cluster = seg + uint(cb, g.data, g.size);
        if (g.id === 0xf0) k.rel = uint(cb, g.data, g.size);
        if (g.id === 0xb2) k.dur = uint(cb, g.data, g.size);
      }
      pos.push(k);
    }
    for (const k of pos) {
      const w = wanted.get(k.track);
      if (!w || time === undefined) continue;
      if (k.rel === undefined || k.cluster < seg || ++n > MAX_CUES) broken.add(k.track);
      else
        w.cues.push({
          ms: (time * scale) / 1e6,
          ...(k.dur !== undefined ? { durMs: (k.dur * scale) / 1e6 } : {}),
          cluster: k.cluster,
          rel: k.rel,
        });
    }
  }
  for (const [number, w] of wanted) {
    if (!w.cues.length || broken.has(number) || !complete(w.cues.length, frames.get(w.sub.uid), app))
      wanted.delete(number);
  }

  // The blocks in file order, so neighbouring tracks' cues of one moment come with one read.
  const all = [...wanted.values()].flatMap((w) => w.cues.map((c) => ({ w, c })));
  all.sort((a, b) => a.c.cluster + a.c.rel - (b.c.cluster + b.c.rel));
  const bodyOf = new Map<number, number>();
  const built = new Map<Cue, Uint8Array>();
  for (const { w, c } of all) {
    if (!wanted.has(w.sub.number)) continue;
    let body = bodyOf.get(c.cluster);
    if (body === undefined) {
      const h = header(await r.read(c.cluster, 16, 16), 0);
      body = h?.id === CLUSTER ? c.cluster + h.data : -1;
      bodyOf.set(c.cluster, body);
    }
    const b = body < 0 ? null : await block(r, body + c.rel, w.sub.number);
    if (!b || (b.dur === undefined && c.durMs === undefined)) {
      wanted.delete(w.sub.number);
      continue;
    }
    const ms = Math.max(0, Math.round(c.ms - startS * 1000));
    const dur = Math.round(b.dur !== undefined ? (b.dur * scale) / 1e6 : (c.durMs ?? 0));
    built.set(c, el(CLUSTER, cat(el(0xe7, ms), el(0xa0, cat(el(0xa1, cat(BLOCK_HEAD, b.data)), el(0x9b, dur))))));
  }
  for (const w of wanted.values()) {
    // Read in file order; ffmpeg wants them in time order (a stable sort keeps the file's order on equal times).
    const order = [...w.cues].sort((a, b) => a.ms - b.ms);
    out.set(w.ordinal, cat(head(w.sub), ...order.map((c) => built.get(c) ?? new Uint8Array())));
  }
  return out;
}

/**
 * The Cues hold every block of a subtitle track: as many as its `NUMBER_OF_FRAMES` statistics tag counts (mkvmerge
 * writes it, and its default cues every subtitle block), or, without that tag, a file libavformat wrote (MuxingApp
 * `Lavf…`: it cues every subtitle packet, with its CueDuration). Proving it otherwise would mean walking every Cluster
 * (every frame's header: as slow as the whole-file read), so any other file is read whole: a muxer that cues only
 * some blocks never loses cues.
 */
export const complete = (cues: number, frames: number | undefined, app: string) =>
  frames !== undefined ? frames === cues : app.startsWith("Lavf");

/** Track 1, relative time 0, no flags: the Block header of every rewritten block. */
const BLOCK_HEAD = new Uint8Array([0x81, 0, 0, 0]);

/** The Block or SimpleBlock of `track` at `p`: its data and BlockDuration (ticks); null when it is not that. */
async function block(r: Reader, p: number, track: number): Promise<{ data: Uint8Array; dur?: number } | null> {
  const h = header(await r.read(p, 16), 0);
  if (!h || h.size === null || (h.id !== 0xa0 && h.id !== 0xa3)) return null;
  const g = await r.read(h.data + p, h.size);
  if (g.length !== h.size) return null;
  let b: Uint8Array = g;
  let dur: number | undefined;
  if (h.id === 0xa0) {
    let found: Uint8Array | null = null;
    for (const c of children(g, 0, g.length)) {
      if (c.id === 0xa1) found = g.subarray(c.data, c.data + c.size);
      if (c.id === 0x9b) dur = uint(g, c.data, c.size);
    }
    if (!found) return null;
    b = found;
  }
  const t = vint(b, 0, false);
  if (!t || t.v !== track || b.length < t.len + 3) return null;
  if ((b[t.len + 2] ?? 0) & 0x06) return null; // laced
  return { data: b.slice(t.len + 3), ...(dur !== undefined ? { dur } : {}) };
}

/** mkvmerge's statistics tags: `NUMBER_OF_FRAMES` per TrackUID, to check the Cues hold every block. */
async function frameCounts(r: Reader, tagsAt: number | undefined) {
  const counts = new Map<number, number>();
  const tags = tagsAt === undefined ? null : await element(r, tagsAt).catch(() => null);
  if (tags?.id !== TAGS) return counts;
  const b = tags.body;
  for (const tag of children(b, 0, b.length)) {
    if (tag.id !== 0x7373) continue;
    const uids: number[] = [];
    let frames: number | undefined;
    for (const f of children(b, tag.data, tag.data + tag.size)) {
      if (f.id === 0x63c0)
        for (const g of children(b, f.data, f.data + f.size)) if (g.id === 0x63c5) uids.push(uint(b, g.data, g.size));
      if (f.id !== 0x67c8) continue;
      let name = "";
      let value = "";
      for (const g of children(b, f.data, f.data + f.size)) {
        const text = () => new TextDecoder().decode(b.subarray(g.data, g.data + g.size));
        if (g.id === 0x45a3) name = text();
        if (g.id === 0x4487) value = text();
      }
      if (name === "NUMBER_OF_FRAMES" && /^\d+$/.test(value)) frames = Number(value);
    }
    if (frames !== undefined) for (const u of uids) counts.set(u, frames);
  }
  return counts;
}

/** EBML header, a Segment of unknown size, Info in milliseconds, the one subtitle track. */
function head(t: Sub): Uint8Array {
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
    el(0x83, 0x11),
    el(0x86, t.codec),
    ...(t.init ? [el(0x63a2, t.init)] : []),
    ...(t.encodings ? [t.encodings] : []),
  );
  const segment = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  return cat(ebml, segment, el(INFO, el(0x2ad7b1, 1_000_000)), el(TRACKS, el(0xae, entry)));
}

const cat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
