// A minimal PGS (Blu-ray presentation graphics) subtitle stream for the self-test's burn-in case: ffmpeg decodes PGS
// but cannot encode it, so the worker writes one itself. Segment layout from the public Blu-ray PGS description
// (segment header "PG", PTS/DTS at 90 kHz; PCS 0x16, WDS 0x17, PDS 0x14, ODS 0x15, END 0x80).

const be = (n: number, bytes: number) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * (bytes - 1 - i))) & 0xff);

function segment(type: number, ptsS: number, body: number[]): number[] {
  return [0x50, 0x47, ...be(Math.round(ptsS * 90_000), 4), ...be(0, 4), type, ...be(body.length, 2), ...body];
}

/** Run-length coded rows of one colour (palette entry 1): `0x00, 0xC0|hi, lo, colour` per row, `0x00 0x00` ends it. */
function rle(w: number, h: number): number[] {
  const row = [0x00, 0xc0 | (w >> 8), w & 0xff, 1, 0x00, 0x00];
  return Array.from({ length: h }, () => row).flat();
}

/**
 * One box `w` × `h` at (`x`, `y`) on a `width` × `height` screen, shown from `fromS` to `toS`. Returns the bytes of
 * a `.sup` file (two display sets: show, then clear).
 */
export function pgsBox(o: {
  width: number;
  height: number;
  x: number;
  y: number;
  w: number;
  h: number;
  fromS: number;
  toS: number;
}): Uint8Array {
  const window = [1, 0, ...be(o.x, 2), ...be(o.y, 2), ...be(o.w, 2), ...be(o.h, 2)];
  const data = rle(o.w, o.h);
  const show = [
    // PCS: size, frame rate, composition 0, epoch start, no palette update, palette 0, one object at (x, y).
    ...segment(0x16, o.fromS, [
      ...be(o.width, 2),
      ...be(o.height, 2),
      0x10,
      ...be(0, 2),
      0x80,
      0,
      0,
      1,
      ...be(0, 2),
      0,
      0,
      ...be(o.x, 2),
      ...be(o.y, 2),
    ]),
    ...segment(0x17, o.fromS, window),
    // PDS: palette 0, version 0, entry 1 = white (Y 235, Cr 128, Cb 128), opaque.
    ...segment(0x14, o.fromS, [0, 0, 1, 235, 128, 128, 255]),
    // ODS: object 0, version 0, first and last fragment, data length (with the 4 size bytes), size, RLE.
    ...segment(0x15, o.fromS, [...be(0, 2), 0, 0xc0, ...be(data.length + 4, 3), ...be(o.w, 2), ...be(o.h, 2), ...data]),
    ...segment(0x80, o.fromS, []),
  ];
  const clear = [
    ...segment(0x16, o.toS, [...be(o.width, 2), ...be(o.height, 2), 0x10, ...be(1, 2), 0x00, 0, 0, 0]),
    ...segment(0x17, o.toS, window),
    ...segment(0x80, o.toS, []),
  ];
  return new Uint8Array([...show, ...clear]);
}
