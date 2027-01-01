// The scanner (spec.md "Scanner" to "Trash"): library walk, file identity L0–L2, moves, the missing grace, sidecar
// subtitles, probes as worker jobs, versions, duplicates, trash, restore and the purge. Reading the media is all a scan
// does. Files change only when an admin or an agent with admin.write asks (spec.md "Changing files"): `relocate` renames
// or moves one, trash and restore move it, and only the purge (30 days after trash, or a person's) deletes one.
import { createHash } from "node:crypto";
import { lstat, open, readdir, realpath, rename, stat, unlink } from "node:fs/promises";
import { basename, dirname, extname, join, relative as relativePath, resolve, sep } from "node:path";
import { type Audit, defineActivity } from "@catodi/audit";
import type { files as contract } from "@catodi/contract";
import { type CataloguePrefix, resolveId } from "@catodi/ids";
import type { Jobs } from "@catodi/jobs";
import { job } from "@catodi/jobs";
import { defineError, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import * as lang from "@catodi/lang";
import * as names from "@catodi/parse-name";
import { ProbeResult } from "@catodi/transcode";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { CUT_OFF, cutOff } from "./cutoff.ts";
import {
  belongs,
  bring,
  type CopyOptions,
  companions,
  diskErrors,
  filesBelow,
  followTo,
  isThere,
  leftover,
  type Moved,
  mkdirs,
  prune,
  SUBS_DIR,
  taken,
  twin,
  unfinished,
} from "./disk.ts";
import { filesErrors, VIDEO } from "./files.ts";
import { duplicateDecision, idKey, library, libraryPath, mediaChapter, mediaFile, mediaStream } from "./schema.ts";

export type Version = z.infer<typeof contract.MediaVersion>;
export type ScanSummary = z.infer<typeof contract.ScanSummary>;
export type Duplicate = z.infer<typeof contract.Duplicate>;
export type DuplicateClass = z.infer<typeof contract.DuplicateClass>;
/** A trashed file (core/files spec "Trash"); video.health adds the title. */
export type Trashed = {
  id: string;
  libraryId: string;
  itemId: string | null;
  path: string;
  size: number;
  trashedAt: string;
  purgeAt: string;
};
/** Where a file lies on disk, for whoever plans a change of it. */
export type Located = {
  id: string;
  libraryId: string;
  itemId: string | null;
  /** Its library folder and its own path, both absolute. */
  root: string;
  path: string;
  size: number;
  edition: string | null;
};
/**
 * `quiet`: part of a bigger change that writes its own activity and event. `by`: who asked. `look`: a move only says
 * whether it would work.
 */
export type ChangeOptions = CopyOptions & { quiet?: boolean; look?: boolean };
/** A file behind a health count (video.health spec): `path` relative to its library folder. */
export type FileIssue = {
  fileId: string;
  libraryId: string;
  itemId: string | null;
  path: string;
  since: string;
  code: string | null;
};
/**
 * `duplicates`: the pairs to act on (true duplicates and possible mismatches); `versions`: the items with more than
 * one version (a keep decision, often on purpose: a 1080p and a 4K file of one episode). Counted apart so a library
 * with many versions does not look broken.
 */
export type FileHealth = {
  files: number;
  missing: number;
  probeFailed: number;
  duplicates: number;
  versions: number;
  trashed: number;
};

export const SCAN = "files.scan";
export const SCAN_ALL = "files.scan-all";
export const PURGE = "files.purge-trash";
export const PROBE = "transcode.probe";
export const BATCH = 500;
export const GRACE_MS = 30 * 24 * 3600_000;
export const MIB = 1024 * 1024;
const MAX_PAIRS = 500;
const PLACE_EVERY_MS = 10_000;
const EDITION_MS = 3 * 60_000;

export const scanErrors = {
  fileNotFound: defineError({ code: "files.file-not-found", status: 404, title: "There is no such file." }),
  unavailable: defineError({
    code: "files.folder-unavailable",
    status: 503,
    title: "A library folder is missing or empty while files are known under it (an unmounted disk?).",
    next: "library_scan",
  }),
  readOnly: defineError({
    code: "files.read-only",
    status: 409,
    title:
      "This media folder is mounted read-only, so Catodi cannot move or add files in it. To allow it, take :ro off the folder's line under catodi in compose.yaml and run docker compose up -d. User 1000 must be able to write to it, too.",
  }),
  sameFile: defineError({ code: "files.same-file", status: 400, title: "A pair needs two different files." }),
  restoreConflict: defineError({
    code: "files.restore-conflict",
    status: 409,
    title: "Something else now sits where the trashed file was, so it was not put back.",
  }),
  inUse: defineError({
    code: "files.in-use",
    status: 409,
    title: "Someone is watching this file, or Catodi is making a new file from it. Try again when that is over.",
  }),
  linked: defineError({
    code: "files.linked",
    status: 409,
    title: "Another file in the library is only a link to this one and would stop working. Delete that one first.",
  }),
};

export const scanActivities = {
  scanRequested: defineActivity("library.scan-requested", z.object({})),
  dismissed: defineActivity("duplicate.dismissed", z.object({ other: z.string() })),
  trashed: defineActivity("file.trashed", z.object({})),
  /** The libraries; never a path (core/audit). */
  moved: defineActivity("file.moved", z.object({ from: z.string(), to: z.string() })),
  restored: defineActivity("file.restored", z.object({})),
  purged: defineActivity("file.purged", z.object({})),
  forgotten: defineActivity("file.forgotten", z.object({})),
};

/** Catodi Music's media (`useExtensions`): every audio format its tag reader knows. */
export const AUDIO = "flac mp3 m4a aac ogg oga opus wav aif aiff wma ape wv mpc dsf".split(" ");
const SUBTITLE = new Set("srt ass ssa vtt sup sub idx".split(" "));
const SKIP_DIRS = new Set(
  [
    "@eaDir",
    "#recycle",
    "#snapshot",
    "$RECYCLE.BIN",
    "lost+found",
    "System Volume Information",
    "sample",
    "samples",
  ].map((s) => s.toLowerCase()),
);
const CODEC: Record<string, string> = {
  srt: "subrip",
  ass: "ass",
  ssa: "ass",
  vtt: "webvtt",
  sup: "hdmv_pgs_subtitle",
  idx: "dvd_subtitle",
};
const SDH = /(^|[^a-z])(sdh|cc)([^a-z]|$)/i;
/** A subtitle titled "… forced" without the flag (PLAY-5): read as forced, so stored rows need no rescan. */
const FORCED = /(^|[^a-z])forced([^a-z]|$)/i;

const ext = (p: string) => extname(p).slice(1).toLowerCase();
const stem = (p: string) => basename(p, extname(p));
const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + sep);
/** The library folder holding a file's path. */
const folderOf = (f: { libraryId: string; path: string }, paths: { libraryId: string; path: string }[]) =>
  paths.find((p) => p.libraryId === f.libraryId && inside(f.path, p.path))?.path;
/** A file's path relative to its library folder (its base name when no folder holds it any more). */
const relative = (f: { libraryId: string; path: string }, paths: { libraryId: string; path: string }[]) => {
  const folder = folderOf(f, paths);
  return folder ? f.path.slice(folder.length + 1) : basename(f.path);
};
/** The file's own folder in the trash: two files trashed from the same path must not overwrite each other. */
const trashDir = (folder: string, id: string) => join(folder, ".catodi-trash", id);
/** What a file whose content changed loses until its next probe. */
const UNPROBED = { container: null, durationMs: null, bitrateKbps: null, probedAt: null, probeError: null };

/** `fp_quick` (spec.md): SHA-256 of the size as 8 bytes big-endian and up to 1 MiB at the start, middle and end. */
export async function fpQuick(path: string, size: number): Promise<string> {
  const h = createHash("sha256");
  const head = Buffer.alloc(8);
  head.writeBigUInt64BE(BigInt(size));
  h.update(head);
  const f = await open(path, "r");
  try {
    const buf = Buffer.alloc(MIB);
    for (const at of [0, Math.max(0, Math.floor((size - MIB) / 2)), Math.max(0, size - MIB)]) {
      const { bytesRead } = await f.read(buf, 0, Math.min(MIB, size - at), at);
      h.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await f.close();
  }
  return h.digest("hex");
}

type Seen = { path: string; size: number; mtime: number; dev: number; inode: string };
/** `unreadable`: folders below the library folder that could not be listed, with the error code (EACCES and the like). */
type Found = { videos: Seen[]; subs: string[]; unreadable?: { path: string; code: string }[] };
const codeOf = (err: unknown) => String((err as { code?: unknown } | null)?.code ?? "unknown");

/** Every media and subtitle file under `dir`, in path order, by the skip rules of spec.md "Walk"; `folder` is the
 * library folder, whose own `trash` folder (media tools trash there) is skipped. */
export async function walk(
  dir: string,
  realRoot: string,
  out: Found = { videos: [], subs: [] },
  media: Set<string> = VIDEO,
  folder: string = dir,
): Promise<Found> {
  // A scoped scan of the trash itself (a tool rescans where it moved a file) finds nothing either.
  if (dir !== folder && relativePath(folder, dir).split(sep)[0]?.toLowerCase() === "trash") return out;
  // An unreadable folder below the library folder is skipped like an unmounted one: its rows keep their state.
  const listed = await readdir(dir, { withFileTypes: true }).catch((err) => {
    if (dir === folder) throw err;
    out.unreadable = [...(out.unreadable ?? []), { path: dir, code: codeOf(err) }];
    return [];
  });
  const entries = listed.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const name = e.name.toLowerCase();
      if (!SKIP_DIRS.has(name) && !(name === "trash" && dir === folder)) await walk(p, realRoot, out, media, folder);
      continue;
    }
    if (!e.isFile() && !e.isSymbolicLink()) continue;
    const x = ext(e.name);
    if (SUBTITLE.has(x)) out.subs.push(p);
    if (!media.has(x) || /(^|[-.])sample$/i.test(stem(e.name))) continue;
    // A symlinked file is followed once and must land under the media root; a symlinked folder is never followed.
    // bigint: inodes on NAS file systems exceed 2^53 (and 2^63); see the media_file.inode column.
    const st = await stat(p, { bigint: true }).catch(() => null);
    if (!st?.isFile()) continue;
    if (e.isSymbolicLink() && !inside((await realpath(p).catch(() => "")) || "\0", realRoot)) continue;
    out.videos.push({
      path: p,
      size: Number(st.size),
      mtime: Number(st.mtimeMs),
      dev: Number(st.dev),
      inode: st.ino.toString(),
    });
  }
  return out;
}

