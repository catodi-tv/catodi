// The tidy names (spec.md "Tidy names"): pure, no disk and no database. A name that says the right thing in a readable
// way stays; every new name must read back (packages/parse-name) as what the old one said, and no word that says
// something goes missing: nothing brings an old name back, so in doubt it stays.
import {
  EXTRAS_DIR,
  type Parsed,
  parse,
  parseSidecar,
  type Release,
  release,
  SEASON_DIR,
  SPECIALS_DIR,
} from "@catodi/parse-name";

/** What the catalog says a title is called. */
export type Named = {
  /** In its library's language. */
  name: string;
  year: number | null;
  /** Every name it is known by. */
  known: string[];
};
export type Tidied = {
  id: string;
  /** Relative to the library folder. */
  rel: string;
  kind: "movie" | "episode" | "extra";
  /** The names of the episodes it holds, in order; null: the catalog has none. */
  titles: (string | null)[];
  /** Every name of these episodes, in any language; else `titles`. */
  known?: string[];
};

const MAX_BYTES = 200;
const YEAR = /^(?:18[89]|19\d|20\d)\d$/;
const ID_TAG = /\s*[[{](?:tmdb|imdb|tvdb)(?:id)?-[^\]}]*[\]}]/gi;
const EDITION_TAG = /\s*\{edition-[^}]*\}/gi;
/** `Episode 3`: says nothing its number does not. */
const GENERIC = /^(?:episode|folge|episodio|épisode|part|teil|parte|partie)\s*#?\d+$/i;
/** A disc copied as folders: every file in it is found by its place and name. */
const DISC_DIR = /(?:^|\/)(?:VIDEO_TS|AUDIO_TS|HVDVD_TS|BDMV|CERTIFICATE)\//i;
const PART = /^(?:cd|dvd|disc|disk|part|pt)\d+$/;
/** Words that tell one cut, part or copy from another; never an abbreviation of the title or the group. */
const SAYS =
  /^(?:\w*(?:cut|fassung|version|versione|dub|dubbed|sub|subs|subbed)|edition|edizione|edicion|estes[ao]|integral[ei]?|longue|redux|extended|unrated|theatrical|directors?|dc|ext|se|ee|ue|uc|kf|lf|cam|ts|tc|md|ld|hc|r5|scr|ov|omu|teil|part[ei]?|partie|cd|dvd|dis[ck]|pt|vol|bonus|3d)$/;
const two = (n: number) => String(n).padStart(2, "0");

/** To compare names: no accents, case or punctuation; a missing space counts (`Some.Film` is not `Some Film`). */
export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** A name as every disk and network share takes it. */
export const clean = (s: string) =>
  s
    .normalize("NFC")
    // `One: Two - Three` → `One Two - Three`: one dash is enough.
    .replace(/\s*:\s+(?=.*(?:\s[-–—]|:)\s)/g, " ")
    .replace(/\s*:\s+/g, " - ")
    .replace(/[:/]/g, "-")
    .replace(/"/g, "'")
    .replace(/[?*<>|\\\p{Cc}]/gu, "")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|\s+$/g, "");

const stem = (file: string) => file.slice(0, file.lastIndexOf("."));
const ending = (file: string) => file.slice(file.lastIndexOf("."));
const bare = (s: string) => s.replace(ID_TAG, "").replace(EDITION_TAG, "").trim();
const idTags = (s: string) => (s.match(ID_TAG) ?? []).map((t) => ` ${t.trim()}`).join("");

/** The folders of a path that hold it for its season or as an extra, not for its title. */
export function split(rel: string, kind: Tidied["kind"]): { base: string[]; inner: string[]; file: string } {
  const base = rel.split("/");
  const file = base.pop() as string;
  const inner: string[] = [];
  const within = (d: string) =>
    (kind !== "movie" && (SEASON_DIR.test(d) || SPECIALS_DIR.test(d))) || (kind === "extra" && EXTRAS_DIR.test(d));
  while (base.length && within(base.at(-1) as string)) inner.unshift(base.pop() as string);
  return { base, inner, file };
}

const starts = (t: Named, raw: string) => {
  const f = `${fold(raw)} `;
  return [t.name, ...t.known].some((k) => fold(k) && f.startsWith(`${fold(k)} `));
};

