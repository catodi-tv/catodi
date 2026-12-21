// The generated music fixture library (tests only): a few albums, a various-artists compilation, a multi-disc album,
// hi-res, explicit, a soundtrack, credits, ReplayGain, MusicBrainz IDs and an untagged file, as sine tones from the
// ffmpeg on PATH (in the agent container: .local/tools). Every name is made up. `musicFixtures()` builds them once per
// process; `copyFixtures(dir)` copies them below a test's media root. Also FLAC and MP3 retaggers.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const hasFfmpeg = Bun.which("ffmpeg") !== null;

export type Format = "flac" | "mp3" | "m4a" | "opus";

export interface FixtureTrack {
  /** Path below the output dir. */
  path: string;
  format: Format;
  seconds: number;
  /** Tone frequency in Hz. */
  hz: number;
  /** Defaults: 44100 Hz, 16 bit. */
  sampleRate?: number;
  bits?: 16 | 24;
  /** Tags as ffmpeg's generic keys (artist, album_artist, track, disc, compilation, ...). Empty = untagged. */
  tags: Record<string, string>;
  /** Embedded front cover in this colour (hex RGB). Not supported for opus. */
  cover?: string;
  /** Synced lyrics written as a sidecar `.lrc` next to the file. */
  lrc?: string;
}

const tone = { seconds: 2, hz: 440 } as const;

const voltAmp = {
  artist: "Volt/Amp",
  album_artist: "Volt/Amp",
  album: "High Current",
  date: "2019",
  genre: "Rock;Electronic",
};

const northwind = { album_artist: "Northwind", album: "Paper Lanterns", date: "2021", genre: "Indie Pop" };

const various = {
  album_artist: "Various Artists",
  album: "Night Drive Vol. 1",
  date: "2020",
  genre: "Electronic",
  compilation: "1",
};

// Gapless: every track is a whole number of cycles (2 s x 220 Hz) and FLAC adds no padding,
// so the tracks join without silence or a click.
const longRoom = {
  artist: "Ada Vale",
  album_artist: "Ada Vale",
  album: "The Long Room",
  date: "2022",
  genre: "Ambient",
};

const starfall = {
  album_artist: "Mika Sora",
  album: "Starfall Chronicles (Original Game Soundtrack)",
  date: "2023",
  genre: "Video Game Music;Soundtrack",
};

