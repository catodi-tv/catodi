// Plain words for a stream's facts (W8b.1): a language's own name, the codec, the channel layout and the container,
// as the track menus and the playback status line show them ("Deutsch · AAC · 2 ch", "MKV"), never a file's raw
// title or a lowercase format name. ES2019 syntax only: the TV build (Chromium 79) imports this file as it is.
import { ISO, NATIVE } from "./tables.ts";

let english: Record<string, string> | null = null;

/**
 * The language's own name ("Deutsch", "Dansk") from the native-name table, else its English ISO name ("Swahili"),
 * else the code in capitals. A regional code keeps its region: `pt-BR` → "Português (BR)".
 */
export function languageName(code: string): string {
  const [base = "", region] = code.split("-");
  const own = NATIVE[base.toLowerCase()];
  let name = own ? (own.split("|")[0] as string) : "";
  if (!name) {
    if (!english) {
      english = {};
      for (const line of ISO.split("\n")) {
        const parts = line.split(" ");
        english[parts[0] as string] = (parts.slice(2).join(" ").split("|")[0] as string) || "";
      }
    }
    name = english[base.toLowerCase()] || code.toUpperCase();
  }
  return region ? `${name} (${region.toUpperCase()})` : name;
}

const CODECS: Record<string, string> = {
  aac: "AAC",
  ac3: "Dolby Digital",
  eac3: "Dolby Digital Plus",
  truehd: "Dolby TrueHD",
  dts: "DTS",
  flac: "FLAC",
  opus: "Opus",
  vorbis: "Vorbis",
  mp3: "MP3",
  mp2: "MP2",
  alac: "ALAC",
  h264: "H.264",
  hevc: "HEVC",
  av1: "AV1",
  vp9: "VP9",
  mpeg2video: "MPEG-2",
  subrip: "SRT",
  ass: "ASS",
  hdmv_pgs_subtitle: "PGS",
  dvd_subtitle: "VobSub",
  mov_text: "MP4 text",
  webvtt: "WebVTT",
};

/** "AAC", "Dolby Digital", "PCM"; an unknown codec in capitals. */
export function codecName(codec: string): string {
  const c = codec.toLowerCase();
  return CODECS[c] || (c.indexOf("pcm_") === 0 ? "PCM" : codec.toUpperCase());
}

/** "Mono", "2 ch", "5.1", "7.1". */
export const channelsName = (n: number) => (n === 1 ? "Mono" : n === 6 ? "5.1" : n === 8 ? "7.1" : `${n} ch`);

const CONTAINERS: Record<string, string> = {
  matroska: "MKV",
  webm: "WebM",
  mov: "MP4",
  mp4: "MP4",
  mpegts: "MPEG-TS",
  avi: "AVI",
  asf: "WMV",
  flv: "FLV",
  ogg: "Ogg",
};

/** The container as people know it: ffprobe's `matroska,webm` → "MKV", `mov,mp4,m4a,…` → "MP4". */
export function containerName(format: string): string {
  const first = (format.split(",")[0] as string).toLowerCase();
  return CONTAINERS[first] || first.toUpperCase();
}

/**
 * The picture's quality class as a height: 2160 (4K), 1080, 720, else its own height. By width too, so a scope film
 * (1920 × 800, 3840 × 1604) is the 1080p or 4K it is. A quality cap (`maxHeight`) is a class: the picture fits its box.
 */
export function qualityClass(width: number, height: number): number {
  if (width >= 3200 || height >= 1800) return 2160;
  if (width >= 1700 || height >= 1000) return 1080;
  if (width >= 1200 || height >= 700) return 720;
  return height;
}

/** "4K", "1080p", "720p", "480p": the one name for a picture's quality on every screen; null without a size. */
export function qualityName(width: number | null, height: number | null): string | null {
  if (!width || !height) return null;
  const c = qualityClass(width, height);
  return c === 2160 ? "4K" : `${c}p`;
}

/**
 * The player's Quality badge for the picture that plays (owner, 6 Dec): 4K, FHD, HD or SD by `qualityClass`, so a scope
 * film counts by its width (3840 × 1606 → 4K, 1920 × 800 → FHD, 1280 × 536 → HD); null without a size. A token for
 * i18n (`playerRes*`), not text.
 */
export function resolutionBadge(width: number | null, height: number | null): "4K" | "FHD" | "HD" | "SD" | null {
  if (!width || !height) return null;
  const c = qualityClass(width, height);
  return c === 2160 ? "4K" : c === 1080 ? "FHD" : c === 720 ? "HD" : "SD";
}

export type QualityChoice = { cap: number; badge: "4K" | "FHD" | "HD" | "SD"; original: boolean };

