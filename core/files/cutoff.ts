// Whether a Matroska file ends before its own header says it does, or has the full size but nothing in its end: an
// unfinished copy or download (many downloaders reserve the whole size first). The seek index (Cues) usually sits at
// the end and is lost with it, so such a file plays only from the front, up to the break.
import { open } from "node:fs/promises";

/** Stored as a file's `probeError` beside a good probe: Health lists the file, and it still plays from the start. */
export const CUT_OFF = "probe.incomplete";

/** So many zero bytes at the end are no padding. */
const TAIL = 65_536;

/** An EBML size at `i`: its value and where the next byte is; null when it is unknown (a live muxer) or not in `b`. */
function sizeAt(b: Uint8Array, i: number): { size: number; next: number } | null {
  const len = Math.clz32(b[i] ?? 0) - 23;
  if (len > 8 || i + len > b.length) return null;
  let size = (b[i] ?? 0) & (0xff >> len);
  let unknown = size === 0xff >> len;
  for (let k = 1; k < len; k++) {
    unknown &&= b[i + k] === 0xff;
    size = size * 256 + (b[i + k] ?? 0);
  }
  return unknown ? null : { size, next: i + len };
}

/** Reads the file's first 4 KB and its last 64. False for every other container, and for a Segment of unknown size. */
export async function cutOff(path: string): Promise<boolean> {
  const fh = await open(path, "r");
  try {
    const { buffer, bytesRead } = await fh.read(Buffer.alloc(4096), 0, 4096, 0);
    const b = buffer.subarray(0, bytesRead);
    const ebml = b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3 ? sizeAt(b, 4) : null;
    const seg = ebml ? ebml.next + ebml.size : 0;
    if (!seg || seg + 4 > b.length || b.readUInt32BE(seg) !== 0x18538067) return false;
    const body = sizeAt(b, seg + 4);
    if (!body) return false;
    const { size } = await fh.stat();
    if (body.next + body.size > size) return true;
    if (size < 2 * TAIL) return false;
    const tail = await fh.read(Buffer.alloc(TAIL), 0, TAIL, size - TAIL);
    return tail.bytesRead === TAIL && tail.buffer.every((x) => x === 0);
  } finally {
    await fh.close();
  }
}
