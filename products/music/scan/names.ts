// Names: the normal form behind every id key (frozen in docs/specs/ids.md), and how artist and genre
// strings are split into separate names. Pure functions, no I/O.

/**
 * Normal form for comparing names: no accents, no case, punctuation and spaces collapsed.
 * FROZEN (docs/specs/ids.md §3): ids are born from it. A name made only of punctuation ("!!!") keeps it.
 */
export function norm(s: string): string {
  const folded = s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
  return folded.replace(/[^\p{L}\p{N}]+/gu, " ").trim() || folded.replace(/\s+/g, " ").trim();
}

/** Sort key: the normal form without a leading "the". */
export const sortKey = (s: string) => norm(s).replace(/^the (?=.)/, "");

/**
 * Acts whose name contains a separator and must stay one artist. Extend through `ScanOptions.exceptions`.
 * ponytail: a built-in list; W3.2's admin-editable mapping file is the place for a household's own additions.
 */
export const ARTIST_EXCEPTIONS = [
  "AC/DC",
  "M/A/R/R/S",
  "Yusuf / Cat Stevens",
  "Little Feat",
  "Earth, Wind & Fire",
  "Tyler, The Creator",
  "Crosby, Stills, Nash & Young",
  "Crosby, Stills & Nash",
  "Emerson, Lake & Palmer",
  "Blood, Sweat & Tears",
  "Peter, Paul and Mary",
  "Peter, Paul & Mary",
  "Medeski, Martin & Wood",
  "Simon & Garfunkel",
  "Hall & Oates",
  "Daryl Hall & John Oates",
  "Mumford & Sons",
  "Belle & Sebastian",
  "Belle and Sebastian",
  "Iron & Wine",
  "Above & Beyond",
  "Chase & Status",
  "Angus & Julia Stone",
  "She & Him",
  "Sam & Dave",
  "Ike & Tina Turner",
  "Brooks & Dunn",
  "Captain & Tennille",
  "Seals & Crofts",
  "Macklemore & Ryan Lewis",
  "Dimitri Vegas & Like Mike",
  "Coheed and Cambria",
  "Of Monsters and Men",
  "Years & Years",
  "Matt and Kim",
  "Tegan and Sara",
  "Gabriel & Dresden",
  "Aly & Fila",
  "Now, Now",
];

/** `;` and a slash with spaces around it: the only separators trusted inside a main artist string. */
const SEP_STRICT = /\s*;\s*|\s+\/\s+/;
/**
 * A separator list of the tag-mapping file as one pattern. A space written before or after a separator must be
 * there in the tag: " / " counts only between spaces, ", " only before a space ("10,000 Maniacs" stays whole),
 * ";" with or without spaces.
 */
export function separators(list: string[]): RegExp {
  const parts = [...list]
    .sort((a, b) => b.trim().length - a.trim().length)
    .map((s) => {
      const core = s.trim().replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      return `\\s${s.startsWith(" ") ? "+" : "*"}${core}\\s${s.endsWith(" ") ? "+" : "*"}`;
    });
  return new RegExp(parts.join("|"));
}

/**
 * Role labels some stores (Tidal) write in front of a name: "Performed by: X", "Chorus: X". Tidal's credits are
 * English only. A label names the role the person is credited with on the track (`featured` or a person role).
 */
