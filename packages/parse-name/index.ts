// File-name reading (spec.md). Written from scratch from the public Radarr/Sonarr naming-token docs and the Plex/Kodi
// naming guides, then tuned on the hand-checked corpus (parse.corpus.tsv). No I/O, only packages/lang, never another
// parser's code or tests.

import { baseCode } from "@catodi/lang";

export type Parsed = {
  /** episode: a season/episode or absolute number was found; extra: an extras folder or suffix. */
  kind: "movie" | "episode" | "extra";
  /** Movie or show title as written (folder first), cleaned of tags; null when nothing is left. */
  title: string | null;
  year: number | null;
  /** null for a movie; 0 for specials. */
  season: number | null;
  /** Episode numbers within the season, in order (several for a multi-episode file). */
  episodes: number[];
  /** Absolute episode numbers (anime `0576`, `- 01`). */
  absolute: number[];
  /** Episode title from the file name, if any. */
  episodeTitle: string | null;
  edition: string | null;
  threeD: boolean;
  /** BCP 47 base codes named in the file name (`German`, `ITA`, `DL` adds none). */
  languages: string[];
  ids: { tmdb?: number; imdb?: string; tvdb?: number };
  /** `cd1`, `part2`. */
  part: number | null;
};

export type Sidecar = {
  language: string | null;
  forced: boolean;
  hearingImpaired: boolean;
  default: boolean;
};

// ponytail: own language table until @catodi/lang (W2.2) lands; release names need their own words anyway (`iTALiAN`,
// `LATINO`). Three-letter codes that are everyday words (`may`, `dan`, `fin`, `nor`, `chi`, `per`) are left out.
const LANGS: Record<string, string> = {};
/** Each language's word in release names (`German`). */
const LANG_WORDS: Record<string, string> = {};
for (const row of [
  "en english eng",
  "de german ger deu deutsch",
  "it italian ita italiano",
  "fr french fre fra francais truefrench vff",
  "es spanish spa esp castellano latino espanol",
  "pt portuguese por",
  "ja japanese jpn jap",
  "ko korean kor",
  "zh chinese zho chs cht mandarin",
  "ru russian rus",
  "ar arabic ara",
  "nl dutch nld dut",
  "sv swedish swe",
  "no norwegian",
  "da danish",
  "fi finnish",
  "pl polish pol",
  "tr turkish tur",
  "hi hindi hin",
  "ta tamil tam",
  "te telugu tel",
  "cs czech cze ces",
  "hu hungarian hun",
  "el greek gre ell",
  "he hebrew heb",
  "th thai",
  "vi vietnamese vie",
  "id indonesian",
  "ms malay",
  "uk ukrainian ukr",
  "ro romanian rum ron",
]) {
  const [code, ...words] = row.split(" ") as [string, ...string[]];
  for (const w of words) LANGS[w] = code;
  LANG_WORDS[code] = `${words[0]?.[0]?.toUpperCase()}${words[0]?.slice(1)}`;
}

const VIDEO_EXT = /\.(mkv|mp4|m4v|avi|iso|mov|wmv|ts|m2ts|mpe?g|webm|flv|vob|ogm|divx|3gp)$/i;
export const SEASON_DIR = /^(?:season|staffel|stagione|saison|temporada|series|serie)[ ._-]*(\d{1,4})$/i;
export const SPECIALS_DIR = /^(?:specials?|speciali|ova|oad|oav)$/i;
export const EXTRAS_DIR =
  /^(?:extras|featurettes|behind the scenes|deleted scenes|interviews|scenes|shorts|trailers|other|samples?)$/i;
const EXTRA_SUFFIX = /\s*-\s*(?:trailer|featurette|behindthescenes|deleted|interview|scene|short|other|sample)$/i;
const EXTRA_WORDS = new Set(["menu", "ncop", "nced", "extras", "trailer"]);
const TITLE_DIR = /^(.+?)\s+\((\d{4})\)(.*)$/;

