// Builds small Blu-ray disc images for tests: a UDF volume with the given files, `.mpls` playlists and clips. Only
// what disc.ts reads is filled in; nothing here comes from a real disc.
const SECTOR = 2048;
/** Where the plain partition starts, and where file contents start in it. */
const PARTITION = 300;
const CONTENT = 200;

const str = (s: string) => Buffer.from(s, "latin1");
const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);

/** A clip of `units` 6144-byte units; `locked`: encrypted, as a protected disc's (only the first packet is plain). */
export function clip(units: number, locked = false): Buffer {
  const b = Buffer.alloc(units * 6144, 1);
  for (let i = 4; i < b.length; i += 192) if (!locked || i % 6144 === 4) b[i] = 0x47;
  return b;
}

/** An `.mpls` playlist: its play items, and the tracks every item lists. */
export function playlist(p: {
  items: { clip: string; seconds: number; angles?: number }[];
  audio?: string[];
  subtitles?: string[];
  pcm?: boolean;
}): Buffer {
  const track = (pid: number, attributes: Buffer) =>
    Buffer.concat([Buffer.from([9, 1]), u16(pid), Buffer.alloc(6), Buffer.from([attributes.length]), attributes]);
  const audio = p.audio ?? [];
  const subtitles = p.subtitles ?? [];
  const table = Buffer.concat([
    Buffer.from([0, 0, 0, 0, 1, audio.length, subtitles.length]),
    Buffer.alloc(9),
    track(0x1011, Buffer.from([0x1b, 0x62, 0, 0, 0])),
    ...audio.map((l, i) => track(0x1100 + i, Buffer.concat([Buffer.from([p.pcm ? 0x80 : 0x82, 0x61]), str(l)]))),
    ...subtitles.map((l, i) => track(0x1200 + i, Buffer.concat([Buffer.from([0x90]), str(l), Buffer.alloc(1)]))),
  ]);
  const items = p.items.map((x) => {
    const b = Buffer.alloc(32);
    b.write(`${x.clip}M2TS`, 0, "latin1");
    b[10] = x.angles ? 0x10 : 0;
    b.writeUInt32BE(45_000, 12);
    b.writeUInt32BE(45_000 + x.seconds * 45_000, 16);
    const angles = x.angles ? Buffer.concat([Buffer.from([x.angles, 0]), Buffer.alloc((x.angles - 1) * 10)]) : [];
    const item = Buffer.concat([b, Buffer.from(angles), table]);
    return Buffer.concat([u16(item.length), item]);
  });
  const head = Buffer.alloc(40);
  head.write("MPLS0200", 0, "latin1");
  head.writeUInt32BE(40, 8);
  const list = Buffer.alloc(10);
  list.writeUInt16BE(items.length, 6);
  return Buffer.concat([head, list, ...items]);
}

/**
 * A UDF image with these files (`BDMV/STREAM/00001.m2ts` → content). `metadata`: as Blu-ray has it (UDF 2.50), with
 * folders and file entries in a metadata file that lies in two pieces; else all in the plain partition (UDF 1.02).
 */
