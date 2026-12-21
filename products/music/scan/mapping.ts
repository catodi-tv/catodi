// The tag rules: which tags give which credits, how artist and genre strings are split, renamed and dropped, and
// what a release-type tag means. Built-in only (`tag-mapping.json`); there is no
// admin-edited mapping file (spec.md "Left out"). Rules change names, credits, genres and types, never an ID.
import { createHash } from "node:crypto";
import type { IAudioMetadata } from "music-metadata";
import { makeSplitter, norm, separators, splitGenres, unique } from "./names.ts";
import type { PERSON_ROLES, RELEASE_TYPES } from "./schema.ts";
import defaults from "./tag-mapping.json" with { type: "json" };

export type PersonRole = (typeof PERSON_ROLES)[number];
export type ReleaseType = (typeof RELEASE_TYPES)[number];

/**
 * Bump when the scanner reads more from the files than before, or reads them differently (names.ts, read.ts):
 * every file is then read again, once. 2: role labels, comma only before a space, foreign MusicBrainz ids. 3: no "&" left before a list's last name.
 */
const SCAN_VERSION = 3;

type Mapping = {
  credits: Record<string, { role: PersonRole; detail?: string }>;
  artists: { separators: string[]; keepWhole?: string[] };
  genres: { separators: string[]; rename?: Record<string, string>; drop?: string[] };
  releaseTypes: Record<string, ReleaseType>;
};
const d = defaults as Mapping;

export type PersonCredit = { name: string; role: PersonRole; detail: string };
export type Rules = ReturnType<typeof makeRules>;

/** Release types, most telling first: a live soundtrack album is filed as a soundtrack. */
const TYPE_ORDER: ReleaseType[] = ["soundtrack", "live", "compilation", "ep", "single", "album", "other"];
export const bestType = (types: (ReleaseType | undefined | null)[]) => TYPE_ORDER.find((t) => types.includes(t));
/**
 * Genres that mark a soundtrack when the file has no release-type tag.
 * ponytail: a built-in list; a genre → type map in the rules if a household needs its own words.
 */
const SOUNDTRACK_GENRES = new Set(
  ["soundtrack", "soundtracks", "ost", "original soundtrack", "film soundtrack", "movie soundtrack", "game soundtrack"]
    .concat(["video game soundtrack", "video game music", "film score", "original score", "score"])
    .map(norm),
);
/** ID3 frames that hold a list of "function, people" pairs (music-metadata hands them over as an object). */
const FUNCTION_LISTS = new Set(["TIPL", "TMCL", "IPLS", "IPL"]);
const LEGACY_ID3 = new Set(["ID3v2.3", "ID3v2.2"]);

/** The rules of one scan. `exceptions`: more artist names that must not be split. */
export function makeRules(exceptions: string[] = []) {
  const credits = new Map(Object.entries(d.credits).map(([k, v]) => [k.trim().toUpperCase(), v] as const));
  const types = new Map(Object.entries(d.releaseTypes).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const splitter = makeSplitter([...(d.artists.keepWhole ?? []), ...exceptions], d.artists.separators);
  const genreSep = separators(d.genres.separators);
  const rename = new Map(Object.entries(d.genres.rename ?? {}).map(([k, v]) => [norm(k), v.trim()]));
  const drop = new Set((d.genres.drop ?? []).map(norm));

  /** Every credit the mapped tags give, in tag order, each person once per role and detail. */
  function people(native: IAudioMetadata["native"]): PersonCredit[] {
    const out = new Map<string, PersonCredit>();
    const add = (names: string[], legacy: boolean, role: PersonRole, detail: string) => {
      // ID3v2.3 separates names with a bare slash, which the tag reader has split already: re-join to honour exceptions.
      for (const name of splitter.list(legacy ? [names.join("/")] : names, legacy)) {
        const key = `${norm(name)}\n${role}\n${norm(detail)}`;
        if (!out.has(key)) out.set(key, { name, role, detail });
      }
    };
    for (const [type, tags] of Object.entries(native)) {
      const legacy = LEGACY_ID3.has(type);
      const plain = new Map<string, string[]>();
      for (const t of tags) {
        const id = t.id.toUpperCase();
        if (typeof t.value === "string") plain.set(id, [...(plain.get(id) ?? []), t.value.replace(/\0/g, "").trim()]);
        else if (FUNCTION_LISTS.has(id) && t.value && typeof t.value === "object")
          for (const [fn, names] of Object.entries(t.value as Record<string, unknown>)) {
            // "TIPL:PRODUCER" names one function; a bare "TMCL" takes them all, the function being the instrument.
            const exact = credits.get(`${id}:${fn.trim().toUpperCase()}`);
            const hit = exact ?? credits.get(id);
            if (!hit || !Array.isArray(names)) continue;
            const list = names.filter((n): n is string => typeof n === "string");
            add(list, false, hit.role, hit.detail ?? (exact ? "" : fn.trim().toLowerCase()));
          }
      }
      for (const [id, values] of plain) {
        // "TXXX:PRODUCER" and "----:com.apple.iTunes:PRODUCER" are the tag "PRODUCER".
        const hit = credits.get(id) ?? credits.get(id.slice(id.lastIndexOf(":") + 1));
        if (!hit) continue;
        for (const v of legacy ? [values] : values.map((x) => [x])) {
          // Vorbis writes a performer as "Name (instrument)".
          const part =
            hit.detail === undefined && v.length === 1 ? /^(.*\S)\s*\(([^()]+)\)$/.exec(v[0] as string) : null;
          add(part ? [part[1] as string] : v, legacy, hit.role, (hit.detail ?? part?.[2] ?? "").trim());
        }
      }
    }
    return [...out.values()];
  }

  /** Genres: split, renamed, without the dropped ones and without duplicates. */
  function genres(values: string[]): string[] {
    return unique(
      splitGenres(values, genreSep).flatMap((g) => {
        const name = rename.get(norm(g)) ?? g;
        return drop.has(norm(g)) || drop.has(norm(name)) ? [] : name;
      }),
    );
  }

  /** What the release-type tag says, else "soundtrack" when a genre does; undefined: the tags do not say. */
  function releaseType(values: string[], rawGenres: string[]): ReleaseType | undefined {
    const tagged = values
      .flatMap((v) => [v, ...v.split(/\s*[;,]\s*|\s+\/\s+/)])
      .map((v) => types.get(v.trim().toLowerCase()));
    return (
      bestType(tagged) ??
      (splitGenres(rawGenres, genreSep).some((g) => SOUNDTRACK_GENRES.has(norm(g))) ? "soundtrack" : undefined)
    );
  }

  return {
    splitter,
    /** For ID keys only: the built-in splitting (spec.md "IDs"). */
    keySplitter: makeSplitter(exceptions),
    people,
    genres,
    releaseType,
    /** Changes whenever the rules do: a track read under other rules is read again. */
    stamp: createHash("sha256")
      .update(JSON.stringify([SCAN_VERSION, d, exceptions]))
      .digest("hex")
      .slice(0, 16),
  };
}
