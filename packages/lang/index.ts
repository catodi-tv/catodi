// Content-language rules (spec.md, architecture §6) as pure functions over the constants in tables.ts. No I/O, no
// dependencies.
import { ALIASES, COUNTRY_OF_LANG, FOLDER_WORDS, ICU, ISO, NATIVE, RATINGS, REGIONAL } from "./tables.ts";

/** Lower case without accents: `Séries` → `series` (also as macOS writes it, the accent a character of its own). */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

const CODES = new Map<string, string>(Object.entries(ALIASES));
const NAMES = new Map<string, string>();
for (const line of ISO.split("\n")) {
  const [one = "", two = "", ...rest] = line.split(" ");
  CODES.set(one, one);
  for (const c of two.split("/")) CODES.set(c, one);
  for (const n of rest.join(" ").split("|")) NAMES.set(fold(n), one);
}
for (const [code, names] of Object.entries(NATIVE)) for (const n of names.split("|")) NAMES.set(fold(n), code);
for (const [code, words] of Object.entries(FOLDER_WORDS)) for (const w of words.split(" ")) NAMES.set(w, code);

const UNTAGGED = new Set(["", "und", "mul", "zxx", "unknown", "undetermined"]);

/** True for an absent tag and und, mul, zxx, unknown, undetermined (any case). */
export const isUntagged = (tag: string | null | undefined): boolean => UNTAGGED.has((tag ?? "").trim().toLowerCase());

/** BCP 47 base code from any tag form (`ger`, `deu`, `de-DE`, `German`); null for und/mul/zxx/unknown. */
export function baseCode(tag: string | null | undefined): string | null {
  if (isUntagged(tag)) return null;
  const t = (tag ?? "").trim();
  const parts = t.split(/[-_]/);
  const primary = CODES.get((parts[0] ?? "").toLowerCase());
  if (!primary || !/^[a-z]{2,3}$/i.test(parts[0] ?? "")) return NAMES.get(fold(t)) ?? null;
  const region = parts
    .slice(1)
    .find((p) => /^([a-z]{2}|\d{3})$/i.test(p))
    ?.toUpperCase();
  const script = parts
    .slice(1)
    .find((p) => /^[a-z]{4}$/i.test(p))
    ?.toLowerCase();
  const regional = region ? `${primary}-${region}` : primary === "zh" && script === "hant" ? "zh-TW" : primary;
  return REGIONAL.has(regional) ? regional : primary;
}

/** The language most people of a country read (`AT` → `de`), for a name known by country only; null without one. */
export const languageOfCountry = (country: string): string | null =>
  /^[A-Z]{2}$/.test(country) ? baseCode(new Intl.Locale(`und-${country}`).maximize().language) : null;

const FOLDER = new Map(Object.entries(FOLDER_WORDS).flatMap(([code, words]) => words.split(" ").map((w) => [w, code])));

/** The language a folder name names, or null: the name split on non-letters; exactly one language must match. */
export function languageOfName(name: string): string | null {
  const found = new Set(
    fold(name)
      .split(/\P{L}+/u)
      .flatMap((w) => FOLDER.get(w) ?? []),
  );
  return found.size === 1 ? ([...found][0] ?? null) : null;
}

const uniq = <T>(xs: T[]) => [...new Set(xs)];

export type TextFields = {
  name?: string | null;
  sortName?: string | null;
  overview?: string | null;
  tagline?: string | null;
};
export type TextRow = TextFields & { lang: string; locked: (keyof TextFields)[] };

/** The ordered text languages of a viewer: the person's language, then the profile's audio languages, deduped. */
export const textLanguages = (personLang: string, profileAudio: string[]): string[] =>
  uniq([personLang, ...profileAudio].flatMap((l) => baseCode(l) ?? []));

const FIELDS = ["name", "sortName", "overview", "tagline"] as const;

/**
 * Per field: a locked value (rows are passed oldest first, so the last lock is the newest), then the first text
 * language with a value, then the original language, then en. `sortName` falls back to the sort name, then the name,
 * of the language `name` came from.
 */