const TAGS = new Set(
  (
    "bluray bdrip brrip bdremux remux bd bdmux web webdl webrip webmux webhd hdtv hdtvrip dvdrip dvd hdrip dlrip " +
    "tvrip satrip amazonhd amzn nf nfhd atvp dsnp hmax hulu uhd fhd 4k 8k hdr hdr10 hdr10+ hdr10plus dv dovi sdr " +
    "x264 x265 h264 h265 hevc avc xvid divx av1 vc1 mpeg2 hi10 hi10p aac ac3 ac3d eac3 eac3d dts dtsd dtshd truehd atmos " +
    "flac opus mp3 dd ddp dd+ lpcm pcm proper repack internal complete multi multisub dl dual ml dubbed dub " +
    "subbed sub subs regraded mux rip pseudo nordic untouched doku sdtv dlmux sample"
  ).split(" "),
);
const TAG_RE = [
  /^\d{3,4}[pi]$/,
  /^(?:proper|repack|rerip)\d?$/,
  /^(?:dd|ddp|aac|ac3|eac3|dts|flac|opus|truehd|lpcm)\d(?:\.?\d)?(?:ch)?$/,
  /^\d\.\d(?:ch)?$/,
  /^\d{1,2}bit$/,
];
const SUB_MARKS = new Set(["sub", "subs", "subbed", "subtitle", "subtitles", "multisub", "pgs"]);
const EDITIONS: Record<string, string> = {
  extended: "Extended",
  theatrical: "Theatrical",
  unrated: "Unrated",
  uncut: "Uncut",
  remastered: "Remastered",
  imax: "IMAX",
};
const EDITION_PAIRS: Record<string, [string, string]> = {
  directors: ["cut", "Director's Cut"],
  "director's": ["cut", "Director's Cut"],
  final: ["cut", "Final Cut"],
  special: ["edition", "Special Edition"],
  ultimate: ["edition", "Ultimate Edition"],
};
const THREE_D = new Set(["3d", "sbs", "hsbs", "ou", "hou"]);
const PART = /^(?:cd|dvd|disc|disk|part|pt)(\d{1,2})$/i;

const SXE = /^s(\d{1,4})[ .]?ep?(\d{1,4})((?:-?e\d{1,4})+|-\d{1,4})?[ab]?(?:v\d)?$/i;
const NXN = /^(\d{1,2})x(\d{2,3})(?:-(\d{2,3}))?$/i;
const E_ONLY = /^ep?(\d{1,4})(?:v\d)?$/i;
const SEASON_ONLY = /^s(\d{1,2})$/i;
const NUM = /^(\d{1,4})(?:v\d)?$/;
// From 1888: the first films (Lumière, Méliès) are 1890s.
const YEAR = /^(18[89]\d|19\d\d|20\d\d)$/;

type Tok = { t: string; low: string; sep: string; depth: number; tag?: boolean };

