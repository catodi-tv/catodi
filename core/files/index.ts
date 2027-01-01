// Files (spec.md): libraries (M1); the scanner, file identity, versions, duplicates and trash (M2, W2.4).
import { type Audit, auditModule } from "@catodi/audit";
import { files as contract } from "@catodi/contract";
import { idPattern } from "@catodi/ids";
import { jobsModule } from "@catodi/jobs";
import { defineEnv, defineModule, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule, type Tx } from "@catodi/kernel/events";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { diskErrors } from "./disk.ts";
import {
  createFiles,
  type FilesCore,
  type Folder,
  type FolderSpace,
  filesErrors,
  type Library,
  type LibraryInput,
  type Suggestion,
} from "./files.ts";
import {
  type ChangeOptions,
  createScanner,
  type Duplicate,
  type DuplicateClass,
  type FileHealth,
  type FileIssue,
  type Located,
  PURGE,
  SCAN,
  SCAN_ALL,
  type Scanner,
  type ScanSummary,
  scanErrors,
  type Trashed,
  type Version,
} from "./scanner.ts";
import * as schema from "./schema.ts";

export { CUT_OFF, cutOff } from "./cutoff.ts";
export { belongs, copyPart, diskErrors, freeBytes, isThere, mountOf, PART, SPARE, taken } from "./disk.ts";
export { createFiles, filesErrors, folderSpace, guessLanguage, kindOfName, suggest } from "./files.ts";
export { AUDIO, createScanner, fpQuick, GRACE_MS, matchSidecars, scanErrors, walk } from "./scanner.ts";
export * from "./schema.ts";
export type {
  ChangeOptions,
  Duplicate,
  DuplicateClass,
  FileHealth,
  FileIssue,
  Folder,
  FolderSpace,
  Library,
  LibraryInput,
  Located,
  ScanSummary,
  Suggestion,
  Trashed,
  Version,
};
export type CataloguePrefix = "ti" | "se" | "it" | "mf" | "pe" | "co";

