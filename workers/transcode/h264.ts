// Open-GOP H.264 keyframes made decodable on their own (ITU-T H.264 §7.3, §7.4). Blu-ray AVC and x264 `open-gop`
// mark recovery points, I pictures that are no IDR (NAL type 1), as keyframes. Fed alone, one after another, the
// decoder sees a frame_num gap and a picture order count that jumps or wraps between them and drops or reorders
// most (x264 -g 50 -bf 3 open-gop: 3 of 10 came out, reversed). Rewritten as IDR pictures (NAL type 5, frame_num 0,
// idr_pic_id 0, POC lsb 0, the IDR form of dec_ref_pic_marking) each one starts afresh, like a closed GOP's.
// The slice data is copied bit for bit: CAVLC slices shifted to the new header's length, CABAC slices byte-aligned
// after the header (cabac_alignment_one_bit), so only the header is written anew. What cannot be rewritten safely
// (field pictures, slice groups, data partitioning, a non-reference picture, a missing parameter set) throws
// `FullDecode`: the job then decodes the whole file instead. A P or B picture flagged as a keyframe goes as it is.

/** This keyframe cannot be made an IDR picture; decode every frame of the file instead (no -skip_frame). */
export class FullDecode extends Error {}

type Sps = {
  frameNumBits: number;
  pocType: number;
  pocLsbBits: number;
  alwaysZero: boolean;
  frameMbsOnly: boolean;
  separateColour: boolean;
};
type Pps = {
  sps: number;
  cabac: boolean;
  bottomPoc: boolean;
  slices: boolean;
  redundant: boolean;
  deblocking: boolean;
};
/** The parameter sets seen so far, by ID: the stream's avcC first, then any repeated inside a sample. */
export type ParamSets = { sps: Map<number, Sps>; pps: Map<number, Pps> };

class Bits {
  p = 0;
  constructor(readonly b: Uint8Array) {}
  bit() {
    if (this.p >= this.b.length * 8) throw new FullDecode("slice header runs past the NAL unit");
    const v = ((this.b[this.p >> 3] ?? 0) >> (7 - (this.p & 7))) & 1;
    this.p++;
    return v;
  }
  u(n: number) {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + this.bit();
    return v;
  }
  ue() {
    let z = 0;
    while (this.bit() === 0) if (++z > 31) throw new FullDecode("broken exp-Golomb code");
    return 2 ** z - 1 + this.u(z);
  }
  se() {
    const k = this.ue();
    return k & 1 ? (k + 1) / 2 : -k / 2;
  }
}

class Writer {
  b = new Uint8Array(256);
  p = 0;
  room(bits: number) {
    if ((this.p + bits + 7) >> 3 <= this.b.length) return;
    const n = new Uint8Array(Math.max(this.b.length * 2, ((this.p + bits) >> 3) + 64));
    n.set(this.b);
    this.b = n;
  }
  bit(v: number) {
    this.room(1);
    if (v) this.b[this.p >> 3] = (this.b[this.p >> 3] ?? 0) | (0x80 >> (this.p & 7));
    this.p++;
  }
  u(n: number, v: number) {
    for (let i = n - 1; i >= 0; i--) this.bit(Math.floor(v / 2 ** i) & 1);
  }
  ue(v: number) {
    const n = Math.floor(Math.log2(v + 1));
    this.u(n, 0);
    this.u(n + 1, v + 1);
  }
  se(v: number) {
    this.ue(v > 0 ? 2 * v - 1 : -2 * v);
  }
  /** Bits [from, to) of `src`: bit by bit up to a byte boundary here, then a byte at a time (1.5 MB in a few ms). */
  copy(src: Bits, from: number, to: number) {
    src.p = from;
    while (this.p & 7 && src.p < to) this.bit(src.bit());
    const n = (to - src.p) >> 3;
    this.room(n * 8);
    const b = src.b;
    const s = src.p & 7;
    let i = src.p >> 3;
    let o = this.p >> 3;
    if (s === 0) {
      this.b.set(b.subarray(i, i + n), o);
    } else for (let k = 0; k < n; k++, i++) this.b[o++] = (((b[i] ?? 0) << s) | ((b[i + 1] ?? 0) >> (8 - s))) & 0xff;
    this.p += n * 8;
    src.p += n * 8;
    while (src.p < to) this.bit(src.bit());
  }
  bytes() {
    return this.b.subarray(0, (this.p + 7) >> 3);
  }
}