export const library: FixtureTrack[] = [
  // Slash inside an artist name: must stay one artist.
  {
    path: "Volt_Amp/High Current/01 - Live Wire.mp3",
    format: "mp3",
    ...tone,
    hz: 330,
    cover: "C0392B",
    tags: { ...voltAmp, title: "Live Wire", track: "1/2" },
  },
  {
    path: "Volt_Amp/High Current/02 - Short Circuit.mp3",
    format: "mp3",
    ...tone,
    hz: 349,
    cover: "C0392B",
    tags: { ...voltAmp, title: "Short Circuit", track: "2/2" },
  },

  // "feat." credits in the artist and in the title.
  {
    path: "Northwind/Paper Lanterns/01 - Harbour Lights.m4a",
    format: "m4a",
    ...tone,
    hz: 392,
    cover: "2E86C1",
    tags: { ...northwind, artist: "Northwind feat. Ada Vale", title: "Harbour Lights", track: "1/3" },
    lrc: "[ti:Harbour Lights]\n[ar:Northwind feat. Ada Vale]\n[00:00.00]La la la\n[00:01.00]Lights on the water\n",
  },
  {
    path: "Northwind/Paper Lanterns/02 - Tidewater.m4a",
    format: "m4a",
    ...tone,
    hz: 415,
    cover: "2E86C1",
    tags: { ...northwind, artist: "Northwind ft. Bo Lind & Ada Vale", title: "Tidewater", track: "2/3" },
  },
  {
    path: "Northwind/Paper Lanterns/03 - Paper Boats (feat. Bo Lind).m4a",
    format: "m4a",
    ...tone,
    hz: 440,
    cover: "2E86C1",
    tags: { ...northwind, artist: "Northwind", title: "Paper Boats (feat. Bo Lind)", track: "3/3" },
  },

  // Various-artists compilation; one artist also has an album of their own.
  {
    path: "Various Artists/Night Drive Vol. 1/01 - Neon Mile.flac",
    format: "flac",
    ...tone,
    hz: 262,
    cover: "8E44AD",
    tags: {
      ...various,
      artist: "Volt/Amp",
      title: "Neon Mile",
      track: "1/3",
      composer: "Ada Vale",
      PERFORMER: "Bo Lind (guitar)",
      PRODUCER: "Kestrel Union",
    },
  },
  {
    path: "Various Artists/Night Drive Vol. 1/02 - Overpass.flac",
    format: "flac",
    ...tone,
    hz: 294,
    cover: "8E44AD",
    // A joined credit (as Tidal writes them): two people, split at the comma.
    tags: { ...various, artist: "Bo Lind, Kestrel Union", title: "Overpass", track: "2/3" },
  },
  {
    path: "Various Artists/Night Drive Vol. 1/03 - Exit 9.flac",
    format: "flac",
    ...tone,
    hz: 311,
    cover: "8E44AD",
    tags: { ...various, artist: "Kestrel Union", title: "Exit 9", track: "3/3" },
  },

  // Multi-disc gapless album.
  ...[1, 2].flatMap((disc) =>
    [1, 2].map(
      (track): FixtureTrack => ({
        path: `Ada Vale/The Long Room/CD${disc}/${disc}-0${track} - Room ${disc}.${track}.flac`,
        format: "flac",
        seconds: 2,
        hz: 220,
        cover: "16A085",
        tags: { ...longRoom, title: `Room ${disc}.${track}`, track: `${track}/2`, disc: `${disc}/2` },
      }),
    ),
  ),

  // Hi-res: 24 bit / 96 kHz.
  {
    path: "Ada Vale/Hi-Res Sessions/01 - Ninety-Six.flac",
    format: "flac",
    seconds: 2,
    hz: 1000,
    sampleRate: 96000,
    bits: 24,
    cover: "F0A030",
    tags: {
      artist: "Ada Vale",
      album_artist: "Ada Vale",
      album: "Hi-Res Sessions",
      date: "2024",
      genre: "Ambient",
      title: "Ninety-Six",
      track: "1/1",
      MUSICBRAINZ_TRACKID: "0b4c6b0e-1f63-4f8c-9d8a-111111111111",
      MUSICBRAINZ_ALBUMID: "5a3c7b2e-2e64-4a1b-8c7d-222222222222",
    },
  },

  // Explicit flag (ITUNESADVISORY=1 as Vorbis comment and ID3 TXXX), plus a clean track on the same album.
  {
    path: "Bo Lind/Rough Cut/01 - Loud Mouth.flac",
    format: "flac",
    ...tone,
    hz: 370,
    tags: {
      artist: "Bo Lind",
      album_artist: "Bo Lind",
      album: "Rough Cut",
      date: "2018",
      genre: "Hip Hop",
      title: "Loud Mouth",
      track: "1/2",
      ITUNESADVISORY: "1",
      REPLAYGAIN_TRACK_GAIN: "-6.50 dB",
      REPLAYGAIN_TRACK_PEAK: "0.501187",
    },
  },
  {
    path: "Bo Lind/Rough Cut/02 - Clean Edit.mp3",
    format: "mp3",
    ...tone,
    hz: 392,
    tags: {
      artist: "Bo Lind",
      album_artist: "Bo Lind",
      album: "Rough Cut",
      date: "2018",
      genre: "Hip Hop",
      title: "Clean Edit",
      track: "2/2",
      ITUNESADVISORY: "0",
    },
  },

  // Game soundtrack (opus, two genres).
  {
    path: "Mika Sora/Starfall Chronicles (Original Game Soundtrack)/01 - Title Screen.opus",
    format: "opus",
    ...tone,
    hz: 523,
    tags: { ...starfall, artist: "Mika Sora", title: "Title Screen", track: "1/2" },
  },
  {
    path: "Mika Sora/Starfall Chronicles (Original Game Soundtrack)/02 - Boss Battle.opus",
    format: "opus",
    ...tone,
    hz: 587,
    tags: { ...starfall, artist: "Mika Sora feat. Kestrel Union", title: "Boss Battle", track: "2/2" },
  },

  // No tags at all.
  { path: "Unsorted/untagged.mp3", format: "mp3", ...tone, hz: 660, tags: {} },
];

const codec: Record<Format, string[]> = {
  flac: ["-c:a", "flac"],
  mp3: ["-c:a", "libmp3lame", "-b:a", "128k", "-id3v2_version", "4"],
  m4a: ["-c:a", "aac", "-b:a", "128k"],
  opus: ["-c:a", "libopus", "-b:a", "96k"],
};

function run(args: string[]) {
  const p = Bun.spawnSync(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args]);
  if (p.exitCode !== 0) throw new Error(`ffmpeg failed: ${p.stderr.toString()}`);
}

function generate(out: string) {
  for (const c of new Set(library.flatMap((t) => (t.cover ? [t.cover] : []))))
    run(["-f", "lavfi", "-i", `color=c=0x${c}:s=320x320`, "-frames:v", "1", join(out, `.cover-${c}.png`)]);
  for (const t of library) {
    const file = join(out, t.path);
    mkdirSync(dirname(file), { recursive: true });
    const wave = `0.4*sin(2*PI*${t.hz}*t)`;
    const args = ["-f", "lavfi", "-i", `aevalsrc=${wave}|${wave}:s=${t.sampleRate ?? 44100}:d=${t.seconds}`];
    if (t.cover) args.push(...["-i", join(out, `.cover-${t.cover}.png`), "-map", "0:a", "-map", "1:v"]);
    if (t.cover) args.push(...["-c:v", "png", "-disposition:v", "attached_pic"]);
    args.push(...codec[t.format]);
    if (t.format === "flac") args.push("-sample_fmt", t.bits === 24 ? "s32" : "s16");
    if (t.bits === 24) args.push("-bits_per_raw_sample", "24");
    args.push("-map_metadata", "-1");
    // Untagged means no tag block at all, not even the encoder frame.
    if (t.format === "mp3" && Object.keys(t.tags).length === 0) args.push("-id3v2_version", "0");
    for (const [k, v] of Object.entries(t.tags)) args.push("-metadata", `${k}=${v}`);
    run([...args, "-fflags", "+bitexact", "-flags", "+bitexact", "-threads", "1", file]);
    if (t.lrc) writeFileSync(file.replace(/\.[^.]+$/, ".lrc"), t.lrc);
  }
  // A folder cover for one album (the others carry embedded pictures or none).
  cpSync(join(out, ".cover-16A085.png"), join(out, "Ada Vale/The Long Room/cover.png"));
}