export function pickText(
  rows: TextRow[],
  langs: string[],
  original: string | null,
): Required<{ [K in keyof TextFields]: string | null }> & { lang: string | null } {
  const order = uniq([...langs, ...(original ? [original] : []), "en"]);
  const has = (r: TextRow, f: keyof TextFields) => !!r[f]?.trim();
  const pick = (f: keyof TextFields) =>
    rows.findLast((r) => r.locked.includes(f) && has(r, f)) ??
    order.map((l) => rows.find((r) => r.lang === l && has(r, f))).find(Boolean);
  const out = Object.fromEntries(FIELDS.map((f) => [f, pick(f)?.[f] ?? null])) as Required<{
    [K in keyof TextFields]: string | null;
  }>;
  const nameRow = pick("name");
  const lang = nameRow?.lang ?? null;
  if (!rows.some((r) => r.locked.includes("sortName") && has(r, "sortName")))
    out.sortName = (nameRow && has(nameRow, "sortName") ? nameRow.sortName : out.name) ?? null;
  return { ...out, lang };
}

export type ImageRef = { lang: string | null; rank: number };

/** Posters and logos: user languages, then textless, then original, then en, then any; backdrops and stills textless first. Best (lowest) rank within a language. */
export function pickImage<T extends ImageRef>(
  images: T[],
  kind: "poster" | "backdrop" | "logo" | "still" | "profile",
  langs: string[],
  original: string | null,
): T | null {
  const poster: (string | null)[] = [...langs, null, ...(original ? [original] : []), "en"];
  const order = uniq(kind === "backdrop" || kind === "still" ? [null, ...poster] : poster);
  const key = (i: T) => {
    const at = order.indexOf(i.lang);
    return at < 0 ? order.length : at;
  };
  return images.toSorted((a, b) => key(a) - key(b) || a.rank - b.rank)[0] ?? null;
}

/** An item's languages: tagged audio, plus the library language when some audio is untagged (or there is none). */
export function itemLanguages(
  audio: (string | null)[],
  libraryLang: string | null,
): { lang: string; via: "tag" | "library" }[] {
  const tagged = uniq(audio.flatMap((a) => baseCode(a) ?? []));
  const out: { lang: string; via: "tag" | "library" }[] = tagged.map((lang) => ({ lang, via: "tag" }));
  const lib = baseCode(libraryLang);
  if (lib && !tagged.includes(lib) && (audio.length === 0 || audio.some(isUntagged)))
    out.push({ lang: lib, via: "library" });
  return out;
}

export type CopyRef = { audioLanguage: string | null; edition: string | null };

/** Copies ordered best first: audio languages in order, then chips, then the original language, then by code. */
export function orderCopies<T extends CopyRef>(
  copies: T[],
  audioLangs: string[],
  chips: string[],
  original: string | null,
): T[] {
  const order = uniq([...audioLangs, ...chips, ...(original ? [original] : [])]);
  const rank = (c: T) => {
    const at = order.indexOf(c.audioLanguage ?? "");
    return at < 0 ? order.length : at;
  };
  return copies.toSorted(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.audioLanguage === null ? 1 : 0) - (b.audioLanguage === null ? 1 : 0) ||
      (a.audioLanguage ?? "").localeCompare(b.audioLanguage ?? "") ||
      (a.edition === null ? 0 : 1) - (b.edition === null ? 0 : 1),
  );
}

export type SubtitleRef = { language: string | null; forced: boolean; hearingImpaired: boolean };

/**
 * The subtitle to turn on, or null (spec "Subtitles"); forced subtitles in the audio language always play. Without
 * subtitle languages the audio languages stand in for them.
 */