/** The RBSP of a NAL unit's payload: emulation prevention bytes (00 00 03) taken out. */
export function rbspOf(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  let n = 0;
  let zeros = 0;
  for (let i = 0; i < b.length; i++) {
    const x = b[i] as number;
    if (zeros >= 2 && x === 3) {
      zeros = 0;
      continue;
    }
    zeros = x === 0 ? zeros + 1 : 0;
    out[n++] = x;
  }
  return out.subarray(0, n);
}

/** The NAL payload of an RBSP: 03 after two zeros before 00 to 03, and behind two trailing zeros (§7.4.1). */
export function nalOf(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length + (b.length >> 1) + 1);
  let n = 0;
  let zeros = 0;
  for (let i = 0; i < b.length; i++) {
    const x = b[i] as number;
    if (zeros >= 2 && x <= 3) {
      out[n++] = 3;
      zeros = 0;
    }
    out[n++] = x;
    zeros = x === 0 ? zeros + 1 : 0;
  }
  // cabac_zero_words (00 00) at the end of a slice are written 00 00 03 (§7.4.2.10).
  if (zeros >= 2) out[n++] = 3;
  return out.subarray(0, n);
}

function scalingList(r: Bits, size: number) {
  let last = 8;
  let next = 8;
  for (let j = 0; j < size; j++) {
    if (next !== 0) next = (last + r.se() + 256) % 256;
    last = next === 0 ? last : next;
  }
}

/** §7.3.2.1.1, as far as the slice header needs it. */
function parseSps(rbsp: Uint8Array, ps: ParamSets) {
  const r = new Bits(rbsp);
  const profile = r.u(8);
  r.u(16);
  const id = r.ue();
  let separateColour = false;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    const chroma = r.ue();
    if (chroma === 3) separateColour = r.bit() === 1;
    r.ue();
    r.ue();
    r.bit();
    if (r.bit()) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (r.bit()) scalingList(r, i < 6 ? 16 : 64);
      }
    }
  }
  const frameNumBits = r.ue() + 4;
  const pocType = r.ue();
  let pocLsbBits = 0;
  let alwaysZero = false;
  if (pocType === 0) pocLsbBits = r.ue() + 4;
  else if (pocType === 1) {
    alwaysZero = r.bit() === 1;
    r.se();
    r.se();
    for (let n = r.ue(), i = 0; i < n; i++) r.se();
  }
  r.ue();
  r.bit();
  r.ue();
  r.ue();
  const frameMbsOnly = r.bit() === 1;
  ps.sps.set(id, { frameNumBits, pocType, pocLsbBits, alwaysZero, frameMbsOnly, separateColour });
}

/** §7.3.2.2, up to redundant_pic_cnt_present_flag. */
function parsePps(rbsp: Uint8Array, ps: ParamSets) {
  const r = new Bits(rbsp);
  const id = r.ue();
  const sps = r.ue();
  const cabac = r.bit() === 1;
  const bottomPoc = r.bit() === 1;
  const slices = r.ue() > 0;
  // Slice groups (FMO, Baseline only): their syntax is skipped by giving up on such a PPS's slices.
  if (slices) return void ps.pps.set(id, { sps, cabac, bottomPoc, slices, redundant: false, deblocking: false });
  r.ue();
  r.ue();
  r.bit();
  r.u(2);
  r.se();
  r.se();
  r.se();
  const deblocking = r.bit() === 1;
  r.bit();
  const redundant = r.bit() === 1;
  ps.pps.set(id, { sps, cabac, bottomPoc, slices, redundant, deblocking });
}

/** The SPS and PPS of an avcC (ISO/IEC 14496-15 §5.3.3.1). */
export function paramSets(avcC: Uint8Array): ParamSets {
  const ps: ParamSets = { sps: new Map(), pps: new Map() };
  let p = 5;
  for (const [kind, mask] of [
    [7, 0x1f],
    [8, 0xff],
  ] as const) {
    const n = (avcC[p++] ?? 0) & mask;
    for (let i = 0; i < n && p + 2 <= avcC.length; i++) {
      const len = ((avcC[p] ?? 0) << 8) | (avcC[p + 1] ?? 0);
      const nal = avcC.subarray(p + 2, p + 2 + len);
      p += 2 + len;
      try {
        parameterSet(kind, nal, ps);
      } catch {
        // A parameter set we cannot read: a slice that needs it gives up (FullDecode) when it comes.
      }
    }
  }
  return ps;
}