export type Files = {
  libraries(): Promise<Library[]>;
  library(id: string): Promise<Library | undefined>;
  /** Folders under the media root and one level below, with a guessed language, and the suggested libraries. */
  folders(): Promise<{ items: Folder[]; suggestions: Suggestion[] }>;
  /** Setup and the libraries route use it. `by` is the acting `us_…` or `ag_…`. */
  create(tx: Tx, input: LibraryInput, by: string): Promise<Library>;

  // --- M2 (W2.4), spec.md "Provides" -------------------------------------------------------------------------
  /** Queues a scan of the library, or returns the one queued or running. `by` is `us_…`, `ag_…` or `system`. */
  scan(libraryId: string, by: string): Promise<ScanSummary>;
  scanSummary(libraryId: string): Promise<ScanSummary>;
  /** Clears every present file's "could not be read" mark and scans the libraries that had some; the count read again.
   *  `code`: only the files that failed with it. */
  retryUnreadable(by: string, code?: string): Promise<number>;
  /** Called after every finished scan, after a probe changed a file's streams (the product matches then), and once
   *  after a library was removed. */
  onScanned(fn: (libraryId: string) => Promise<void>): void;
  /** The extensions scans pick up instead of the video ones; Catodi Music passes `AUDIO` at start (spec "Walk"). */
  useExtensions(exts: string[]): void;
  /** Present files no matcher has placed yet (`itemId` null), probed or not, oldest first. */
  unplaced(libraryId: string, limit: number): Promise<Version[]>;
  /** The one writer of `media_file.item_id` and `edition` (architecture §4: one writer per table). */
  setItem(tx: Tx, fileId: string, itemId: string | null, edition: string | null): Promise<void>;
  /** Every version of these items, missing ones included, with streams. */
  versionsOf(itemIds: string[]): Promise<Version[]>;
  version(id: string): Promise<Version | undefined>;
  /** A catalogue ID for these keys, strongest first (ids spec §3, `resolveId`); new keys go into `id_key` in `tx`. */
  mint(tx: Tx, prefix: CataloguePrefix, keys: string[]): Promise<string>;
  duplicates(libraryId: string, cls?: DuplicateClass): Promise<Duplicate[]>;
  dismissDuplicate(a: string, b: string, by: string): Promise<void>;
  /** Moves the file to `<library folder>/.catodi-trash/<mf>/`; the row stays (trashed) so it can come back. */
  trash(fileId: string, by: string, o?: ChangeOptions): Promise<void>;

  // --- spec.md "Changing files" ------------------------------------------------------------------------------
  /** The product says which of these files are in use: those are neither moved nor trashed (`files.in-use`). */
  guard(fn: (ids: string[]) => Promise<Set<string>>): void;
  /** Present files with where they lie on disk, by path. */
  located(q: { items?: string[]; ids?: string[]; library?: string; trashed?: boolean }): Promise<Located[]>;
  /** The library folder a new path would lie in, or why nothing can be put there. */
  destination(libraryId: string, path: string): Promise<string>;
  /** Renames or moves a file with all that belongs to it; it keeps its `mf_` and never overwrites anything. */
  relocate(
    fileId: string,
    to: { libraryId: string; path: string },
    by: string,
    o?: ChangeOptions,
  ): Promise<{ from: string; to: string }>;
  /** What a folder without films still holds goes to the trash with a file, or to another folder; then it goes. */
  clear(libraryId: string, dir: string, where: { trashed: string } | { to: string }): Promise<void>;

  // --- M4 (W4.8), spec.md "Trash" and video.health ---------------------------------------------------------
  /** Trashed files, the next purge first. */
  trashList(q: { libraryId?: string; items?: string[]; cursor?: string; limit: number }): Promise<{
    items: Trashed[];
    nextCursor: string | null;
  }>;
  /** Throws what a restore of this file would. */
  restorable(fileId: string): Promise<void>;
  /** Puts a trashed file back (`files.restore-conflict` when its path is taken); returns its item and library. */
  restore(fileId: string, by: string, o?: ChangeOptions): Promise<{ itemId: string | null; libraryId: string }>;
  /** Deletes a trashed file for good now. */
  purge(fileId: string, by: string, o?: ChangeOptions): Promise<void>;
  /** Takes missing files out of Catodi before their 30 days are over (rows only, never a file). Returns how many. */
  forget(fileIds: string[], by: string): Promise<number>;
  /** Health counts per library (present files only, except `missing` and `trashed`) and in total. */
  health(): Promise<{ libraries: Map<string, FileHealth>; totals: FileHealth }>;
  /** The files behind the `missing` or `probeFailed` count, oldest first. */
  issues(q: { kind: "missing" | "probe-failed"; libraryId?: string; cursor?: string; limit: number }): Promise<{
    items: FileIssue[];
    nextCursor: string | null;
  }>;
  // --- M4 (W4.2, core/requests spec §7): arr signals ---------------------------------------------------------
  /** Queues a scan of one folder and below inside the library that holds it; null when no library does. */
  rescanFolder(path: string): Promise<string | null>;
  /** An exact move pair: the row at `from` takes `to` and keeps its `mf_`; both folders are rescanned. */
  moved(from: string, to: string): Promise<string[]>;
};

export const CATODI_MEDIA = defineEnv({
  name: "CATODI_MEDIA",
  default: "/media",
  reason: "Only when the media is mounted somewhere else; the bundled compose file mounts it at /media.",
  effect:
    "The folder whose subfolders are offered as libraries. Catodi changes files there only when an admin or an agent asks. Read once at start.",
});

let started: (FilesCore & { scanner: Scanner }) | undefined;
const core = () => {
  if (!started) throw new Error("core.files has not started");
  return started;
};
const scanner = () => core().scanner;

const lb = z.string().regex(idPattern("lb"));
const Input = contract.LibraryInput;

/** A version as the duplicates tool shows it: what tells two files apart, with the streams in one line each. */
const brief = (v: z.infer<typeof contract.MediaVersion>) => {
  const kind = (k: string) => v.streams.filter((x) => x.kind === k);
  return {
    id: v.id,
    itemId: v.itemId,
    path: v.path,
    size: v.size,
    durationMs: v.durationMs,
    bitrateKbps: v.bitrateKbps,
    edition: v.edition,
    video: kind("video")
      .map((x) => [x.codec, x.width && `${x.width}x${x.height}`, x.hdr !== "sdr" && x.hdr].filter(Boolean).join(" "))
      .join(", "),
    audio: kind("audio")
      .map((x) => [x.language ?? "und", x.codec, x.channels && `${x.channels}ch`].filter(Boolean).join(" "))
      .join(", "),
    subtitles: kind("subtitle")
      .map((x) => x.language ?? "und")
      .join(", "),
  };
};