export type SidecarMatch = { video: string; path: string; rest: string };

/**
 * Sidecars to videos (spec.md "Sidecar subtitles"): same folder and the video's base name as prefix (longest wins);
 * or inside a `Subs` folder next to the video (prefixed, the folder's only video, or `Subs/<video base name>/…`).
 * A `.sub` counts only with its `.idx`, which then stands for both.
 */
export function matchSidecars(videos: string[], subs: string[]): SidecarMatch[] {
  const byDir = new Map<string, string[]>();
  for (const v of videos) byDir.set(dirname(v), [...(byDir.get(dirname(v)) ?? []), v]);
  const subSet = new Set(subs);
  const out: SidecarMatch[] = [];
  // A disc image and the file made from it share a name: the subtitles belong to the one that plays.
  const iso = (v: string) => Number(ext(v) === "iso");
  const prefixed = (dir: string, base: string) =>
    (byDir.get(dir) ?? [])
      .filter((v, _, all) => belongs(base, stem(v), all.length > 1))
      .sort((a, b) => stem(b).length - stem(a).length || iso(a) - iso(b))[0];
  for (const s of subs) {
    const x = ext(s);
    const base = stem(s);
    if (x === "sub" || (x === "idx" && !subSet.has(join(dirname(s), `${base}.sub`)))) continue;
    const dir = dirname(s);
    let video = prefixed(dir, base);
    let rest = video ? base.slice(stem(video).length) : "";
    if (!video && SUBS_DIR.test(basename(dir))) {
      const parent = dirname(dir);
      video = prefixed(parent, base) ?? ((byDir.get(parent)?.length ?? 0) === 1 ? byDir.get(parent)?.[0] : undefined);
      rest = video && base.startsWith(stem(video)) ? base.slice(stem(video).length) : `.${base}`;
    }
    if (!video && SUBS_DIR.test(basename(dirname(dir)))) {
      video = (byDir.get(dirname(dirname(dir))) ?? []).find((v) => stem(v) === basename(dir));
      rest = `.${base}`;
    }
    if (video) out.push({ video, path: s, rest });
  }
  return out;
}

type StreamRow = typeof mediaStream.$inferInsert;
type FileRow = typeof mediaFile.$inferSelect;

export type ScanResult = {
  files: number;
  added: number;
  changed: number;
  moved: number;
  missing: number;
  removed: number;
  unreadable: number;
  /** Files and folders this scan could not read (EACCES and the like) and skipped; each is logged with its code. */
  skipped: number;
  ms: number;
};