let built: string | undefined;
/** The fixture library, generated once per process into a temp folder. */
export function musicFixtures(): string {
  if (!built) {
    built = mkdtempSync(join(tmpdir(), "catodi-music-fixtures-"));
    generate(built);
  }
  return built;
}

/** A writable copy of the fixture library at `dir` (timestamps kept). */
export function copyFixtures(dir: string): string {
  const src = musicFixtures();
  mkdirSync(dir, { recursive: true });
  for (const t of library) {
    mkdirSync(dirname(join(dir, t.path)), { recursive: true });
  }
  cpSync(src, dir, { recursive: true, preserveTimestamps: true, filter: (p) => !p.includes("/.cover-") });
  return dir;
}

/** Sets (or with `null` removes) Vorbis comments of a FLAC file; the audio is not touched. */
export function retagFlac(path: string, changes: Record<string, string | null>): void {
  const src = readFileSync(path);
  if (src.toString("latin1", 0, 4) !== "fLaC") throw new Error(`${path} is not a FLAC file`);
  const blocks: { type: number; body: Buffer }[] = [];
  let at = 4;
  for (let last = false; !last; ) {
    last = (src.readUInt8(at) & 0x80) !== 0;
    const size = src.readUIntBE(at + 1, 3);
    blocks.push({ type: src.readUInt8(at) & 0x7f, body: src.subarray(at + 4, at + 4 + size) });
    at += 4 + size;
  }
  const tags = new Map<string, string>();
  const old = blocks.find((b) => b.type === 4)?.body;
  if (old) {
    let p = 4 + old.readUInt32LE(0);
    const count = old.readUInt32LE(p);
    p += 4;
    for (let i = 0; i < count; i++) {
      const size = old.readUInt32LE(p);
      const [k, ...v] = old.toString("utf8", p + 4, p + 4 + size).split("=");
      tags.set((k as string).toUpperCase(), v.join("="));
      p += 4 + size;
    }
  }
  for (const [k, v] of Object.entries(changes))
    v === null ? tags.delete(k.toUpperCase()) : tags.set(k.toUpperCase(), v);
  const u32 = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n);
    return b;
  };
  const comments = [...tags].map(([k, v]) => Buffer.from(`${k}=${v}`, "utf8"));
  const body = Buffer.concat([
    u32(4),
    Buffer.from("test"),
    u32(comments.length),
    ...comments.flatMap((c) => [u32(c.length), c]),
  ]);
  const kept = blocks.filter((b) => b.type !== 4);
  kept.splice(1, 0, { type: 4, body });
  const out = kept.flatMap((b, i) => {
    const head = Buffer.alloc(4);
    head.writeUIntBE(b.body.length, 1, 3);
    head.writeUInt8(b.type | (i === kept.length - 1 ? 0x80 : 0), 0);
    return [head, b.body];
  });
  writeFileSync(path, Buffer.concat([Buffer.from("fLaC"), ...out, src.subarray(at)]));
}

/** Replaces the ID3v2 tag of an MP3 with text frames (`TIT2`, `TPE1`, `TALB`, …) in version 2.3 or 2.4. */
export function retagMp3(path: string, frames: Record<string, string>, version: 3 | 4 = 4): void {
  const src = readFileSync(path);
  const syncsafe = (n: number) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
  const audio =
    src.toString("latin1", 0, 3) === "ID3"
      ? src.subarray(
          10 + ((src[6] as number) << 21) + ((src[7] as number) << 14) + ((src[8] as number) << 7) + (src[9] as number),
        )
      : src;
  const body = Buffer.concat(
    Object.entries(frames).flatMap(([id, text]) => {
      const data =
        version === 4
          ? Buffer.concat([Buffer.from([3]), Buffer.from(text, "utf8")])
          : Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(text, "utf16le")]);
      const size = Buffer.alloc(4);
      if (version === 4) size.set(syncsafe(data.length));
      else size.writeUInt32BE(data.length);
      return [Buffer.from(id, "latin1"), size, Buffer.from([0, 0]), data];
    }),
  );
  writeFileSync(
    path,
    Buffer.concat([Buffer.from([0x49, 0x44, 0x33, version, 0, 0, ...syncsafe(body.length)]), body, audio]),
  );
}
