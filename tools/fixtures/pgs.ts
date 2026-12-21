// A minimal image subtitle stream: a raw HDMV PGS (.sup) file with one bitmap cue, written by hand because ffmpeg
// cannot turn text into bitmap subtitles. Layout from the public Blu-ray PGS descriptions: each segment is
// "PG", PTS and DTS (90 kHz, u32), type (PCS 0x16, WDS 0x17, PDS 0x14, ODS 0x15, END 0x80), size (u16), payload.

const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];

function segment(type: number, pts: number, payload: number[]): number[] {
  return [0x50, 0x47, ...u32(pts), ...u32(0), type, ...u16(payload.length), ...payload];
}

/** PGS run-length coding of one line of palette indexes, ending with the 00 00 line terminator. */
export function rleLine(line: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < line.length; ) {
    const c = line[i] ?? 0;
    let n = 1;
    while (i + n < line.length && line[i + n] === c && n < 16383) n++;
    i += n;
    if (c !== 0 && n < 3) for (let k = 0; k < n; k++) out.push(c);
    else if (c === 0) out.push(0, ...(n < 64 ? [n] : [0x40 | (n >> 8), n & 0xff]));
    else out.push(0, ...(n < 64 ? [0x80 | n, c] : [0xc0 | (n >> 8), n & 0xff, c]));
  }
  out.push(0, 0);
  return out;
}

/** One cue showing a framed box (white border, dark fill) from `fromS` to `toS` on a `width`×`height` frame. */
export function pgsCue(width: number, height: number, fromS: number, toS: number): Uint8Array {
  const [w, h] = [96, 24];
  const [x, y] = [(width - w) >> 1, height - h - 8];
  const rows = Array.from({ length: h }, (_, r) =>
    Array.from({ length: w }, (_, c) => (r < 2 || r >= h - 2 || c < 2 || c >= w - 2 ? 1 : 2)),
  );
  const rle = rows.flatMap(rleLine);
  const [on, off] = [Math.round(fromS * 90000), Math.round(toS * 90000)];
  const window = [1, 0, ...u16(x), ...u16(y), ...u16(w), ...u16(h)];
  // Palette entries: index, Y, Cr, Cb, alpha. 0 = transparent, 1 = white, 2 = near black.
  const palette = [0, 0, ...[0, 16, 128, 128, 0], ...[1, 235, 128, 128, 255], ...[2, 32, 128, 128, 220]];
  const object = [...u16(0), 0, 0xc0, ...u32(rle.length + 4).slice(1), ...u16(w), ...u16(h), ...rle];
  const pcs = (num: number, state: number, shown: boolean) => [
    ...u16(width),
    ...u16(height),
    0x10,
    ...u16(num),
    state,
    0,
    0,
    shown ? 1 : 0,
    ...(shown ? [...u16(0), 0, 0, ...u16(x), ...u16(y)] : []),
  ];
  return new Uint8Array([
    ...segment(0x16, on, pcs(0, 0x80, true)),
    ...segment(0x17, on, window),
    ...segment(0x14, on, palette),
    ...segment(0x15, on, object),
    ...segment(0x80, on, []),
    ...segment(0x16, off, pcs(1, 0x00, false)),
    ...segment(0x17, off, window),
    ...segment(0x80, off, []),
  ]);
}