function parameterSet(kind: number, nal: Uint8Array, ps: ParamSets) {
  if (kind === 7) parseSps(rbspOf(nal.subarray(1)), ps);
  else parsePps(rbspOf(nal.subarray(1)), ps);
}

/**
 * A non-IDR I slice (NAL type 1) as an IDR slice (type 5): the whole NAL unit, header byte first. Throws
 * `FullDecode` when the slice is not one that can be.
 */
export function idrSlice(nal: Uint8Array, ps: ParamSets): Uint8Array {
  const refIdc = ((nal[0] ?? 0) >> 5) & 3;
  if (refIdc === 0) throw new FullDecode("a keyframe that is no reference picture");
  const rbsp = rbspOf(nal.subarray(1));
  const r = new Bits(rbsp);
  const firstMb = r.ue();
  const sliceType = r.ue();
  const ppsId = r.ue();
  const pps = ps.pps.get(ppsId);
  const sps = pps && ps.sps.get(pps.sps);
  if (!pps || !sps) throw new FullDecode("a slice without its parameter sets");
  if (pps.slices) throw new FullDecode("slice groups");
  // I (2) and SI (4); a P or B slice in a keyframe needs the pictures before it.
  if (sliceType % 5 !== 2 && sliceType % 5 !== 4) throw new FullDecode("a keyframe with a P or B slice");
  const colour = sps.separateColour ? r.u(2) : -1;
  r.u(sps.frameNumBits);
  if (!sps.frameMbsOnly && r.bit()) throw new FullDecode("field pictures");
  let bottom: number | null = null;
  const deltas: number[] = [];
  if (sps.pocType === 0) {
    r.u(sps.pocLsbBits);
    if (pps.bottomPoc) bottom = r.se();
  } else if (sps.pocType === 1 && !sps.alwaysZero) {
    deltas.push(r.se());
    if (pps.bottomPoc) deltas.push(r.se());
  }
  const redundant = pps.redundant ? r.ue() : -1;
  // dec_ref_pic_marking (§7.3.3.3): the non-IDR form, its operations dropped (an IDR clears the references anyway).
  if (r.bit())
    for (let op = r.ue(); op !== 0; op = r.ue()) {
      if (op === 1 || op === 3) r.ue();
      if (op === 2) r.ue();
      if (op === 3 || op === 6) r.ue();
      if (op === 4) r.ue();
      if (op > 6) throw new FullDecode("broken memory management operation");
    }
  const rest = r.p;
  r.se(); // slice_qp_delta
  if (sliceType % 5 === 4) r.se(); // slice_qs_delta
  if (pps.deblocking && r.ue() !== 1) {
    r.se();
    r.se();
  }
  const headerEnd = r.p;

  const w = new Writer();
  w.ue(firstMb);
  w.ue(sliceType);
  w.ue(ppsId);
  if (colour >= 0) w.u(2, colour);
  w.u(sps.frameNumBits, 0);
  if (!sps.frameMbsOnly) w.bit(0);
  w.ue(0); // idr_pic_id
  if (sps.pocType === 0) {
    w.u(sps.pocLsbBits, 0);
    if (bottom !== null) w.se(bottom);
  }
  for (const d of deltas) w.se(d);
  if (redundant >= 0) w.ue(redundant);
  w.bit(0); // no_output_of_prior_pics_flag: the pictures before still come out
  w.bit(0); // long_term_reference_flag
  w.copy(r, rest, headerEnd);
  let body: Uint8Array;
  if (pps.cabac) {
    // slice_data starts byte-aligned behind cabac_alignment_one_bit; the rest goes over as it is.
    for (r.p = headerEnd; r.p & 7; ) if (!r.bit()) throw new FullDecode("broken CABAC alignment");
    while (w.p & 7) w.bit(1);
    const head = w.bytes();
    body = new Uint8Array(head.length + rbsp.length - (r.p >> 3));
    body.set(head);
    body.set(rbsp.subarray(r.p >> 3), head.length);
  } else {
    // CAVLC: the macroblocks follow the header bit for bit, up to and with the rbsp_stop_one_bit.
    let last = rbsp.length - 1;
    while (last >= 0 && rbsp[last] === 0) last--;
    if (last < 0) throw new FullDecode("an empty slice");
    const stop = last * 8 + 7 - Math.log2((rbsp[last] ?? 1) & -(rbsp[last] ?? 1));
    if (stop < headerEnd) throw new FullDecode("slice header runs past the NAL unit");
    w.copy(r, headerEnd, stop + 1);
    body = w.bytes();
  }
  const payload = nalOf(body);
  const out = new Uint8Array(1 + payload.length);
  out[0] = (refIdc << 5) | 5;
  out.set(payload, 1);
  return out;
}