/** Splits a base name into words; dots and underscores are spaces except in `5.1`; ` - ` becomes a separator. */
function tokenize(s: string): Tok[] {
  const norm = s
    .replace(/&#0?39;/g, "'")
    .replace(/blu-ray/gi, "BluRay")
    .replace(/\b([hx])\.(26[45])\b/gi, "$1$2")
    .replace(/(?<![a-z\d])h(?:alf)?[-. ](sbs|ou)(?![a-z\d])/gi, "h$1")
    .replace(/(?<!\d)(\d)\.(\d)(?!\d|\.\d)/g, "$1\ue000$2")
    .replace(/[._]/g, " ")
    .replace(/\ue000/g, ".");
  const out: Tok[] = [];
  let depth = 0;
  let sep = "";
  let last = 0;
  for (const m of norm.matchAll(/[[\](){}]|[^\s[\](){}]+/g)) {
    const gap = norm.slice(last, m.index);
    last = m.index + m[0].length;
    const w = m[0];
    if (w === "-" || w === "–") {
      sep = " - ";
      continue;
    }
    const thisSep = sep || (gap ? " " : "");
    sep = "";
    if (w === "[" || w === "{") depth++;
    if (w === "]" || w === "}") depth = Math.max(0, depth - 1);
    // Dash-joined words split into parts (`Stone-02`, `ITA-ENG`), except episode markers like `S12E16-E17`.
    const parts = splitDash(w.replace(/^-+/, ""));
    const made = parts.filter(Boolean).map((p, i): Tok => {
      return { t: p, low: p.toLowerCase().replace(/[,;:!?]+$/, ""), sep: i === 0 ? thisSep : "-", depth };
    });
    // A word dash-joined to a release tag is all tag (`tvs-ggenj-dd51-dl-18p`, `x264-GROUP`).
    if (made.length > 1 && made.some(isTag)) for (const t of made) t.tag = true;
    out.push(...made);
  }
  // A last `-1080` is a resolution (`show-s01e01-1080`), not an episode title.
  const end = out[out.length - 1];
  if (end && end.sep === "-" && /^(?:720|1080|2160)$/.test(end.t)) end.tag = true;
  return out;
}

function splitDash(w: string): string[] {
  if (SXE.test(w) || NXN.test(w) || !/-|[a-z]\+[a-z]/i.test(w)) return [w];
  return w.split(/-|(?<=[a-z])\+(?=[a-z])/i);
}

const isYear = (t: Tok) => t.depth === 0 && YEAR.test(t.t);
const isTag = (t: Tok): boolean => t.tag === true || TAGS.has(t.low) || TAG_RE.some((r) => r.test(t.low));
const isLang = (t: Tok) => LANGS[t.low] !== undefined;
const isOpen = (t: Tok) => t.t === "[" || t.t === "{";

/** True where a release-tag run starts: a tag, edition, 3D or part word, or a language word followed by one. */
function isCut(toks: Tok[], i: number): boolean {
  const t = toks[i];
  if (!t) return true;
  if (t.depth > 0 || isOpen(t) || isTag(t) || EDITIONS[t.low] || THREE_D.has(t.low) || PART.test(t.t)) return true;
  if (SEASON_ONLY.test(t.t)) return true;
  const pair = EDITION_PAIRS[t.low];
  if (pair && toks[i + 1]?.low === pair[0]) return true;
  if (t.t === "(") return parenIsTags(toks, i);
  if (isLang(t)) {
    const n = toks[i + 1];
    return !n || n.t === "(" || isOpen(n) || isTag(n) || isLang(n) || isYear(n) || SUB_MARKS.has(n.low);
  }
  return false;
}

/** A parenthesis holding a year or release tags (`(Dual Audio)`, `(BD 1080p)`) is not text. */
function parenIsTags(toks: Tok[], i: number): boolean {
  for (let j = i + 1; j < toks.length && toks[j]?.t !== ")"; j++) {
    const t = toks[j] as Tok;
    if (isTag(t) || isLang(t) || YEAR.test(t.t) || /^[0-9a-f]{8}$/i.test(t.t)) return true;
  }
  return false;
}

function join(toks: Tok[]): string | null {
  let s = "";
  for (const t of toks) {
    if (t.t === ")") s += ")";
    else s += (s && !s.endsWith("(") ? t.sep || " " : "") + t.t;
  }
  s = s
    .replace(/^[\s\-–,]+|[\s\-–,]+$/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return s || null;
}

function range(a: number, b: number): number[] {
  if (b < a || b - a > 50) return [a];
  return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

type Marker = { at: number; next: number; season: number | null; episodes: number[]; absolute: number[] };

/** The first episode marker in the name. `tv` allows the forms that are only safe in a show (`- 01`, `E04`, `0576`). */
function findMarker(toks: Tok[], tv: boolean, inSeason: boolean): Marker | null {
  // Explicit forms anywhere first (`S01E02`, `1x02`, `S01 E02`), so `tvr-24-s04e01` is not episode 24.
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i] as Tok;
    if (t.depth > 0) continue;
    let m = SXE.exec(t.t);
    if (m) {
      const first = Number(m[2]);
      const rest = m[3];
      const more = rest ? rest.split(/-?e|-/i).filter(Boolean).map(Number) : [];
      // `-E03` and `-03` are ranges; `E02E03` is a list.
      const eps = rest?.startsWith("-") && more.length === 1 ? range(first, more[0] as number) : [first, ...more];
      return { at: i, next: i + 1, season: Number(m[1]), episodes: eps, absolute: [] };
    }
    m = NXN.exec(t.t);
    if (m) {
      const eps = m[3] ? range(Number(m[2]), Number(m[3])) : [Number(m[2])];
      return { at: i, next: i + 1, season: Number(m[1]), episodes: eps, absolute: [] };
    }
    const n = toks[i + 1];
    if (SEASON_ONLY.test(t.t) && n && E_ONLY.test(n.t)) {
      const e = Number(E_ONLY.exec(n.t)?.[1]);
      return { at: i, next: i + 2, season: Number(SEASON_ONLY.exec(t.t)?.[1]), episodes: [e], absolute: [] };
    }
  }
  if (!tv) return null;
  // Show-only forms, in the title part only (before the first release tag or year).
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i] as Tok;
    if (t.depth > 0 || (i > 0 && (isCut(toks, i) || isYear(t)))) break;
    const n = toks[i + 1];
    let num: number | null = null;
    let next = i + 1;
    const e = E_ONLY.exec(t.t);
    if (e) num = Number(e[1]);
    else if ((t.low === "ep" || t.low === "episode") && n && NUM.test(n.t)) {
      num = Number(NUM.exec(n.t)?.[1]);
      next = i + 2;
    } else if (i > 0 && NUM.test(t.t) && (t.sep === " - " || t.sep === "-" || /^0\d{2,3}$/.test(t.t))) {
      num = Number(NUM.exec(t.t)?.[1]);
    }
    if (num !== null) {
      return inSeason
        ? { at: i, next, season: null, episodes: [num], absolute: [] }
        : { at: i, next, season: null, episodes: [], absolute: [num] };
    }
  }
  return null;
}