export function pickSubtitle<T extends SubtitleRef>(
  subs: T[],
  audioLang: string | null,
  prefs: { subtitleLanguages: string[]; mode: "off" | "forced" | "always" | "foreign"; audioLanguages: string[] },
): T | null {
  if (prefs.mode === "off") return null;
  const audio = baseCode(audioLang);
  const forced = (audio && subs.find((s) => s.forced && baseCode(s.language) === audio)) || null;
  // No subtitle languages set (every new profile): the person's audio languages, which start as their UI language.
  const wanted = prefs.subtitleLanguages.length ? prefs.subtitleLanguages : prefs.audioLanguages;
  const full = () => {
    for (const l of wanted.map(baseCode)) {
      const of = subs.filter((s) => !s.forced && l && baseCode(s.language) === l);
      const hit = of.find((s) => !s.hearingImpaired) ?? of[0];
      if (hit) return hit;
    }
    return null;
  };
  const foreign = !audio || !prefs.audioLanguages.some((l) => baseCode(l) === audio);
  if (prefs.mode === "always" || (prefs.mode === "foreign" && foreign)) return full() ?? forced;
  return forced;
}

/**
 * Chips: the content languages of the visible libraries that have titles; ≤ 8. Never a copy's audio language (a
 * Japanese track is picked in the player). Libraries without a language: any language in ≥ 5 % of titles.
 */
export function chips(titleCounts: Record<string, number>, totalTitles: number, contentLangs: string[]): string[] {
  return Object.entries(titleCounts)
    .filter(([l, n]) => n > 0 && (contentLangs.length ? contentLangs.includes(l) : n >= totalTitles * 0.05))
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, 8)
    .map(([l]) => l);
}

/** A card's languages: the user's first, at most 3, and how many more. */
export function cardLangs(langs: string[], userLangs: string[]): { langs: string[]; moreLangs: number } {
  const all = uniq(langs);
  const mine = userLangs.filter((l) => all.includes(l));
  const sorted = uniq([...mine, ...all.filter((l) => !mine.includes(l)).sort()]);
  return { langs: sorted.slice(0, 3), moreLangs: Math.max(0, sorted.length - 3) };
}

const ICU_LANGS = new Set(ICU.split(" "));

/** Postgres ICU collation for sorting names in a language, e.g. `de-x-icu`; `und-x-icu` as fallback. */
export function collation(lang: string | null): string {
  const base = baseCode(lang)?.split("-")[0];
  return base && ICU_LANGS.has(base) ? `${base}-x-icu` : "und-x-icu";
}

/** The rating country for a viewer: the region of the person's language tag, else by language, else US. */
export function ratingCountry(personLang: string): string {
  const region = personLang
    .split(/[-_]/)
    .slice(1)
    .find((p) => /^[a-z]{2}$/i.test(p));
  return region?.toUpperCase() ?? COUNTRY_OF_LANG[baseCode(personLang)?.split("-")[0] ?? ""] ?? "US";
}

/** Minimum age a rating means in a country (FSK, PG-13, VM14…); null when unknown. */
export function ratingAge(country: string, rating: string): number | null {
  const key = rating
    .toUpperCase()
    .replace(/^(FSK|BBFC|AB)\s*/, "")
    .replace(/\s+/g, "");
  return RATINGS[country.toUpperCase()]?.[key] ?? null;
}

/** Whether a title rated `ratings` may show on a kids profile limited to `maxAge`; unrated is hidden. */
export function allowedForKids(ratings: Record<string, string>, country: string, maxAge: number): boolean {
  const age = [country.toUpperCase(), "US", "GB"]
    .map((c) => (ratings[c] ? ratingAge(c, ratings[c]) : null))
    .find((a) => a !== null);
  return age != null && age <= maxAge;
}

/** Folder-name words for a video kind (core/files' suggestions; the request target form's libraries). */
export const KIND_WORDS: Record<string, "movies" | "tv"> = Object.fromEntries([
  ..."movies movie films film filme spielfilme kino cine cinema pelicula peliculas"
    .split(" ")
    .map((w) => [w, "movies" as const]),
  ..."tv series serie serien fernsehserien shows show tvshows tvseries telefilm"
    .split(" ")
    .map((w) => [w, "tv" as const]),
]);
/** The kind a folder name names (`movies-nas` → movies, `Serien` → tv), or null. */
export const kindOfName = (name: string): "movies" | "tv" | null =>
  fold(name)
    .split(/\P{L}+/u)
    .flatMap((w) => KIND_WORDS[w] ?? [])[0] ?? null;
