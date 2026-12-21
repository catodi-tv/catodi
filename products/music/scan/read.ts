// One file's tags into a `Parsed` record (music-metadata), and the folder cover of an album. Read-only and offline.
// core.files walks the library and keeps the file identity.
import { open, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { type IAudioMetadata, parseFile } from "music-metadata";
import type { PersonCredit, ReleaseType, Rules } from "./mapping.ts";
import { isVarious, norm, otherPerson, sortKey, unlabel } from "./names.ts";
import type { CREDIT_ROLES } from "./schema.ts";

const COVER = /^(cover|folder|front|album|albumart)\.(jpe?g|png|webp)$/i;
const IMAGE = /\.(jpe?g|png|webp)$/i;
const DISC_DIR = /^(?:cd|disc|disk)\s*[-_.]?\s*(\d+)$/i;
const ARTIST_IMAGE = /^(artist|folder)\.(jpe?g|png|webp)$/i;

/** A file to read: its path, the library folder holding it, size and mtime. */
export type FileStat = { path: string; root: string; size: number; mtimeMs: number };

export type Name = { n: string; m?: string };
/** Album-level tags of one file, kept on the track row (`album_tags`) so album rows can be rebuilt without re-reading files. */
export type AlbumTags = {
  /** Title and the sort tag. */
  t: string;
  s?: string;
  /** Tagged album artists; `[]` = various artists; `null` = no album-artist tag. */
  a: Name[] | null;
  /** The track's own main artists: the fallback when `a` is null. */
  f: Name[];
  y: number | null;
  /** Compilation flag. */
  c: boolean;
  m?: string;
  /** The release type the tags give through the tag rules; absent when they do not say. */
  r?: ReleaseType;
};

export type Parsed = FileStat & {
  relPath: string;
  title: string;
  sortTitle: string;
  discNumber: number;
  trackNumber: number | null;
  durationMs: number;
  explicit: boolean;
  codec: string;
  lossless: boolean;
  bitDepth: number | null;
  sampleRate: number;
  bitrateKbps: number | null;
  channels: number;
  hasPicture: boolean;
  audioSig: string | null;
  mbid: string | null;
  /** `notMbid`: a MusicBrainz id the tags gave this credit that belongs to someone else (`otherPerson`). */
  credits: {
    name: string;
    mbid?: string;
    sortName?: string;
    notMbid?: string;
    role: (typeof CREDIT_ROLES)[number];
  }[];
  /** Every credit with role and detail (`track_credit`); `credits` above stays what `Track.artists` shows. */
  people: PersonCredit[];
  genres: string[];
  album: AlbumTags;
  /** Identity keys, strongest first (spec.md "IDs"). */
  trackKeys: string[];
  albumKeys: { mb?: string; text: string };
  /** ReplayGain tags: gains in dB, peaks linear; null when the file has none. */
  replayGain: ReplayGainTags;
  /** Which of title, artist and album have no tag (library health). */
  untagged: string[];
};

export type ReplayGainTags = {
  trackGain: number | null;
  trackPeak: number | null;
  albumGain: number | null;
  albumPeak: number | null;
};

const finite = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) ? n : null);
/** The ReplayGain tags music-metadata found (ID3, Vorbis comments, MP4 freeform, APE). */
export function replayGainOf(c: IAudioMetadata["common"]): ReplayGainTags {
  return {
    trackGain: finite(c.replaygain_track_gain?.dB),
    trackPeak: finite(c.replaygain_track_peak?.ratio),
    albumGain: finite(c.replaygain_album_gain?.dB),
    albumPeak: finite(c.replaygain_album_peak?.ratio),
  };
}