/** Where the title part ends: the first year (not the first word), marker or release tag. */
function titleEnd(toks: Tok[], stop: number): { end: number; year: number | null } {
  for (let i = 0; i < stop; i++) {
    const t = toks[i] as Tok;
    const paren = t.t === "(" && YEAR.test(toks[i + 1]?.t ?? "") && toks[i + 2]?.t === ")";
    if (i > 0 && (isYear(t) || paren)) {
      const y = paren ? (toks[i + 1] as Tok) : t;
      const after = toks[i + (paren ? 3 : 1)];
      // `Paper Planet 2049 2017`: two years in a row, the second is the year.
      if (!paren && after && isYear(after)) return { end: i + 1, year: Number(after.t) };
      return { end: i, year: Number(y.t) };
    }
    if (isCut(toks, i)) return { end: i, year: null };
  }
  return { end: stop, year: null };
}

/** Languages, edition, 3D and part from the release-tag part. */
function readTags(toks: Tok[], from: number) {
  const languages: string[] = [];
  let edition: string | null = null;
  let threeD = false;
  let part: number | null = null;
  let inSubs = false;
  for (let i = from; i < toks.length; i++) {
    const t = toks[i] as Tok;
    // Brackets and commas are transparent; a last `-GROUP` is the release group, not a tag (`x264-HoU`).
    if (t.t === ")") inSubs = false; // `(Multi-Subs) (English, German Dubs)`: a list of subtitles ends with its paren
    if (!/\w/.test(t.low) || (i === toks.length - 1 && t.sep === "-" && i > from && !isLang(t))) continue;
    if (SUB_MARKS.has(t.low)) {
      inSubs = true;
      continue;
    }
    const code = LANGS[t.low];
    if (code) {
      let j = i + 1;
      while (toks[j] && !/\w/.test((toks[j] as Tok).low)) j++;
      // `Eng-Sub` names a subtitle; `ITA ENG SUBS` and `ITA MultiSub` still name audio.
      const subNext = toks[j] && SUB_MARKS.has((toks[j] as Tok).low) && toks[j]?.sep === "-";
      if (!inSubs && !subNext && !languages.includes(code)) languages.push(code);
      continue;
    }
    if (isTag(t)) inSubs = false; // a subtitle list runs until the next release tag (`Sub Ita Eng x265`)
    const pair = EDITION_PAIRS[t.low];
    if (!edition && pair && toks[i + 1]?.low === pair[0]) edition = pair[1];
    if (!edition && EDITIONS[t.low]) edition = EDITIONS[t.low] as string;
    if (THREE_D.has(t.low)) threeD = true;
    const p = PART.exec(t.t);
    if (p && part === null) part = Number(p[1]);
  }
  return { languages, edition, threeD, part };
}

