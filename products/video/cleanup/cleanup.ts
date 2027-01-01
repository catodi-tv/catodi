// video.cleanup (spec.md): what an admin or an agent does with a title's or a library's files. `plan` says what would
// happen, file by file; `start` queues exactly that plan as one job (`files.change`), which carries it out over
// core/files and tells the request service. The job holds its steps, so a restart goes on where it stopped.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { type Audit, defineActivity } from "@catodi/audit";
import type { cleanup as contract } from "@catodi/contract";
import {
  diskErrors,
  type Files,
  freeBytes,
  GRACE_MS,
  type Located,
  mediaFile,
  mountOf,
  SPARE,
  scanErrors,
  taken,
} from "@catodi/files";
import { type Jobs, job, jobErrors } from "@catodi/jobs";
import { defineError, type JobHandler, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events } from "@catodi/kernel/events";
import { baseCode } from "@catodi/lang";
import { parse } from "@catodi/parse-name";
import type { FilesChanged, Requests } from "@catodi/requests";
import { and, desc, eq, inArray, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { catalogErrors } from "../catalog/catalog.ts";
import { alias, externalId, item, season, textI18n, title } from "../catalog/schema.ts";
import { REPACK } from "../health/repack.ts";
import { folderName, type Named, ownFolders, split, type Tidied, tidy } from "./names.ts";

export const CHANGE = "files.change";
/** `start` answers with the finished change when it takes no longer than this, else with the running one. */
const ANSWER_MS = 2000;

const err409 = (code: string, text: string, next?: string) =>
  defineError({ code, status: 409, title: text, ...(next ? { next } : {}) });
export const cleanupErrors = {
  changed: err409(
    "files.plan-changed",
    "The files changed since this list was made. Look at the new one and confirm again.",
  ),
  nothing: err409("files.nothing-to-do", "There is no file to change."),
  unmatched: err409(
    "files.unmatched",
    "Catodi does not know which film or series this is, so it has no tidy name for it. Match it first.",
    "title_identify",
  ),
  held: err409("files.held", "Its folder goes as a whole, and something is in the way of another file in it."),
  noOwnFolder: err409(
    "files.no-own-folder",
    "This title has no folder of its own: its files lie among others. Tidy names gives it one.",
  ),
  failed: err409("files.change-failed", "This file could not be changed. The server's log says why."),
};
export const cleanupActivity = {
  changed: defineActivity(
    "files.changed",
    z.object({
      action: z.enum(["trash", "rename", "tidy", "move", "restore", "purge"]),
      files: z.number(),
      failed: z.number(),
    }),
  ),
};

type Change = z.infer<typeof contract.FileChange>;
export type FilePlan = z.infer<typeof contract.FilePlan>;
export type FileChangeState = z.infer<typeof contract.FileChangeState>;
export type TitleFiles = z.infer<typeof contract.TitleFiles>;
export type TrashTitle = z.infer<typeof contract.TrashTitle>;

type Item = {
  id: string;
  titleId: string;
  kind: "movie" | "episode" | "extra";
  number: number | null;
  joinedTo: string | null;
  season: number | null;
};
type Known = Named & {
  id: string;
  kind: "movie" | "series";
  /** Has a TMDB match: only then is its name the right one. */
  matched: boolean;
  subjects: string[];
  libraries: string[];
};
type Placed = Located & { item: Item | null };

/** One file: `to` null is into the trash, or gone for good. `eps`: the episodes its name says. */
type Step = {
  id: string;
  from: string;
  to: string | null;
  size: number;
  item: string | null;
  eps: [number, number][];
  /** The title's folder it goes into, when it does not lie there yet. */
  into?: string;
};
/** The files of one title in one library folder. */
type Group = {
  title: string | null;
  library: string;
  toLibrary: string;
  steps: Step[];
  /** What these folders still hold afterwards goes along: to the trash, or to the new folder. */
  clears: { dir: string; to: string | null }[];
  /** What the request service needs to know; null: no public ID names the title. `items`: without its extras. */
  tell: {
    kind: "movie" | "series";
    subjects: string[];
    items: string[];
    from: string | null;
    to: string | null;
  } | null;
};
type Work = {
  change: Change;
  by: string;
  name: string;
  title: string | null;
  library: string | null;
  total: number;
  groups: Group[];
};
type EpisodeNames = Map<string, { name: string | null; known: string[] }>;
type Outcome = { done: number; failed: number; failures: { path: string; code: string }[] };
type Problems = Map<string, string>;

/** A title's folder gets another name or place. It goes with all its files or stays: half a series is nobody's. */
const wholly = (g: Group) => g.clears.some((x) => x.to !== null && x.to !== x.dir);

const inside = (path: string, dir: string) => path.startsWith(`${dir}/`);
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const chunks = <T>(xs: T[], n: number) =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));
/** `fn` for each, a few at a time: thousands of looks at a network disk one by one take minutes. */
async function each<T>(xs: T[], fn: (x: T) => Promise<void>) {
  for (const some of chunks(xs, 32)) await Promise.all(some.map(fn));
}

/** Notes a file's title with every folder above it, below `root`; null: more than one title's, or none. */
function holder(of: Map<string, string | null>, path: string, root: string, titleId: string | null) {
  for (let dir = dirname(path); dir.length > root.length; dir = dirname(dir))
    of.set(dir, of.has(dir) && of.get(dir) !== titleId ? null : titleId);
}

