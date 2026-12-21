// Matching (W3.1): reading what MusicBrainz answers and deciding whether it is the library's artist or album.
// Pure functions. Everything from outside is `unknown` and read defensively; a doubtful match is no match, because
// a wrong one groups two different albums or shows a stranger's biography.
import type { library } from "@catodi/contract/music";
import type { z } from "zod";
import type { ReleaseType } from "../scan/mapping.ts";
import { norm, otherPerson } from "../scan/names.ts";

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

const EDITION =
  /\b(deluxe|remaster(ed)?|edition|expanded|anniversary|bonus|special|version|mono|stereo|reissue|collector'?s?|limited|extended)\b/i;

/**
 * "Blue (Deluxe Edition)" → base "Blue", label "Deluxe Edition". Only a trailing bracket or " - …" part that names
 * an edition is split off; "(Original Game Soundtrack)" belongs to the title.
 */
export function editionOf(title: string): { base: string; label: string | null } {
  const m = /^(.+?)\s*[([]([^()[\]]+)[)\]]\s*$/.exec(title) ?? /^(.+?)\s+[-–]\s+([^-–]+)$/.exec(title);
  const [, base, label] = m ?? [];
  return base && label && EDITION.test(label)
    ? { base: base.trim(), label: label.trim() }
    : { base: title, label: null };
}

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

/** The artists of an `artist-credit`: `{ mbid, name }` for every one that has an id. */
export function creditedArtists(credit: unknown): { mbid: string; name: string }[] {
  return arr(credit).flatMap((c) => {
    const artist = obj(obj(c).artist);
    const id = mbidOf(artist.id);
    const name = str(artist.name) ?? str(obj(c).name);
    return id && name ? [{ mbid: id, name }] : [];
  });
}

/**
 * The release group with this title by this artist in a search answer (`/ws/2/release-group?query=`), or null.
 * The title must be the same in normal form and the artist must be credited (by id when we know it, else by name).
 */
export function pickReleaseGroup(
  answer: unknown,
  title: string,
  artist: { name: string; mbid: string | null },
): Record<string, unknown> | null {
  const want = norm(title);
  const hits = arr(obj(answer)["release-groups"]).filter((g) => {
    const o = obj(g);
    const credited = creditedArtists(o["artist-credit"]);
    const by = artist.mbid
      ? credited.some((c) => c.mbid === artist.mbid)
      : credited.some((c) => norm(c.name) === norm(artist.name));
    return score(g) >= MIN_SCORE && typeof o.title === "string" && norm(o.title) === want && by;
  });
  const best = single(hits);
  return best && mbidOf(best.id) ? best : null;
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