function folderIds(name: string, ids: Parsed["ids"]): void {
  const tmdb = /[[{]tmdb(?:id)?-(\d+)[\]}]/i.exec(name);
  const imdb = /[[{]imdb(?:id)?-(tt\d+)[\]}]/i.exec(name);
  const tvdb = /[[{]tvdb(?:id)?-(\d+)[\]}]/i.exec(name);
  if (tmdb && ids.tmdb === undefined) ids.tmdb = Number(tmdb[1]);
  if (imdb && ids.imdb === undefined) ids.imdb = imdb[1] as string;
  if (tvdb && ids.tvdb === undefined) ids.tvdb = Number(tvdb[1]);
}

const stripIds = (s: string) =>
  s
    .replace(/\s*[[{](?:tmdb|imdb|tvdb)(?:id)?-[^\]}]*[\]}]/gi, "")
    .replace(/\s*\{edition-[^}]*\}/gi, "")
    .trim();

/** A folder that names a title: `Name (Year)` with optional ID tags, or a name with an ID tag only. */
function titleFolder(name: string): { title: string; year: number | null } | null {
  const m = TITLE_DIR.exec(name);
  if (m && YEAR.test(m[2] as string) && !/\S/.test(stripIds(m[3] as string))) {
    return { title: (m[1] as string).trim(), year: Number(m[2]) };
  }
  if (/[[{](?:tmdb|imdb|tvdb)(?:id)?-/i.test(name)) {
    const title = stripIds(name);
    return title ? { title, year: null } : null;
  }
  return null;
}

/** Reads a path relative to its library folder (`Show (2011) [tvdbid-1]/Season 1/Show.S01E02.mkv`). */
export function parse(relativePath: string): Parsed {
  const segs = relativePath.slice(0, 4096).split("/").filter(Boolean);
  let file = segs.pop() ?? "";
  while (VIDEO_EXT.test(file)) file = file.replace(VIDEO_EXT, "");
  const ids: Parsed["ids"] = {};
  let edition = /\{edition-([^}]+)\}/i.exec(relativePath)?.[1]?.trim() ?? null;

  // Folders, nearest first: season and extras folders, release folders, then the title folder.
  let folderSeason: number | null = null;
  let extra = false;
  let between = false;
  let show: { title: string; year: number | null } | null = null;
  for (let i = segs.length - 1; i >= 0; i--) {
    const name = (segs[i] as string).trim();
    const s = SEASON_DIR.exec(name);
    if (s) folderSeason ??= Number(s[1]);
    else if (SPECIALS_DIR.test(name)) folderSeason ??= 0;
    else if (EXTRAS_DIR.test(name)) extra = true;
    else {
      show = titleFolder(name);
      if (show) {
        folderIds(name, ids);
        break;
      }
      between = true;
    }
  }
  folderIds(file, ids);

  let base = stripIds(file);
  if (EXTRA_SUFFIX.test(base)) {
    extra = true;
    base = base.replace(EXTRA_SUFFIX, "");
  }
  base = base.replace(/^\s*\[[^\]]*\][\s._-]*/, ""); // release-group prefix `[Breeze]`
  const toks = tokenize(base);

  const inSeason = folderSeason !== null;
  const tv = inSeason || ids.tvdb !== undefined || !show;
  const marker = findMarker(toks, tv, inSeason);
  const { end, year: fileYear } = titleEnd(toks, marker ? marker.at : toks.length);
  const fileTitle = join(toks.slice(0, end));

  let episodeTitle: string | null = null;
  let tagsFrom = end;
  const absolute = marker ? [...marker.absolute] : [];
  if (marker) {
    let j = marker.next;
    // Sonarr's `S01E01 - 0001 - Title`: an absolute number right after the marker.
    const a = toks[j];
    if (marker.season !== null && a && a.sep !== "-" && /^\d{3,4}$/.test(a.t) && !isYear(a)) {
      absolute.push(Number(a.t));
      j++;
    }
    if (/^v\d$/i.test(toks[j]?.t ?? "")) j++; // `S04E29 v3 - Title`
    let k = j;
    while (k < toks.length && !isCut(toks, k) && !SXE.test(toks[k]?.t ?? "")) k++;
    episodeTitle = join(toks.slice(j, k));
    tagsFrom = Math.max(end, k);
  }
  const tags = readTags(toks, tagsFrom);
  edition ??= tags.edition;

  // A file of its own inside a show (`Show (2004)/Movies/Show Movie - Name (2008).mkv`) is read on its own.
  const alone = !show || (between && !marker && fileYear !== null && !inSeason);
  if (alone && show) for (const k of Object.keys(ids) as (keyof Parsed["ids"])[]) delete ids[k];
  const title = alone ? fileTitle : (show?.title ?? null);
  const year = alone ? fileYear : (show?.year ?? fileYear);

  const episodes = marker ? marker.episodes : [];
  // `Movie.2010.EXTRAS.1080p` is an extras disc; `Movie (2001) + EXTRAS` is the film with extras on it.
  if (!marker && toks.some((t, i) => i >= end && EXTRA_WORDS.has(t.low) && toks[i - 1]?.t !== "+")) extra = true;
  if (toks.some((t, i) => i > 0 && t.low === "sample")) extra = true; // a scene sample, also of an episode
  const kind: Parsed["kind"] = extra ? "extra" : marker || inSeason ? "episode" : "movie";

  return {
    kind,
    title,
    year,
    season: kind === "movie" ? null : (marker?.season ?? folderSeason),
    episodes,
    absolute,
    episodeTitle,
    edition,
    threeD: tags.threeD,
    languages: tags.languages,
    ids,
    part: tags.part,
  };
}