export function image(files: Record<string, Buffer>, metadata: boolean): Buffer {
  const out = Buffer.alloc((PARTITION + CONTENT + 1) * SECTOR + sizeOf(files));
  /** Block of the folder partition → block of the plain one. */
  const placed = (n: number) => (!metadata ? n : n < 4 ? n + 1 : n + 40);
  const sector = (n: number) => out.subarray((PARTITION + n) * SECTOR);
  let blocks = 0;
  let content = CONTENT;
  const part = metadata ? 1 : 0;

  /** A file entry; `ads` are its extents in the given partition. */
  const entry = (at: Buffer, size: number, ads: { bytes: number; block: number }[], inPart: number) => {
    const long = inPart !== part;
    const [tag, lengths, head] = metadata ? [266, 208, 216] : [261, 168, 176];
    at.writeUInt16LE(tag as number, 0);
    at.writeUInt16LE(long ? 1 : 0, 34);
    at.writeBigUInt64LE(BigInt(size), 56);
    at.writeUInt32LE(4, lengths as number); // four bytes of extended attributes, to be skipped
    at.writeUInt32LE(ads.length * (long ? 16 : 8), (lengths as number) + 4);
    for (const [i, a] of ads.entries()) {
      const p = (head as number) + 4 + i * (long ? 16 : 8);
      at.writeUInt32LE(a.bytes, p);
      at.writeUInt32LE(a.block, p + 4);
      if (long) at.writeUInt16LE(inPart, p + 8);
    }
  };
  const file = (b: Buffer) => {
    const block = blocks++;
    entry(sector(placed(block)), b.length, [{ bytes: b.length, block: content }], 0);
    b.copy(sector(content));
    content += Math.ceil(b.length / SECTOR);
    return block;
  };
  const folder = (paths: Record<string, Buffer>): number => {
    const names = [...new Set(Object.keys(paths).map((p) => p.split("/")[0] as string))];
    const ids = [Buffer.alloc(40)];
    ids[0]?.writeUInt16LE(257, 0);
    ids[0]?.writeUInt8(0x0a, 18); // the parent folder
    for (const [i, name] of names.entries()) {
      const own = paths[name];
      const below = Object.entries(paths).filter(([p]) => p.startsWith(`${name}/`));
      const block = own ? file(own) : folder(Object.fromEntries(below.map(([p, b]) => [p.slice(name.length + 1), b])));
      // Names come in 8 and in 16 bits per letter.
      const text =
        i % 2 ? Buffer.concat([Buffer.from([16]), Buffer.from(name, "utf16le").swap16()]) : str(`\x08${name}`);
      const id = Buffer.alloc(Math.ceil((38 + text.length) / 4) * 4);
      id.writeUInt16LE(257, 0);
      id.writeUInt8(own ? 0 : 2, 18);
      id.writeUInt8(text.length, 19);
      id.writeUInt32LE(block, 24);
      id.writeUInt16LE(part, 28);
      text.copy(id, 38);
      ids.push(id);
    }
    const list = Buffer.concat(ids);
    const [self, body] = [blocks++, blocks++];
    entry(sector(placed(self)), list.length, [{ bytes: list.length, block: body }], part);
    list.copy(sector(placed(body)));
    return self;
  };

  const set = blocks++;
  const root = folder(files);
  const at = sector(placed(set));
  at.writeUInt16LE(256, 0);
  at.writeUInt32LE(root, 404);
  at.writeUInt16LE(part, 408);
  if (metadata) {
    const pieces = [
      { bytes: 4 * SECTOR, block: 1 },
      { bytes: (blocks - 4) * SECTOR, block: 44 },
    ];
    // Its own extents count in the plain partition, as short ones.
    entry(sector(0), blocks * SECTOR, pieces, part);
  }

  const anchor = out.subarray(256 * SECTOR);
  anchor.writeUInt16LE(2, 0);
  anchor.writeUInt32LE(16 * SECTOR, 16);
  anchor.writeUInt32LE(32, 20);
  const partition = out.subarray(33 * SECTOR);
  partition.writeUInt16LE(5, 0);
  partition.writeUInt32LE(PARTITION, 188);
  const volume = out.subarray(34 * SECTOR);
  volume.writeUInt16LE(6, 0);
  volume.writeUInt32LE(set, 252);
  volume.writeUInt16LE(part, 256);
  volume.writeUInt32LE(metadata ? 2 : 1, 268);
  volume.set([1, 6], 440);
  if (metadata) {
    volume.set([2, 64], 446);
    volume.write("*UDF Metadata Partition", 446 + 5, "latin1");
  }
  out.writeUInt16LE(8, 35 * SECTOR);
  return out;
}

const sizeOf = (files: Record<string, Buffer>) =>
  Object.values(files).reduce((n, b) => n + Math.ceil(b.length / SECTOR) * SECTOR, 0);