export const filesModule = defineModule<OpenAPIHono, Files>({
  id: "core.files",
  needs: ["core.db", "core.events", "core.audit", "core.jobs"],
  env: [CATODI_MEDIA],
  schema,
  errors: [...Object.values(filesErrors), ...Object.values(scanErrors), ...Object.values(diskErrors)],
  // A scan runs in the server (walking and hashing need no ffmpeg); one at a time keeps the disks calm.
  jobs: {
    [SCAN]: {
      run: (payload, ctx) => {
        const p = payload as { libraryId: string; folders?: string[]; moves?: [string, string][] };
        return scanner().run(p.libraryId, ctx, p.folders ? { folders: p.folders, moves: p.moves } : undefined);
      },
    },
    [SCAN_ALL]: {
      everyMs: 3600_000,
      run: async () => {
        for (const l of await core().libraries()) await scanner().scan(l.id, "system");
      },
    },
    [PURGE]: { everyMs: 24 * 3600_000, run: () => scanner().purgeExpired() },
  },
  start: (ctx) => {
    const audit = ctx.need(auditModule);
    const db = ctx.need(dbModule);
    const events = ctx.need(eventsModule);
    const jobs = ctx.need(jobsModule);
    const mediaRoot = ctx.env.CATODI_MEDIA ?? "/media";
    const sc = createScanner({ db, events, audit, jobs, mediaRoot, log: ctx.log });
    const lib = createFiles({
      db,
      events,
      audit,
      mediaRoot,
      queueScan: (tx, id) => jobs.enqueue(SCAN, { libraryId: id }, { dedupeKey: id, tx }),
    });
    // The product's own rows (titles, albums) still name a removed library until its placer runs once more.
    const remove = async (id: string, by: string) => {
      await lib.remove(id, by);
      await sc.placed(id);
    };
    started = { ...lib, remove, scanner: sc };
    audit.namesWith("lb", lib.names);
    // A worker's probe lands as job.finished; the file takes its streams then.
    events.onEvent((e) => {
      if (e.type === "job.finished")
        void sc.applyProbe(e.subject).catch((err) => ctx.log("error", "probe result not stored", { err }));
    });
    const handle: Files = {
      libraries: lib.libraries,
      library: lib.library,
      folders: lib.folders,
      create: lib.create,
      scan: (id, by) => sc.scan(id, by),
      scanSummary: (id) => sc.scanSummary(id),
      retryUnreadable: (by, code) => sc.retryUnreadable(by, code),
      onScanned: (fn) => sc.onScanned(fn),
      useExtensions: sc.useExtensions,
      unplaced: sc.unplaced,
      setItem: sc.setItem,
      versionsOf: sc.versionsOf,
      version: sc.version,
      mint: sc.mint,
      duplicates: sc.duplicates,
      dismissDuplicate: sc.dismissDuplicate,
      trash: sc.trash,
      guard: sc.guard,
      located: sc.located,
      destination: sc.destination,
      relocate: sc.relocate,
      clear: sc.clear,
      trashList: sc.trashList,
      restorable: sc.restorable,
      restore: sc.restore,
      purge: sc.purge,
      forget: sc.forget,
      health: sc.health,
      issues: sc.issues,
      rescanFolder: sc.rescanFolder,
      moved: sc.moved,
    };
    return handle;
  },
  routes: (app, ctx) => {
    const admin = (req: Request) => (ctx.need(auditModule) as Audit).admin(req);
    app.openapi(contract.listLibraries, async (c) => {
      await admin(c.req.raw);
      return c.json({ items: await core().libraries() }, 200);
    });
    app.openapi(contract.listFolders, async (c) => {
      await admin(c.req.raw);
      return c.json(await core().folders(), 200);
    });
    app.openapi(contract.createLibrary, async (c) => {
      const by = await admin(c.req.raw);
      const input = c.req.valid("json");
      return c.json(await core().add(input, by), 201);
    });
    app.openapi(contract.updateLibrary, async (c) => {
      const by = await admin(c.req.raw);
      return c.json(await core().update(c.req.valid("param").lb, c.req.valid("json"), by), 200);
    });
    app.openapi(contract.deleteLibrary, async (c) => {
      const by = await admin(c.req.raw);
      await core().remove(c.req.valid("param").lb, by);
      return c.body(null, 204);
    });
    app.openapi(contract.startScan, async (c) => {
      const by = await admin(c.req.raw);
      return c.json(await scanner().scan(c.req.valid("param").lb, by), 202);
    });
    app.openapi(contract.getLibraryScan, async (c) => {
      await admin(c.req.raw);
      return c.json(await scanner().scanSummary(c.req.valid("param").lb), 200);
    });
    app.openapi(contract.listDuplicates, async (c) => {
      await admin(c.req.raw);
      const lbId = c.req.valid("param").lb;
      if (!(await core().library(lbId))) throw new Problem(filesErrors.notFound);
      return c.json({ items: await scanner().duplicates(lbId, c.req.valid("query").class) }, 200);
    });
    app.openapi(contract.dismissDuplicate, async (c) => {
      const by = await admin(c.req.raw);
      const { a, b } = c.req.valid("json");
      await scanner().dismissDuplicate(a, b, by);
      return c.body(null, 204);
    });
  },
  mcpTools: [
    {
      name: "libraries",
      description:
        "The libraries with their folders and content language; with folders: true, the folders under the media root that could become one (guessed language, the library holding each) and suggested libraries (same kind and language across roots) ready for library_manage create.",
      scope: "admin.read",
      input: z.object({ folders: z.boolean().default(false) }),
      covers: ["listLibraries", "listFolders"],
      run: async (input: { folders: boolean }) => {
        if (!input.folders) return { items: await core().libraries() };
        const f = await core().folders();
        return { folders: f.items, suggestions: f.suggestions };
      },
    },
    {
      name: "library_manage",
      description:
        "Add, change or remove a library. Paths are folders under the media root (see libraries with folders: true). Removing a library takes it out of Catodi only and never deletes files; it needs confirmation.",
      scope: "admin.write",
      covers: ["createLibrary", "updateLibrary", "deleteLibrary"],
      input: z.discriminatedUnion("action", [
        Input.extend({ action: z.literal("create") }),
        Input.partial().extend({ action: z.literal("update"), library: lb }),
        z.object({ action: z.literal("delete"), library: lb }),
      ]),
      // Removing a library is Tier 1 (auth spec §13): the person confirms the summary first.
      tier: async (input: { action: string; library?: string }) => {
        if (input.action !== "delete") return null;
        const lib = await core().library(input.library ?? "");
        if (!lib) throw new Problem(filesErrors.notFound);
        return {
          tier: 1,
          summary: `Remove the library "${lib.name}" from Catodi (no files are deleted).`,
          preview: lib,
        };
      },
      run: async (input: { action: string; library?: string } & Partial<LibraryInput>, ctx) => {
        const { action, library, ...rest } = input;
        if (action === "create") return core().add(rest as LibraryInput, ctx.agent);
        if (action === "update") return core().update(library ?? "", rest, ctx.agent);
        await core().remove(library ?? "", ctx.agent);
        return { removed: library };
      },
    },
    {
      name: "library_scan",
      description:
        "Scan a library now, or see its running or last scan: files seen, added, changed, moved (kept their ID), missing (30-day grace), removed, unreadable (the probe failed) and skipped (files or folders the scan could not read; the server log names each). A scan only reads the media.",
      scope: "admin.write",
      input: z.object({ library: lb, start: z.boolean().default(false) }),
      covers: ["startScan", "getLibraryScan"],
      run: async (input: { library: string; start: boolean }, ctx) =>
        input.start ? scanner().scan(input.library, ctx.agent) : scanner().scanSummary(input.library),
    },
    {
      name: "duplicates",
      description:
        "Duplicate pairs in a library by class: true-duplicate (byte-identical, offer trash), version (same item and edition, another encode: a keep decision), possible-mismatch (same fingerprint on different items: fix the match). Hardlinks, language copies and editions are never listed.",
      scope: "admin.read",
      input: z.object({
        library: lb,
        class: contract.DuplicateClass.optional(),
        limit: z.int().min(1).max(500).default(25),
      }),
      covers: ["listDuplicates"],
      run: async (input: { library: string; class?: DuplicateClass; limit: number }) => {
        if (!(await core().library(input.library))) throw new Problem(filesErrors.notFound);
        const pairs = await scanner().duplicates(input.library, input.class, input.limit + 1);
        return {
          items: pairs.slice(0, input.limit).map((d) => ({ ...d, a: brief(d.a), b: brief(d.b) })),
          more: pairs.length > input.limit,
        };
      },
    },
    {
      name: "duplicate_resolve",
      description:
        "Keep both files of a duplicate pair: it is never reported again. To delete one of them use library_files.",
      scope: "admin.write",
      input: contract.DuplicatePair,
      covers: ["dismissDuplicate"],
      run: async (input: { a: string; b: string }, ctx) => {
        await scanner().dismissDuplicate(input.a, input.b, ctx.agent);
        return { dismissed: [input.a, input.b] };
      },
    },
  ],
});
