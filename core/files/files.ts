// Libraries and the folders that could become one (spec.md). Nothing here writes, moves or deletes anything under the
// media root (that is scanner.ts and disk.ts, only when asked); deleting a library drops rows only.
import { readdir, realpath, stat, statfs } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { type Audit, defineActivity } from "@catodi/audit";
import type { files as contract } from "@catodi/contract";
import { newId } from "@catodi/ids";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import { fold, KIND_WORDS, kindOfName, languageOfName } from "@catodi/lang";

export { kindOfName };

import { asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { library, libraryPath } from "./schema.ts";

export type Library = z.infer<typeof contract.Library>;
export type LibraryInput = z.infer<typeof contract.LibraryInput>;
export type Folder = z.infer<typeof contract.Folder>;
export type Suggestion = z.infer<typeof contract.Suggestion>;

export const filesErrors = {
  notFound: defineError({ code: "files.library-not-found", status: 404, title: "There is no such library." }),
  outsideMedia: defineError({
    code: "files.folder-outside-media",
    status: 400,
    title: "The folder is not under the media folder.",
    next: "libraries",
  }),
  missing: defineError({ code: "files.folder-missing", status: 400, title: "The folder does not exist." }),
  taken: defineError({
    code: "files.folder-taken",
    status: 409,
    title: "Another library holds this folder or a folder around it.",
  }),
  nameTaken: defineError({ code: "files.name-taken", status: 409, title: "Another library has this name." }),
};

export const activities = {
  created: defineActivity("library.created", z.object({})),
  updated: defineActivity("library.updated", z.object({})),
  deleted: defineActivity("library.deleted", z.object({})),
};

/** The folder's own name first, then its parent's (`it/movies` → it). */
export const guessLanguage = (path: string, root: string) =>
  languageOfName(basename(path)) ?? (dirname(path) !== root ? languageOfName(basename(dirname(path))) : null);

const inside = (child: string, parent: string) =>
  child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

const words = (name: string) => fold(name).split(/\P{L}+/u);
/**
 * A name made only of language and kind words (`de`, `Filme (DE)`, `english-shows`, `movies`), never a title's
 * (`It (2017)`, `The Italian Job`): only such folders are suggested or looked into.
 */
const plain = (name: string) =>
  !/\d{4}/.test(name) &&
  words(name)
    .filter(Boolean)
    .every((w) => languageOfName(w) || KIND_WORDS[w]);

export const VIDEO = new Set("mkv mp4 m4v avi mov wmv ts m2ts mts mpg mpeg vob webm iso".split(" "));
const SEASON = /^(season|staffel|stagione|saison|temporada|series)\s*\d+$|^specials$/i;

/**
 * A folder that holds one title: a year in its name (`Dune (2021)`) or season folders. A folder whose children are
 * mostly such titles is a library root (a flat layout): nothing below it is offered. Video files right inside are no
 * sign: a library of loose files (`Anime/*.mkv`) looks the same, and taking it for a title would hide that root.
 */
async function titleLike(path: string): Promise<boolean> {
  if (/\b(19|20)\d{2}\b/.test(basename(path))) return true;
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.some((e) => e.isDirectory() && SEASON.test(e.name));
}
/** More than half of a sample of `kids` are titles (24 looks are enough for a folder of 1000 films). */
async function holdsTitles(kids: string[]): Promise<boolean> {
  const sample = kids.filter((k) => !plain(basename(k))).slice(0, 24);
  const hits = (await Promise.all(sample.map(titleLike))).filter(Boolean).length;
  return hits * 2 > Math.min(kids.length, 24);
}

export type FolderSpace = { libraryId: string; path: string; freeBytes: number; totalBytes: number };

/** Free and total bytes of the disk under each library folder; a folder that cannot be read (unmounted) is left out. */
export async function folderSpace(libs: { id: string; paths: string[] }[]): Promise<FolderSpace[]> {
  const out: FolderSpace[] = [];
  for (const l of libs)
    for (const path of l.paths)
      try {
        const s = await statfs(path);
        out.push({ libraryId: l.id, path, freeBytes: s.bavail * s.bsize, totalBytes: s.blocks * s.bsize });
      } catch {
        // The disk is gone: the folder's files show as missing, which says it better.
      }
  return out;
}

/**
 * The libraries to offer from the folders no library holds (spec.md "Suggestions"). A candidate is a folder named
 * after a language (`movies-nas/de`) or a kind (`films`, `de/movies`); a candidate
 * holding another is left out (`de` when `de/movies` is offered). Candidates of the same kind and language are one
 * library across roots; a candidate of unknown kind is its own, named by its path below the root. Folders in, around
 * or equal to an existing library's are left out; names are unique, also against the existing libraries'.
 */
export function suggest(
  folders: Folder[],
  root: string,
  libraries: { name: string; paths: string[] }[] = [],
): Suggestion[] {
  const held = libraries.flatMap((l) => l.paths);
  const cands = folders
    .filter((f) => (f.language || kindOfName(basename(f.path))) && plain(basename(f.path)))
    .filter((f) => !held.some((h) => inside(f.path, h) || inside(h, f.path)))
    .filter((f, _, all) => !all.some((g) => g !== f && inside(g.path, f.path)));
  const groups = new Map<string, Suggestion>();
  for (const f of cands) {
    const rel = relative(root, f.path);
    const kind = rel.split(sep).reduceRight<"movies" | "tv" | null>((k, seg) => k ?? kindOfName(seg), null);
    const key = kind ? `${kind}:${f.language}` : rel;
    const name = kind ? [kind === "movies" ? "Movies" : "TV", f.language].filter(Boolean).join(" · ") : rel;
    const g = groups.get(key) ?? { name, kind, language: f.language, paths: [] };
    g.paths.push(f.path);
    groups.set(key, g);
  }
  const used = new Set(libraries.map((l) => l.name.toLowerCase()));
  return [...groups.values()].map((g) => {
    const base = g.name.slice(0, 37);
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    used.add(name.toLowerCase());
    return { ...g, name };
  });
}

const unique = (err: unknown) => ((err as { cause?: unknown }).cause ?? err) as { code?: string };

export function createFiles(deps: {
  db: Db;
  events: Events;
  audit: Audit;
  mediaRoot: string;
  now?: () => number;
  /** Queues the library's scan in `tx` (the scanner); on create and on a path change. */
  queueScan?: (tx: Tx, libraryId: string) => Promise<unknown>;
}) {
  const { db, events, audit } = deps;
  const now = deps.now ?? Date.now;
  const root = resolve(deps.mediaRoot);

  async function subfolders(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const out: string[] = [];
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const p = join(dir, e.name);
      if (e.isDirectory() || (e.isSymbolicLink() && (await stat(p).catch(() => null))?.isDirectory())) out.push(p);
    }
    return out.sort();
  }

  /** Checks one path and returns it normalised: absolute, existing, a directory, under the root after symlinks. */
  async function checked(raw: string): Promise<string> {
    const path = resolve(root, raw);
    if (!inside(path, root)) throw new Problem(filesErrors.outsideMedia);
    const real = await realpath(path).catch(() => null);
    if (!real || !(await stat(real)).isDirectory()) throw new Problem(filesErrors.missing);
    if (!inside(real, await realpath(root))) throw new Problem(filesErrors.outsideMedia);
    return path;
  }

  /** Normalises `paths` and refuses any that equal or nest another of them or another library's path. */
  async function checkPaths(tx: Tx, paths: string[], self?: string): Promise<string[]> {
    const mine = [...new Set(await Promise.all(paths.map(checked)))];
    const others = (await tx.select().from(libraryPath)).filter((r) => r.libraryId !== self).map((r) => r.path);
    // ponytail: two concurrent writes could each add a nested path; the path's primary key catches only equal ones.
    for (const [i, p] of mine.entries())
      if ([...others, ...mine.slice(i + 1)].some((o) => inside(p, o) || inside(o, p)))
        throw new Problem(filesErrors.taken);
    return mine;
  }

  async function read(where?: ReturnType<typeof eq>): Promise<Library[]> {
    const rows = await db.db.select().from(library).where(where).orderBy(asc(library.name));
    const paths = rows.length
      ? await db.db
          .select()
          .from(libraryPath)
          .where(
            inArray(
              libraryPath.libraryId,
              rows.map((r) => r.id),
            ),
          )
      : [];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      language: r.language,
      paths: paths
        .filter((p) => p.libraryId === r.id)
        .map((p) => p.path)
        .sort(),
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async function one(id: string): Promise<Library> {
    const [l] = await read(eq(library.id, id));
    if (!l) throw new Problem(filesErrors.notFound);
    return l;
  }

  const changed = (tx: Tx, id: string) =>
    events.emit(tx, { type: "library.changed", subject: id, audience: "everyone" });

  /** Runs `fn` and turns the name's unique violation into 409 files.name-taken. */
  async function named<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (unique(err).code === "23505") throw new Problem(filesErrors.nameTaken);
      throw err;
    }
  }

  async function create(tx: Tx, input: LibraryInput, by: string): Promise<Library> {
    const paths = await checkPaths(tx, input.paths);
    const id = newId("lb", now());
    const createdAt = new Date(now());
    await named(() => tx.insert(library).values({ id, name: input.name.trim(), language: input.language, createdAt }));
    await tx.insert(libraryPath).values(paths.map((path) => ({ path, libraryId: id })));
    await changed(tx, id);
    await audit.record(tx, { kind: activities.created, actor: by, subject: id });
    await deps.queueScan?.(tx, id);
    return {
      id,
      name: input.name.trim(),
      language: input.language,
      paths: paths.sort(),
      createdAt: createdAt.toISOString(),
    };
  }

  async function update(id: string, change: Partial<LibraryInput>, by: string): Promise<Library> {
    await named(() =>
      db.db.transaction(async (tx) => {
        const set = {
          ...(change.name !== undefined ? { name: change.name.trim() } : {}),
          ...(change.language !== undefined ? { language: change.language } : {}),
        };
        const found = Object.keys(set).length
          ? await tx.update(library).set(set).where(eq(library.id, id)).returning({ id: library.id })
          : await tx.select({ id: library.id }).from(library).where(eq(library.id, id));
        if (!found.length) throw new Problem(filesErrors.notFound);
        if (change.paths) {
          const paths = await checkPaths(tx, change.paths, id);
          await tx.delete(libraryPath).where(eq(libraryPath.libraryId, id));
          await tx.insert(libraryPath).values(paths.map((path) => ({ path, libraryId: id })));
          await deps.queueScan?.(tx, id);
        }
        await changed(tx, id);
        await audit.record(tx, { kind: activities.updated, actor: by, subject: id });
      }),
    );
    return one(id);
  }

  /** Takes the library out of Catodi; never touches a file. */
  async function remove(id: string, by: string) {
    await db.db.transaction(async (tx) => {
      const gone = await tx.delete(library).where(eq(library.id, id)).returning({ id: library.id });
      if (!gone.length) throw new Problem(filesErrors.notFound);
      await changed(tx, id);
      await audit.record(tx, { kind: activities.deleted, actor: by, subject: id });
    });
  }

  /**
   * Folders directly under the root and one level below (plus language folders below a kind folder there:
   * `nas/movies/de`), with their guessed language and holding library, and the suggested libraries. A folder of
   * titles (a flat layout, `filme-de/<Title>`) is offered alone, never its title folders; a root of titles is
   * offered as the only folder.
   */
  async function folders(): Promise<{ items: Folder[]; suggestions: Suggestion[] }> {
    const top = await subfolders(root);
    const below = async (t: string) => {
      const kids = await subfolders(t);
      if (await holdsTitles(kids)) return [t];
      const kind = (k: string) => plain(basename(k)) && kindOfName(basename(k)) && !languageOfName(basename(k));
      const langs = (await Promise.all(kids.filter(kind).map(subfolders)))
        .flat()
        .filter((p) => plain(basename(p)) && languageOfName(basename(p)));
      return [t, ...kids, ...langs].sort();
    };
    const nested = (await holdsTitles(top)) ? [root] : (await Promise.all(top.map(below))).flat();
    // Empty folders are never offered: an image's own mount points (/media/cdrom, floppy, usb) or an unmounted disk.
    const all = (
      await Promise.all(
        nested.map(async (p) => ((await readdir(p).catch(() => [])).some((n) => !n.startsWith(".")) ? p : null)),
      )
    ).filter((p): p is string => p !== null);
    const held = new Map((await db.db.select().from(libraryPath)).map((r) => [r.path, r.libraryId]));
    const items = all.map((path) => ({ path, language: guessLanguage(path, root), libraryId: held.get(path) ?? null }));
    return { items, suggestions: suggest(items, root, await read()) };
  }

  return {
    libraries: () => read(),
    library: (id: string) => read(eq(library.id, id)).then((l) => l[0]),
    one,
    folders,
    create,
    /** create in its own transaction. */
    add: (input: LibraryInput, by: string) => db.db.transaction((tx) => create(tx, input, by)),
    update,
    remove,
    names: async (ids: string[]) =>
      new Map(
        (ids.length
          ? await db.db.select({ id: library.id, name: library.name }).from(library).where(inArray(library.id, ids))
          : []
        ).map((r) => [r.id, r.name]),
      ),
  };
}

export type FilesCore = ReturnType<typeof createFiles>;