export function createCleanup(deps: {
  db: Db;
  files: Files;
  jobs: Pick<Jobs, "enqueue" | "cancel" | "row">;
  events: Pick<Events, "emit">;
  audit: Pick<Audit, "record">;
  relanguage: (itemIds: string[]) => Promise<unknown>;
  requests: Pick<Requests, "toldOf" | "filesChanged">;
  playback: {
    playing(): Promise<boolean>;
    inUse(fileIds: string[]): Promise<Set<string>>;
    moved(from: string, to: string): void;
  };
  mediaRoot: string;
  log?: Logger;
  pollMs?: number;
}) {
  const { files, jobs } = deps;
  const d = deps.db.db;
  const pollMs = deps.pollMs ?? 200;
  const show = (path: string) => relative(resolve(deps.mediaRoot), path);

  /** Files someone watches, and disc images a new file is being made from (health's `disc.repack` jobs). */
  async function inUse(fileIds: string[]): Promise<Set<string>> {
    const [watched, made] = await Promise.all([
      deps.playback.inUse(fileIds),
      d
        .select({ file: job.dedupeKey })
        .from(job)
        .where(and(eq(job.kind, REPACK), inArray(job.state, ["queued", "running"]))),
    ]);
    const asked = new Set(fileIds);
    for (const { file } of made) if (file && asked.has(file)) watched.add(file);
    return watched;
  }

  // --- What there is ------------------------------------------------------------------------------------------

  /** The titles behind `where`, as their library's language names them. */
  async function titlesOf(where: SQL, language: string | null): Promise<Map<string, Known>> {
    const lang = language ? baseCode(language) : null;
    const rows = await d
      .select({
        id: title.id,
        kind: title.kind,
        year: title.year,
        original: title.originalName,
        originalLanguage: title.originalLanguage,
        libraries: title.libraries,
      })
      .from(title)
      .where(where);
    const owned = d.select({ id: title.id }).from(title).where(where);
    const [texts, aliases, ids] = await Promise.all([
      d
        .select({ owner: textI18n.owner, lang: textI18n.lang, name: textI18n.name })
        .from(textI18n)
        .where(inArray(textI18n.owner, owned)),
      d
        .select({ owner: alias.titleId, kind: alias.kind, name: alias.name })
        .from(alias)
        .where(inArray(alias.titleId, owned)),
      d
        .select({ owner: externalId.owner, source: externalId.source, value: externalId.value })
        .from(externalId)
        .where(inArray(externalId.owner, owned)),
    ]);
    const textsOf = Map.groupBy(texts, (t) => t.owner);
    const aliasesOf = Map.groupBy(aliases, (a) => a.owner);
    const idsOf = Map.groupBy(ids, (i) => i.owner);
    return new Map(
      rows.map((t) => {
        const names = (textsOf.get(t.id) ?? []).filter((x) => x.name?.trim());
        const id = (source: string) => idsOf.get(t.id)?.find((x) => x.source === source)?.value;
        const [tmdb, tvdb, imdb] = [id("tmdb"), id("tvdb"), id("imdb")];
        const also = (aliasesOf.get(t.id) ?? []).filter((a) => !tmdb || a.kind !== "file").map((a) => a.name);
        // A German film's name may lie only in `original`.
        const name =
          names.find((x) => x.lang === lang)?.name ??
          (lang && t.originalLanguage && baseCode(t.originalLanguage) === lang ? t.original : null) ??
          names.find((x) => x.lang === "en")?.name ??
          t.original ??
          also[0];
        return [
          t.id,
          {
            id: t.id,
            kind: t.kind,
            name: name ?? "",
            year: t.year,
            known: uniq([...names.map((x) => x.name as string), ...(t.original ? [t.original] : []), ...also]),
            matched: !!tmdb && !!name && t.year !== null,
            subjects: [
              ...(tmdb ? [`tmdb:${tmdb}`] : []),
              ...(tvdb && t.kind === "series" ? [`tvdb:series:${tvdb}`] : []),
              ...(imdb ? [`imdb:${imdb}`] : []),
            ],
            libraries: t.libraries,
          },
        ];
      }),
    );
  }

  async function itemsOf(where: SQL): Promise<Item[]> {
    return d
      .select({
        id: item.id,
        titleId: item.titleId,
        kind: item.kind,
        number: item.number,
        joinedTo: item.joinedTo,
        season: season.number,
      })
      .from(item)
      .innerJoin(title, eq(title.id, item.titleId))
      .leftJoin(season, eq(season.id, item.seasonId))
      .where(where);
  }

  /**
   * One title's present files, or every matched title's of a library, with their names there. All files of the
   * libraries are read either way: they say which folders are a title's own.
   */
  async function look(q: { title: string } | { library: string }) {
    const where = "title" in q ? eq(title.id, q.title) : (sql`${title.libraries} ? ${q.library}` as SQL);
    const items = await itemsOf(where);
    const byId = new Map(items.map((i) => [i.id, i]));
    const libs = new Map((await files.libraries()).map((l) => [l.id, l]));
    const holding =
      "library" in q
        ? [q.library]
        : ((await d.select({ l: title.libraries }).from(title).where(where))[0]?.l ?? []).filter((l) => libs.has(l));
    const out: { library: string; root: string; title: Known; files: Placed[]; own: (dir: string) => boolean }[] = [];
    for (const library of holding) {
      const titles = await titlesOf(where, libs.get(library)?.language ?? null);
      const all: Placed[] = (await files.located({ library })).map((f) => ({
        ...f,
        item: byId.get(f.itemId ?? "") ?? null,
      }));
      // Whose files lie below each folder; null: more than one title's, or a file nothing knows.
      const owner = new Map<string, string | null>();
      for (const f of all) holder(owner, f.path, f.root, f.item?.titleId ?? null);
      for (const [key, of] of Map.groupBy(
        all.filter((f) => f.item),
        (f) => `${f.item?.titleId}\n${f.root}`,
      )) {
        const t = titles.get(key.slice(0, key.indexOf("\n")));
        const root = of[0]?.root as string;
        if (t) out.push({ library, root, title: t, files: of, own: (dir) => owner.get(join(root, dir)) === t.id });
      }
    }
    return { items, parts: out, library: "library" in q ? libs.get(q.library) : undefined };
  }
  type Part = Awaited<ReturnType<typeof look>>["parts"][number];

  const rel = (f: Placed) => f.path.slice(f.root.length + 1);
  const kindOf = (f: Placed) => f.item?.kind ?? "extra";
  const forNames = (f: Placed, names?: EpisodeNames, later?: Map<string, string[]>): Tidied => {
    const its = f.item ? [f.item.id, ...(later?.get(f.item.id) ?? [])].map((i) => names?.get(i)) : [];
    return {
      id: f.id,
      rel: rel(f),
      kind: kindOf(f),
      titles: its.map((n) => n?.name ?? null),
      known: its.flatMap((n) => n?.known ?? []),
    };
  };
  /** The folder that is a title's own in this library folder, for each file; `any`: whatever its name. */
  function foldersOf(p: Part, any = false): Map<string, string | null> {
    const of = p.files.map((f) => forNames(f));
    const own = ownFolders(p.title, of, p.own);
    if (!any || [...own.values()].some((x) => x !== null)) return own;
    const bases = uniq(of.map((f) => split(f.rel, f.kind).base.join("/")));
    const [only] = bases;
    return bases.length === 1 && only && p.own(only) ? new Map(of.map((f) => [f.id, only])) : own;
  }

  /** The episodes a file's name says, else the ones it is matched to: the service counts as the name does. */
  function episodesOf(f: Placed, later: Map<string, Item[]>): [number, number][] {
    if (f.item?.kind !== "episode") return [];
    const p = parse(rel(f));
    if (p.season !== null && p.episodes.length) return p.episodes.map((n) => [p.season as number, n]);
    return [f.item, ...(later.get(f.item.id) ?? [])].flatMap((i): [number, number][] =>
      i.season !== null && i.number !== null ? [[i.season, i.number]] : [],
    );
  }

  /** The names of these titles' episodes: in the library's language, else English, and in every one. */
  async function episodeNames(where: SQL, language: string | null) {
    const lang = language ? baseCode(language) : null;
    const rows = await d
      .select({ id: textI18n.owner, lang: textI18n.lang, name: textI18n.name })
      .from(textI18n)
      .where(
        and(
          isNotNull(textI18n.name),
          inArray(
            textI18n.owner,
            d.select({ id: item.id }).from(item).innerJoin(title, eq(title.id, item.titleId)).where(where),
          ),
        ),
      );
    return new Map(
      [...Map.groupBy(rows, (r) => r.id)].map(([id, of]) => {
        const name = (of.find((r) => r.lang === lang) ?? of.find((r) => r.lang === "en"))?.name ?? null;
        return [id, { name, known: of.map((r) => r.name as string) }];
      }),
    );
  }

  // --- The plan -----------------------------------------------------------------------------------------------

  /** Everything `c` would do, before anything on the disk is looked at. */
  async function work(c: Change, by: string): Promise<Work & { skipped: number }> {
    const libs = await files.libraries();
    const base = { change: c, by, title: c.title ?? null, library: c.library ?? null };
    const made = (name: string, groups: Group[], skipped = 0) => {
      const some = groups.filter((g) => g.steps.length);
      return { ...base, name, groups: some, total: some.reduce((n, g) => n + g.steps.length, 0), skipped };
    };

    if (c.action === "restore" || c.action === "purge") {
      const one = c.file ? await files.located({ ids: [c.file], trashed: true }) : null;
      const [its] = one?.[0]?.itemId ? await itemsOf(eq(item.id, one[0].itemId)) : [];
      const titleId = c.file ? its?.titleId : c.title;
      base.title = titleId ?? null;
      const items = titleId ? await itemsOf(eq(title.id, titleId)) : [];
      const chosen = items.filter((i) => c.season === undefined || i.season === c.season).map((i) => i.id);
      const found = one ?? (await files.located({ items: chosen, library: c.library, trashed: true }));
      if (!found.length) throw new Problem(c.file ? scanErrors.fileNotFound : cleanupErrors.nothing, { id: c.file });
      const byId = new Map(items.map((i) => [i.id, i]));
      const language = libs.find((l) => l.id === found[0]?.libraryId)?.language ?? null;
      const known = titleId ? (await titlesOf(eq(title.id, titleId), language)).get(titleId) : undefined;
      const groups = [...Map.groupBy(found, (f) => f.libraryId)].map(([library, of]): Group => {
        const steps = of.map((f): Step => {
          const to = c.action === "restore" ? f.path : null;
          return { id: f.id, from: f.path, to, size: f.size, item: f.itemId, eps: [] };
        });
        const it = byId.get(of[0]?.itemId ?? "");
        const tell =
          known?.subjects.length && it && c.action === "restore"
            ? { kind: known.kind, subjects: known.subjects, items: [], from: null, to: null }
            : null;
        return { title: titleId ?? null, library, toLibrary: library, steps, clears: [], tell };
      });
      return made(known?.name || basename(found[0]?.path as string), groups);
    }

    // One file: its title's other files say what its folder is.
    let titleId = c.title;
    if (c.file) {
      const [f] = await files.located({ ids: [c.file] });
      if (!f) throw new Problem(scanErrors.fileNotFound, { id: c.file });
      const [it] = f.itemId ? await itemsOf(eq(item.id, f.itemId)) : [];
      titleId = it?.titleId;
      base.title = titleId ?? null;
      if (!titleId) {
        // Not placed yet, so no title: the file alone.
        const step = { id: f.id, from: f.path, size: f.size, item: null, eps: [] };
        const g = { title: null, library: f.libraryId, toLibrary: c.toLibrary ?? f.libraryId, clears: [], tell: null };
        if (c.action === "tidy") throw new Problem(cleanupErrors.unmatched);
        const to =
          c.action === "trash"
            ? null
            : c.action === "rename"
              ? join(dirname(f.path), named(c.name, f.path))
              : join(await into(c, f.root), basename(f.path));
        return made(basename(f.path), to === f.path ? [] : [{ ...g, steps: [{ ...step, to }] }]);
      }
    }
    if (!titleId && !(c.library && c.action === "tidy")) throw new Problem(cleanupErrors.nothing);
    const seen = await look(titleId ? { title: titleId } : { library: c.library as string });
    if (titleId && !(await d.select({ id: title.id }).from(title).where(eq(title.id, titleId))).length)
      throw new Problem(catalogErrors.notFound, { id: titleId });
    if (!titleId && !seen.library) throw new Problem(scanErrors.fileNotFound, { id: c.library });
    const later = Map.groupBy(
      seen.items.filter((i) => i.joinedTo).sort((a, b) => (a.number ?? 0) - (b.number ?? 0)),
      (i) => i.joinedTo as string,
    );
    const chosen = (f: Placed) =>
      (!c.file || f.id === c.file) && (c.season === undefined || (f.item?.season ?? null) === c.season);
    const parts = seen.parts.filter((p) => !c.library || p.library === c.library);
    const itemIds = Map.groupBy(seen.items, (i) => i.titleId);
    const where = titleId ? eq(title.id, titleId) : (sql`${title.libraries} ? ${c.library}` as SQL);
    const names = new Map<string, EpisodeNames>();
    if (c.action === "tidy")
      for (const library of uniq(parts.map((p) => p.library)))
        names.set(library, await episodeNames(where, libs.find((l) => l.id === library)?.language ?? null));
    if (c.action === "tidy" && titleId && parts.length && !parts[0]?.title.matched)
      throw new Problem(cleanupErrors.unmatched);

    let skipped = 0;
    const groups: Group[] = [];
    for (const p of parts) {
      const { root } = p;
      const wanted = p.files.filter(chosen);
      if (!wanted.length) continue;
      const g: Group = {
        title: p.title.id,
        library: p.library,
        toLibrary: p.library,
        steps: [],
        clears: [],
        tell: null,
      };
      const own = foldersOf(p, c.action === "rename");
      const step = (f: Placed, to: string | null, into?: string) => {
        const enters = into && !inside(f.path, into) ? { into } : {};
        const eps = episodesOf(f, later);
        g.steps.push({ id: f.id, from: f.path, to, size: f.size, item: f.itemId, eps, ...enters });
      };
      const clear = (dir: string, to: string | null) => {
        if (!g.clears.some((x) => x.dir === dir)) g.clears.push({ dir, to });
      };
      const folders = uniq(wanted.map((f) => own.get(f.id) ?? null));
      const only = folders.length === 1 && folders[0] ? folders[0] : null;
      let next: string | null = only && join(root, only);

      if (c.action === "trash") {
        for (const f of wanted) step(f, null);
        // Its own folder goes with its last file, a season's folder with the season's.
        for (const f of wanted) {
          const folder = own.get(f.id);
          if (!folder) continue;
          clear(join(root, folder), null);
          for (let dir = dirname(f.path); inside(dir, join(root, folder)); dir = dirname(dir)) clear(dir, null);
        }
      } else if (c.action === "rename" && c.file) {
        const [f] = wanted as [Placed];
        step(f, join(dirname(f.path), named(c.name, f.path)));
      } else if (c.action === "rename") {
        if (!only) throw new Problem(cleanupErrors.noOwnFolder);
        const dir = join(root, only);
        next = join(dirname(dir), named(c.name));
        for (const f of p.files) if (inside(f.path, dir)) step(f, join(next, f.path.slice(dir.length + 1)), next);
        clear(dir, next);
      } else if (c.action === "tidy") {
        if (!p.title.matched) {
          skipped += wanted.length;
          continue;
        }
        const laterIds = new Map([...later].map(([id, is]) => [id, is.map((i) => i.id)]));
        const to = tidy(
          p.title,
          p.files.map((f) => forNames(f, names.get(p.library), laterIds)),
          p.own,
        );
        for (const f of wanted) {
          const x = to.get(f.id);
          if (!x) {
            skipped++;
            continue;
          }
          const folder = own.get(f.id);
          // Part of what a folder holds gets its new name in there: the rest would stay behind under the old one.
          const part = folder && p.files.some((o) => own.get(o.id) === folder && !chosen(o));
          next = join(root, part ? folder : x.dir);
          step(f, join(next, x.to.slice(x.dir.length + 1)), next);
          if (folder) clear(join(root, folder), next);
        }
      } else {
        const at = await into(c, root);
        g.toLibrary = c.toLibrary ?? p.library;
        for (const f of wanted) {
          const folder = own.get(f.id) ?? null;
          const { inner, file } = split(rel(f), kindOf(f));
          const name = folder ? basename(folder) : p.title.matched ? folderName(p.title) : "";
          const below = folder ? rel(f).slice(folder.length + 1) : [...inner, file].join("/");
          next = join(at, name);
          step(f, join(next, below), name ? next : undefined);
          if (folder) clear(join(root, folder), next);
        }
        if (folders.length > 1) next = null;
      }
      const same = g.steps.filter((s) => s.to === s.from).length;
      if (c.action === "tidy") skipped += same;
      g.steps = g.steps.filter((s) => s.to !== s.from);
      // A tidy that was stopped halfway left the title in two folders: it goes on from the old one.
      const old = c.action === "tidy" ? folders.filter((x) => x && join(root, x) !== next) : [];
      const from = old.length === 1 ? old[0] : only;
      if (p.title.subjects.length)
        g.tell = {
          kind: p.title.kind,
          subjects: p.title.subjects,
          items: (itemIds.get(p.title.id) ?? []).filter((i) => i.kind !== "extra").map((i) => i.id),
          from: from ? join(root, from) : null,
          to: next,
        };
      groups.push(g);
    }
    if (!parts.length && titleId) throw new Problem(cleanupErrors.nothing);
    const label = titleId ? parts[0]?.title.name : seen.library?.name;
    const [one] = c.file ? groups.flatMap((g) => g.steps) : [];
    return made((one && basename(one.from)) || label || "", groups, skipped);
  }

  /** A typed name for a file (its ending stays) or a folder. */
  function named(name: string | undefined, file?: string): string {
    const end = file ? extname(file) : "";
    const n = `${name && end && name.toLowerCase().endsWith(end.toLowerCase()) ? name.slice(0, -end.length) : (name ?? "")}${end}`;
    if (
      !name ||
      /[/\\:*?"<>|\p{Cc}]|^\.|[. ]$/u.test(n) ||
      !n.slice(0, n.length - end.length).trim() ||
      Buffer.byteLength(n) > 200
    )
      throw new Problem(diskErrors.badName);
    return n;
  }

  /** The folder a move goes to: the asked one, else the library's folder on the same mount, else its first. */
  async function into(c: Change, root: string): Promise<string> {
    const lib = (await files.libraries()).find((l) => l.id === c.toLibrary);
    if (!lib) throw new Problem(diskErrors.noFolder);
    if (c.toFolder) {
      const at = resolve(c.toFolder);
      if (!lib.paths.some((p) => at === p || inside(at, p))) throw new Problem(diskErrors.noFolder);
      return at;
    }
    if (lib.paths.includes(root)) return root;
    const mount = await mountOf(root);
    for (const p of lib.paths) if ((await mountOf(p).catch(() => null)) === mount) return p;
    return lib.paths[0] as string;
  }

  /** What stands in the way: of single files, and of all of it. */
  async function check(w: Work) {
    const steps = w.groups.flatMap((g) => g.steps.map((s) => ({ ...s, g })));
    const problems: Problems = new Map();
    let code: string | null = null;
    let linked = 0;
    let copies = 0;
    let free: number | null = null;
    if (!steps.length) return { problems, code, linked, copies, free };
    const back = w.change.action === "restore" || w.change.action === "purge";
    const libs = await files.libraries();
    const rootOf = (path: string, library: string) =>
      libs.find((l) => l.id === library)?.paths.find((p) => inside(path, p)) ?? dirname(path);
    if (!back) for (const id of await inUse(steps.map((s) => s.id))) problems.set(id, scanErrors.inUse.code);

    // Every name once, and free on the disk.
    const names = new Set<string>();
    const ends = steps.filter((s) => s.to !== null);
    for (const s of ends) {
      if (names.has(s.to as string)) problems.set(s.id, diskErrors.exists.code);
      names.add(s.to as string);
    }
    await each(ends, async (s) => {
      const to = s.to as string;
      if (back) await files.restorable(s.id).catch((err) => problems.set(s.id, codeOf(err, to)));
      else if (await taken(s.from, to).catch(() => true)) problems.set(s.id, diskErrors.exists.code);
    });
    // A title's folder never takes another title in: the two would read as one.
    const holders = new Map<string, string | null>();
    if (ends.some((s) => s.into))
      for (const library of uniq(ends.map((s) => s.g.toLibrary))) {
        const rows = await d
          .select({ path: mediaFile.path, title: item.titleId })
          .from(mediaFile)
          .leftJoin(item, eq(item.id, mediaFile.itemId))
          .where(and(eq(mediaFile.libraryId, library), isNull(mediaFile.trashedAt), isNull(mediaFile.missingSince)));
        for (const f of rows) holder(holders, f.path, rootOf(f.path, library), f.title);
      }
    for (const s of ends) {
      if (!s.into) continue;
      const of = holders.get(s.into);
      if (of !== undefined && of !== s.g.title) problems.set(s.id, diskErrors.exists.code);
      else holders.set(s.into, s.g.title);
    }
    for (const g of w.groups)
      if (wholly(g) && g.steps.some((s) => problems.has(s.id)))
        for (const s of g.steps) if (!problems.has(s.id)) problems.set(s.id, cleanupErrors.held.code);
    if (w.change.action === "trash")
      await each(steps, async (s) => {
        if (((await lstat(s.from).catch(() => null))?.nlink ?? 1) > 1) linked++;
      });

    const need = new Map<string, number>();
    const roots = uniq(
      steps.flatMap((s) => [rootOf(s.from, s.g.library), ...(s.to ? [rootOf(s.to, s.g.toLibrary)] : [])]),
    );
    const disk = new Map<string, number>();
    const mount = new Map<string, string>();
    for (const r of roots) {
      disk.set(r, (await stat(r).catch(() => null))?.dev ?? -1);
      mount.set(r, await mountOf(r).catch(() => ""));
      const ok = await access(r, constants.W_OK).then(
        () => true,
        () => false,
      );
      if (!ok) code ??= disk.get(r) === -1 ? scanErrors.unavailable.code : scanErrors.readOnly.code;
    }
    // One look per target folder says whether a file may go there at all (a typed folder, a hidden one, a link out).
    if (!back && !code && w.change.action !== "tidy")
      for (const [, [s]] of Map.groupBy(ends, (x) => dirname(x.to as string)))
        if (s && !code)
          code = await files.destination(s.g.toLibrary, s.to as string).then(
            () => null,
            (err) => codeOf(err, s.from),
          );
    for (const s of ends) {
      const [a, b] = [rootOf(s.from, s.g.library), rootOf(s.to as string, s.g.toLibrary)];
      if (mount.get(a) === mount.get(b) || problems.has(s.id)) continue;
      copies++;
      const before = need.get(b) ?? 0;
      // On one disk each source goes before the next copy is made.
      need.set(b, disk.get(a) === disk.get(b) ? Math.max(before, s.size) : before + s.size);
    }
    for (const [r, bytes] of need) {
      const there = await freeBytes(r).catch(() => 0);
      free = Math.min(free ?? there, there);
      if (there < bytes + SPARE) code ??= diskErrors.noSpace.code;
    }
    return { problems, code, linked, copies, free };
  }

  /** The error behind a plan's code. */
  const reason = (code: string | null) =>
    new Problem(
      [...Object.values(diskErrors), ...Object.values(scanErrors)].find((x) => x.code === code) ??
        cleanupErrors.nothing,
    );

  const digest = (w: Work, problems: Problems) =>
    createHash("sha256")
      .update(JSON.stringify([w.change, w.groups.map((g) => g.steps), [...problems].sort()]))
      .digest("hex")
      .slice(0, 32);

  function codeOf(err: unknown, path: string): string {
    if (err instanceof Problem) return err.def.code;
    deps.log?.("error", "a file was not changed", { path, err });
    return cleanupErrors.failed.code;
  }

  async function service(w: Work): Promise<FilePlan["service"]> {
    if (w.change.action === "purge") return null;
    const asked = uniq(
      w.groups.filter((g) => g.tell).flatMap((g) => [g.library, g.toLibrary].map((l) => `${g.tell?.kind} ${l}`)),
    );
    const told = await Promise.all(
      asked.map((k) => deps.requests.toldOf(...(k.split(" ") as ["movie" | "series", string]))),
    );
    return told.includes("cannot") ? "cannot" : told.includes("told") ? "told" : null;
  }

  async function plan(c: Change, page: { cursor?: string; limit: number }): Promise<FilePlan> {
    const w = await work(c, "");
    const { problems, code, linked, copies, free } = await check(w);
    const all = w.groups.flatMap((g) => g.steps);
    const go = all.filter((s) => !problems.has(s.id));
    // What needs a look first, then by path.
    const rank = (s: Step) => [undefined, cleanupErrors.held.code].indexOf(problems.get(s.id));
    const rows = [-1, 1, 0].flatMap((n) => all.filter((s) => rank(s) === n));
    const offset = Number(page.cursor ?? 0) || 0;
    return {
      id: digest(w, problems),
      files: go.length,
      bytes: go.reduce((n, s) => n + s.size, 0),
      skipped: w.skipped,
      problems: problems.size,
      code,
      items: rows.slice(offset, offset + page.limit).map((s) => ({
        file: s.id,
        from: show(s.from),
        to: s.to && show(s.to),
        bytes: s.size,
        code: problems.get(s.id) ?? null,
      })),
      nextCursor: rows.length > offset + page.limit ? String(offset + page.limit) : null,
      copies,
      freeBytes: free,
      linked,
      service: await service(w),
    };
  }

  // --- Carrying it out ----------------------------------------------------------------------------------------

  /** `planId`: only when it is still what that plan said. */
  async function start(c: Change, by: string, planId?: string): Promise<FileChangeState> {
    const { skipped: _, ...w } = await work(c, by);
    const { problems, code } = await check(w);
    const key = digest(w, problems);
    if (planId && key !== planId) throw new Problem(cleanupErrors.changed);
    if (code) throw reason(code);
    const groups = w.groups
      .map((g) => ({ ...g, steps: g.steps.filter((s) => !problems.has(s.id)) }))
      .filter((g) => g.steps.length);
    if (!groups.length) throw reason([...problems.values()][0] ?? null);
    const payload: Work = { ...w, groups, total: groups.reduce((n, g) => n + g.steps.length, 0) };
    const { id } = await jobs.enqueue(CHANGE, payload, { dedupeKey: key, priority: 0 });
    for (let waited = 0; waited < ANSWER_MS; waited += pollMs) {
      const s = await state(id);
      if (s.state !== "queued" && s.state !== "running") return s;
      await Bun.sleep(pollMs);
    }
    return state(id);
  }

  /** One file. What an earlier attempt did already is done. Without `share`: only whether a move would work. */
  async function carry(w: Work, g: Group, s: Step, ctx: Parameters<JobHandler>[1], share?: (x: number) => void) {
    const [now] = await d
      .select({ path: mediaFile.path, trashedAt: mediaFile.trashedAt })
      .from(mediaFile)
      .where(eq(mediaFile.id, s.id));
    const { action } = w.change;
    if (action === "purge") {
      if (now) await files.purge(s.id, w.by, { quiet: true });
      return;
    }
    const until = async (free: () => Promise<boolean>) => {
      while (!(await free())) {
        ctx.signal.throwIfAborted();
        await Bun.sleep(pollMs * 5);
      }
    };
    // A copy never runs against a film someone watches from the same disk.
    const pause = () => until(async () => !(await deps.playback.playing()));
    const o = { quiet: true, signal: ctx.signal, pause, onShare: share, look: !share };
    if (action === "restore") {
      if (!now || now.trashedAt) await files.restore(s.id, w.by, o);
      return;
    }
    // Another file took the name since the person said yes.
    const there = await stat(s.from).catch(() => null);
    if (there && there.size !== s.size) throw new Problem(cleanupErrors.changed);
    // Somebody just started an episode of a series on its way to its new folder: the rest waits with it. After a
    // restart nobody is there to try a file again.
    if (wholly(g) || ctx.attempt > 1) await until(async () => !(await inUse([s.id])).size);
    if (s.to === null) {
      if (!now?.trashedAt) await files.trash(s.id, w.by, o);
      return;
    }
    if (now?.path === s.to) return;
    if (now?.path !== s.from) throw new Problem(cleanupErrors.changed);
    await files.relocate(s.id, { libraryId: g.toLibrary, path: s.to }, w.by, o);
    if (share) deps.playback.moved(s.from, s.to);
  }

  /** What stops a whole folder before its first file goes; empty once an earlier attempt began with it. */
  async function stopped(w: Work, g: Group, ctx: Parameters<JobHandler>[1]): Promise<Problems> {
    const bad: Problems = new Map();
    if (!wholly(g)) return bad;
    const at = new Map((await files.located({ ids: g.steps.map((s) => s.id) })).map((f) => [f.id, f.path]));
    if (g.steps.some((s) => at.get(s.id) === s.to)) return bad;
    for (const s of g.steps) {
      if (ctx.signal.aborted) break;
      await carry(w, g, s, ctx).catch((err) => ctx.signal.aborted || bad.set(s.id, codeOf(err, s.from)));
    }
    return bad;
  }

  /** After a group's files: its leftovers, the catalog's languages, and the request service. */
  async function finish(w: Work, g: Group, done: Step[]) {
    if (!done.length) return;
    const { action } = w.change;
    const last = done.at(-1)?.id as string;
    for (const { dir, to } of g.clears)
      await files
        .clear(g.library, dir, to === null ? { trashed: last } : { to })
        .catch((err) => deps.log?.("warn", "what a folder still holds stays", { dir, err }));
    const items = uniq(done.flatMap((s) => s.item ?? []));
    if (action === "restore") {
      // The title went away meanwhile: the file is placed anew.
      const live = new Set<string>();
      for (const c of chunks(items, 1000))
        for (const r of await d.select({ id: item.id }).from(item).where(inArray(item.id, c))) live.add(r.id);
      const lost = done.filter((s) => s.item && !live.has(s.item));
      if (lost.length)
        await d.transaction(async (tx) => {
          for (const s of lost) await files.setItem(tx, s.id, null, null);
        });
      if (lost.length || done.some((s) => !s.item)) await files.scan(g.library, "system");
      await deps.relanguage([...live]);
    } else if (action === "trash" || g.library !== g.toLibrary) await deps.relanguage(items);
    if (g.tell && action !== "purge") await tell(w, g, g.tell, done);
  }

  async function tell(w: Work, g: Group, t: NonNullable<Group["tell"]>, done: Step[]) {
    const { action, file, season: n, keepWanted } = w.change;
    const call = (x: Partial<FilesChanged>) =>
      deps.requests.filesChanged({ kind: t.kind, subjects: t.subjects, library: g.library, folder: t.from, ...x });
    if (action === "restore" || (action === "trash" && keepWanted)) return call({});
    if (action !== "trash" && t.from === t.to && g.library === g.toLibrary) return call({});

    const moved = new Set(done.map((s) => s.to));
    const left = (await Promise.all(chunks(t.items, 1000).map((items) => files.located({ items, library: g.library }))))
      .flat()
      .filter((f) => !moved.has(f.path));
    if (action !== "trash") {
      // Its files lay among others, where no service keeps a title: one that knows the new folder looks there.
      if (!t.from && g.library === g.toLibrary) return call({ folder: t.to });
      // All of it went: the service follows the title.
      if (!left.some((f) => !t.from || inside(f.path, t.from)))
        return call({ to: { library: g.toLibrary, folder: t.to } });
    }
    // Part of it: the service stops looking for that part here, as it was asked for: the title, the season or files.
    const numbers = left.flatMap((f) => {
      const p = parse(f.path.slice(f.root.length + 1));
      return p.episodes.map((x): [number | null, number] => [p.season, x]);
    });
    let gone: NonNullable<FilesChanged["gone"]>[];
    if (t.kind === "movie" || (!file && n === undefined && !left.length)) gone = left.length ? [] : [{}];
    else if (
      !file &&
      n !== undefined &&
      !numbers.some(([s]) => s === n) &&
      done.every((s) => s.eps.every(([x]) => x === n))
    )
      gone = [{ seasons: [n] }];
    else {
      const still = new Set(numbers.map(String));
      const eps = uniq(done.flatMap((s) => s.eps.map(String)).filter((x) => !still.has(x)))
        .map((x) => x.split(",").map(Number) as [number, number])
        .sort((a, b) => a[0] - b[0] || a[1] - b[1])
        .map(([s, episode]) => ({ season: s, episode }));
      gone = chunks(eps, 500).map((episodes) => ({ episodes }));
    }
    if (!gone.length) await call({});
    for (const x of gone) await call({ gone: x });
    if (g.library !== g.toLibrary)
      await deps.requests.filesChanged({ kind: t.kind, subjects: t.subjects, library: g.toLibrary, folder: t.to });
  }

  const run: JobHandler = async (payload, ctx) => {
    const w = payload as Work;
    const failures: Outcome["failures"] = [];
    let failed = 0;
    let n = 0;
    for (const g of w.groups) {
      const done: Step[] = [];
      const fail = (s: Step, code: string) => {
        failed++;
        if (failures.length < 50) failures.push({ path: show(s.from), code });
      };
      const bad = await stopped(w, g, ctx);
      for (const s of g.steps) {
        if (ctx.signal.aborted) break;
        if (bad.size) fail(s, bad.get(s.id) ?? cleanupErrors.held.code);
        else
          try {
            await carry(w, g, s, ctx, (x) => ctx.progress(Math.floor((n + x) * 100), w.total * 100));
            done.push(s);
          } catch (err) {
            if (ctx.signal.aborted) break;
            fail(s, codeOf(err, s.from));
          }
        ctx.progress(++n * 100, w.total * 100);
      }
      // The server stops: the next start goes on here. Cancelled: what is done is done, and everyone has to know.
      if (ctx.signal.aborted && (await jobs.row(ctx.id))?.state !== "cancelled") throw ctx.signal.reason;
      await finish(w, g, done);
      if (ctx.signal.aborted) break;
    }
    const libraries = uniq(w.groups.flatMap((g) => [g.library, g.toLibrary]));
    await d.transaction(async (tx) => {
      await deps.audit.record(tx, {
        kind: cleanupActivity.changed,
        actor: w.by,
        subject: w.change.file ?? w.title ?? w.library ?? undefined,
        params: { action: w.change.action, files: n - failed, failed },
      });
      for (const lb of libraries)
        await deps.events.emit(tx, { type: "library.changed", subject: lb, audience: "everyone" });
    });
    ctx.signal.throwIfAborted();
    return { done: n - failed, failed, failures } satisfies Outcome;
  };

  // --- How it goes --------------------------------------------------------------------------------------------

  const columns = {
    id: job.id,
    state: job.state,
    progress: job.progress,
    result: job.result,
    error: job.error,
    createdAt: job.createdAt,
    /** Without the steps: a library's are thousands. */
    work: sql<Omit<Work, "groups">>`${job.payload} - 'groups'`,
  };
  function out(r: {
    id: string;
    state: FileChangeState["state"];
    progress: { done: number; total: number } | null;
    result: unknown;
    error: string | null;
    createdAt: Date;
    work: Omit<Work, "groups">;
  }): FileChangeState {
    const end = r.state === "done" ? (r.result as Outcome) : null;
    const share = end ? 1 : r.progress ? Math.min(1, r.progress.done / r.progress.total) : 0;
    return {
      id: r.id,
      action: r.work.change.action,
      title: r.work.title,
      library: r.work.library,
      name: r.work.name,
      state: r.state,
      progress: share,
      done: end?.done ?? Math.floor(share * r.work.total),
      total: r.work.total,
      failed: end?.failed ?? 0,
      failures: end?.failures ?? [],
      code: r.state === "failed" ? (r.error ?? cleanupErrors.failed.code) : null,
      createdAt: r.createdAt.toISOString(),
    };
  }
  async function state(id: string): Promise<FileChangeState> {
    const [r] = await d
      .select(columns)
      .from(job)
      .where(and(eq(job.id, id), eq(job.kind, CHANGE)));
    if (!r) throw new Problem(jobErrors.notFound, { id });
    return out(r);
  }

  return {
    plan,
    start,
    run,
    state,
    reason,
    inUse,

    async list(): Promise<FileChangeState[]> {
      const rows = await d.select(columns).from(job).where(eq(job.kind, CHANGE)).orderBy(desc(job.createdAt)).limit(20);
      return rows.map(out);
    },

    async cancel(id: string): Promise<FileChangeState> {
      const now = await state(id);
      if (now.state === "queued" || now.state === "running") await jobs.cancel(id);
      return state(id);
    },

    /**
     * A title's files per library folder, in the order of the episodes their names say. Not of the episodes they are
     * placed on: when TMDB numbers a season anew, an episode takes its file along to its new number.
     */
    async titleFiles(id: string): Promise<TitleFiles> {
      const [t] = await d.select({ kind: title.kind }).from(title).where(eq(title.id, id));
      if (!t) throw new Problem(catalogErrors.notFound, { id });
      const { parts, items } = await look({ title: id });
      const libs = new Map((await files.libraries()).map((l) => [l.id, l.name]));
      const trashed = items.length ? await files.located({ items: items.map((i) => i.id), trashed: true }) : [];
      const first = (f: Placed) => episodesOf(f, new Map())[0] ?? [1e9, 1e9];
      const folders = await Promise.all(
        parts.map(async (p) => {
          const own = uniq([...foldersOf(p, true).values()]);
          return {
            library: p.library,
            libraryName: libs.get(p.library) ?? "",
            root: p.root,
            folder: own.length === 1 ? (own[0] ?? null) : null,
            writable: await access(p.root, constants.W_OK).then(
              () => true,
              () => false,
            ),
            files: p.files
              .map((f) => ({ f, at: first(f) }))
              .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1])
              .map(({ f }) => ({
                id: f.id,
                path: rel(f),
                size: f.size,
                season: f.item?.season ?? null,
                episode: f.item?.number ?? null,
              })),
          };
        }),
      );
      return {
        title: id,
        name: (parts[0]?.title ?? (await titlesOf(eq(title.id, id), null)).get(id))?.name ?? "",
        kind: t.kind,
        seasons: uniq(parts.flatMap((p) => p.files.flatMap((f) => f.item?.season ?? []))).sort((a, b) => a - b),
        trashed: trashed.length,
        folders,
      };
    },

    /** The trash by title, the next purge first; a file without a title is a row of its own. `cursor` is an offset. */
    async trash(q: { cursor?: string; limit: number }): Promise<{ items: TrashTitle[]; nextCursor: string | null }> {
      const offset = Number(q.cursor ?? 0) || 0;
      const first = sql<string>`min(${mediaFile.trashedAt})`;
      const rows = await d
        .select({
          title: item.titleId,
          file: sql<string>`min(${mediaFile.id})`,
          library: sql<string>`min(${mediaFile.libraryId})`,
          path: sql<string>`min(${mediaFile.path})`,
          files: sql<number>`count(*)::int`,
          bytes: sql<string>`sum(${mediaFile.size})`,
          first,
        })
        .from(mediaFile)
        .leftJoin(item, eq(item.id, mediaFile.itemId))
        .where(isNotNull(mediaFile.trashedAt))
        .groupBy(item.titleId, sql`case when ${item.titleId} is null then ${mediaFile.id} end`)
        .orderBy(first, sql`min(${mediaFile.id})`)
        .limit(q.limit + 1)
        .offset(offset);
      const page = rows.slice(0, q.limit);
      const names = new Map<string, Known>();
      const spoken = new Map((await files.libraries()).map((l) => [l.id, l.language]));
      for (const [language, of] of Map.groupBy(page, (r) => spoken.get(r.library) ?? null))
        for (const x of await titlesOf(
          inArray(
            title.id,
            of.flatMap((r) => r.title ?? []),
          ),
          language,
        ))
          names.set(...x);
      return {
        items: page.map((r) => {
          const at = new Date(r.first).getTime();
          return {
            title: r.title,
            file: r.title ? null : r.file,
            name: names.get(r.title ?? "")?.name || basename(r.path),
            files: r.files,
            bytes: Number(r.bytes),
            trashedAt: new Date(at).toISOString(),
            purgeAt: new Date(at + GRACE_MS).toISOString(),
          };
        }),
        nextCursor: rows.length > q.limit ? String(offset + q.limit) : null,
      };
    },
  };
}

export type Cleanup = ReturnType<typeof createCleanup>;