/** `Name (Year)`, with ID tags or without. */
function folderFits(t: Named, dir: string): boolean {
  const m = /^(.+) \((\d{4})\)$/.exec(bare(dir));
  return !!m && Number(m[2]) === t.year && [t.name, ...t.known].some((k) => fold(k) === fold(m[1] as string));
}
/** The year of a folder called `Name (Year)`. */
const yearOf = (dir: string) => Number(/ \((\d{4})\)$/.exec(bare(dir))?.[1] ?? 0);
/** `Name (Year)`. */
export const folderName = (t: Named) => clean(t.year === null ? t.name : `${t.name} (${t.year})`);
/** Names, also as a release writes them (`Hütte` → `Huette`, `L'ultimo` → `L.Ultimo`). */
const namesOf = (...names: string[]) =>
  names
    .flatMap((k) => [k, k.replace(/[äöüß]/gi, (c) => ({ ä: "ae", ö: "oe", ü: "ue", ß: "ss" })[c.toLowerCase()] ?? c)])
    .flatMap((k) => [k, k.replace(/['’]/g, " ")]);
const wordsOf = (s: string) =>
  fold(s.replace(/[^\p{L}\p{M}\p{N}'’]+/gu, " "))
    .split(" ")
    .filter(Boolean)
    .map((w) => w.replace(/^0+(?=\d)/, ""));
/** A folder named for this title in any way (`Some.Film.2019.1080p-GROUP`, `L.Ultimo.Film` for `L'ultimo film`). */
function related(t: Named, dir: string): boolean {
  if (starts(t, bare(dir))) return true;
  const words = wordsOf(bare(dir));
  const known = namesOf(t.name, ...t.known).map((k) => wordsOf(k).join(""));
  return words.some((_, i) => known.includes(words.slice(0, i + 1).join("")));
}

/**
 * The folder that is a title's own, for each of its files: only its files lie there (`own`) and its name is the
 * title's, or another one with the title's year. One for all of them when there is one, else each file's (`Show.S01-GROUP`, `Show.S02-GROUP`); null: the
 * files lie among others.
 */
export function ownFolders(
  t: Named | null,
  files: Pick<Tidied, "id" | "rel" | "kind">[],
  own: (dir: string) => boolean,
): Map<string, string | null> {
  const pick = (base: string[]) => {
    if (!t) return null;
    const dirs = base.map((_, i) => base.slice(0, i + 1).join("/")).filter((d) => own(d));
    const name = (d: string) => d.slice(d.lastIndexOf("/") + 1);
    return (
      dirs.find((d) => folderFits(t, name(d))) ??
      dirs.find((d) => related(t, name(d))) ??
      dirs.find((d) => yearOf(name(d)) === t.year) ??
      null
    );
  };
  const bases = files.map((f) => split(f.rel, f.kind).base);
  const common = bases.reduce(
    (a, b) => a.slice(0, a.findIndex((d, i) => d !== b[i]) < 0 ? a.length : a.findIndex((d, i) => d !== b[i])),
    bases[0] ?? [],
  );
  const all = pick(common);
  return new Map(files.map((f, i) => [f.id, all ?? pick(bases[i] as string[])]));
}

/** `Season 02` for a season without a folder, like the ones next to it (`Staffel 1` → `Staffel 2`). */
function seasonFolder(n: number, dirs: string[]): string {
  const there = dirs.find((d) => (n === 0 ? SPECIALS_DIR.test(d) : Number(SEASON_DIR.exec(d)?.[1]) === n));
  if (there) return there;
  if (n === 0) return "Specials";
  const like = dirs.map((d) => /^(\D+)(\d+)$/.exec(d)).filter((m) => m && SEASON_DIR.test(m[0]));
  const word = like[0]?.[1] ?? "Season ";
  return `${word}${!like.length || like.some((m) => m?.[2]?.startsWith("0")) ? two(n) : n}`;
}

/** The name says it already: a known name, the right year if any, its episode, words with spaces between them. */
function fileFits(t: Named, f: Tidied, file: string): boolean {
  const raw = bare(stem(file));
  if (!starts(t, raw) || raw.includes("_") || /\p{L}{2}\.\p{L}{2}/u.test(raw)) return false;
  const p = parse(file);
  if (p.year !== null && p.year !== t.year) return false;
  return f.kind === "movie" || (p.season !== null && p.episodes.length > 0);
}

/** A year two or more off the title's: perhaps another film's of that name. */
function otherYear(t: Named, name: string): boolean {
  const { year } = parse(name);
  return (
    year !== null &&
    Math.abs(year - (t.year ?? year)) > 1 &&
    !namesOf(t.name, ...t.known)
      .join()
      .includes(`${year}`)
  );
}

/** `S01E02`, `S01E02-E03`, `S01E02E05`; `S01E002` where the file has it so: a season of hundreds sorts by it. */
function marker(season: number, eps: number[], file: string): string {
  const digits = /s\d+[ ._-]*e(\d{3})(?!\d)/i.test(file) ? 3 : 2;
  const no = (n: number) => String(n).padStart(digits, "0");
  const run = eps.every((e, i) => i === 0 || e === (eps[i - 1] as number) + 1);
  const rest = run
    ? eps.length > 1
      ? `-E${no(eps.at(-1) as number)}`
      : ""
    : eps
        .slice(1)
        .map((e) => `E${no(e)}`)
        .join("");
  return `S${two(season)}E${no(eps[0] as number)}${rest}`;
}

const says = (p: Pick<Parsed, "season" | "episodes" | "absolute" | "edition" | "threeD" | "languages" | "part">) =>
  JSON.stringify([p.season, p.episodes, p.absolute, p.edition?.toLowerCase(), p.threeD, p.languages, p.part]);
/** A new path reads as the old one did. */
function same(was: Parsed, to: string): boolean {
  const p = parse(to);
  return p.kind === was.kind && says(p) === says(was);
}

/** `nlh` for `Nordlicht Hafen`, `bre` for `BREEZE`: its first letter, then others of it in order. */
function abbreviates(w: string, of: string): boolean {
  let at = 0;
  for (const c of w) at = at < 0 ? -1 : of.indexOf(c, at) + 1 || -1;
  return at > 0 && w[0] === of[0];
}

const times = (words: string[], w: string) => words.filter((x) => x === w).length;

/**
 * Whether all that `said` holds is still in the new name `to`. `scene`: a release folder says it all, and its files'
 * names may be shortened. `episode`: what the catalog calls the episode, so these words may go for its name there.
 */
function keeps(t: Named, said: Release, to: string, o: { scene?: boolean; episode?: string[] } = {}): boolean {
  const now = new Set(wordsOf(to));
  const names = namesOf(t.name, ...t.known);
  const whole = new Set(names.flatMap(wordsOf));
  const letters = names.map((n) => wordsOf(n).join(""));
  // A single letter may be a half (`film.a.avi`).
  const plain = (w: string) => w.length > 1 && !SAYS.test(w) && !/\d/.test(w);
  const title = (w: string) =>
    whole.has(w) ||
    (plain(w) &&
      (letters.some((l) => l.includes(w)) ||
        (!!o.scene && [...letters, ...wordsOf(said.group ?? "")].some((l) => abbreviates(w, l)))));
  const every = (words: string[], ok: (w: string) => boolean = () => false) =>
    words.flatMap(wordsOf).every((w) => now.has(w) || ok(w));
  const copy = release(to).words;
  // `The.German.Woman.German`: said twice, the second one is not the name's.
  const episode = said.episode.flatMap(wordsOf);
  const called = [to, ...namesOf(...(o.episode ?? []))].map(wordsOf);
  return (
    said.words.every((w) => copy.includes(w)) &&
    every([...said.rest, said.group ?? ""]) &&
    every(said.title, (w) => title(w) || (YEAR.test(w) && !o.scene)) &&
    episode.every((w) => called.some((n) => times(n, w) >= times(episode, w)))
  );
}

/** A file's tidy name in `dir`; null when none says all that the old one and `gone`, the folders it leaves, said. */
function fileName(t: Named, f: Tidied, file: string, was: Parsed, dir: string, gone: string[]): string | null {
  const said = release(file, ...gone);
  // `S01E01.E02`, `S01E01_02`: another episode, which the parser does not read.
  if (/^(?:s\d+)?e?p?\d{1,4}$/.test(said.episode[0] ?? "")) return null;
  // `Film.a.avi`, `Film.b.avi`: two halves.
  if (/[^\p{L}\p{N}][a-d]$/iu.test(stem(file)) || [file, ...gone].some((n) => otherYear(t, n))) return null;
  // `S01E03.German.Die.Frau`: the sound's language, also when the episode is `The German Woman` in another one.
  const [first = ""] = said.episode;
  if (first.length > 2 && parseSidecar(first).language && f.titles[0] && wordsOf(f.titles[0])[0] !== first) return null;
  const from = [was, ...gone.map((g) => parse(g))];
  const all = {
    ...was,
    languages: [...new Set(from.flatMap((p) => p.languages))],
    edition: from.find((p) => p.edition)?.edition ?? null,
    part: from.find((p) => p.part !== null)?.part ?? null,
    threeD: from.some((p) => p.threeD),
  };
  const { words, group } = said;
  const tag = words.length ? ` [${words.join(" ")}]${group ? `-${group}` : ""}` : "";
  const part = all.part === null ? "" : ` - ${said.rest.find((w) => PART.test(w)) ?? `cd${all.part}`}`;
  const heads: { head: string; episode?: string[] }[] = [];
  if (f.kind === "movie") {
    const head = `${clean(t.name)} (${t.year})${idTags(file)}`;
    for (const e of all.edition ? [` - ${clean(all.edition)}`, ` {edition-${all.edition}}`] : [""])
      heads.push({ head: `${head}${e}${part}` });
  } else {
    const abs = all.absolute.length ? ` - ${all.absolute.map((n) => String(n).padStart(3, "0")).join("-")}` : "";
    const head = `${clean(t.name)}${idTags(file)} - ${marker(all.season as number, all.episodes, file)}${abs}`;
    const edition = all.edition ? ` {edition-${all.edition}}` : "";
    const known = f.titles.map((n) => (n && !GENERIC.test(n) ? n : null));
    const names = known.map((n, i) => n ?? (i === 0 ? all.episodeTitle : null)).filter((n) => n && !GENERIC.test(n));
    if (names.length)
      heads.push({
        head: `${head} - ${clean([...new Set(names)].join(" + "))}${edition}${part}`,
        episode: known[0] === null ? [] : (f.known ?? f.titles.filter((n) => n !== null)),
      });
    heads.push({ head: `${head}${edition}${part}` });
  }
  const scene = gone.some((g) => release(g).words.length > 0);
  for (const { head, episode } of heads) {
    const name = `${head}${tag}${ending(file)}`;
    if (Buffer.byteLength(name) > MAX_BYTES) continue;
    const p = parse(`${dir}/${name}`);
    if (
      p.kind === f.kind &&
      says(p) === says(all) &&
      p.year === t.year &&
      fold(p.title ?? "") === fold(clean(t.name)) &&
      keeps(t, said, name, { scene, episode })
    )
      return name;
  }
  return null;
}

const SEASON_WORD = /(?<![\p{L}\d])(?:season|staffel|stagione|saison|temporada)[ ._-]*(\d{1,2})(?!\d)/iu;

/**
 * The new path of every file of one title in one library folder that does not have a tidy one yet, and the title's
 * folder it lies in then. Only for a title with a year.
 */
export function tidy(
  t: Named,
  files: Tidied[],
  own: (dir: string) => boolean,
): Map<string, { to: string; dir: string }> {
  const folders = ownFolders(t, files, own);
  const up = (d: string) => d.slice(0, Math.max(0, d.lastIndexOf("/")));
  const last = (d: string) => d.slice(d.lastIndexOf("/") + 1);
  const fitting = [...new Set(folders.values())].filter((d): d is string => d !== null && folderFits(t, last(d)));
  const seasons = [...new Set(files.flatMap((f) => split(f.rel, f.kind).inner))];
  const at = files.map((f) => {
    const { base, inner, file } = split(f.rel, f.kind);
    const folder = folders.get(f.id) ?? null;
    // It lies in the title's folder already, also when that holds something else, too (a film among a series' files).
    const home =
      base.map((_, i) => base.slice(0, i + 1).join("/")).find((d) => folderFits(t, last(d))) ??
      (folder === null && f.kind !== "movie" && inner.length && base.length && related(t, base.at(-1) as string)
        ? base.join("/")
        : null);
    const top = home ?? folder;
    const deeper = top === null ? [] : base.slice(top.split("/").length);
    const parent = folder === null ? base.join("/") : up(folder);
    const name = `${folderName(t)}${folder === null ? "" : idTags(last(folder))}`;
    const dir = home ?? fitting.find((d) => up(d) === parent) ?? (parent ? `${parent}/${name}` : name);
    const was = parse(f.rel);
    const disc = DISC_DIR.test(f.rel);
    // A film in `CD1` or `Extended` that is not the title's own folder, a folder with another film's year, and a disc's
    // files: not touched. `Film (2020)` for a film of 2021 is a festival's year, or a wrong match.
    const stays =
      disc ||
      (home === null &&
        top !== null &&
        (otherYear(t, last(top)) || (f.kind === "movie" && ![0, t.year].includes(yearOf(last(top)))))) ||
      (top === null && f.kind === "movie" && wordsOf(base.at(-1) ?? "").some((w) => SAYS.test(w.replace(/\d+$/, ""))));
    // An extra, a film in a folder of its title's, an episode whose name does not say which: they keep name and place.
    const fixed =
      f.kind === "extra" || (f.kind === "movie" ? deeper.length > 0 : was.season === null || !was.episodes.length);
    return { f, folder, home, top, dir, file, was, stays, fixed, deeper, below: [...deeper, ...inner, file].join("/") };
  });
  const said = (dirs: string[]) => dirs.map((d) => d.replace(SEASON_WORD, "S$1"));

  // Folders and files that stay, because a word of theirs would go missing or the name is taken. One that stays
  // changes what is free for the others, so it goes round until nothing new stays.
  const held = new Set<string>(at.filter((x) => x.stays).map((x) => (x.home === null && x.folder) || x.f.id));
  for (;;) {
    const before = held.size;
    const out = new Map<string, { to: string; dir: string }>();
    const names = new Set<string>();
    const todo = at.map((x) => {
      const { f, folder, top, file, was, deeper } = x;
      const stays = folder !== null && x.home === null && held.has(folder);
      const dir = stays ? folder : x.dir;
      if (x.stays || held.has(f.id)) return { f, dir, options: [f.rel] };
      const left = dir === top || top === null ? [] : said([last(top)]);
      // An episode goes into its season's folder, except out of a release folder that stays.
      const home = stays
        ? up(f.rel)
        : x.fixed || f.kind === "movie"
          ? dir
          : `${dir}/${seasonFolder(was.season as number, seasons)}`;
      const below = !x.fixed && x.below === file ? `${home}/${file}` : `${dir}/${x.below}`;
      const options: string[] = [];
      const move = (to: string) => (to === f.rel || f.kind === "extra" || same(was, to)) && options.push(to);
      if (!x.fixed) {
        const gone = [...left, ...said(deeper)];
        if (fileFits(t, f, file) && (!gone.length || keeps(t, release(...gone), file))) move(`${home}/${file}`);
        else {
          const name = fileName(t, f, file, was, home, [...(top === null ? [] : said([last(top)])), ...said(deeper)]);
          if (name) options.push(`${home}/${name}`);
        }
      }
      if (f.kind === "extra" || !left.length || keeps(t, release(...left), x.below)) move(below);
      return { f, dir, options };
    });
    // What stays has its name first, then what only moves.
    const rank = (x: (typeof todo)[number]) =>
      x.options[0] === x.f.rel ? 0 : x.options[0]?.endsWith(`/${last(x.f.rel)}`) ? 1 : 2;
    for (const { f, dir, options } of todo.sort((a, b) => rank(a) - rank(b))) {
      const to = options.find((o) => !names.has(o.toLowerCase()));
      const x = at.find((y) => y.f === f);
      if (to === undefined) held.add(x?.home === null && x.folder && !held.has(x.folder) ? x.folder : f.id);
      names.add((to ?? f.rel).toLowerCase());
      if (to !== undefined && to !== f.rel) out.set(f.id, { to, dir });
    }
    if (held.size === before) return out;
  }
}