function codecName(f: IAudioMetadata["format"], path: string): string {
  const c = (f.codec ?? "").toLowerCase();
  for (const [needle, name] of [
    ["flac", "flac"],
    ["layer 3", "mp3"],
    ["layer 2", "mp2"],
    ["alac", "alac"],
    ["aac", "aac"],
    ["opus", "opus"],
    ["vorbis", "vorbis"],
    ["pcm", "pcm"],
    ["wma", "wma"],
    ["dsd", "dsd"],
    ["wavpack", "wavpack"],
    ["monkey", "ape"],
    ["musepack", "musepack"],
  ] as const)
    if (c.includes(needle)) return name;
  return c.split(/[\s/]/)[0] || extname(path).slice(1).toLowerCase();
}

/** iTunes advisory: 1 (and the older 4) mean explicit, 2 clean, 0 none. Vorbis/ID3 `ITUNESADVISORY`, MP4 `rtng`. */
function isExplicit(m: IAudioMetadata): boolean {
  for (const tags of Object.values(m.native))
    for (const t of tags) {
      if (t.id !== "rtng" && !t.id.toUpperCase().endsWith("ITUNESADVISORY")) continue;
      const v = Number(typeof t.value === "object" && t.value !== null ? (t.value as ArrayLike<unknown>)[0] : t.value);
      if (v === 1 || v === 4) return true;
    }
  return false;
}

/** The MD5 of the decoded audio that every FLAC carries in STREAMINFO; null when absent or not a FLAC. */
async function flacAudioMd5(path: string): Promise<string | null> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(42);
    const { bytesRead } = await fh.read(buf, 0, 42, 0);
    if (bytesRead < 42 || buf.toString("latin1", 0, 4) !== "fLaC") return null;
    const md5 = buf.subarray(26, 42);
    return md5.every((b) => b === 0) ? null : md5.toString("hex");
  } finally {
    await fh.close();
  }
}

const uuid = (s: string | undefined) => (s && /^[0-9a-f-]{36}$/i.test(s.trim()) ? s.trim().toLowerCase() : undefined);
const clean = (s: string | undefined) => s?.replace(/\0/g, "").trim() || undefined;