/**
 * Reads what follows the video's base name in a sidecar (`.ita.forced`, `.eng.0`, `.en.sdh`, `.pt-BR`). Codes go
 * through packages/lang's baseCode, so a sidecar's language reads like an embedded track's (`nob` → nb, `pt-BR`).
 */
export function parseSidecar(rest: string): Sidecar {
  const out: Sidecar = { language: null, forced: false, hearingImpaired: false, default: false };
  for (const word of rest.toLowerCase().split(/[._\s]+/)) {
    const regional = /^[a-z]{2,3}-[a-z0-9]{2,4}$/.test(word) ? baseCode(word) : null;
    if (regional?.includes("-") && !out.language) {
      out.language = regional;
      continue;
    }
    for (const raw of word.split("-")) {
      if (!raw) continue;
      if (raw === "forced" || raw === "foreign") out.forced = true;
      else if (raw === "sdh" || raw === "cc" || raw === "hi") out.hearingImpaired = true;
      else if (raw === "default") out.default = true;
      else if (!out.language) out.language = LANGS[raw] ?? (/^[a-z]{2,3}$/.test(raw) ? baseCode(raw) : null);
    }
  }
  return out;
}

/** What a name says about its copy, for a tidy one (`Film (2020) [German DL 1080p BluRay]-GROUP.mkv`). */
export type Release = {
  /**
   * Languages and `DL`, 3D, resolution, HDR, source, then `Remux`, `Proper` or `Repack`, and its subtitles as written
   * (`Sub Ita Eng`); codecs left out.
   */
  words: string[];
  /** `GROUP`, or `[SITE.XY]`. */
  group: string | null;
  /** What it says in the title's place and in the episode title's, word by word. */
  title: string[];
  episode: string[];
  /** Everything else that is not only technical, so that nobody drops it unseen: editions, parts, `Subbed`, `CAM`. */
  rest: string[];
};
const SOURCES: Record<string, string> = {};
for (const [name, words] of [
  ["BluRay", "bluray bd bdmux"],
  ["BDRip", "bdrip brrip"],
  ["WEB-DL", "webdl webmux webhd dlmux"],
  ["WEBRip", "webrip dlrip"],
  ["WEB", "web"],
  ["HDTV", "hdtv hdtvrip"],
  ["DVDRip", "dvdrip"],
  ["DVD", "dvd"],
  ["HDRip", "hdrip"],
  ["TVRip", "tvrip"],
  ["SATRip", "satrip"],
  ["SDTV", "sdtv"],
] as const)
  for (const w of words.split(" ")) SOURCES[w] = name;