const LABELS: Record<string, { role: string; detail?: string }> = {
  "performed by": { role: "performer" },
  performer: { role: "performer" },
  orchestra: { role: "performer", detail: "orchestra" },
  ensemble: { role: "performer", detail: "ensemble" },
  chorus: { role: "performer", detail: "choir" },
  choir: { role: "performer", detail: "choir" },
  vocals: { role: "performer", detail: "vocals" },
  soloist: { role: "performer", detail: "soloist" },
  conductor: { role: "conductor" },
  featuring: { role: "featured" },
  "featured artist": { role: "featured" },
  composer: { role: "composer" },
  lyricist: { role: "lyricist" },
  producer: { role: "producer" },
  arranger: { role: "arranger" },
};
const LABEL = new RegExp(`^(${Object.keys(LABELS).join("|")})\\s*:\\s*(?=\\S)`, "i");
export type Labelled = { name: string; role?: string; detail: string };
/** A name without its role label, and the role the label names. */
export function unlabel(s: string): Labelled {
  const hit = LABEL.exec(s);
  const label = hit && LABELS[(hit[1] as string).toLowerCase()];
  return label
    ? { name: s.slice(hit[0].length).trim(), role: label.role, detail: label.detail ?? "" }
    : { name: s, detail: "" };
}
/** ID3v2.3 joins values with a bare slash (the tag reader has split them already; we re-join to honour exceptions). */
const SEP_LEGACY = /\s*[;/]\s*/;
/** After "feat." comes a list of people: commas, `&` and "and" separate too, except before "the/his/her/their". */
const SEP_LIST = /\s*;\s*|\s*,\s+|\s+\/\s+|\s+(?:&|and)\s+(?!(?:the|his|her|their)\s)/i;
const FEAT = /^(.*?)\s*[([]?\s*(?<![\p{L}\p{N}])(?:feat(?:uring)?|ft)(?:\.\s*|\s+)(.+?)[)\]]?\s*$/iu;
/** In a title: "(feat. X)", "[ft. X]", or a trailing " feat. X". */
const TITLE_FEAT =
  /[([]\s*(?:feat(?:uring)?|ft)(?:\.\s*|\s+)([^)\]]+)[)\]]|\s(?:feat\.|ft\.|featuring)\s+([^()[\]]+)$/i;

export type Splitter = ReturnType<typeof makeSplitter>;
/** `roles`: names a role label moved out of the main artists ("Performed by: X"). */
export type Credits = { main: string[]; featured: string[]; roles: Labelled[] };