/** Reads one file. Throws when it is not readable audio; the scan counts that and goes on. */
export async function readTrack(file: FileStat, rules: Rules): Promise<Parsed> {
  const { splitter } = rules;
  let meta = await parseFile(file.path, { duration: false });
  if (!meta.format.duration) meta = await parseFile(file.path, { duration: true });
  const { common: c, format: f } = meta;
  if (!f.sampleRate) throw new Error("no audio stream found");

  const relPath = relative(file.root, file.path).split(sep).join("/");
  const stem = basename(file.path, extname(file.path));
  const inName = /^(?:(\d)-)?(\d{1,3})\s*[-._)]\s*(?=\S)|^()(0\d)\s+(?=\S)/.exec(stem);
  const parent = dirname(file.path);
  const discDir = DISC_DIR.exec(basename(parent));
  // The album's folder: the parent, or the one above a "CD1"-style folder.
  const albumDir = discDir && parent !== file.root ? dirname(parent) : parent;

  const title = clean(c.title) ?? (inName ? stem.slice(inName[0].length) : stem);
  const legacy = f.tagTypes?.some((t) => t === "ID3v2.3" || t === "ID3v2.2") && !f.tagTypes.includes("ID3v2.4");
  const artistValues = (c.artists?.length ? c.artists : c.artist ? [c.artist] : []).flatMap((v) => clean(v) ?? []);
  const { main, featured, roles } = splitter.credits(artistValues, clean(c.artist), title, !!legacy);

  // MusicBrainz artist ids line up with the names only when the tag really had one value per artist.
  const ids = c.musicbrainz_artistid ?? [];
  const mbOf = new Map<string, string>();
  if (ids.length === artistValues.length && (!legacy || ids.length === 1))
    artistValues.forEach((v, i) => {
      const id = uuid(ids[i]);
      if (id) mbOf.set(norm(unlabel(v).name), id);
    });
  // A sole main artist whose sort tag names someone else (otherPerson) carries that person's MusicBrainz id too:
  // the credit then goes by its name alone, sorted by its name, and the id is not trusted on the album artist.
  const sortTag = clean(c.artistsort);
  const sole = main.length === 1 ? (main[0] as string) : undefined;
  const foreign = new Set<string>();
  const notOwn = !!sole && !!sortTag && otherPerson(sole, sortTag);
  if (notOwn) {
    const m = mbOf.get(norm(sole));
    if (m) foreign.add(m);
    mbOf.delete(norm(sole));
  }
  const named = (n: string): Name => (mbOf.has(norm(n)) ? { n, m: mbOf.get(norm(n)) } : { n });

  const credits: Parsed["credits"] = [
    ...main.map((n) => ({ name: n, mbid: named(n).m, role: "main" as const })),
    ...featured.map((n) => ({ name: n, mbid: named(n).m, role: "featured" as const })),
    ...splitter.list(c.remixer ?? []).map((n) => ({ name: n, role: "remixer" as const })),
    ...splitter.list(c.composer ?? []).map((n) => ({ name: n, role: "composer" as const })),
    ...splitter.list(c.producer ?? []).map((n) => ({ name: n, role: "producer" as const })),
  ];
  if (sole && credits[0] && sortTag) credits[0].sortName = notOwn ? sole : sortTag;
  const [notMbid] = foreign;
  if (notMbid && credits[0]) credits[0].notMbid = notMbid;

  const aaValues = (c.albumartists?.length ? c.albumartists : c.albumartist ? [c.albumartist] : []).flatMap(
    (v) => clean(v) ?? [],
  );
  const aaNames = aaValues.length > 1 ? aaValues : splitter.list(aaValues, !!legacy);
  const aaIds = c.musicbrainz_albumartistid ?? [];
  const aaSort = clean(c.albumartistsort);
  let albumArtists: Name[] | null =
    aaNames.length === 0
      ? null
      : aaNames.map((n, i) => {
          const id = aaIds.length === aaNames.length ? uuid(aaIds[i]) : undefined;
          const m =
            id && !foreign.has(id) && !(aaNames.length === 1 && aaSort && otherPerson(n, aaSort)) ? id : undefined;
          return m ? { n, m } : { n };
        });
  if (albumArtists?.every((a) => isVarious(a.n, a.m))) albumArtists = [];

  const albumTitle = clean(c.album) ?? basename(albumDir);
  const year = c.year ?? (Number(/\d{4}/.exec(c.originaldate ?? c.date ?? "")?.[0]) || null);
  const mbAlbum = uuid(c.musicbrainz_albumid);
  const compilation = !!c.compilation;
  const album: AlbumTags = { t: albumTitle, a: albumArtists, f: main.map(named), y: year || null, c: compilation };
  if (clean(c.albumsort)) album.s = clean(c.albumsort);
  if (mbAlbum) album.m = mbAlbum;
  const rawGenres = (c.genre ?? []).flatMap((g) => clean(g) ?? []);
  const releaseType = rules.releaseType(c.releasetype ?? [], rawGenres);
  if (releaseType) album.r = releaseType;

  // Album text key: by album artist; "various" for compilations; by folder when nothing says whose album it is.
  // The key names the album artists as the built-in rules split them, not as the mapping file does: with another
  // mapping, a scan into an empty database must still give the album the id it has on every phone.
  const relAlbumDir = relative(file.root, albumDir).split(sep).join("/");
  const keyNames = aaValues.length > 1 ? aaValues : rules.keySplitter.list(aaValues, !!legacy);
  const keyVarious = keyNames.every((n, i) =>
    isVarious(n, aaIds.length === keyNames.length ? uuid(aaIds[i]) : undefined),
  );
  const owner =
    keyNames.length > 0 && !keyVarious
      ? `t:${keyNames.map(norm).join(";")}`
      : keyNames.length > 0 || compilation
        ? "t:various"
        : `d:${relAlbumDir}`;
  const albumKeys = { mb: mbAlbum && `mb:${mbAlbum}`, text: `${owner}|${norm(albumTitle)}` };

  const discNumber = c.disk?.no ?? Number(discDir?.[1] ?? inName?.[1] ?? 1);
  const trackNumber = c.track?.no ?? (inName ? Number(inName[2] ?? inName[4]) : null);
  const mbTrack = uuid(c.musicbrainz_trackid);
  const mbRecording = uuid(c.musicbrainz_recordingid);
  const by = norm(aaValues.join(";") || artistValues.join(";"));
  const trackKeys = [
    mbTrack && `mbt:${mbTrack}`,
    mbRecording && `mbr:${mbRecording}:${mbAlbum ?? ""}`,
    `t:${by}|${norm(albumTitle)}|${discNumber}|${trackNumber ?? ""}|${norm(title)}`,
  ].filter((k): k is string => !!k);

  const lossless = !!f.lossless;
  const untagged = [
    !clean(c.title) && "title",
    artistValues.length === 0 && "artist",
    !clean(c.album) && "album",
  ].filter((m): m is string => !!m);
  return {
    ...file,
    relPath,
    title,
    sortTitle: sortKey(clean(c.titlesort) ?? title),
    discNumber,
    trackNumber,
    durationMs: Math.round((f.duration ?? 0) * 1000),
    explicit: isExplicit(meta),
    codec: codecName(f, file.path),
    lossless,
    bitDepth: lossless ? (f.bitsPerSample ?? null) : null,
    sampleRate: f.sampleRate,
    bitrateKbps: f.bitrate ? Math.round(f.bitrate / 1000) : null,
    channels: f.numberOfChannels ?? 2,
    hasPicture: !!c.picture?.length,
    audioSig: f.container === "FLAC" ? await flacAudioMd5(file.path) : null,
    mbid: mbRecording ?? null,
    credits,
    people: [
      ...rules.people(meta.native),
      ...roles.map((r) => ({ name: r.name, role: r.role as PersonCredit["role"], detail: r.detail })),
    ],
    genres: rules.genres(rawGenres),
    album,
    trackKeys,
    albumKeys,
    replayGain: replayGainOf(c),
    untagged,
  };
}