/**
 * One keyframe sample (length-prefixed NAL units, `at` their header bytes from `nals`) with every non-IDR I slice
 * made an IDR slice. Parameter sets inside the sample update `ps` first. Unchanged (the same buffer) when the
 * picture is an IDR already or has no slice to rewrite.
 */
export function idrSample(sample: Uint8Array, lenSize: number, at: number[], ps: ParamSets): Uint8Array {
  const parts: Uint8Array[] = [];
  let changed = false;
  for (const [i, p] of at.entries()) {
    const end = (at[i + 1] ?? sample.length + lenSize) - lenSize;
    const nal = sample.subarray(p, end);
    const type = (nal[0] ?? 0) & 0x1f;
    if (type === 5) return sample;
    if (type >= 2 && type <= 4) throw new FullDecode("data partitioning");
    if (type === 7 || type === 8) {
      try {
        parameterSet(type, nal, ps);
      } catch {}
    }
    // A P or B picture flagged as a keyframe (seen on staging at a cut file's start) is no open GOP: it goes as it
    // is, as before, and the decoder drops or conceals it; the next keyframe starts afresh.
    if (type === 1 && !intra(nal)) return sample;
    const out = type === 1 ? idrSlice(nal, ps) : nal;
    changed ||= out !== nal;
    parts.push(out);
  }
  if (!changed) return sample;
  const out = new Uint8Array(parts.reduce((n, x) => n + lenSize + x.length, 0));
  let o = 0;
  for (const x of parts) {
    // A NAL unit that grew past what its length field holds (1 or 2 bytes): the sample cannot carry it.
    if (x.length >= 256 ** lenSize) throw new FullDecode("rewritten NAL unit too long for its length field");
    for (let i = 0; i < lenSize; i++) out[o + i] = Math.floor(x.length / 256 ** (lenSize - 1 - i)) & 0xff;
    out.set(x, o + lenSize);
    o += lenSize + x.length;
  }
  return out;
}

/** Whether a slice NAL unit is I or SI (its slice_type, the header's second field). */
function intra(nal: Uint8Array) {
  const r = new Bits(rbspOf(nal.subarray(1, 16)));
  try {
    r.ue();
    const t = r.ue() % 5;
    return t === 2 || t === 4;
  } catch {
    return false;
  }
}

/**
 * Whether an Annex B stream of keyframes (start codes) holds a non-IDR I picture: an open GOP, whose keyframes
 * `-skip_frame nokey` decodes out of order. For the whole-file read, which has no samples to rewrite.
 */
export function hasOpenGop(annexB: Uint8Array): boolean {
  const ps: ParamSets = { sps: new Map(), pps: new Map() };
  const starts: number[] = [];
  for (let i = 0; i + 2 < annexB.length; i++)
    if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1) {
      starts.push(i + 3);
      i += 2;
    }
  for (const [n, s] of starts.entries()) {
    let end = (starts[n + 1] ?? annexB.length + 3) - 3;
    while (end > s && annexB[end - 1] === 0) end--;
    const nal = annexB.subarray(s, end);
    const type = (nal[0] ?? 0) & 0x1f;
    if (type === 7 || type === 8) {
      try {
        parameterSet(type, nal, ps);
      } catch {}
    } else if (type === 1 && intra(nal)) return true;
  }
  return false;
}
