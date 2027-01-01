// core.backup (spec.md): the nightly backup (a `pg_dump` and the household bundle side by side), the parked bundle
// rows, and the functions the `catodi` CLI's export, import and restore use.
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { auditModule } from "@catodi/audit";
import { backup as routes } from "@catodi/contract";
import { identityModule } from "@catodi/identity";
import { jobsModule } from "@catodi/jobs";
import { defineModule, defineSetting, kernelErrors, Problem } from "@catodi/kernel";
import { type Db, dbModule } from "@catodi/kernel/db";
import { settingsModule } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { BundleError, exportBundle, unpark } from "./bundle.ts";
import { type Describe, mergeLines, mergeState, readStateFile, retryWaiting } from "./merge.ts";
import * as schema from "./schema.ts";

export * from "./bundle.ts";
export * from "./merge.ts";
export * from "./restore.ts";
export * from "./schema.ts";

export const BACKUP_FOLDER = defineSetting({
  key: "backup.folder",
  schema: z.string().startsWith("/"),
  default: "/data/backups",
  reason: "Backups belong on another disk than the database.",
  effect: "Where the nightly backup and household bundle are written. Applies at the next run.",
});

export const BACKUP_EVERY = defineSetting({
  key: "backup.every",
  schema: z.enum(["daily", "weekly"]),
  default: "daily",
  reason: "A household that rarely changes anything needs a weekly copy, not 7 a week.",
  effect: "How often the backup job writes a new backup. Applies at the next run.",
});
export const BACKUP_KEEP = defineSetting({
  key: "backup.keep",
  schema: z.int().min(1).max(60),
  default: 7,
  reason: "Old backups cost disk space; how far back you may want to go is your choice.",
  effect: "How many backups of each kind stay; older ones are deleted after the next backup.",
});

const DAY_MS = 24 * 3600_000;
export const NIGHTLY = "backup.nightly";
export const UNPARK = "backup.unpark";
/** Backups of each kind kept unless `backup.keep` says otherwise; older ones are deleted, the newest never. */
export const KEEP = 7;
/** A weekly schedule runs the (daily) job only when the newest backup is older than this. */
const WEEKLY_DUE_MS = 6.5 * DAY_MS;
const NAME = /^catodi-\d{8}-\d{6}\.(json|dump)$/;

/** `catodi-20261125-031500`: sorts by time, safe in every file system. */
export const stampOf = (ms: number) =>
  `catodi-${new Date(ms).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}`;

/** Writes `body` next to `path` first and renames it, so a half-written backup never looks complete. */
export function writeAtomic(path: string, body: string | Uint8Array) {
  writeFileSync(`${path}.part`, body);
  renameSync(`${path}.part`, path);
}

/** Runs `pg_dump` into `file` (custom format, what `cli.js restore` reads). Throws with the end of its error output. */
export async function pgDump(url: string, file: string): Promise<void> {
  const p = Bun.spawn(["pg_dump", "--format=custom", "--no-owner", `--file=${file}`, `--dbname=${url}`], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const err = await new Response(p.stderr).text();
  if ((await p.exited) !== 0) throw new Error(`pg_dump failed: ${err.trim().slice(-500)}`);
}

/** When a backup was made, from its name (a copied file keeps it). */
const stampMs = (name: string) =>
  Date.parse(name.replace(/^catodi-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2}).*$/, "$1-$2-$3T$4:$5:$6Z"));

export type BackupFile = { name: string; kind: "bundle" | "dump"; bytes: number; at: string };

/** The backups in `folder`, newest first. */
export function listBackups(folder: string): BackupFile[] {
  let names: string[];
  try {
    names = readdirSync(folder).filter((n) => NAME.test(n));
  } catch {
    return [];
  }
  return names
    .sort()
    .reverse()
    .map((name) => {
      const s = statSync(join(folder, name));
      return {
        name,
        kind: name.endsWith(".json") ? ("bundle" as const) : ("dump" as const),
        bytes: s.size,
        at: new Date(stampMs(name)).toISOString(),
      };
    });
}

/** Deletes all but the newest `keep` of each kind. */
export function prune(folder: string, keep = KEEP): string[] {
  const gone: string[] = [];
  for (const ext of ["json", "dump"]) {
    const old = listBackups(folder)
      .filter((f) => f.name.endsWith(`.${ext}`))
      .slice(keep);
    for (const f of old) {
      rmSync(join(folder, f.name));
      gone.push(f.name);
    }
  }
  return gone;
}

