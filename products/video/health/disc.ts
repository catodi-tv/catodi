// Reads a Blu-ray disc image without mounting it (spec.md "Disc images"): its UDF file system, then the playlists,
// which say what the disc plays, how long it runs and which language each track is in (ffmpeg gives none of that).
// Read-only, a few hundred KB of the image.
import { type FileHandle, open } from "node:fs/promises";
import { defineError, Problem } from "@catodi/kernel";

export const discErrors = {
  unreadable: defineError({
    code: "disc.unreadable",
    status: 422,
    title: "Catodi found no film on this disc image. It is broken, not a disc, or made in a way Catodi cannot read.",
  }),
  dvd: defineError({
    code: "disc.dvd",
    status: 422,
    title: "This is a DVD image. Catodi repackages Blu-ray images only; make an .mkv file from it with another tool.",
  }),
  protected: defineError({
    code: "disc.protected",
    status: 422,
    title: "This disc image is copy-protected, so Catodi cannot read the film on it.",
  }),
};

export type DiscTrack = {
  /** The track's number in the disc's streams (MPEG-TS PID). */
  pid: number;
  kind: "video" | "audio" | "subtitle";
  /** ISO 639-2, as the disc says it. */
  lang: string | null;
  /** Blu-ray PCM, which Matroska cannot hold as it is. */
  pcm: boolean;
};
export type DiscTitle = {
  /** `800` for `00800.mpls`. */
  playlist: number;
  seconds: number;
  /** The size of the clips it plays: at most what the repackaged file takes. */
  bytes: number;
  tracks: DiscTrack[];
};

const SECTOR = 2048;
/** Playlists and folders are a few KB; a broken image must not fill the memory. */
const MAX_SMALL = 8 * 1024 ** 2;

type Read = (at: number, length: number) => Promise<Buffer>;
/** A block inside a UDF partition (an index into the volume's partition maps). */
type Block = { part: number; block: number };
type Entry = { size: number; extents: (Block & { bytes: number })[]; inline?: Buffer };