/**
 * The cover image in an album's folder (next to its first track, or above a "CD1"-style folder): a known name, else
 * the folder's only image whatever its name ("Fivelandia.jpg"; tour M4).
 */
export async function folderCover(trackPath: string): Promise<string | undefined> {
  const dir = dirname(trackPath);
  const inDir = async (d: string) => {
    const images = (await readdir(d).catch(() => [] as string[])).filter((n) => IMAGE.test(n) && !n.startsWith("."));
    const known = images.filter((n) => COVER.test(n)).sort();
    const name = known[0] ?? (images.length === 1 ? images[0] : undefined);
    return name ? join(d, name) : undefined;
  };
  return (await inDir(dir)) ?? (DISC_DIR.test(basename(dir)) ? await inDir(dirname(dir)) : undefined);
}

/**
 * The artist's own picture: `artist.*`, else `folder.*`, in the artist folder, the album folder's parent (above a
 * "CD1"-style folder too). Never in a library folder itself, whose images belong to no one artist.
 */
export async function artistImage(
  trackPath: string,
  roots: readonly string[],
  /** Folders already read: not read again. */
  seen = new Set<string>(),
): Promise<string | undefined> {
  const albumDir = DISC_DIR.test(basename(dirname(trackPath))) ? dirname(dirname(trackPath)) : dirname(trackPath);
  const dir = dirname(albumDir);
  if (seen.has(dir) || roots.includes(dir) || !roots.some((r) => dir.startsWith(`${r}${sep}`))) return undefined;
  seen.add(dir);
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => ARTIST_IMAGE.test(n));
  // "artist" sorts before "folder".
  const name = names.sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))[0];
  return name ? join(dir, name) : undefined;
}