/** A cap's badge: the class of its 16:9 box (1080 → FHD). */
export const capBadge = (cap: number) => resolutionBadge(Math.round((cap * 16) / 9), cap) as QualityChoice["badge"];

/**
 * The tallest class a device decodes from what the server encodes to (H.264, HEVC, AV1), by its profile's video
 * entries: 1080 for an A10 iPad, 2160 for the C1; null when it names none of them.
 */
export function decodeCeiling(video: readonly { codec: string; maxWidth: number; maxHeight: number }[]): number | null {
  const own = video.filter((v) => v.codec === "h264" || v.codec === "hevc" || v.codec === "av1");
  return own.length ? Math.max(...own.map((v) => qualityClass(v.maxWidth, v.maxHeight))) : null;
}

/**
 * The Quality steps (owner, 6 Dec; 7 Dec), before the picture and in the player alike (the server's `qualitySteps`):
 * the file's own class first, then the lower caps whose badge differs from it; without a size all four. The own class
 * is `original` only when the file plays untouched (`original: true`, the session's); a converted or not-yet-known file
 * names it plainly ("4K"), and only when the device decodes it (`ceiling`, `decodeCeiling`). Caps are `maxHeight`.
 */
export function qualityChoices(
  width: number | null,
  height: number | null,
  plays: { original?: boolean; ceiling?: number | null } = {},
): QualityChoice[] {
  const fits = (cap: number) => !plays.ceiling || cap <= plays.ceiling;
  const step = (cap: number): QualityChoice => ({ cap, badge: capBadge(cap), original: false });
  const caps = [2160, 1080, 720, 480];
  const own = resolutionBadge(width, height);
  if (!width || !height || !own) return caps.filter(fits).map(step);
  const c = qualityClass(width, height);
  const first = plays.original ? [{ cap: c, badge: own, original: true }] : fits(c) ? [{ ...step(c), badge: own }] : [];
  return [
    ...first,
    ...caps
      .filter((x) => x < c && fits(x))
      .map(step)
      .filter((x) => x.badge !== own),
  ];
}

/**
 * The player's Quality badge (owner, 7 Dec): the picture that plays once it plays (`playing`, the session's size),
 * else the cap asked for or in force; null says "Auto". Never a gear.
 */
export function qualityBadge(
  playing: { width: number | null; height: number | null } | null,
  cap: number | null | undefined,
): QualityChoice["badge"] | null {
  return (playing && resolutionBadge(playing.width, playing.height)) || (cap ? capBadge(cap) : null);
}

const RANGES: Record<string, string> = { hdr10: "HDR10", hdr10plus: "HDR10+", hlg: "HLG", dv: "Dolby Vision" };

/** "Dolby Vision", "HDR10", "HDR10+", "HLG"; "SDR" for standard range. */
export const rangeName = (range: string) => RANGES[range] || range.toUpperCase();

/** A playback reason's parameters in plain words (the container and codec names the server sends as probed). */
export function plainParams(params: Record<string, string | number> | undefined): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const k of Object.keys(params || {})) {
    const v = (params as Record<string, string | number>)[k] as string | number;
    if (typeof v !== "string") out[k] = v;
    else if (k === "container") out[k] = containerName(v);
    else if (k === "codec") out[k] = codecName(v);
    else if (k === "range") out[k] = rangeName(v);
    // An untagged track has no code.
    else if (k === "language") out[k] = v ? languageName(v) : "–";
    else out[k] = v;
  }
  // A picture's size also by its quality's name ("4K" for 3840 × 1604, not "1604p").
  const p = params || {};
  if (typeof p.width === "number" && typeof p.height === "number") out.quality = qualityName(p.width, p.height) || "";
  return out;
}

type NoteTrack = {
  language: string | null;
  title: string | null;
  forced?: boolean;
  hearingImpaired?: boolean;
  image?: boolean;
};
/** What tells a track apart beside its language: signs only, for the hard of hearing, commentary, picture subtitles. */
export type TrackNote = "signs" | "hearing" | "commentary" | "image";

/**
 * Each track's notes and its number among tracks that would still read the same (APP-62: "English" twice): the flags
 * first, then what its title says (SDH, commentary), then every picture subtitle; `n` is 1 for the first of
 * such twins and 2, 3, … for the others ("English 2"), 0 when the track is already told apart.
 */
