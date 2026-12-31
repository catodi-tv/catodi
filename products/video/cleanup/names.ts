// The tidy names (spec.md "Tidy names"): pure, no disk and no database. A name that says the right thing in a readable
// way stays; every new name must read back (packages/parse-name) as what the old one said.
import { EXTRAS_DIR, type Parsed, parse, release, SEASON_DIR, SPECIALS_DIR } from "@catodi/parse-name";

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
};

const MAX_BYTES = 200;
const ID_TAG = /\s*[[{](?:tmdb|imdb|tvdb)(?:id)?-[^\]}]*[\]}]/gi;
const EDITION_TAG = /\s*\{edition-[^}]*\}/gi;
/** `Episode 3`: says nothing its number does not. */
const GENERIC = /^(?:episode|folge|episodio|épisode|part|teil|parte|partie)\s*#?\d+$/i;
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
/** `Name (Year)`. */
export const folderName = (t: Named) => clean(t.year === null ? t.name : `${t.name} (${t.year})`);
/** A folder named for this title in any way (`Some.Film.2019.1080p-GROUP`). */
const related = (t: Named, dir: string) => starts(t, bare(dir).replace(/[._]/g, " ")) || starts(t, bare(dir));

/**
 * The folder that is a title's own, for each of its files: only its files lie there (`own`) and its name is the
 * title's. One for all of them when there is one, else each file's (`Show.S01-GROUP`, `Show.S02-GROUP`); null: the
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
    return dirs.find((d) => folderFits(t, name(d))) ?? dirs.find((d) => related(t, name(d))) ?? null;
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

const says = (p: Parsed) =>
  JSON.stringify([p.season, p.episodes, p.absolute, p.edition?.toLowerCase(), p.threeD, p.languages, p.part]);

/**
 * A file's tidy name in `dir`; its own when none would say the same. `folder`: its release folder, which loses its
 * name: it says what the copy is when the file does not (`Film.2019.1080p-GROUP/grp-film.mkv`).
 */
function fileName(t: Named, f: Tidied, file: string, read: Parsed, dir: string, folder: string | null): string {
  const own = release(file);
  const { words, group } = own.words.length || !folder ? own : release(folder);
  const was = own.words.length || !folder ? read : { ...read, languages: parse(folder).languages };
  const tag = words.length ? ` [${words.join(" ")}]${group ? `-${group}` : ""}` : "";
  const part = was.part === null ? "" : ` - cd${was.part}`;
  const heads: string[] = [];
  if (f.kind === "movie") {
    const head = `${clean(t.name)} (${t.year})${idTags(file)}`;
    for (const e of was.edition ? [` - ${clean(was.edition)}`, ` {edition-${was.edition}}`] : [""])
      heads.push(`${head}${e}${part}`);
  } else {
    const abs = was.absolute.length ? ` - ${was.absolute.map((n) => String(n).padStart(3, "0")).join("-")}` : "";
    const head = `${clean(t.name)}${idTags(file)} - ${marker(was.season as number, was.episodes, file)}${abs}`;
    const edition = was.edition ? ` {edition-${was.edition}}` : "";
    const names = f.titles.map((n, i) => n ?? (i === 0 ? was.episodeTitle : null)).filter((n) => n && !GENERIC.test(n));
    if (names.length) heads.push(`${head} - ${clean([...new Set(names)].join(" + "))}${edition}${part}`);
    heads.push(`${head}${edition}${part}`);
  }
  for (const h of heads) {
    const name = `${h}${tag}${ending(file)}`;
    if (Buffer.byteLength(name) > MAX_BYTES) continue;
    const p = parse(`${dir}/${name}`);
    if (p.kind === f.kind && says(p) === says(was) && p.year === t.year && fold(p.title ?? "") === fold(clean(t.name)))
      return name;
  }
  return file;
}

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
  const fitting = new Set([...folders.values()].filter((d) => d !== null && folderFits(t, last(d))) as string[]);
  const at = files.map((f) => {
    const folder = folders.get(f.id) ?? null;
    const { base, inner, file } = split(f.rel, f.kind);
    const parent = folder === null ? base.join("/") : up(folder);
    const name = `${folderName(t)}${folder === null ? "" : idTags(last(folder))}`;
    const dir = [...fitting].find((d) => up(d) === parent) ?? (parent ? `${parent}/${name}` : name);
    const was = parse(f.rel);
    // An extra, or an episode whose name does not say which: they keep their names and lie in the title's folder as before.
    const keeps = f.kind === "extra" || (f.kind === "episode" && (was.season === null || !was.episodes.length));
    const below = [...(folder === null ? [] : base.slice(folder.split("/").length)), ...inner, file].join("/");
    return { f, folder, base, file, dir, was, keeps, below };
  });
  // `Show/Show - 0416.mkv` is an episode, `Show (2011)/Show - 0416.mkv` reads as a film: such a folder keeps its name.
  const stays = (x: (typeof at)[number]) => {
    const p = parse(`${x.dir}/${x.below}`);
    return x.f.kind === "episode" && x.keeps && (p.kind !== x.was.kind || says(p) !== says(x.was));
  };
  const held = new Set(at.filter(stays).map((x) => x.folder));
  const seasons = [...new Set(at.flatMap((x) => split(x.f.rel, x.f.kind).inner))];
  const plan = at.map(({ f, folder, base, file, dir: tidyDir, was, keeps, below }) => {
    if (keeps && held.has(folder)) return { id: f.id, rel: f.rel, dir: "", to: f.rel, plain: f.rel, fits: true };
    const dir = folder !== null && held.has(folder) ? folder : tidyDir;
    if (keeps) return { id: f.id, rel: f.rel, dir, to: `${dir}/${below}`, plain: `${dir}/${below}`, fits: true };
    const home = f.kind === "movie" ? dir : `${dir}/${seasonFolder(was.season as number, seasons)}`;
    const fits = fileFits(t, f, file);
    const release = folder !== null && !fitting.has(base.join("/")) ? (base.at(-1) as string) : null;
    const to = `${home}/${fits ? file : fileName(t, f, file, was, home, release)}`;
    return { id: f.id, rel: f.rel, dir, to, plain: `${home}/${file}`, fits };
  });
  // Two copies that would get one name: the first has it, the others keep their own.
  const out = new Map<string, { to: string; dir: string }>();
  const names = new Set<string>();
  for (const x of plan.sort((a, b) => Number(b.fits) - Number(a.fits))) {
    const to = names.has(x.to.toLowerCase()) ? x.plain : x.to;
    names.add(to.toLowerCase());
    if (to !== x.rel) out.set(x.id, { to, dir: x.dir });
  }
  return out;
}