export function createBackup(deps: {
  db: Db;
  schema: Record<string, unknown>;
  secretSettings: readonly string[];
  folder: () => string;
  /** How many of each kind stay (`backup.keep`). */
  keep?: () => number;
  every?: () => "daily" | "weekly";
  databaseUrl: string;
  dump?: (url: string, file: string) => Promise<void>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const dump = deps.dump ?? pgDump;
  return {
    /** The bundle first (it is what an upgrade needs), then the dump; prunes only after both are written. */
    async nightly(o: { force?: boolean } = {}): Promise<{ bundle: string; dump: string } | { skipped: "not-due" }> {
      const folder = deps.folder();
      // A run whose dump failed left only its bundle: the week starts with the last run that wrote both.
      const newest = listBackups(folder).find((f) => f.kind === "dump");
      if (!o.force && deps.every?.() === "weekly" && newest && now() - Date.parse(newest.at) < WEEKLY_DUE_MS)
        return { skipped: "not-due" };
      mkdirSync(folder, { recursive: true });
      const stamp = stampOf(now());
      const bundle = join(folder, `${stamp}.json`);
      const b = await exportBundle(deps.db.sql, deps.schema, { secretSettings: deps.secretSettings, now });
      writeAtomic(bundle, JSON.stringify(b));
      const file = join(folder, `${stamp}.dump`);
      try {
        await dump(deps.databaseUrl, `${file}.part`);
        renameSync(`${file}.part`, file);
      } catch (err) {
        rmSync(`${file}.part`, { force: true });
        // The bundle is written; another attempt would only write another one.
        throw Object.assign(err as Error, { code: "backup.dump-failed", retryable: false });
      }
      prune(folder, deps.keep?.());
      return { bundle, dump: file };
    },
    list: () => ({
      folder: deps.folder(),
      every: deps.every?.() ?? "daily",
      keep: deps.keep?.() ?? KEEP,
      files: listBackups(deps.folder()),
    }),
    unpark: () => unpark(deps.db.sql, deps.schema),
    /** User-state facts that waited for their title or track (merge-spec.md). */
    retryMerge: () => retryWaiting(deps.db.sql, now, describe),
    /** How a My list subject gets its name, year and poster (servers/catodi composes it from video.lists). */
    useDescribe(d: Describe) {
      describe = d;
    },
  };
}
export type Backup = ReturnType<typeof createBackup>;

const MergeIn = z.object({
  state: z.unknown(),
  pathMap: z
    .array(z.object({ from: z.string().startsWith("/"), to: z.string().startsWith("/") }))
    .max(20)
    .default([]),
});

/** The merge for the MCP tool: a file that is no user-state file is an invalid `state`. */
async function merge(input: z.infer<typeof MergeIn>, dryRun: boolean) {
  if (!mergeDb) throw new Error("core.backup has not started");
  let file: ReturnType<typeof readStateFile>;
  try {
    file = readStateFile(input.state);
  } catch (e) {
    if (!(e instanceof BundleError)) throw e;
    throw new Problem(kernelErrors.invalidInput, { issues: [{ path: "state", message: e.message }] });
  }
  return mergeState(mergeDb.sql, file, { dryRun, pathMap: input.pathMap, describe });
}

let started: Backup | undefined;
const handle = () => {
  if (!started) throw new Error("core.backup has not started");
  return started;
};
let queue: (() => Promise<{ id: string }>) | undefined;
let mergeDb: Db | undefined;
let describe: Describe | undefined;
let gate: ((req: Request) => Promise<string>) | undefined;

export const backupModule = defineModule<OpenAPIHono, Backup>({
  id: "core.backup",
  needs: ["core.db", "core.settings", "core.jobs", "core.audit", "core.identity"],
  schema,
  settings: [BACKUP_FOLDER, BACKUP_EVERY, BACKUP_KEEP],
  jobs: {
    [NIGHTLY]: {
      everyMs: DAY_MS,
      maxAttempts: 2,
      run: (payload) => handle().nightly({ force: (payload as { now?: boolean } | null)?.now === true }),
    },
    // A no-op while nothing is parked; after an import, manual collection entries go in once a rescan brought
    // their titles back, and so do user-state facts that waited for their title or track (merge-spec.md).
    [UNPARK]: {
      everyMs: 3600_000,
      run: async () => ({ placed: await handle().unpark(), merged: await handle().retryMerge() }),
    },
  },
  start: (ctx) => {
    const settings = ctx.need(settingsModule);
    const jobs = ctx.need(jobsModule);
    started = createBackup({
      db: ctx.need(dbModule),
      schema: { ...ctx.schema },
      secretSettings: ctx.settings.filter((s) => s.secret).map((s) => s.key),
      folder: () => settings.get<string>(BACKUP_FOLDER.key),
      keep: () => settings.get<number>(BACKUP_KEEP.key),
      every: () => settings.get<"daily" | "weekly">(BACKUP_EVERY.key),
      databaseUrl: ctx.env.DATABASE_URL ?? "",
    });
    queue = () => jobs.enqueue(NIGHTLY, { now: true }, { dedupeKey: "now" });
    gate = (req) => ctx.need(auditModule).admin(req);
    mergeDb = ctx.need(dbModule);
    // A deleted person (APP-54): the merge ledger keeps only its mapping row, emptied, so a later run of the same
    // file still finds them "removed" and leaves their facts out (merge-spec.md, People); their facts go.
    ctx.need(identityModule).onDeletePerson(async (tx, personId) => {
      const mine = sql`(source, person) IN (SELECT source, person FROM state_merge
        WHERE kind = 'person' AND key = '' AND target = ${personId})`;
      await tx.execute(sql`DELETE FROM state_merge WHERE ${mine} AND kind <> 'person'`);
      await tx.execute(sql`UPDATE state_merge SET fact = '{}'::jsonb, hash = '' WHERE ${mine} AND kind = 'person'`);
    });
    return started;
  },
  routes: (app) => {
    app.openapi(routes.listBackups, async (c) => {
      await gate?.(c.req.raw);
      return c.json(handle().list(), 200);
    });
    app.openapi(routes.runBackup, async (c) => {
      await gate?.(c.req.raw);
      if (!queue) throw new Error("core.backup has not started");
      return c.json({ jobId: (await queue()).id }, 202);
    });
  },
  mcpTools: [
    {
      name: "backups",
      description:
        "The backup folder and the backups in it, newest first: each night a pg_dump (.dump, the whole database, to go back on the same version) and a household bundle (.json, people, settings and what they watched, to move to a new server or a version with a new database). The schedule (`backup.every`) and how many of each are kept (`backup.keep`, 7 unless changed) come with the list; change them with the settings tools.",
      scope: "admin.read",
      covers: ["listBackups"],
      run: async () => handle().list(),
    },
    {
      name: "backup_now",
      description:
        "Queues a backup now (the nightly one: bundle and pg_dump), e.g. before an upgrade that needs export, reset, import. Follow it with `backups`.",
      scope: "admin.write",
      covers: ["runBackup"],
      run: async () => {
        if (!queue) throw new Error("core.backup has not started");
        return { jobId: (await queue()).id };
      },
    },
    {
      name: "state_merge",
      description: {
        video:
          "Merges a user-state file (format catodi-user-state, core/backup/merge-spec.md) from another media server into this one, which may already be in use: per person their watch state, My list and playlists. Additive only and repeatable: nothing is unwatched or removed, a newer change made here wins, a second run with the same file changes nothing, titles not in the library yet wait and go in after the scan. People are found by e-mail, then by name, else created, their e-mail linked as their proxy e-mail; one without an e-mail has no way to sign in (needSignIn: give them a link with user_recovery_link). Pass the file as `state`; `pathMap` maps the source's folders to this server's for file-path refs. Always confirms with the dry-run report first.",
        music:
          "Merges a user-state file (format catodi-user-state, core/backup/merge-spec.md) from another media server into this one, which may already be in use: per person their listens, favourites, ratings, followed artists and playlists. Additive only and repeatable: nothing is unfavourited or removed, a newer change made here wins, a second run with the same file changes nothing, tracks not in the library yet wait and go in after the scan. People are found by e-mail, then by name, else created, their e-mail linked as their proxy e-mail; one without an e-mail has no way to sign in (needSignIn: give them a link with user_recovery_link). Pass the file as `state`; `pathMap` maps the source's folders to this server's for file-path refs. Always confirms with the dry-run report first.",
      },
      scope: "admin.write",
      input: MergeIn,
      tier: async (input: z.infer<typeof MergeIn>) => {
        const r = await merge(input, true);
        const created = r.people.filter((p) => p.match === "created").length;
        const n = Object.values(r.kinds).reduce((a, k) => a + k.new, 0);
        return {
          tier: 1,
          summary: `Merge ${r.people.length} people from ${r.source} (${created} new): ${n} changes.`,
          preview: { report: r, lines: mergeLines(r) },
        };
      },
      run: async (input: z.infer<typeof MergeIn>) => merge(input, false),
    },
  ],
});