export function trackNotes(tracks: readonly NoteTrack[]): { notes: TrackNote[]; n: number }[] {
  const base = tracks.map((x) => {
    const notes: TrackNote[] = [];
    const title = x.title || "";
    if (x.forced) notes.push("signs");
    if (x.hearingImpaired || /\bsdh\b|\bcc\b|hearing|\bhoh\b/i.test(title)) notes.push("hearing");
    if (/comment|kommentar|commento|comentario/i.test(title)) notes.push("commentary");
    // A picture subtitle (PGS, VobSub) always says so (C1-6): it can force a burn-in.
    if (x.image) notes.push("image");
    return notes;
  });
  const key = (i: number) => `${(tracks[i] as NoteTrack).language || ""}|${(base[i] as TrackNote[]).join(",")}`;
  const left: Record<string, number> = {};
  for (let i = 0; i < tracks.length; i++) left[key(i)] = (left[key(i)] || 0) + 1;
  const seen: Record<string, number> = {};
  return tracks.map((_, i) => {
    const k = key(i);
    seen[k] = (seen[k] || 0) + 1;
    return { notes: base[i] as TrackNote[], n: (left[k] || 0) > 1 ? (seen[k] as number) : 0 };
  });
}

type LabelStream = {
  kind: string;
  codec: string;
  language: string | null;
  channels: number | null;
  width: number | null;
  height: number | null;
  hdr: string | null;
};
type LabelVersion = { edition: string | null; size: number; streams: readonly LabelStream[] };
type PickVersion = LabelVersion & { id: string; missingSince: string | null };

const base = (code: string | null) => ((code || "").split("-")[0] as string).toLowerCase();

/**
 * The Version row's names (owner, 13 Dec 2026): each version of one copy by what tells it apart from the others, the
 * picture always ("4K Dolby Vision", "1080p"), then the video codec, the sound in the copy's language (`lang`) and the
 * edition only where they differ ("4K HDR10 · Dolby TrueHD 7.1", "1080p · DTS 5.1"); names that still match get the
 * file size ("12.4 GB"), and then a number.
 */
export function versionLabels(versions: readonly LabelVersion[], lang: string | null): string[] {
  const facts = versions.map((v) => {
    const video = v.streams.filter((s) => s.kind === "video")[0];
    const audios = v.streams.filter((s) => s.kind === "audio");
    const audio = audios.filter((s) => !!lang && base(s.language) === base(lang))[0] || audios[0];
    const range = video && video.hdr && video.hdr !== "sdr" ? rangeName(video.hdr) : "";
    return [
      [(video && qualityName(video.width, video.height)) || "", range].filter(Boolean).join(" "),
      video ? codecName(video.codec) : "",
      audio
        ? [codecName(audio.codec), audio.channels ? channelsName(audio.channels) : ""].filter(Boolean).join(" ")
        : "",
      v.edition || "",
    ];
  });
  const differs = (i: number) => facts.some((f) => f[i] !== (facts[0] as string[])[i]);
  const shown = (keep: (i: number) => boolean) => facts.map((f) => f.filter((x, i) => x && keep(i)).join(" · "));
  let labels = shown((i) => i === 0 || differs(i));
  const twins = (l: string[]) => l.some((x, i) => l.indexOf(x) !== i);
  if (twins(labels))
    labels = labels.map((l, i) =>
      [l, `${((versions[i] as LabelVersion).size / 1e9).toFixed(1)} GB`].filter(Boolean).join(" · "),
    );
  if (twins(labels)) labels = labels.map((l, i) => (labels.indexOf(l) === i ? l : `${l} (${i + 1})`));
  return labels;
}

/**
 * The Version row of one copy (owner, 13 Dec 2026), the same in every app: Automatic first (`id` "", `label` null: the
 * app says "Automatic"), then each present file by `versionLabels`; none when the copy has one file. On: `picked` when
 * it is a present file of the copy, else Automatic.
 */
export function versionOptions(
  versions: readonly PickVersion[],
  lang: string | null,
  picked: string | null | undefined,
): { id: string; label: string | null; on: boolean }[] {
  const files = versions.filter((v) => !v.missingSince);
  if (files.length < 2) return [];
  const labels = versionLabels(files, lang);
  const on = files.some((v) => v.id === picked) ? picked : "";
  return [{ id: "", label: null as string | null, on: on === "" }].concat(
    files.map((v, i) => ({ id: v.id, label: labels[i] as string, on: v.id === on })),
  );
}

/**
 * The Subtitles row of a film's copy (owner, 13 Dec 2026), the same in every app: the copy's subtitle languages with
 * `first` (the screen's languages, the viewer's first) before the rest, `max` shown and the rest counted.
 */
export function subtitleRow(
  subs: readonly string[],
  first: readonly string[],
  max = 6,
): { shown: string[]; more: number } {
  const order = (l: string) => {
    const i = first.indexOf(l);
    return i < 0 ? first.length : i;
  };
  const all = subs.slice().sort((a, b) => order(a) - order(b));
  return { shown: all.slice(0, max), more: Math.max(0, all.length - max) };
}