/** The files of a UDF volume (ECMA-167, UDF 1.02 to 2.60). Throws on anything it does not understand. */
async function udf(read: Read) {
  const tag = (b: Buffer) => b.readUInt16LE(0);
  const anchor = await read(256 * SECTOR, SECTOR);
  if (tag(anchor) !== 2) throw new Error("no UDF anchor");
  const volume = await read(
    anchor.readUInt32LE(20) * SECTOR,
    Math.floor(Math.min(anchor.readUInt32LE(16), 64 * SECTOR) / SECTOR) * SECTOR,
  );
  const partitions = new Map<number, number>();
  let logical: Buffer | undefined;
  for (let i = 0; i < volume.length; i += SECTOR) {
    const d = volume.subarray(i, i + SECTOR);
    if (tag(d) === 8) break;
    if (tag(d) === 5) partitions.set(d.readUInt16LE(22), d.readUInt32LE(188));
    if (tag(d) === 6) logical ??= d;
  }
  if (!logical) throw new Error("no logical volume");

  /** Block in the partition → sector of the image, per partition map. */
  const maps: ((block: number) => number)[] = [];
  const sectorOf = (b: Block) => {
    const map = maps[b.part];
    if (!map) throw new Error(`no partition ${b.part}`);
    return map(b.block);
  };

  async function entry(at: Block): Promise<Entry> {
    const b = await read(sectorOf(at) * SECTOR, SECTOR);
    const extended = tag(b) === 266;
    if (!extended && tag(b) !== 261) throw new Error("no file entry");
    const size = Number(b.readBigUInt64LE(56));
    const from = (extended ? 216 : 176) + b.readUInt32LE(extended ? 208 : 168);
    const ads = b.subarray(from, from + b.readUInt32LE(extended ? 212 : 172));
    const form = b.readUInt16LE(34) & 7;
    if (form === 3) return { size, extents: [], inline: ads.subarray(0, size) };
    if (form > 1) throw new Error("unknown allocation descriptors");
    const extents: Entry["extents"] = [];
    const step = form === 0 ? 8 : 16;
    for (let i = 0; i + step <= ads.length; i += step) {
      const raw = ads.readUInt32LE(i);
      // shortcut: a list that goes on in another block (type 3) is cut here: only a file in 200 pieces or more has one.
      if (raw === 0 || raw >>> 30 === 3) break;
      extents.push({
        bytes: raw & 0x3fffffff,
        block: ads.readUInt32LE(i + 4),
        part: form === 0 ? at.part : ads.readUInt16LE(i + 8),
      });
    }
    return { size, extents };
  }

  const count = logical.readUInt32LE(268);
  if (count > 8) throw new Error("too many partition maps"); // a disc has one or two; a broken image says anything
  for (let i = 0, p = 440; i < count; i++) {
    const metadata =
      logical[p] === 2 && logical.toString("latin1", p + 5, p + 28).startsWith("*UDF Metadata Partition");
    if (logical[p] !== 1 && !metadata) throw new Error("unknown partition map");
    const start = partitions.get(logical.readUInt16LE(p + (metadata ? 38 : 4)));
    if (start === undefined) throw new Error("no such partition");
    if (!metadata) maps.push((block) => start + block);
    else {
      // UDF 2.50 and later: folders and file entries live in a file of the plain partition.
      maps.push((block) => start + block);
      const file = await entry({ part: i, block: logical.readUInt32LE(p + 40) });
      maps[i] = (block) => {
        let left = block;
        for (const x of file.extents) {
          const blocks = Math.ceil(x.bytes / SECTOR);
          if (left < blocks) return start + x.block + left;
          left -= blocks;
        }
        throw new Error("outside the metadata file");
      };
    }
    p += logical[p + 1] as number;
  }

  /** Part of a file, sector by sector (a metadata file may be in pieces). */
  async function bytes(e: Entry, from = 0, length = e.size): Promise<Buffer> {
    if (e.inline) return e.inline.subarray(from, from + length);
    if (length > MAX_SMALL) throw new Error("too large");
    const out: Buffer[] = [];
    let at = 0;
    for (const x of e.extents) {
      for (let k = Math.max(0, Math.floor((from - at) / SECTOR)); k * SECTOR < x.bytes; k++) {
        const start = at + k * SECTOR;
        if (start >= from + length) break;
        const b = await read(sectorOf({ part: x.part, block: x.block + k }) * SECTOR, SECTOR);
        out.push(b.subarray(Math.max(0, from - start), Math.min(SECTOR, x.bytes - k * SECTOR, from + length - start)));
      }
      at += x.bytes;
    }
    return Buffer.concat(out);
  }

  const icb = (b: Buffer, at: number): Block => ({ block: b.readUInt32LE(at + 4), part: b.readUInt16LE(at + 8) });

  async function list(folder: Block): Promise<Map<string, Block>> {
    const b = await bytes(await entry(folder));
    const out = new Map<string, Block>();
    for (let p = 0; p + 38 <= b.length && b.readUInt16LE(p) === 257; ) {
      const nameLength = b[p + 19] as number;
      const nameAt = p + 38 + b.readUInt16LE(p + 36);
      // Deleted entries and the parent folder have no name to look up.
      if (nameLength > 1 && !((b[p + 18] as number) & 0x0c)) {
        const raw = Buffer.from(b.subarray(nameAt + 1, nameAt + nameLength));
        const name = b[nameAt] === 16 ? raw.swap16().toString("utf16le") : raw.toString("latin1");
        out.set(name.toUpperCase(), icb(b, p + 20));
      }
      p = Math.ceil((nameAt + nameLength - p) / 4) * 4 + p;
    }
    return out;
  }

  const set = await read(sectorOf(icb(logical, 248)) * SECTOR, SECTOR);
  if (tag(set) !== 256) throw new Error("no file set");
  return { root: await list(icb(set, 400)), list, entry, bytes };
}

/** What one `.mpls` playlist plays; null when it is no playlist. Times are in 1/45000 s. */
export function parsePlaylist(b: Buffer): { seconds: number; clips: string[]; tracks: DiscTrack[] } | null {
  if (b.toString("latin1", 0, 4) !== "MPLS") return null;
  const start = b.readUInt32BE(8);
  const items = b.readUInt16BE(start + 6);
  const clips: string[] = [];
  let ticks = 0;
  let longest = -1;
  let tracks: DiscTrack[] = [];
  for (let i = 0, p = start + 10; i < items; i++) {
    const length = b.readUInt16BE(p);
    clips.push(b.toString("latin1", p + 2, p + 7));
    const ran = b.readUInt32BE(p + 18) - b.readUInt32BE(p + 14);
    ticks += ran;
    if (ran > longest) {
      longest = ran;
      const angles = (b[p + 12] as number) & 0x10 ? 2 + ((b[p + 34] as number) - 1) * 10 : 0;
      tracks = parseTracks(b, p + 34 + angles);
    }
    p += 2 + length;
  }
  return { seconds: ticks / 45_000, clips, tracks };
}

/** A play item's track table: the first picture, every sound track and every picture subtitle of the main clip. */
function parseTracks(b: Buffer, at: number): DiscTrack[] {
  const out: DiscTrack[] = [];
  const counts = [b[at + 4], b[at + 5], b[at + 6]] as number[];
  const kinds = ["video", "audio", "subtitle"] as const;
  let p = at + 16;
  for (const [k, count] of counts.entries())
    for (let i = 0; i < count; i++) {
      const entry = p + 1;
      const attributes = entry + (b[p] as number) + 1;
      p = attributes + (b[attributes - 1] as number);
      // Type 1: in the main clip. The others belong to another file (picture in picture, extras).
      if (b[entry] !== 1) continue;
      const kind = kinds[k] as DiscTrack["kind"];
      const coding = b[attributes] as number;
      // A second picture is Dolby Vision's extra layer; 0x92 is a text subtitle no tool reads.
      if ((kind === "video" && out.length) || (kind === "subtitle" && coding !== 0x90)) continue;
      const langAt = kind === "audio" ? attributes + 2 : attributes + 1;
      const lang = b.toString("latin1", langAt, langAt + 3).toLowerCase();
      out.push({
        pid: b.readUInt16BE(entry + 1),
        kind,
        lang: kind !== "video" && /^[a-z]{3}$/.test(lang) ? lang : null,
        pcm: kind === "audio" && coding === 0x80,
      });
    }
  return out;
}