/** Languages that say more than their name does: kept as written. */
const VARIANT = new Set(["truefrench", "vff", "castellano", "latino", "mandarin", "chs", "cht"]);
const DUAL: Record<string, string> = { dl: "DL", dual: "DL", ml: "ML", multi: "MULTi" };
const HDR: Record<string, string> = {
  hdr: "HDR",
  hdr10: "HDR10",
  "hdr10+": "HDR10+",
  hdr10plus: "HDR10+",
  dv: "DV",
  dovi: "DV",
};
const MARKS: Record<string, string> = { proper: "Proper", repack: "Repack", rerip: "Repack" };

/** Codecs, channels, services: the probe knows them, or they say nothing about the picture and the sound. */
const TECHNICAL = new Set(
  (
    "amazonhd amzn nf nfhd atvp dsnp hmax hulu max hbo pcok pmtp cr x264 x265 h264 h265 h 264 265 hevc avc xvid divx av1 vc1 mpeg2 hi10 hi10p aac " +
    "ac3 ac3d eac3 eac3d dts dtsd dtshd truehd atmos flac opus mp3 dd ddp dd+ lpcm pcm hd ma hra audio internal complete " +
    "dubbed dub mux rip untouched doku uhd 4k fhd sdr"
  ).split(" "),
);

/**
 * What names say about one copy, the file's first, then its folders': what a download app rates it by, so it still
 * reads the same after a rename. Where two of them disagree the first wins and the other's word is in `rest`.
 */
