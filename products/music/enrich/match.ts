// Matching (W3.1): reading what MusicBrainz answers and deciding whether it is the library's artist or album.
// Pure functions. Everything from outside is `unknown` and read defensively; a doubtful match is no match, because
// a wrong one groups two different albums or shows a stranger's biography.
import type { library } from "@catodi/contract/music";
import type { z } from "zod";
import { normalize } from "../discover/match.ts";
import type { ReleaseType } from "../scan/mapping.ts";
import { norm, otherPerson, VARIOUS_MBID } from "../scan/names.ts";

export type ExternalLink = z.infer<typeof library.ExternalLink>;
type PartialDate = string;

export const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A MusicBrainz id in its canonical form, or null: tags hold all sorts of things, and ids go into URLs. */
export const mbidOf = (v: unknown): string | null => {
  const s = str(v)?.toLowerCase();
  return s && MBID.test(s) ? s : null;
};

export const partialDate = (v: unknown): PartialDate | null => {
  const s = str(v);
  return s && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(s) ? s : null;
};

/** A phrase inside a Lucene query (MusicBrainz search). */
export const phrase = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;

/** Our `ReleaseType` from a release group's primary and secondary types; the secondary says more. */
export function releaseType(primary: unknown, secondary: unknown): ReleaseType {
  const second = arr(secondary).map((s) => String(s).toLowerCase());
  for (const t of ["soundtrack", "live", "compilation"] as const) if (second.includes(t)) return t;
  const p = String(primary ?? "").toLowerCase();
  return p === "album" || p === "single" || p === "ep" ? p : "other";
}

export function artistKind(type: unknown): "person" | "group" | "other" | null {
  const t = str(type)?.toLowerCase();
  if (!t) return null;
  if (t === "person") return "person";
  return t === "group" || t === "orchestra" || t === "choir" ? "group" : "other";
}

/** The genres of an artist or release group (`inc=genres`), most votes first: those with at least half the top's. */
export function genresOf(entity: unknown): string[] {
  const votes = arr(obj(entity).genres)
    .map((g) => ({ name: str(obj(g).name), n: Number(obj(g).count) || 0 }))
    .sort((a, b) => b.n - a.n);
  const top = votes[0]?.n ?? 0;
  return votes.flatMap((g) => (g.name && g.n > 0 && g.n * 2 >= top ? [g.name] : []));
}