/** Lengths this close are the same film (one disc has its film at 1:41:28 and, with a logo, at 1:41:30). */
const SAME_S = 5;
/** Shorter than this share of the longest is an extra, not another cut of the film. */
const FILM_SHARE = 0.75;

/**
 * The films to choose from, the longest first: per length one playlist (the most tracks, then the lowest number),
 * without extras and menus that repeat a clip.
 * shortcut: a disc with many fake playlists of the film's own length (clips shuffled to stop copies) may give a
 * wrong order; compare the clips' own timestamps if a household has such a disc.
 */
export function films(all: DiscTitle[]): DiscTitle[] {
  const longest = Math.max(0, ...all.map((t) => t.seconds));
  const best = all
    .filter((t) => t.seconds >= longest * FILM_SHARE && t.tracks.some((s) => s.kind === "video"))
    .sort((a, b) => b.tracks.length - a.tracks.length || a.playlist - b.playlist);
  const out: DiscTitle[] = [];
  for (const t of best) if (!out.some((o) => Math.abs(o.seconds - t.seconds) <= SAME_S)) out.push(t);
  return out.sort((a, b) => b.seconds - a.seconds);
}

/** The films on a Blu-ray disc image, the longest first. Throws `disc.unreadable`, `disc.dvd` or `disc.protected`. */
export async function readDisc(path: string): Promise<DiscTitle[]> {
  let f: FileHandle | undefined;
  try {
    f = await open(path, "r");
    return films(await titles(f));
  } catch (err) {
    if (err instanceof Problem) throw err;
    throw new Problem(discErrors.unreadable, {}, String((err as Error).message ?? err).slice(0, 200));
  } finally {
    await f?.close();
  }
}

async function titles(f: FileHandle): Promise<DiscTitle[]> {
  const disc = await udf(async (at, length) => {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(length), 0, length, at);
    if (bytesRead < length) throw new Error("the image ends too early");
    return buffer;
  });
  const bdmv = disc.root.get("BDMV");
  if (!bdmv) throw disc.root.has("VIDEO_TS") ? new Problem(discErrors.dvd) : new Error("no BDMV folder");
  const folders = await disc.list(bdmv);
  const [playlists, stream] = [folders.get("PLAYLIST"), folders.get("STREAM")];
  if (!playlists || !stream) throw new Error("no playlists");
  const clips = await disc.list(stream);
  const sizes = new Map<string, number>();
  const sizeOf = async (clip: string) => {
    const at = clips.get(`${clip}.M2TS`);
    if (!at) return null;
    const known = sizes.get(clip) ?? (await disc.entry(at)).size;
    sizes.set(clip, known);
    return known;
  };

  const out: (DiscTitle & { clip: string })[] = [];
  for (const [name, at] of await disc.list(playlists)) {
    if (!/^\d{5}\.MPLS$/.test(name)) continue;
    const p = parsePlaylist(await disc.bytes(await disc.entry(at)));
    if (!p?.clips.length) continue;
    const own = [...new Set(p.clips)];
    if (p.clips.length > 2 * own.length) continue; // a menu's loop
    const bytes = await Promise.all(own.map(sizeOf));
    if (bytes.includes(null)) continue; // plays a clip this image does not have
    const biggest = own.reduce((a, b) => ((sizes.get(b) ?? 0) > (sizes.get(a) ?? 0) ? b : a));
    out.push({
      playlist: Number.parseInt(name, 10),
      seconds: p.seconds,
      bytes: (bytes as number[]).reduce((a, b) => a + b, 0),
      tracks: p.tracks,
      clip: biggest,
    });
  }
  const main = films(out)[0] as (typeof out)[number] | undefined;
  if (!main) throw new Error("no playlist with a picture");

  // Every 192-byte packet carries the sync byte 0x47 after its 4-byte header; encrypted, only the first of 32 does.
  const UNIT = 6144;
  const m2ts = await disc.entry(clips.get(`${main.clip}.M2TS`) as Block);
  const unit = await disc.bytes(m2ts, Math.floor(m2ts.size / 2 / UNIT) * UNIT, UNIT);
  for (let i = 4; i < UNIT; i += 192) if (unit[i] !== 0x47) throw new Problem(discErrors.protected);
  return out.map(({ clip: _, ...t }) => t);
}