export function release(...names: string[]): Release {
  const langs: string[] = [];
  const three: string[] = [];
  const hdr: string[] = [];
  const marks: string[] = [];
  const subbed: string[] = [];
  const title: string[] = [];
  const episode: string[] = [];
  const rest: string[] = [];
  let dual: string | undefined;
  let resolution: string | undefined;
  let source: string | undefined;
  let remux = false;
  let uhd = false;
  let group: string | null = null;
  const known = (low: string) =>
    TECHNICAL.has(low) ||
    TAGS.has(low) ||
    TAG_RE.some((r) => r.test(low)) ||
    LANGS[low] !== undefined ||
    THREE_D.has(low);
  const grouped = (g: string) => {
    if (group && group.toLowerCase() !== g.toLowerCase()) rest.push(g);
    group ??= g;
  };
  for (const name of names) {
    let base = stripIds(name);
    while (VIDEO_EXT.test(base)) base = base.replace(VIDEO_EXT, "");
    const front = /^\s*\[([^\]]*)\][\s._-]*/.exec(base);
    if (front) base = base.slice(front[0].length);
    const site = /-(\[[a-z0-9]+(?:\.[a-z0-9]+)+\])$/i.exec(base);
    if (site) base = base.slice(0, site.index);
    const toks = tokenize(base);
    const marker = findMarker(toks, true, false);
    let { end } = titleEnd(toks, marker ? marker.at : toks.length);
    // `grp-film-1080p`: the scene's short name of the film, which the resolution makes a tag.
    if (end === 0) while (toks[end]?.tag && !known((toks[end] as Tok).low)) end++;
    let from = end;
    if (marker) {
      from = marker.next;
      const abs = toks[from];
      // `S17E50.0416` counts on over all seasons; `S01E05.100.Tage` may be a name.
      if (marker.season !== null && abs && abs.sep !== "-" && /^\d{3,4}$/.test(abs.t) && !isYear(abs))
        if (abs.t.startsWith("0") || from + 1 === toks.length || isCut(toks, from + 1)) from++;
      for (; from < toks.length && !isCut(toks, from); from++) episode.push((toks[from] as Tok).low);
    }
    title.push(...toks.slice(0, end).map((t) => t.low));
    // A film called `Eleven - 11` has no episode 11, and `S01E07a` says more than its numbers.
    const at = marker ? toks.slice(marker.at, marker.next).map((t) => t.low) : [];
    if (marker?.season === null) title.push(...at);
    else if (/(?:[a-z]|v\d)$/.test(at.at(-1) ?? "")) rest.push(...at);

    // The group ends the name: `x264-GROUP`, or `[1080p BluRay]-GROUP` as a tidy name has it; or `[Group] Show`.
    const last = toks.at(-1);
    const before = toks.findLast((t, i) => i < toks.length - 1 && /\w/.test(t.low));
    const ends =
      last &&
      before &&
      toks.indexOf(before) >= Math.min(end, from) &&
      last.depth === 0 &&
      /^[a-z0-9]{2,20}$/i.test(last.t) &&
      /[\w)\]]-\w+$/.test(base) &&
      known(before.low) &&
      !known(last.low);
    if (site) grouped(site[1] as string);
    if (ends) grouped(last.t);
    if (front && /^[a-z0-9]{2,20}$/i.test(front[1] as string) && !known((front[1] as string).toLowerCase()))
      grouped(front[1] as string);
    else if (front) rest.push(front[1] as string);

    let subs = false;
    let year = false;
    for (let i = end; i < toks.length; i++) {
      if (marker && i >= marker.at && i < from) continue;
      const tok = toks[i] as Tok;
      const { t, low, sep } = tok;
      if (t === ")") subs = false;
      if (!/[\p{L}\p{N}]/u.test(low) || (ends && tok === last)) continue;
      const pick = (now: string | undefined, next: string) => {
        if (now && now !== next) rest.push(low);
        return now ?? next;
      };
      if (SUB_MARKS.has(low)) subs = true;
      else if (isTag(tok) && !DUAL[low]) subs = false;
      const next = toks[i + 1]?.low ?? "";
      const mark = MARKS[low.replace(/\d$/, "")];
      if (YEAR.test(t) && !year) year = true;
      // `WEB-DL`, `WEB DL`: the source, not two languages.
      else if (low === "dl" && toks[i - 1]?.low === "web") source = "WEB-DL";
      else if (DUAL[low]) dual = pick(dual, DUAL[low] as string);
      else if (/^\d{3,4}[pi]$/.test(low)) resolution = pick(resolution, low);
      else if (low === "remux" || low === "bdremux") remux = true;
      else if (THREE_D.has(low)) three.push(t.toUpperCase());
      else if (HDR[low]) hdr.push(HDR[low] as string);
      else if (SOURCES[low]) {
        const from = SOURCES[low] as string;
        // `WEB` says less than `WEB-DL`, `DVD` less than `DVDRip`.
        if (!source || from.startsWith(source)) source = from;
        else if (!source.startsWith(from)) rest.push(low);
      } else if (mark) marks.push(mark + (/\d$/.exec(low)?.[0] ?? ""));
      else if (LANGS[low] && !subs && !(i === toks.length - 1 && sep === "-" && low.length < 4)) {
        const sub = toks[i + 1]?.sep === "-" && SUB_MARKS.has(next);
        if (!sub) langs.push(VARIANT.has(low) ? t : (LANG_WORDS[LANGS[low] as string] as string));
      } else if (low === "4k" || low === "uhd") uhd = true;
      // `Sub Ita Eng` is a list of its own; `Ita Eng Subs` says it of one before it, which another place would hide.
      else if (subs && (LANGS[low] || (SUB_MARKS.has(low) && !LANGS[toks[i - 1]?.low ?? ""]))) subbed.push(t);
      // `5.1.1080p`, `DD2.0.1080p`: channels the tokens do not hold together.
      else if (/^[257]$/.test(low) && /^[01]$/.test(next)) continue;
      else if (/^[01]$/.test(low) && /^(?:dd|ddp|aac|ac3|eac3|dts|flac|opus)?[257]$/.test(toks[i - 1]?.low ?? ""))
        continue;
      else if (EDITIONS[low]) {
        rest.push(low);
        // `Extended Cut` is `Extended`.
        if (/^(?:cut|edition|version)$/.test(next)) i++;
      } else if (
        !TECHNICAL.has(low) &&
        !TAG_RE.some((r) => r.test(low)) &&
        !SEASON_ONLY.test(low) &&
        !(tok.depth > 0 && /^(?=.*\d)[0-9a-f]{8}$/.test(low)) // an anime file's checksum
      )
        rest.push(low);
    }
  }
  if (remux) source = source && source !== "BluRay" ? `${source} Remux` : "BluRay Remux";
  // A real resolution word wins over UHD (`UHD.BluRay.1080p` is a downscale).
  resolution ??= uhd ? "2160p" : undefined;
  const words = [...langs, dual, ...three, resolution, ...hdr, source, ...marks, ...subbed].filter(
    (w): w is string => !!w,
  );
  return { words: [...new Set(words)], group, title, episode, rest };
}