export function createScanner(deps: {
  db: Db;
  events: Events;
  audit: Audit;
  jobs: Pick<Jobs, "enqueue" | "sourceMoved">;
  mediaRoot: string;
  log?: Logger;
  now?: () => number;
  /** packages/lang and packages/parse-name, injectable while those packages are built in parallel (W2.2, W2.3). */
  baseCode?: (tag: string | null | undefined) => string | null;
  parseSidecar?: (rest: string) => names.Sidecar;
  /** Renames on disk; tests answer EXDEV as a second disk does. */
  move?: typeof rename;
}) {
  const { db, events, audit, jobs } = deps;
  const now = deps.now ?? Date.now;
  const baseCode = deps.baseCode ?? lang.baseCode;
  const parseSidecar = deps.parseSidecar ?? names.parseSidecar;
  const handlers: ((libraryId: string) => Promise<void>)[] = [];
  let media = VIDEO;
  /** Catodi Music's server: songs have other files around them than films. */
  const music = () => media !== VIDEO;
  /** Who uses files right now; the product tells (`guard`). */
  let busy: (ids: string[]) => Promise<Set<string>> = async () => new Set();
  const move = deps.move ?? rename;
  const lastPlaced = new Map<string, number>();
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const at = () => new Date(now());

  async function placed(libraryId: string) {
    for (const fn of handlers)
      await fn(libraryId).catch((err) => deps.log?.("error", "onScanned handler failed", { libraryId, err }));
  }

  /** After a probe: at most once per 10 s per library, the last call trailing. */
  function placeSoon(libraryId: string) {
    const wait = (lastPlaced.get(libraryId) ?? -Infinity) + PLACE_EVERY_MS - now();
    if (wait <= 0) {
      lastPlaced.set(libraryId, now());
      void placed(libraryId);
    } else if (!pending.has(libraryId)) {
      const t = setTimeout(() => {
        pending.delete(libraryId);
        lastPlaced.set(libraryId, now());
        void placed(libraryId);
      }, wait);
      t.unref?.();
      pending.set(libraryId, t);
    }
  }

  const probe = (tx: Tx, f: { id: string; path: string }) =>
    jobs.enqueue(PROBE, { kind: "probe", source: { path: f.path } }, { dedupeKey: f.id, tx });

  /** Replaces a file's embedded streams or its sidecars (or both); sidecars are numbered after the embedded ones. */
  async function writeStreams(tx: Tx, fileId: string, part: { embedded?: StreamRow[]; sidecars?: StreamRow[] }) {
    const cur = await tx.select().from(mediaStream).where(eq(mediaStream.fileId, fileId)).orderBy(mediaStream.index);
    const embedded = part.embedded ?? cur.filter((r) => !r.externalPath);
    const sidecars = part.sidecars ?? cur.filter((r) => r.externalPath);
    const start = embedded.reduce((m, r) => Math.max(m, r.index + 1), 0);
    await tx.delete(mediaStream).where(eq(mediaStream.fileId, fileId));
    const rows = [...embedded, ...sidecars.map((s, i) => ({ ...s, index: start + i }))];
    if (rows.length) await tx.insert(mediaStream).values(rows.map((r) => ({ ...r, fileId })));
  }

  async function mint(tx: Tx, prefix: CataloguePrefix, keys: string[]): Promise<string> {
    const { id, add } = await resolveId(prefix, keys, {
      idOf: async (key) =>
        (
          await tx
            .select({ id: idKey.id })
            .from(idKey)
            .where(and(eq(idKey.kind, prefix), eq(idKey.key, key)))
        )[0]?.id,
      keysOf: async (i) =>
        (
          await tx
            .select({ key: idKey.key })
            .from(idKey)
            .where(and(eq(idKey.kind, prefix), eq(idKey.id, i)))
        ).map((r) => r.key),
    });
    if (add.length)
      await tx
        .insert(idKey)
        .values(add.map((key) => ({ kind: prefix, key, id })))
        .onConflictDoNothing();
    return id;
  }

  /** An `mf_` for a new file; a byte-identical file that is still present elsewhere makes it take `fp:…#2` and on. */
  async function mintFile(tx: Tx, fp: string): Promise<string> {
    for (let n = 1; ; n++) {
      const id = await mint(tx, "mf", [n === 1 ? `fp:${fp}` : `fp:${fp}#${n}`]);
      const [taken] = await tx.select({ id: mediaFile.id }).from(mediaFile).where(eq(mediaFile.id, id));
      if (!taken) return id;
    }
  }

  async function folderState(folder: string, rows: FileRow[]): Promise<"ok" | "unavailable"> {
    const st = await stat(folder).catch(() => null);
    const known = rows.some((r) => inside(r.path, folder));
    if (!st?.isDirectory()) return known ? "unavailable" : "ok";
    if (known && (await readdir(folder)).length === 0) return "unavailable";
    return "ok";
  }

  /**
   * Applies exact move pairs (a CRP rename signal): the row at `from` takes the path `to` and keeps its ID, when `to`
   * is a file under this library and no row holds it yet. Returns how many moved.
   */
  async function applyMoves(libraryId: string, roots: string[], moves: [string, string][]): Promise<number> {
    let moved = 0;
    for (const [from, to] of moves) {
      if (!roots.some((r) => inside(to, r))) continue;
      const st = await stat(to, { bigint: true }).catch(() => null);
      if (!st?.isFile()) continue;
      const done = await db.db
        .update(mediaFile)
        .set({
          libraryId,
          path: to,
          size: Number(st.size),
          mtime: new Date(Number(st.mtimeMs)),
          dev: Number(st.dev),
          inode: st.ino.toString(),
          missingSince: null,
          seenAt: at(),
        })
        .where(
          and(
            eq(mediaFile.path, from),
            isNull(mediaFile.trashedAt),
            sql`not exists (select 1 from ${mediaFile} m2 where m2.path = ${to} and m2.trashed_at is null)`,
          ),
        )
        .returning({ id: mediaFile.id });
      moved += done.length;
    }
    return moved;
  }

  /**
   * One scan of one library (the `files.scan` job). Throws `files.folder-unavailable` after finishing the rest.
   * `scope` limits it to some folders under the library (and their subfolders), after applying exact move pairs:
   * rows outside those folders are not touched (spec.md "Folder rescans").
   */
  async function run(
    libraryId: string,
    ctx: { progress?: (done: number, total: number) => void; signal?: AbortSignal } = {},
    scope?: { folders: string[]; moves?: [string, string][] },
  ): Promise<ScanResult> {
    const t0 = performance.now();
    let skipped = 0;
    const skip = (path: string, code: string) => {
      skipped++;
      deps.log?.("warn", "scan skipped an unreadable path", { libraryId, path, code });
    };
    const roots = (
      await db.db.select().from(libraryPath).where(eq(libraryPath.libraryId, libraryId)).orderBy(libraryPath.path)
    ).map((r) => r.path);
    const counts = { added: 0, changed: 0, moved: 0, removed: 0 };
    if (scope?.moves?.length) counts.moved += await applyMoves(libraryId, roots, scope.moves);
    // A scoped scan walks only the given folders that lie under one of the library's folders (outermost kept).
    const wanted = scope
      ? scope.folders.filter((f) => roots.some((r) => inside(f, r))).sort((a, b) => a.length - b.length)
      : roots;
    const folders = wanted.filter((f, i) => !wanted.slice(0, i).some((g) => inside(f, g)));
    const inScope = (p: string) => folders.some((f) => inside(p, f));
    const all = await db.db
      .select()
      .from(mediaFile)
      .where(and(eq(mediaFile.libraryId, libraryId), isNull(mediaFile.trashedAt)));
    const rows = scope ? all.filter((r) => inScope(r.path)) : all;
    const byPath = new Map(rows.map((r) => [r.path, r]));
    const realRoot = await realpath(deps.mediaRoot).catch(() => deps.mediaRoot);

    let down: string[] = [];
    const downRoot = new Map<string, string>();
    const found: Found = { videos: [], subs: [] };
    for (const f of folders) {
      // A scoped folder may be gone (its files were deleted); only an unavailable library folder holds the marks back.
      const root = scope ? (roots.find((r) => inside(f, r)) ?? f) : f;
      if ((await folderState(root, all)) === "unavailable") {
        down.push(f);
        downRoot.set(f, root);
      } else if ((await stat(f).catch(() => null))?.isDirectory()) await walk(f, realRoot, found, media, root);
    }
    for (const u of found.unreadable ?? []) skip(u.path, u.code);
    const total = found.videos.length;
    const seen = new Set<string>();
    const fresh: (Seen & { fp: string })[] = [];

    // The walk, committed every BATCH files. Unchanged rows only get seenAt (and lose missingSince: they are back).
    for (let i = 0; i < total; i += BATCH) {
      if (ctx.signal?.aborted) throw new Error("scan aborted");
      const batch = found.videos.slice(i, i + BATCH);
      const same: string[] = [];
      const work: (() => Promise<void>)[] = [];
      for (const v of batch) {
        const row = byPath.get(v.path);
        // An unreadable file (EACCES and the like) is skipped; a known one counts as unchanged.
        const fp = () =>
          fpQuick(v.path, v.size).catch((err) => {
            skip(v.path, codeOf(err));
            return null;
          });
        if (!row) {
          const quick = await fp();
          if (quick) fresh.push({ ...v, fp: quick });
          continue;
        }
        seen.add(row.id);
        const quick = row.size === v.size && row.mtime.getTime() === v.mtime ? null : await fp();
        if (!quick) {
          same.push(row.id);
          continue;
        }
        work.push(async () => {
          await db.db.transaction(async (tx) => {
            await tx
              .update(mediaFile)
              .set({
                size: v.size,
                mtime: new Date(v.mtime),
                dev: v.dev,
                inode: v.inode,
                fpQuick: quick,
                ...UNPROBED,
                missingSince: null,
                seenAt: at(),
              })
              .where(eq(mediaFile.id, row.id));
            await writeStreams(tx, row.id, { embedded: [] });
          });
          counts.changed++;
        });
      }
      if (same.length)
        await db.db.update(mediaFile).set({ seenAt: at(), missingSince: null }).where(inArray(mediaFile.id, same));
      for (const w of work) await w();
      ctx.progress?.(Math.min(i + BATCH, total), total);
    }

    // An emptied (or removed) folder whose present files all turned up in this walk, same inode or same bytes, was
    // moved out on purpose, not unmounted (LIB-2): it holds nothing back, and its rows move with their files below.
    if (down.length && fresh.length) {
      const inodes = new Set(fresh.map((v) => `${v.dev}:${v.inode}:${v.size}`));
      const fps = new Set(fresh.map((v) => `${v.fp}:${v.size}`));
      down = down.filter((f) => {
        const root = downRoot.get(f) ?? f;
        const present = all.filter((r) => inside(r.path, root) && !r.missingSince);
        const moved = (r: FileRow) => inodes.has(`${r.dev}:${r.inode}:${r.size}`) || fps.has(`${r.fpQuick}:${r.size}`);
        return !(present.length && present.every(moved));
      });
    }

    // Reconcile only after a complete walk: the row another library holds at that very path (its folder moved to this
    // library), then L1 (dev, inode, size), then L2 (fp_quick, size), else a new file.
    const downAt = (p: string) => [...down, ...(found.unreadable ?? []).map((u) => u.path)].some((f) => inside(p, f));
    const gone = rows.filter((r) => !seen.has(r.id) && !downAt(r.path));
    const elsewhere: FileRow[] = [];
    // In slices of BATCH: Postgres takes at most 65,534 parameters per statement (a first scan of 70k files).
    for (let i = 0; i < fresh.length; i += BATCH) {
      const slice = fresh.slice(i, i + BATCH);
      const paths = slice.map((f) => f.path);
      const fps = slice.map((f) => f.fp);
      elsewhere.push(
        ...(await db.db
          .select()
          .from(mediaFile)
          .where(
            and(
              ne(mediaFile.libraryId, libraryId),
              isNull(mediaFile.trashedAt),
              or(
                inArray(mediaFile.path, paths),
                and(isNotNull(mediaFile.missingSince), inArray(mediaFile.fpQuick, fps)),
              ),
            ),
          )),
      );
    }
    const held = new Map(elsewhere.map((r) => [r.path, r]));
    const byInode = new Map(gone.map((r) => [`${r.dev}:${r.inode}:${r.size}`, r]));
    // Identical files share a fingerprint: each row goes to one file, this library's rows first (taken from the end).
    const byFp = Map.groupBy([...elsewhere.filter((r) => r.missingSince), ...gone], (r) => `${r.fpQuick}:${r.size}`);
    const match = (v: Seen & { fp: string }) => {
      const sameInode = byInode.get(`${v.dev}:${v.inode}:${v.size}`);
      if (sameInode && !seen.has(sameInode.id)) return sameInode;
      const same = byFp.get(`${v.fp}:${v.size}`) ?? [];
      while (same.length) {
        const r = same.pop();
        if (r && !seen.has(r.id)) return r;
      }
    };
    // Held paths first, so a file with the same bytes does not take their row.
    fresh.sort((a, b) => Number(held.has(b.path)) - Number(held.has(a.path)));
    for (let i = 0; i < fresh.length; i += BATCH) {
      await db.db.transaction(async (tx) => {
        for (const v of fresh.slice(i, i + BATCH)) {
          const old = held.get(v.path) ?? match(v);
          if (old) {
            seen.add(old.id);
            const same = old.fpQuick === v.fp && old.size === v.size;
            await tx
              .update(mediaFile)
              .set({
                libraryId,
                path: v.path,
                size: v.size,
                mtime: new Date(v.mtime),
                dev: v.dev,
                inode: v.inode,
                fpQuick: v.fp,
                ...(same ? {} : UNPROBED),
                missingSince: null,
                seenAt: at(),
              })
              .where(eq(mediaFile.id, old.id));
            if (!same) await writeStreams(tx, old.id, { embedded: [] });
            counts.moved++;
            continue;
          }
          const id = await mintFile(tx, v.fp);
          // A file moved here while this scan ran has its row already (`relocate`).
          const made = await tx
            .insert(mediaFile)
            .values({
              id,
              libraryId,
              path: v.path,
              size: v.size,
              mtime: new Date(v.mtime),
              dev: v.dev,
              inode: v.inode,
              fpQuick: v.fp,
              addedAt: at(),
              seenAt: at(),
            })
            .onConflictDoNothing()
            .returning({ id: mediaFile.id });
          counts.added += made.length;
        }
      });
    }

    // Missing marks and the grace, then sidecars and probes for everything present.
    await db.db.transaction(async (tx) => {
      for (const r of gone) {
        if (seen.has(r.id)) continue;
        if (r.missingSince && r.missingSince.getTime() <= now() - GRACE_MS) {
          await tx.delete(mediaFile).where(eq(mediaFile.id, r.id));
          counts.removed++;
        } else if (!r.missingSince)
          // Not when it was moved or trashed while this scan ran.
          await tx
            .update(mediaFile)
            .set({ missingSince: at() })
            .where(and(eq(mediaFile.id, r.id), eq(mediaFile.path, r.path), isNull(mediaFile.trashedAt)));
      }
    });
    await syncSidecars(libraryId, found, scope ? inScope : () => true, downAt);
    const unprobed = await db.db
      .select({ id: mediaFile.id, path: mediaFile.path })
      .from(mediaFile)
      .where(
        and(
          eq(mediaFile.libraryId, libraryId),
          isNull(mediaFile.missingSince),
          isNull(mediaFile.trashedAt),
          isNull(mediaFile.probedAt),
          isNull(mediaFile.probeError),
        ),
      );
    for (let i = 0; i < unprobed.length; i += BATCH)
      await db.db.transaction(async (tx) => {
        for (const f of unprobed.slice(i, i + BATCH)) await probe(tx, f);
      });

    const live = await liveCounts(libraryId);
    const result: ScanResult = {
      files: total,
      ...counts,
      missing: live.missing,
      unreadable: live.unreadable,
      skipped,
      ms: 0,
    };
    result.ms = Math.round(performance.now() - t0);
    await db.db.transaction((tx) =>
      events.emit(tx, { type: "library.scanned", subject: libraryId, audience: "admins", data: result }),
    );
    await placed(libraryId);
    // Tried again like any failure (30 s, then a minute): after a restart the disks may mount later than the server.
    if (down.length)
      throw Object.assign(new Problem(scanErrors.unavailable, { paths: down }), { code: scanErrors.unavailable.code });
    return result;
  }

  /** Rewrites the sidecar rows of every file whose set of sidecar paths changed; what lies `downAt` (not looked into) keeps them. */
  async function syncSidecars(
    libraryId: string,
    found: Found,
    inScope: (path: string) => boolean,
    downAt: (path: string) => boolean,
  ) {
    const present = (
      await db.db
        .select({ id: mediaFile.id, path: mediaFile.path })
        .from(mediaFile)
        .where(and(eq(mediaFile.libraryId, libraryId), isNull(mediaFile.missingSince), isNull(mediaFile.trashedAt)))
    ).filter((f) => inScope(f.path) && !downAt(f.path));
    const idOf = new Map(present.map((f) => [f.path, f.id]));
    const want = new Map<string, SidecarMatch[]>(present.map((f) => [f.id, []]));
    for (const m of matchSidecars(
      found.videos.map((v) => v.path),
      found.subs,
    )) {
      const id = idOf.get(m.video);
      if (id) want.get(id)?.push(m);
    }
    const have = new Map<string, string[]>();
    if (present.length)
      for (const r of await db.db
        .select({ fileId: mediaStream.fileId, path: mediaStream.externalPath })
        .from(mediaStream)
        .innerJoin(mediaFile, eq(mediaFile.id, mediaStream.fileId))
        .where(and(eq(mediaFile.libraryId, libraryId), isNotNull(mediaStream.externalPath))))
        have.set(r.fileId, [...(have.get(r.fileId) ?? []), r.path ?? ""]);
    const changed = [...want].filter(
      ([id, ms]) =>
        !(have.get(id) ?? []).some(downAt) &&
        ms
          .map((m) => m.path)
          .sort()
          .join("\n") !== (have.get(id) ?? []).sort().join("\n"),
    );
    for (let i = 0; i < changed.length; i += BATCH)
      await db.db.transaction(async (tx) => {
        for (const [id, ms] of changed.slice(i, i + BATCH))
          await writeStreams(tx, id, {
            sidecars: ms
              .sort((a, b) => (a.path < b.path ? -1 : 1))
              .map((m) => {
                const s = parseSidecar(m.rest);
                return {
                  fileId: id,
                  index: 0,
                  kind: "subtitle" as const,
                  codec: CODEC[ext(m.path)] ?? ext(m.path),
                  language: s.language,
                  rawLanguage: m.rest.replace(/^[._]+/, "") || null,
                  title: null,
                  isDefault: s.default,
                  forced: s.forced,
                  hearingImpaired: s.hearingImpaired || SDH.test(m.rest),
                  externalPath: m.path,
                };
              }),
          });
      });
  }

  async function liveCounts(libraryId: string) {
    const [c] = await db.db
      .select({
        files: sql<number>`count(*) filter (where ${mediaFile.missingSince} is null)::int`,
        missing: sql<number>`count(*) filter (where ${mediaFile.missingSince} is not null)::int`,
        unreadable: sql<number>`count(*) filter (where ${mediaFile.missingSince} is null and ${mediaFile.probeError} is not null)::int`,
      })
      .from(mediaFile)
      .where(and(eq(mediaFile.libraryId, libraryId), isNull(mediaFile.trashedAt)));
    return c ?? { files: 0, missing: 0, unreadable: 0 };
  }

  /** Stores a finished probe job's result (or its failure) on its file; ignores every other job. */
  async function applyProbe(jobId: string) {
    const [j] = await db.db.select().from(job).where(eq(job.id, jobId));
    if (!j || j.kind !== PROBE || !j.dedupeKey || (j.state !== "done" && j.state !== "failed")) return;
    const [f] = await db.db.select().from(mediaFile).where(eq(mediaFile.id, j.dedupeKey));
    if (!f) return;
    const parsed = ProbeResult.safeParse(j.result);
    const cut = j.state === "done" && (await cutOff(f.path).catch(() => false));
    await db.db.transaction(async (tx) => {
      if (j.state === "failed" || !parsed.success) {
        await tx
          .update(mediaFile)
          .set({ probeError: j.error ?? "probe.failed", probedAt: null })
          .where(eq(mediaFile.id, f.id));
        return;
      }
      const p = parsed.data;
      await tx
        .update(mediaFile)
        .set({
          container: p.container,
          durationMs: p.durationMs,
          bitrateKbps: p.bitrate ? Math.round(p.bitrate / 1000) : null,
          probedAt: at(),
          probeError: cut ? CUT_OFF : null,
        })
        .where(eq(mediaFile.id, f.id));
      await tx.delete(mediaChapter).where(eq(mediaChapter.fileId, f.id));
      if (p.chapters.length)
        await tx.insert(mediaChapter).values(p.chapters.map((c, idx) => ({ fileId: f.id, idx, ...c })));
      await writeStreams(tx, f.id, {
        embedded: p.streams.flatMap((s): StreamRow[] =>
          s.type === "video" || s.type === "audio" || s.type === "subtitle"
            ? [
                {
                  fileId: f.id,
                  index: s.index,
                  kind: s.type,
                  codec: s.codec ?? "unknown",
                  language: baseCode(s.language),
                  rawLanguage: s.language ?? null,
                  title: s.title ?? null,
                  isDefault: s.default,
                  forced: s.forced,
                  hearingImpaired: s.hearingImpaired || SDH.test(s.title ?? ""),
                  channels: s.channels ?? null,
                  width: s.width ?? null,
                  height: s.height ?? null,
                  hdr: s.type === "video" ? (s.hdr ?? "sdr") : null,
                  dvProfile: s.dvProfile ?? null,
                  dvCompat: s.dvCompat ?? null,
                  codecTag: s.codecTag ?? null,
                  bitDepth: s.bitDepth ?? null,
                  profile: s.profile ?? null,
                  level: s.level ?? null,
                  interlaced: s.interlaced ?? false,
                },
              ]
            : [],
        ),
      });
    });
    placeSoon(f.libraryId);
  }

  // --- Versions -------------------------------------------------------------------------------------------------

  /** By path; with `oldest`, only that many, the oldest first. */
  async function versions(where: SQL | undefined, oldest?: number): Promise<Version[]> {
    const q = db.db
      .select()
      .from(mediaFile)
      .where(and(where, isNull(mediaFile.trashedAt)));
    const files = await (oldest === undefined
      ? q.orderBy(asc(mediaFile.path))
      : q.orderBy(asc(mediaFile.addedAt), asc(mediaFile.id)).limit(oldest));
    if (!files.length) return [];
    const ids = files.map((f) => f.id);
    const [streams, paths] = await Promise.all([
      db.db
        .select()
        .from(mediaStream)
        .where(inArray(mediaStream.fileId, ids))
        .orderBy(mediaStream.fileId, mediaStream.index),
      db.db
        .select()
        .from(libraryPath)
        .where(inArray(libraryPath.libraryId, [...new Set(files.map((f) => f.libraryId))])),
    ]);
    const streamsOf = Map.groupBy(streams, (s) => s.fileId);
    return files.map((f) => {
      const folder = folderOf(f, paths);
      return {
        id: f.id,
        libraryId: f.libraryId,
        itemId: f.itemId,
        path: relative(f, paths),
        folder: folder ? relativePath(deps.mediaRoot, folder) : null,
        size: f.size,
        container: f.container,
        durationMs: f.durationMs,
        bitrateKbps: f.bitrateKbps,
        edition: f.edition,
        streams: (streamsOf.get(f.id) ?? []).map((s) => ({
          index: s.index,
          kind: s.kind,
          codec: s.codec,
          language: s.language,
          title: s.title,
          default: s.isDefault,
          forced: s.forced || (s.kind === "subtitle" && FORCED.test(s.title ?? "")),
          hearingImpaired: s.hearingImpaired,
          channels: s.channels,
          width: s.width,
          height: s.height,
          hdr: s.hdr,
          dvProfile: s.dvProfile,
          dvCompat: s.dvCompat,
          codecTag: s.codecTag,
          bitDepth: s.bitDepth,
          profile: s.profile,
          level: s.level,
          interlaced: s.interlaced,
          external: s.externalPath !== null,
          // Relative to the video's folder: next to it, or in its `Subs` folder (spec.md "Sidecar subtitles").
          ...(s.externalPath ? { sidecar: relativePath(dirname(f.path), s.externalPath) } : {}),
        })),
        missingSince: f.missingSince?.toISOString() ?? null,
        addedAt: f.addedAt.toISOString(),
      };
    });
  }

  // --- Duplicates -----------------------------------------------------------------------------------------------

  /**
   * The `classed` pairs of spec.md "Duplicates" (`cls` null: not a duplicate), touching this library or any. Pairs
   * come first; the audio languages are worked out only for files in a pair, with joins: per-file subqueries over
   * every file read every stream and, with their estimate, set off Postgres' JIT (0.3 s per call).
   */
  const classed = (libraryId: string | null) => sql`
      with live as (
        select id, item_id, fp_quick, size from media_file where missing_since is null and trashed_at is null
      ),
      pairs as (
        select a.id as a, b.id as b from live a join live b on a.fp_quick = b.fp_quick and a.size = b.size and a.id < b.id
        union
        select a.id, b.id from live a join live b on a.item_id = b.item_id and a.id < b.id
      ),
      ids as (select a as id from pairs union select b from pairs),
      audio as (
        select s.file_id, array_agg(distinct s.language) filter (where s.language is not null) as tagged,
          bool_or(s.language is null) as untagged
        from media_stream s join ids on ids.id = s.file_id where s.kind = 'audio' group by s.file_id
      ),
      f as (
        select m.id, m.library_id, m.item_id, m.edition, m.fp_quick, m.size, m.dev, m.inode, m.duration_ms, m.path,
          coalesce(au.tagged, '{}'::text[])
          || case when l.language is not null and (au.file_id is null or au.untagged)
             then array[l.language] else '{}'::text[] end as langs
        from ids join media_file m on m.id = ids.id join library l on l.id = m.library_id
        left join audio au on au.file_id = m.id
      ),
      classed as (
        select p.a, p.b, a.path as path, a.library_id as lib_a, b.library_id as lib_b, a.item_id as item,
          case
            when a.dev = b.dev and a.inode = b.inode then null
            when a.fp_quick = b.fp_quick and a.item_id is not null and b.item_id is not null and a.item_id <> b.item_id
              then 'possible-mismatch'
            when a.fp_quick = b.fp_quick and a.size = b.size then 'true-duplicate'
            when a.item_id is null or b.item_id is null then null
            when a.library_id <> b.library_id or not (a.langs && b.langs) then null
            when a.edition is distinct from b.edition or abs(a.duration_ms - b.duration_ms) > ${EDITION_MS} then null
            else 'version'
          end as cls
        from pairs p join f a on a.id = p.a join f b on b.id = p.b
        where ${libraryId ? sql`(a.library_id = ${libraryId} or b.library_id = ${libraryId}) and` : sql``}
          not exists (select 1 from duplicate_decision d where d.a = p.a and d.b = p.b)
      )`;

  /** Pairs by the class table of spec.md "Duplicates", first match wins, at most 500 (501 for a caller asking if more). */
  async function duplicates(libraryId: string, cls?: DuplicateClass, limit = MAX_PAIRS): Promise<Duplicate[]> {
    const rows = (await db.db.execute(sql`${classed(libraryId)}
      select a, b, cls from classed
      where cls is not null ${cls ? sql`and cls = ${cls}` : sql``}
      order by case cls when 'true-duplicate' then 0 when 'version' then 1 else 2 end, path, b
      limit ${Math.min(limit, MAX_PAIRS + 1)}
    `)) as unknown as { a: string; b: string; cls: DuplicateClass }[];
    if (!rows.length) return [];
    const vs = new Map(
      (await versions(inArray(mediaFile.id, [...new Set(rows.flatMap((r) => [r.a, r.b]))]))).map((v) => [v.id, v]),
    );
    const action = { "true-duplicate": "trash", version: "keep-decision", "possible-mismatch": "review" } as const;
    return rows.flatMap((r) => {
      const a = vs.get(r.a);
      const b = vs.get(r.b);
      return a && b ? [{ class: r.cls, a, b, action: action[r.cls] }] : [];
    });
  }

  /** The library whose folder holds `path` (the deepest folder wins), or null. */
  async function libraryOf(path: string): Promise<string | null> {
    const hits = (await db.db.select().from(libraryPath)).filter((r) => inside(path, r.path));
    return hits.sort((a, b) => b.path.length - a.path.length)[0]?.libraryId ?? null;
  }

  /** A scoped `files.scan` job: it runs one at a time with every other scan (the kind's lock). */
  async function queueScoped(libraryId: string, folders: string[], moves: [string, string][] = []) {
    const key = [libraryId, ...folders, ...moves.flat()].join("\n");
    const payload = { libraryId, folders, ...(moves.length ? { moves } : {}) };
    const q = await jobs.enqueue(SCAN, payload, { dedupeKey: key });
    // A running scan of the same folder may have listed it before this file landed (an arr imports a season file by
    // file, one webhook each): queue one more after it. Scans run one at a time, so one follow-up per key is enough.
    if (q.created) return;
    const [j] = await db.db.select({ state: job.state }).from(job).where(eq(job.id, q.id));
    if (j?.state === "running") await jobs.enqueue(SCAN, payload, { dedupeKey: `${key}\nafter` });
  }

  async function fileRow(id: string): Promise<FileRow> {
    const [f] = await db.db.select().from(mediaFile).where(eq(mediaFile.id, id));
    if (!f) throw new Problem(scanErrors.fileNotFound, { id });
    return f;
  }

  /** The library folder that holds a file, and its other files: the sidecars and the `.sub` of an `.idx`. */
  async function belongings(f: FileRow) {
    const folder = folderOf(f, await db.db.select().from(libraryPath).where(eq(libraryPath.libraryId, f.libraryId)));
    if (!folder) throw new Problem(scanErrors.fileNotFound, { id: f.id });
    const sidecars = (
      await db.db
        .select({ path: mediaStream.externalPath })
        .from(mediaStream)
        .where(and(eq(mediaStream.fileId, f.id), isNotNull(mediaStream.externalPath)))
    ).flatMap((r) => (r.path ? [r.path] : []));
    const extra = sidecars.filter((p) => ext(p) === "idx").map((p) => join(dirname(p), `${stem(p)}.sub`));
    return { folder, sidecars: [...sidecars, ...extra] };
  }

  /**
   * Everything that goes where the file goes, with its new place: its sidecars, what lies next to it with its name, and
   * itself last, right before its row changes: a server that stops on the way finds the film where the row says.
   */
  async function together(f: FileRow, sidecars: string[], to: (p: string) => string) {
    const isMedia = (name: string) => media.has(ext(name));
    const pairs = [];
    // With a second film of the same name there, they stay with that one.
    if (!(await twin(f.path, isMedia)))
      for (const from of new Set([...sidecars, ...(await companions(f.path, isMedia, music()))]))
        if ((await isThere(from)) || (await isThere(to(from)))) pairs.push({ from, to: to(from) });
    return [...pairs, { from: f.path, to: to(f.path) }].filter((p) => p.from !== p.to);
  }

  /** Whether a path holds what the row knows as its film. */
  const holds = async (f: FileRow, path: string) => {
    const st = await stat(path).catch(() => null);
    return !!st?.isFile() && st.size === f.size && (await fpQuick(path, f.size)) === f.fpQuick;
  };

  /** What an earlier try that the server's end cut short has done already; null: nothing, it is still to do. */
  async function brought({ from, to }: { from: string; to: string }, f: FileRow | null): Promise<Moved | null> {
    if (!(await isThere(to))) return null;
    const film = f && (from === f.path || to === f.path) ? f : null;
    if (!(await isThere(from)))
      return !film || (await holds(film, to)) ? { done: async () => {}, undo: () => move(to, from) } : null;
    // A copy to another disk whose source did not go yet. Two names of one file are two files, and what a link points
    // at may be the very file at the other end.
    const [a, b] = await Promise.all([lstat(from), lstat(to)]);
    if (a.isSymbolicLink() || b.isSymbolicLink() || (a.dev === b.dev && a.ino === b.ino)) return null;
    if (!(await sameBytes(from, to))) return null;
    if (film) {
      const [row] = await db.db
        .select({ id: mediaFile.id })
        .from(mediaFile)
        .where(and(eq(mediaFile.path, to), ne(mediaFile.id, film.id), isNull(mediaFile.trashedAt)));
      if (row) return null;
    }
    return { done: () => unlink(from), undo: async () => {} };
  }

  /**
   * A present file nobody uses and no other library file links to, or the reason it stays as it is. `to`: where it is
   * going, and lies already when an earlier try was cut short before its row changed.
   */
  async function changeable(fileId: string, to: (f: FileRow) => string | Promise<string>): Promise<FileRow> {
    const f = await fileRow(fileId);
    if (f.trashedAt || (f.missingSince && !(await holds(f, await to(f)))))
      throw new Problem(scanErrors.fileNotFound, { id: fileId });
    if ((await busy([fileId])).has(fileId)) throw new Problem(scanErrors.inUse, { id: fileId });
    const twins = await db.db
      .select({ path: mediaFile.path })
      .from(mediaFile)
      .where(
        and(
          eq(mediaFile.dev, f.dev),
          eq(mediaFile.inode, f.inode),
          ne(mediaFile.id, f.id),
          isNull(mediaFile.trashedAt),
        ),
      );
    for (const t of twins)
      if (
        (await lstat(t.path).catch(() => null))?.isSymbolicLink() &&
        !(await lstat(f.path).catch(() => null))?.isSymbolicLink()
      )
        throw new Problem(scanErrors.linked, { id: fileId, path: t.path });
    return f;
  }

  /** Runs `bring` over the pairs in their order; when one fails, those before it go back. `f`: the film among them. */
  async function bringAll(pairs: { from: string; to: string }[], f: FileRow | null, o: CopyOptions = {}) {
    const fileId = f?.id ?? "";
    const moved: Moved[] = [];
    const made: string[] = [];
    const undo = async () => {
      for (const m of moved.reverse())
        await m.undo().catch((err) => deps.log?.("error", "a moved file did not go back", { file: fileId, err }));
      for (const dir of made) await prune(dir);
    };
    try {
      for (const p of pairs) {
        const first = await mkdirs(dirname(p.to));
        if (first) made.push(first);
        moved.push((await brought(p, f)) ?? (await bring(p.from, p.to, sameBytes, o, move)));
      }
    } catch (err) {
      await undo();
      throw fsProblem(err, fileId);
    }
    // The new places are on record: a copy's source goes. One that does not is a second file the next scan lists.
    const done = async () => {
      for (const m of moved)
        await m.done().catch((err) => deps.log?.("warn", "a moved file's source stays", { file: fileId, err }));
    };
    return { done, undo };
  }

  /** Another row's hold on a path where this file lies now: of a file that went missing, or a scan's in between. */
  const freePath = (tx: Tx, path: string, fileId: string) =>
    tx.delete(mediaFile).where(and(eq(mediaFile.path, path), ne(mediaFile.id, fileId), isNull(mediaFile.trashedAt)));

  /** Where a trashed file's copies lie (`from`) and belong (`to`), the file itself first when it is there. */
  async function trashCopies(f: FileRow) {
    const { folder, sidecars } = await belongings(f);
    const moves = [f.path, ...sidecars];
    const own = trashDir(folder, f.id);
    if (await isThere(own)) {
      const all = (await filesBelow(own)).map((p) => ({ from: p, to: join(folder, p.slice(own.length + 1)) }));
      return all.sort((a, b) => Number(b.to === f.path) - Number(a.to === f.path));
    }
    const copy = (dir: string, p: string) => ({ from: join(dir, p.slice(folder.length + 1)), to: p });
    // 1.0.0 trashed without the ID folder, so a later file from the same path overwrote the earlier copy: what lies
    // there belongs to the last one trashed.
    const later = await db.db
      .select()
      .from(mediaFile)
      .where(
        and(
          eq(mediaFile.libraryId, f.libraryId),
          gt(mediaFile.trashedAt, f.trashedAt as Date),
          or(
            inArray(mediaFile.path, moves),
            sql`exists (select 1 from ${mediaStream} s where s.file_id = ${mediaFile.id} and ${inArray(sql`s.external_path`, moves)})`,
          ),
        ),
      );
    const claimed = new Set<string>();
    for (const l of later)
      if (!(await isThere(trashDir(folder, l.id))))
        for (const p of [l.path, ...(await belongings(l)).sidecars]) claimed.add(p);
    return moves.filter((p) => !claimed.has(p)).map((p) => copy(join(folder, ".catodi-trash"), p));
  }

  /** What a restore brings back: the film, what goes with it (`back`), and of that what is there again (`doubles`). */
  async function wayBack(f: FileRow) {
    if (!f.trashedAt) throw new Problem(scanErrors.fileNotFound, { id: f.id });
    const { folder, sidecars } = await belongings(f);
    const copies = await trashCopies(f);
    const film = copies.find((c) => c.to === f.path) ?? {
      from: join(trashDir(folder, f.id), f.path.slice(folder.length + 1)),
      to: f.path,
    };
    const back = [];
    for (const c of copies) if (c !== film && (await isThere(c.from))) back.push(c);
    const conflict = async (c: typeof film) => (await isThere(c.to)) && !(await brought(c, f));
    if (await conflict(film)) throw new Problem(scanErrors.restoreConflict, { id: f.id });
    if (!(await isThere(film.from)) && !(await isThere(film.to)))
      throw new Problem(scanErrors.fileNotFound, { id: f.id });
    // A poster or .nfo that is there again meanwhile stays, and the trashed one goes; a subtitle is the film's own.
    const doubles: typeof back = [];
    for (const c of back) {
      if (!(await conflict(c))) continue;
      if (sidecars.includes(c.to)) throw new Problem(scanErrors.restoreConflict, { id: f.id });
      doubles.push(c);
    }
    return { folder, film, back, doubles };
  }

  /** Deletes a trashed file's trash copies and its row; never while its folder is unmounted, or the copies would stay. */
  async function purgeRow(f: FileRow, by: string, quiet = false) {
    const folder = folderOf(f, await db.db.select().from(libraryPath).where(eq(libraryPath.libraryId, f.libraryId)));
    if (!folder || (await folderState(folder, [f])) === "unavailable")
      throw new Problem(scanErrors.unavailable, { paths: folder ? [folder] : [] });
    for (const { from } of await trashCopies(f))
      await unlink(from).catch((err) => {
        if ((err as { code?: string }).code !== "ENOENT") throw fsProblem(err, f.id);
      });
    await prune(trashDir(folder, f.id));
    await db.db.transaction(async (tx) => {
      await tx.delete(mediaFile).where(eq(mediaFile.id, f.id));
      if (!quiet) await audit.record(tx, { kind: scanActivities.purged, actor: by, subject: f.id });
    });
  }

  function fsProblem(err: unknown, fileId: string) {
    const code = (err as { code?: string }).code;
    if (code === "EROFS" || code === "EACCES" || code === "EPERM") return new Problem(scanErrors.readOnly);
    if (code === "ENOENT") return new Problem(scanErrors.fileNotFound, { id: fileId });
    if (code === "ENOSPC" || code === "EDQUOT") return new Problem(diskErrors.noSpace);
    if (code === "ENAMETOOLONG" || code === "EINVAL") return new Problem(diskErrors.badName);
    if (code === "ENOTDIR" || code === "EEXIST") return new Problem(diskErrors.exists);
    return err;
  }

  /** The same size and the same fingerprint. */
  const sameBytes = async (a: string, b: string) => {
    const { size } = await stat(a);
    return (await stat(b)).size === size && (await fpQuick(a, size)) === (await fpQuick(b, size));
  };

  /**
   * The library folder a new path lies in, once it is one a scan would find there: no hidden or skipped folder, no
   * way out of the library folder (also not through a link), and the disk mounted.
   */
  async function destination(libraryId: string, path: string): Promise<string> {
    const lps = await db.db.select().from(libraryPath).where(eq(libraryPath.libraryId, libraryId));
    const root = resolve(path) === path ? lps.find((p) => path.startsWith(p.path + sep))?.path : undefined;
    if (!root) throw new Problem(diskErrors.noFolder);
    const parts = path.slice(root.length + 1).split(sep);
    for (const [i, s] of parts.entries()) {
      const last = i === parts.length - 1;
      const lost = last ? /(^|[-.])sample$/i.test(stem(s)) : SKIP_DIRS.has(s.toLowerCase());
      // biome-ignore lint/suspicious/noControlCharactersInRegex: a name with one cannot be typed or shown
      if (s.startsWith(".") || lost || /[\x00-\x1f]/.test(s) || Buffer.byteLength(s) > 255)
        throw new Problem(diskErrors.badName);
    }
    if (parts.length > 1 && parts[0]?.toLowerCase() === "trash") throw new Problem(diskErrors.badName);
    const known = await db.db
      .select()
      .from(mediaFile)
      .where(and(eq(mediaFile.libraryId, libraryId), sql`starts_with(${mediaFile.path}, ${root + sep})`))
      .limit(1);
    if (!(await isThere(root)) || (await folderState(root, known)) === "unavailable")
      throw new Problem(scanErrors.unavailable, { paths: [root] });
    let there = dirname(path);
    while (!(await isThere(there))) there = dirname(there);
    if (!inside(await realpath(there), await realpath(root))) throw new Problem(diskErrors.noFolder);
    return root;
  }

  return {
    run,
    applyProbe,
    mint,
    writeStreams,
    liveCounts,
    placed,
    duplicates,

    /** Queues a scan of one folder and below (an arr import); returns its library, or null when none holds it. */
    async rescanFolder(path: string): Promise<string | null> {
      const p = resolve(path);
      const libraryId = await libraryOf(p);
      if (libraryId) await queueScoped(libraryId, [p]);
      return libraryId;
    },

    /** An exact move pair (an arr rename): the file keeps its ID, then both folders are rescanned. */
    async moved(from: string, to: string): Promise<string[]> {
      const [f, t] = [resolve(from), resolve(to)];
      const [lf, lt] = [await libraryOf(f), await libraryOf(t)];
      if (lt) await queueScoped(lt, lf === lt ? [dirname(f), dirname(t)] : [dirname(t)], [[f, t]]);
      if (lf && lf !== lt) await queueScoped(lf, [dirname(f)]);
      return [...new Set([lt, lf].flatMap((l) => (l ? [l] : [])))];
    },

    onScanned(fn: (libraryId: string) => Promise<void>) {
      handlers.push(fn);
    },

    useExtensions(exts: string[]) {
      media = new Set(exts.map((x) => x.toLowerCase()));
    },

    /** Queues a scan, or returns the queued or running one; a person or agent asking leaves an activity entry. */
    async scan(libraryId: string, by: string): Promise<ScanSummary> {
      const [lib] = await db.db.select({ id: library.id }).from(library).where(eq(library.id, libraryId));
      if (!lib) throw new Problem(filesErrors.notFound);
      await db.db.transaction(async (tx) => {
        const q = await jobs.enqueue(SCAN, { libraryId }, { dedupeKey: libraryId, tx });
        if (q.created && by !== "system")
          await audit.record(tx, { kind: scanActivities.scanRequested, actor: by, subject: libraryId });
      });
      return this.scanSummary(libraryId);
    },

    /**
     * Clears the "could not be read" mark of every present file and scans the libraries that had some: the scan
     * queues their probes again. Returns how many files will be read again. `code`: only those that failed with it.
     */
    async retryUnreadable(by: string, code?: string): Promise<number> {
      const rows = await db.db
        .update(mediaFile)
        .set({ probeError: null, probedAt: null })
        .where(
          and(isNull(mediaFile.missingSince), code ? eq(mediaFile.probeError, code) : isNotNull(mediaFile.probeError)),
        )
        .returning({ libraryId: mediaFile.libraryId });
      for (const lb of new Set(rows.map((r) => r.libraryId))) await this.scan(lb, by);
      return rows.length;
    },

    async scanSummary(libraryId: string): Promise<ScanSummary> {
      const [lib] = await db.db.select({ id: library.id }).from(library).where(eq(library.id, libraryId));
      if (!lib) throw new Problem(filesErrors.notFound);
      const [j] = await db.db
        .select()
        .from(job)
        .where(and(eq(job.kind, SCAN), eq(job.dedupeKey, libraryId)))
        .orderBy(desc(job.createdAt), desc(job.id))
        .limit(1);
      const live = await liveCounts(libraryId);
      const r = (j?.state === "done" ? j.result : null) as Partial<ScanResult> | null;
      const state = !j ? "never" : j.state === "cancelled" ? "failed" : j.state;
      return {
        libraryId,
        state,
        jobId: j?.id ?? null,
        startedAt: j?.startedAt?.toISOString() ?? null,
        finishedAt: j?.finishedAt?.toISOString() ?? null,
        files: live.files,
        added: r?.added ?? 0,
        changed: r?.changed ?? 0,
        moved: r?.moved ?? 0,
        missing: live.missing,
        removed: r?.removed ?? 0,
        unreadable: live.unreadable,
        skipped: r?.skipped ?? 0,
        error: j?.state === "failed" || j?.state === "cancelled" ? (j.error ?? "job.cancelled") : null,
        progress: j?.state === "running" ? (j.progress ?? null) : null,
      };
    },

    /** Present files with `itemId` null, oldest first. */
    unplaced: (libraryId: string, limit: number): Promise<Version[]> =>
      versions(
        and(eq(mediaFile.libraryId, libraryId), isNull(mediaFile.itemId), isNull(mediaFile.missingSince)),
        limit,
      ),

    async setItem(tx: Tx, fileId: string, itemId: string | null, edition: string | null) {
      const done = await tx
        .update(mediaFile)
        .set({ itemId, edition: edition?.trim() || null })
        .where(eq(mediaFile.id, fileId))
        .returning({ id: mediaFile.id });
      if (!done.length) throw new Problem(scanErrors.fileNotFound, { id: fileId });
    },

    versionsOf: async (itemIds: string[]) => (itemIds.length ? versions(inArray(mediaFile.itemId, itemIds)) : []),
    version: async (id: string) => (await versions(eq(mediaFile.id, id)))[0],

    async dismissDuplicate(a: string, b: string, by: string) {
      if (a === b) throw new Problem(scanErrors.sameFile);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      await fileRow(lo);
      await fileRow(hi);
      await db.db.transaction(async (tx) => {
        const made = await tx
          .insert(duplicateDecision)
          .values({ a: lo, b: hi, by, at: at() })
          .onConflictDoNothing()
          .returning({ a: duplicateDecision.a });
        if (made.length)
          await audit.record(tx, { kind: scanActivities.dismissed, actor: by, subject: lo, params: { other: hi } });
      });
    },

    /** The product says which of these files are in use (watched, or a new file is being made from them). */
    guard(fn: (ids: string[]) => Promise<Set<string>>) {
      busy = fn;
    },

    /**
     * Present files with where they lie, by path: of these items, these files or a whole library. `trashed`: the
     * ones in the trash instead, with where they were.
     */
    async located(q: { items?: string[]; ids?: string[]; library?: string; trashed?: boolean }): Promise<Located[]> {
      const paths = await db.db.select().from(libraryPath);
      const rows = await db.db
        .select()
        .from(mediaFile)
        .where(
          and(
            q.trashed
              ? isNotNull(mediaFile.trashedAt)
              : and(isNull(mediaFile.trashedAt), isNull(mediaFile.missingSince)),
            q.items ? inArray(mediaFile.itemId, q.items) : undefined,
            q.ids ? inArray(mediaFile.id, q.ids) : undefined,
            q.library ? eq(mediaFile.libraryId, q.library) : undefined,
          ),
        )
        .orderBy(asc(mediaFile.path));
      return rows.flatMap((f) => {
        const root = folderOf(f, paths);
        const { id, libraryId, itemId, path, size, edition } = f;
        return root ? [{ id, libraryId, itemId, root, path, size, edition }] : [];
      });
    },

    destination,

    /**
     * Gives a file a new path, in its library or another (spec.md "Changing files"): with its sidecars and what
     * carries its name, never over anything, also to another disk. The row keeps its `mf_`, so what is known about
     * the file (its item, progress, chapters, pictures) stays with it.
     */
    async relocate(
      fileId: string,
      to: { libraryId: string; path: string },
      by: string,
      o: ChangeOptions = {},
    ): Promise<{ from: string; to: string }> {
      const f = await changeable(fileId, () => to.path);
      if (f.path === to.path) return { from: f.path, to: f.path };
      if (ext(f.path) !== ext(to.path)) throw new Problem(diskErrors.badName);
      await destination(to.libraryId, to.path);
      const { sidecars } = await belongings(f);
      const pairs = await together(f, sidecars, (p) => (p === f.path ? to.path : followTo(f.path, to.path, p)));
      // All of it is looked at before anything moves.
      for (const p of pairs)
        if ((await taken(p.from, p.to).catch(() => true)) && !(await brought(p, f)))
          throw new Problem(diskErrors.exists, { path: p.to });
      if (o.look) return { from: f.path, to: to.path };
      const { done, undo } = await bringAll(pairs, f, o);
      try {
        const st = await stat(to.path, { bigint: true });
        await db.db.transaction(async (tx) => {
          await freePath(tx, to.path, fileId);
          await tx
            .update(mediaFile)
            .set({
              missingSince: null,
              libraryId: to.libraryId,
              path: to.path,
              mtime: new Date(Number(st.mtimeMs)),
              dev: Number(st.dev),
              inode: st.ino.toString(),
              seenAt: at(),
            })
            .where(eq(mediaFile.id, fileId));
          for (const p of pairs)
            await tx
              .update(mediaStream)
              .set({ externalPath: p.to })
              .where(and(eq(mediaStream.fileId, fileId), eq(mediaStream.externalPath, p.from)));
          await jobs.sourceMoved(tx, f.path, to.path);
          if (o.quiet) return;
          const params = { from: f.libraryId, to: to.libraryId };
          await audit.record(tx, { kind: scanActivities.moved, actor: by, subject: fileId, params });
          for (const lb of new Set([f.libraryId, to.libraryId]))
            await events.emit(tx, { type: "library.changed", subject: lb, audience: "everyone" });
        });
      } catch (err) {
        await undo();
        throw err;
      }
      await done();
      return { from: f.path, to: to.path };
    },

    /**
     * What a title's folder still holds once its last film left it: below `to`, where nothing is overwritten, or into
     * the trash with file `trashed`. Then its empty folders go, and it. The folder stays as it is while it has a film,
     * an unfinished download or a part that cannot be read, and for the trash also with anything but a film's own
     * extras (posters, `.nfo`, samples): nobody asked to delete that.
     */
    async clear(libraryId: string, dir: string, where: { trashed: string } | { to: string }): Promise<void> {
      const lps = await db.db.select().from(libraryPath).where(eq(libraryPath.libraryId, libraryId));
      const root = lps.find((p) => dir.startsWith(p.path + sep))?.path;
      if (!root || !(await isThere(dir))) return;
      const left = await walk(dir, await realpath(deps.mediaRoot), undefined, media, root).catch(() => null);
      if (!left || left.videos.length || left.unreadable) return;
      const base = "to" in where ? where.to : join(trashDir(root, where.trashed), dir.slice(root.length + 1));
      // The folder keeps its name: only the empty folders in it go.
      if (inside(base, dir)) return prune(dir);
      const rest = (await filesBelow(dir)).map((p) => p.slice(dir.length + 1));
      if (rest.some(unfinished) || ("trashed" in where && !rest.every((p) => leftover(p, music())))) return;
      for (const p of rest) {
        const to = join(base, p);
        if (!(await isThere(to))) await bringAll([{ from: join(dir, p), to }], null).then((m) => m.done());
      }
      await prune(dir);
    },

    /**
     * Moves the file, its sidecars and what carries its name to `<library folder>/.catodi-trash/<mf>/<relative
     * path>`; the row stays.
     */
    async trash(fileId: string, by: string, o: ChangeOptions = {}) {
      const place = async (f: FileRow) => {
        const { folder, sidecars } = await belongings(f);
        return { sidecars, to: (p: string) => join(trashDir(folder, f.id), p.slice(folder.length + 1)) };
      };
      const f = await changeable(fileId, async (x) => (await place(x)).to(x.path));
      const { sidecars, to } = await place(f);
      const { done, undo } = await bringAll(await together(f, sidecars, to), f, o);
      try {
        await db.db.transaction(async (tx) => {
          await tx.update(mediaFile).set({ trashedAt: at(), missingSince: null }).where(eq(mediaFile.id, fileId));
          if (o.quiet) return;
          await audit.record(tx, { kind: scanActivities.trashed, actor: by, subject: fileId });
          await events.emit(tx, { type: "library.changed", subject: f.libraryId, audience: "everyone" });
        });
      } catch (err) {
        await undo();
        throw err;
      }
      await done();
    },

    /** Whether `restore` would do it; else it throws what stands in the way. */
    async restorable(fileId: string): Promise<void> {
      await wayBack(await fileRow(fileId));
    },

    /** Puts a trashed file and all that went with it back where they were: same `mf_`, same item. */
    async restore(
      fileId: string,
      by: string,
      o: ChangeOptions = {},
    ): Promise<{ itemId: string | null; libraryId: string }> {
      const f = await fileRow(fileId);
      const { folder, film, back, doubles } = await wayBack(f);
      const { done, undo } = await bringAll([...back.filter((c) => !doubles.includes(c)), film], f, o);
      try {
        await db.db.transaction(async (tx) => {
          await freePath(tx, f.path, fileId);
          await tx
            .update(mediaFile)
            .set({ trashedAt: null, missingSince: null, seenAt: at() })
            .where(eq(mediaFile.id, fileId));
          if (o.quiet) return;
          await audit.record(tx, { kind: scanActivities.restored, actor: by, subject: fileId });
          await events.emit(tx, { type: "library.changed", subject: f.libraryId, audience: "everyone" });
        });
      } catch (err) {
        await undo();
        throw err;
      }
      await done();
      for (const { from } of doubles) await unlink(from).catch(() => {});
      await prune(trashDir(folder, f.id));
      return { itemId: f.itemId, libraryId: f.libraryId };
    },

    /** Deletes a trashed file and all that went with it for good, and its row. */
    async purge(fileId: string, by: string, o: ChangeOptions = {}) {
      const f = await fileRow(fileId);
      if (!f.trashedAt) throw new Problem(scanErrors.fileNotFound, { id: fileId });
      await purgeRow(f, by, o.quiet);
    },

    /**
     * Takes missing files out of Catodi before their 30 days are over: their rows, never a file. One that is there
     * again stays (the next scan finds it), and nothing goes while its library folder is unavailable. Returns how many.
     */
    async forget(fileIds: string[], by: string): Promise<number> {
      const rows = await db.db
        .select()
        .from(mediaFile)
        .where(and(inArray(mediaFile.id, fileIds), isNotNull(mediaFile.missingSince), isNull(mediaFile.trashedAt)));
      const paths = await db.db.select().from(libraryPath);
      const gone: FileRow[] = [];
      for (const f of rows) {
        const folder = folderOf(f, paths);
        if (folder && (await folderState(folder, [f])) === "unavailable")
          throw new Problem(scanErrors.unavailable, { paths: [folder] });
        if (!(await isThere(f.path))) gone.push(f);
      }
      if (!gone.length) return 0;
      // Not one a scan found again since.
      const still = and(
        inArray(
          mediaFile.id,
          gone.map((f) => f.id),
        ),
        isNotNull(mediaFile.missingSince),
      );
      const left = await db.db.transaction(async (tx) => {
        const left = await tx
          .delete(mediaFile)
          .where(still)
          .returning({ id: mediaFile.id, libraryId: mediaFile.libraryId });
        for (const f of left) await audit.record(tx, { kind: scanActivities.forgotten, actor: by, subject: f.id });
        for (const subject of new Set(left.map((f) => f.libraryId)))
          await events.emit(tx, { type: "library.changed", subject, audience: "everyone" });
        return left;
      });
      for (const id of new Set(left.map((f) => f.libraryId))) await placed(id);
      return left.length;
    },

    /** The daily `files.purge-trash` job: files trashed over 30 days ago. */
    async purgeExpired(): Promise<{ purged: number }> {
      const due = await db.db
        .select()
        .from(mediaFile)
        .where(lte(mediaFile.trashedAt, new Date(now() - GRACE_MS)));
      const paths = await db.db.select().from(libraryPath);
      let purged = 0;
      for (const f of due) {
        const folder = folderOf(f, paths);
        // An unmounted or emptied folder (or one no longer in the library) hides its trash: wait, never purge blind.
        if (!folder || (await folderState(folder, [f])) === "unavailable") continue;
        try {
          await purgeRow(f, "system");
          purged++;
        } catch (err) {
          deps.log?.("warn", "trashed file not purged", { file: f.id, err });
        }
      }
      return { purged };
    },

    /** Trashed files, the next purge first. `cursor` is an offset. */
    async trashList(q: { libraryId?: string; items?: string[]; cursor?: string; limit: number }) {
      const offset = Number(q.cursor ?? 0) || 0;
      const rows = await db.db
        .select()
        .from(mediaFile)
        .where(
          and(
            isNotNull(mediaFile.trashedAt),
            q.libraryId ? eq(mediaFile.libraryId, q.libraryId) : undefined,
            q.items ? inArray(mediaFile.itemId, q.items) : undefined,
          ),
        )
        .orderBy(asc(mediaFile.trashedAt), asc(mediaFile.id))
        .limit(q.limit + 1)
        .offset(offset);
      const paths = await db.db.select().from(libraryPath);
      const items: Trashed[] = rows.slice(0, q.limit).map((f) => ({
        id: f.id,
        libraryId: f.libraryId,
        itemId: f.itemId,
        path: relative(f, paths),
        size: f.size,
        trashedAt: (f.trashedAt as Date).toISOString(),
        purgeAt: new Date((f.trashedAt as Date).getTime() + GRACE_MS).toISOString(),
      }));
      return { items, nextCursor: rows.length > q.limit ? String(offset + q.limit) : null };
    },

    /** Per library: present files, missing ones, failed probes, duplicate pairs, trashed files; and the totals. */
    async health(): Promise<{ libraries: Map<string, FileHealth>; totals: FileHealth }> {
      const zero = (): FileHealth => ({ files: 0, missing: 0, probeFailed: 0, duplicates: 0, versions: 0, trashed: 0 });
      const act = sql`c.cls in ('true-duplicate', 'possible-mismatch')`;
      const counted = sql`count(*) filter (where ${act})::int as duplicates,
        count(distinct c.item) filter (where c.cls = 'version')::int as versions`;
      type Dup = { duplicates: number; versions: number };
      const [counts, perLib, [all]] = await Promise.all([
        db.db
          .select({
            libraryId: mediaFile.libraryId,
            files: sql<number>`count(*) filter (where ${mediaFile.trashedAt} is null and ${mediaFile.missingSince} is null)::int`,
            missing: sql<number>`count(*) filter (where ${mediaFile.trashedAt} is null and ${mediaFile.missingSince} is not null)::int`,
            probeFailed: sql<number>`count(*) filter (where ${mediaFile.trashedAt} is null and ${mediaFile.missingSince} is null and ${mediaFile.probeError} is not null)::int`,
            trashed: sql<number>`count(*) filter (where ${mediaFile.trashedAt} is not null)::int`,
          })
          .from(mediaFile)
          .groupBy(mediaFile.libraryId),
        db.db.execute(sql`${classed(null)}
          select l.id as library_id, ${counted} from classed c join library l on l.id in (c.lib_a, c.lib_b)
          where c.cls is not null group by l.id`) as unknown as Promise<({ library_id: string } & Dup)[]>,
        db.db.execute(
          sql`${classed(null)} select ${counted} from classed c where c.cls is not null`,
        ) as unknown as Promise<Dup[]>,
      ]);
      const libraries = new Map<string, FileHealth>();
      const totals = zero();
      for (const c of counts) {
        const { libraryId, ...h } = c;
        libraries.set(libraryId, { ...h, duplicates: 0, versions: 0 });
        for (const k of ["files", "missing", "probeFailed", "trashed"] as const) totals[k] += h[k];
      }
      for (const d of perLib)
        libraries.set(d.library_id, {
          ...(libraries.get(d.library_id) ?? zero()),
          duplicates: d.duplicates,
          versions: d.versions,
        });
      totals.duplicates = all?.duplicates ?? 0;
      totals.versions = all?.versions ?? 0;
      return { libraries, totals };
    },

    /** Missing files (oldest mark first) or failed probes (oldest file first). `cursor` is an offset. */
    async issues(q: { kind: "missing" | "probe-failed"; libraryId?: string; cursor?: string; limit: number }) {
      const offset = Number(q.cursor ?? 0) || 0;
      const missing = q.kind === "missing";
      const rows = await db.db
        .select()
        .from(mediaFile)
        .where(
          and(
            isNull(mediaFile.trashedAt),
            missing ? isNotNull(mediaFile.missingSince) : isNull(mediaFile.missingSince),
            missing ? undefined : isNotNull(mediaFile.probeError),
            q.libraryId ? eq(mediaFile.libraryId, q.libraryId) : undefined,
          ),
        )
        .orderBy(missing ? asc(mediaFile.missingSince) : asc(mediaFile.addedAt), asc(mediaFile.id))
        .limit(q.limit + 1)
        .offset(offset);
      const paths = await db.db.select().from(libraryPath);
      const items: FileIssue[] = rows.slice(0, q.limit).map((f) => ({
        fileId: f.id,
        libraryId: f.libraryId,
        itemId: f.itemId,
        path: relative(f, paths),
        since: ((missing ? f.missingSince : f.addedAt) as Date).toISOString(),
        code: missing ? null : f.probeError,
      }));
      return { items, nextCursor: rows.length > q.limit ? String(offset + q.limit) : null };
    },
  };
}

export type Scanner = ReturnType<typeof createScanner>;