/** `strict`: the mapping file's own separators for artist tags, in place of `;` and ` / `. */
export function makeSplitter(extra: string[] = [], strict?: string[]) {
  const sepStrict = strict?.length ? separators(strict) : SEP_STRICT;
  const names = [...new Set([...ARTIST_EXCEPTIONS, ...extra].map((n) => n.trim()).filter(Boolean))];
  names.sort((a, b) => b.length - a.length);
  const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  const protect = new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join("|")})(?![\\p{L}\\p{N}])`, "giu");

  /** Hides exception names behind placeholders, runs `fn` on the rest, and puts the names back. */
  function shielded<T>(s: string, fn: (masked: string) => T, restore: (out: T, back: (x: string) => string) => T): T {
    const held: string[] = [];
    // Private-use characters as brackets: they do not occur in tags and no separator matches them.
    const masked = s.replace(protect, (m) => `${held.push(m) - 1}`);
    return restore(fn(masked), (x) => x.replace(/(\d+)/g, (_, i) => held[Number(i)] ?? ""));
  }

  const split = (s: string, sep: RegExp) =>
    shielded(
      s,
      (m) => m.split(sep),
      // A list's last name keeps the "&" of an Oxford comma ("A, B, & C"): dropped, but only after a separator, so
      // a name of its own that starts with "&" stays whole. "and " stays: bands start with it ("And One").
      (parts, back) => parts.map((p, i) => (i ? back(p).trim().replace(/^&\s+/, "") : back(p).trim())).filter(Boolean),
    );

  const feat = (s: string): [string, string | undefined] =>
    shielded<[string, string | undefined]>(
      s,
      (m) => {
        const hit = FEAT.exec(m);
        return hit?.[1] ? [hit[1], hit[2]] : [m, undefined];
      },
      ([head, tail], back) => [back(head), tail === undefined ? undefined : back(tail)],
    );

  /** One list of names from a tag that holds no "feat." (album artist, composer, remixer, producer). */
  function list(values: string[], legacySlash = false): string[] {
    return unique(values.flatMap((v) => split(v, legacySlash ? SEP_LEGACY : sepStrict)).map((n) => unlabel(n).name));
  }

  /**
   * Main and featured artists of a track.
   * `values`: every value of the artist tag(s); `display`: the single display string; `legacySlash`: ID3v2.3/2.2.
   */
  function credits(values: string[], display: string | undefined, title: string, legacySlash: boolean): Credits {
    let main: string[];
    let featured: string[] = [];
    if (values.length > 1 && !legacySlash) {
      // A real multi-value tag: the names are final. Featured are those the display string lists after "feat.".
      const tail = display ? feat(display)[1] : undefined;
      const after = new Set((tail ? split(tail, SEP_LIST) : []).map(norm));
      main = values.filter((v) => !after.has(norm(v)));
      featured = values.filter((v) => after.has(norm(v)));
      if (main.length === 0) [main, featured] = [featured, []];
    } else {
      const [head, tail] = feat(values.join("/"));
      main = split(head, legacySlash ? SEP_LEGACY : sepStrict);
      if (tail) featured = split(tail, SEP_LIST);
    }
    const inTitle = TITLE_FEAT.exec(title);
    const fromTitle = inTitle?.[1] ?? inTitle?.[2];
    if (fromTitle) featured.push(...split(fromTitle, SEP_LIST));
    // A labelled main artist leaves the main artists for its role, unless no main artist would be left.
    const labelled = main.map(unlabel);
    const plain = labelled.filter((l) => !l.role);
    const roles = plain.length ? labelled.filter((l) => l.role && l.role !== "featured") : [];
    featured = [...(plain.length ? labelled.filter((l) => l.role === "featured").map((l) => l.name) : []), ...featured];
    main = unique((plain.length ? plain : labelled).map((l) => l.name));
    const mains = new Set(main.map(norm));
    featured = unique(featured.map((n) => unlabel(n).name)).filter((n) => !mains.has(norm(n)));
    return { main, featured, roles };
  }

  return { credits, list };
}

export function unique(names: string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => n.trim()).filter((n) => n && !seen.has(norm(n)) && seen.add(norm(n)));
}

/** Letters that stand in for others in stylised names ("P!nk", "Ke$ha", "MØ"), folded before comparing. */
const LOOKALIKE: Record<string, string> = {
  $: "s",
  "!": "i",
  "@": "a",
  ø: "o",
  æ: "ae",
  œ: "oe",
  ß: "ss",
  ł: "l",
  đ: "d",
};
const fold = (s: string) => norm(s.toLowerCase().replace(/[$!@øæœßłđ]/g, (c) => LOOKALIKE[c] ?? c));

/**
 * True when a sort tag belongs to someone other than the credited name: "Nintendo" tagged with its composer's
 * MusicBrainz id and sort name "Kondo, Koji". Both in Latin script and not one word in common after folding
 * look-alikes ("P!nk" is "Pink"); a name in another script than its sort name ("宇多田ヒカル", "Utada, Hikaru")
 * never counts.
 */
export function otherPerson(name: string, sort: string): boolean {
  const latin = /\p{Script=Latin}/u;
  if (!latin.test(name) || !latin.test(sort)) return false;
  const words = new Set(fold(name).split(" "));
  return !fold(sort)
    .split(" ")
    .some((w) => words.has(w));
}

/** MusicBrainz's "Various Artists". */
export const VARIOUS_MBID = "89ad4ac3-39f7-470e-963a-56509c546377";
const VARIOUS = new Set(
  [
    "various artists",
    "various",
    "va",
    "v a",
    "aa vv",
    "artisti vari",
    "autori vari",
    "verschiedene interpreten",
    "verschiedene",
    "varios artistas",
    "varios",
    "artistes divers",
    "divers",
    "multi interpretes",
  ].map(norm),
);
export const isVarious = (name: string, mbid?: string) => mbid === VARIOUS_MBID || VARIOUS.has(norm(name));

/** Genres: every value split on `;`, `,` and `/`, without duplicates. */
export const splitGenres = (values: string[], sep: RegExp = /\s*[;,/]\s*/) =>
  unique(values.flatMap((v) => v.split(sep)));
