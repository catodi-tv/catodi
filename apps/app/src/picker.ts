// The folder picker's rules (setup and Admin → Libraries): the server's suggestions ticked and named in the person's
// words, every other free folder offered unticked under its path below the media root, and names checked for clashes
// before anything is sent (four "de" folders collided as files.name-taken on staging, 24 Nov).
import type { Schemas } from "@catodi/client";

export type Folders = Schemas["Folders"];
export type Suggestion = Schemas["Suggestion"];
export type LibraryInput = Schemas["LibraryInput"];

/** One library the picker may add: `shown` are its folders below the media root. */
export type Pick = {
  key: string;
  on: boolean;
  suggested: boolean;
  name: string;
  language: string | null;
  paths: string[];
  shown: string[];
};

const NAME_MAX = 40;

/** The media root: the parent of the shallowest folder offered, so a root other than /media works too. */
export function rootOf(paths: string[]): string {
  const top = [...paths].sort((a, b) => a.split("/").length - b.split("/").length)[0] ?? "";
  return top.slice(0, top.lastIndexOf("/") + 1);
}
export const below = (root: string, path: string) => (path.startsWith(root) ? path.slice(root.length) : path);

/** `name`, or `name 2`, `name 3`… : the first not in `used` (case-insensitive), which it then joins. */
function fresh(name: string, used: Set<string>): string {
  const base = name.trim().slice(0, NAME_MAX - 3);
  let out = base;
  for (let i = 2; used.has(out.toLowerCase()); i++) out = `${base} ${i}`;
  used.add(out.toLowerCase());
  return out;
}

/**
 * What the picker offers. `label` names a suggestion of a known kind and language in the person's words ("Filme ·
 * Deutsch"); `taken` are the names of the existing libraries.
 */
export function picks(f: Folders, label: (s: Suggestion) => string | null, taken: string[] = []): Pick[] {
  const root = rootOf(f.items.map((i) => i.path));
  const used = new Set(taken.map((n) => n.toLowerCase()));
  const grouped = new Set(f.suggestions.flatMap((s) => s.paths));
  const suggested = f.suggestions.map((s) => ({
    key: s.paths.join("|"),
    on: true,
    suggested: true,
    name: fresh(label(s) ?? s.name, used),
    language: s.language,
    paths: s.paths,
    shown: s.paths.map((p) => below(root, p)),
  }));
  const other = f.items
    .filter((i) => !i.libraryId && !grouped.has(i.path))
    .map((i) => ({
      key: i.path,
      on: false,
      suggested: false,
      name: fresh(below(root, i.path).slice(-NAME_MAX), used),
      language: i.language,
      paths: [i.path],
      shown: [below(root, i.path)],
    }));
  return [...suggested, ...other];
}

/** The first name two ticked picks (or a pick and an existing library) share, else null. Blank counts as a clash. */
export function clash(list: Pick[], taken: string[] = []): string | null {
  const seen = new Set(taken.map((n) => n.trim().toLowerCase()));
  for (const p of list.filter((x) => x.on)) {
    const n = p.name.trim().toLowerCase();
    if (!n || seen.has(n)) return p.name.trim();
    seen.add(n);
  }
  return null;
}

/** The ticked picks as the server takes them. */
export const inputs = (list: Pick[]): LibraryInput[] =>
  list.filter((p) => p.on).map((p) => ({ name: p.name.trim(), language: p.language, paths: p.paths }));

/** A library's folders to change: its own ticked, then every folder no library holds, unticked. */
export function folderChoices(own: string[], f: Folders): { path: string; shown: string; on: boolean }[] {
  const root = rootOf([...f.items.map((i) => i.path), ...own]);
  const free = f.items.filter((i) => !i.libraryId && !own.includes(i.path)).map((i) => i.path);
  return [...own.map((path) => ({ path, on: true })), ...free.map((path) => ({ path, on: false }))].map((c) => ({
    ...c,
    shown: below(root, c.path),
  }));
}