const FEATURING = /\s*[([]\s*(?:feat|ft|featuring|with)\b[^)\]]*[)\]]|\s(?:feat\.?|ft\.?|featuring)\s.*$/gi;
/** What names an edition of the same music. "Version" and "mix" alone do not: "(Acoustic Version)" is other music. */
const EDITION =
  /\b(deluxe|remaster(ed)?|edition|expanded|anniversary|bonus|special|mono|stereo|reissue|collector'?s?|limited|extended|atmos|(single|album|original|explicit|clean|international|\d{4}) version|\d{4} (re)?mix)\b|^(single|ep|version)$/i;
const OTHER_MUSIC = /\b(live|acoustic|unplugged|instrumental|karaoke|demos?|remix(es|ed)?)\b|['\u2019]s version\b/i;
/** What only says that a title is a soundtrack: " Soundtrack", "(Original Score)", ": Music from the Motion Picture". */
const SOUNDTRACK = new RegExp(
  [
    "[\\s:,\\-–([]+(?:the\\s+)?(?:KIND\\s+)*sound ?tracks?\\b.*$",
    "[\\s:,\\-–([]+(?:the\\s+)?(?:KIND\\s+)+(?:score|ost)\\b.*$",
    "\\s*[:([]\\s*(?:(?:music|songs)\\s+(?:from|inspired)\\b|(?:score|ost)\\b).*$",
  ]
    .join("|")
    .replaceAll(
      "KIND",
      "(?:official|original|complete|motion picture|film|movie|video game|game|tv|television|series|cast|album)",
    ),
  "i",
);

/**
 * "Blue (feat. Ann) (Deluxe Edition) [Remastered]" → base "Blue", label "Deluxe Edition, Remastered". Only trailing
 * brackets, " - …" and ": …" parts that name an edition are split off, and a bare "Deluxe"; "(Original Game
 * Soundtrack)", "(Live)" and "(Ann's Version)" belong to the title.
 */
export function editionOf(title: string): { base: string; label: string | null } {
  let base = title.replace(FEATURING, "").trim() || title;
  const labels: string[] = [];
  for (;;) {
    const m =
      /^(.+?)\s*[([]([^()[\]]+)[)\]]\s*$/.exec(base) ??
      /^(.+?)(?:\s+[-–]|:)\s+([^-–:]+)$/.exec(base) ??
      /^(.+?)\s+(deluxe(?: edition)?)$/i.exec(base);
    const [, rest, label] = m ?? [];
    if (!rest || !label || !EDITION.test(label.trim()) || OTHER_MUSIC.test(label)) break;
    labels.unshift(label.trim());
    base = rest.trim();
  }
  return { base, label: labels.join(", ") || null };
}

/** A title (or an artist) for comparing: no case, accents, punctuation, spaces or leading "the"; "Volume 2" is "Vol. 2". */
const key = (title: string) =>
  (normalize(title) || norm(title))
    .replace(/^the (?=.)/, "")
    .replace(/\bvolumes?\b/g, "vol")
    .replaceAll(" ", "");

const MIN_SCORE = 90;
const score = (v: unknown) => Number(obj(v).score ?? 0);

/** The one best candidate, or null when the best two tie: then nothing tells them apart. */
function single(candidates: unknown[]): Record<string, unknown> | null {
  const [best, next] = [...candidates].sort((a, b) => score(b) - score(a));
  if (!best || (next && score(next) === score(best) && obj(next).id !== obj(best).id)) return null;
  return obj(best);
}

/**
 * The artist of this name in a search answer (`/ws/2/artist?query=`): the name or an alias must be the same in
 * normal form, and no second artist of that name may score as high.
 * ponytail: two acts with one name and one score stay unmatched; the album's artist credit (enrichAlbum) settles
 * most of them before this is asked.
 */
export function pickArtist(answer: unknown, name: string): string | null {
  const want = norm(name);
  const hits = arr(obj(answer).artists).filter((a) => {
    const o = obj(a);
    const names = [o.name, o["sort-name"], ...arr(o.aliases).map((x) => obj(x).name)];
    return score(a) >= MIN_SCORE && names.some((n) => typeof n === "string" && norm(n) === want);
  });
  return mbidOf(single(hits)?.id);
}

/**
 * False when a MusicBrainz artist (`/ws/2/artist/{id}` with aliases) is plainly someone else: none of its names
 * shares a word with ours (scan's `otherPerson`), e.g. a "Nintendo" that once carried its composer's id.
 */
export function fitsArtist(answer: unknown, name: string): boolean {
  const o = obj(answer);
  const names = [o.name, o["sort-name"], ...arr(o.aliases).map((x) => obj(x).name)].filter(
    (n): n is string => typeof n === "string",
  );
  return names.length === 0 || names.some((n) => !otherPerson(name, n));
}

/** The artists of an `artist-credit` that have an id, each with its name and the one it is credited under there. */
function creditedArtists(credit: unknown): { mbid: string; names: string[] }[] {
  return arr(credit).flatMap((c) => {
    const artist = obj(obj(c).artist);
    const id = mbidOf(artist.id);
    return id ? [{ mbid: id, names: [str(artist.name), str(obj(c).name)].flatMap((n) => n ?? []) }] : [];
  });
}
/** The id a credit gives the artist of this name, or null. */
export const creditedAs = (credit: unknown, name: string): string | null =>
  creditedArtists(credit).find((c) => c.names.some((n) => key(n) === key(name)))?.mbid ?? null;

/** An album of the library to look for. */
export type Wanted = {
  title: string;
  year: number | null;
  /** Who it may be by, with the MusicBrainz ID the tags give; empty when the files do not say. */
  artists: { name: string; mbid: string | null }[];
  /** Filed under no album artist: MusicBrainz may have it as "Various Artists". */
  various: boolean;
  /** Its songs' titles, and how many its track numbers speak of (more than it has: a part of the album). */
  songs: string[];
  numbered: number;
};
/** A release group that may be it. `counts`: the tracks of its releases, when known. */
export type Candidate = {
  id: string;
  titles: string[];
  type: ReleaseType;
  years: number[];
  counts: number[];
  by: "ours" | "various" | "other";
};

/** Few songs, all there, one of them the title track. */
const isSingle = (w: Wanted) =>
  w.songs.length <= 3 && w.numbered <= w.songs.length && w.songs.some((s) => base(s) === base(w.title));
const base = (title: string) => key(editionOf(title).base);

/**
 * The one candidate that is this album, or null when none is or two are as likely. The title must be the same, but for
 * what names an edition; its size decides between an album and its title track's single, which MusicBrainz lists under
 * one name. What is not credited to the album's own artist ("Various Artists", a soundtrack under its composer) has to
 * prove itself by its number of tracks, and by its year too when others have that title.
 */
export function pickAlbum(candidates: Candidate[], w: Wanted): string | null {
  const size = Math.max(w.songs.length, w.numbered);
  const single = isSingle(w);
  const partial = !single && (w.numbered > w.songs.length || w.songs.length <= 3);
  const film = w.title.replace(SOUNDTRACK, "");
  const levelOf = (c: Candidate) => {
    const same = (f: (t: string) => string, ours: string, theirs = c.titles) =>
      f(ours) !== "" && theirs.some((t) => f(t) === f(ours));
    // A single is often listed with its B-side: "Blue / Green".
    const sides = c.type === "single" ? c.titles.flatMap((t) => [t, ...t.split(" / ")]) : c.titles;
    return same(key, w.title)
      ? 3
      : same(base, w.title)
        ? 2
        : same(base, w.title, sides) ||
            (film !== w.title && c.type === "soundtrack" && same((t) => key(t.replace(SOUNDTRACK, "")), w.title))
          ? 1
          : 0;
  };
  const strangers = candidates.filter((c) => c.by !== "ours" && levelOf(c)).length;
  const scored = candidates.flatMap((c) => {
    const level = levelOf(c);
    const most = Math.max(0, ...c.counts);
    const small = c.counts.length ? Math.min(...c.counts) <= 6 : c.type === "single" || c.type === "ep";
    const big = c.counts.length ? most >= size / 2 && (size <= 3 || most > 3) : c.type !== "single";
    const exact = !partial && c.counts.includes(size);
    const year = w.year !== null && c.years.includes(w.year);
    const proven =
      c.by === "ours" ||
      (exact && size >= 5 && (c.by === "various" || c.type === "soundtrack") && (year || strangers === 1)) ||
      // A few songs of a compilation: by more than one artist, or it says it is a soundtrack. One artist's song may
      // just be from an album of that name.
      (c.by === "various" &&
        w.various &&
        (!w.artists.length || (film !== w.title && c.type === "soundtrack")) &&
        level === 3 &&
        partial &&
        year &&
        most >= size);
    if (!level || !(single ? small : big) || !proven) return [];
    const fits = single === (c.type === "single");
    return [{ id: c.id, rank: [level, c.by === "ours", fits, exact, year].map(Number) }];
  });
  const order = (a: number[], b: number[]) => b.map((n, i) => n - (a[i] as number)).find((n) => n !== 0) ?? 0;
  const [best, next] = scored.sort((a, b) => order(a.rank, b.rank));
  return best && !(next && order(best.rank, next.rank) === 0) ? best.id : null;
}

/** The release groups of a release search (`/ws/2/release?query=`), for `pickAlbum`. */
export function candidatesOf(answer: unknown, w: Wanted): Candidate[] {
  const out = new Map<string, Candidate>();
  for (const r of arr(obj(answer).releases).map(obj)) {
    const group = obj(r["release-group"]);
    const id = mbidOf(group.id);
    if (!id) continue;
    const credit = r["artist-credit"];
    const ids = creditedArtists(credit).map((c) => c.mbid);
    const ours = w.artists.some((a) => (a.mbid ? ids.includes(a.mbid) : creditedAs(credit, a.name)));
    const by = ours ? "ours" : ids.includes(VARIOUS_MBID) ? "various" : "other";
    const c = out.get(id) ?? {
      id,
      titles: [],
      type: releaseType(group["primary-type"], group["secondary-types"]),
      years: [],
      counts: [],
      by,
    };
    out.set(id, c);
    for (const t of [str(r.title), str(group.title)]) if (t) c.titles.push(t);
    const count = Number(r["track-count"]);
    if (count) c.counts.push(count);
    const date = partialDate(r.date);
    if (date) c.years.push(Number(date.slice(0, 4)));
  }
  return [...out.values()];
}

/** The release search that finds an album's candidates in one call. */
export function albumQuery(w: Wanted): string {
  const title = editionOf(w.title).base;
  const film = title.replace(SOUNDTRACK, "");
  const by = w.artists
    .slice(0, 3)
    .map((a) => (a.mbid ? `arid:${a.mbid}` : `artist:${phrase(a.name.replace(/^the\s+(?=.)/i, ""))}`));
  if (w.various) by.push(`arid:${VARIOUS_MBID}`);
  if (film !== title) by.push("secondarytype:soundtrack");
  const short = film || title;
  const other = short.replace(/\bvol(ume|\.)?(?=\s*\w)/i, (v) => (v.length > 4 ? "Vol." : "Volume"));
  const named = [...new Set([short, other])].map((t) => `release:${phrase(t)}`);
  return `(${named.join(" OR ")}) AND (${by.join(" OR ")})`;
}

const RELATIONS: Record<string, ExternalLink["kind"]> = {
  "official homepage": "official",
  wikipedia: "wikipedia",
  wikidata: "wikidata",
  discogs: "discogs",
  bandcamp: "bandcamp",
  "social network": "social",
};
const MAX_LINKS_PER_KIND = 4;

/** Web links from an artist's `relations` (inc=url-rels): the kinds we show, http(s) only, ended ones left out. */
export function linksOf(relations: unknown, mbid: string): ExternalLink[] {
  const out: ExternalLink[] = [{ kind: "musicbrainz", url: `https://musicbrainz.org/artist/${mbid}` }];
  const count = new Map<string, number>();
  for (const r of arr(relations)) {
    const o = obj(r);
    const kind = RELATIONS[String(o.type)];
    const url = str(obj(o.url).resource);
    if (!kind || !url || o.ended === true || !URL.canParse(url)) continue;
    // The app opens these: nothing but a web address may get through.
    if (!/^https?:$/.test(new URL(url).protocol) || out.some((l) => l.url === url)) continue;
    const n = count.get(kind) ?? 0;
    if (n >= MAX_LINKS_PER_KIND) continue;
    count.set(kind, n + 1);
    out.push({ kind, url });
  }
  return out;
}
