// Repackaging a Blu-ray disc image (spec.md "Disc images"): checks up front, a worker job that writes the MKV into the
// cache, then the copy next to the image. One server job (`disc.repack`) per image leads both, so its row is the
// state, a restart goes on where it stopped, and only one runs at a time. The image itself is only ever read.
import { constants } from "node:fs";
import { access, chmod, chown, open, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { type Audit, defineActivity } from "@catodi/audit";
import type { health as contract } from "@catodi/contract";
import { type Files, scanErrors, type Version } from "@catodi/files";
import { type Jobs, job } from "@catodi/jobs";
import { defineError, type JobHandler, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { outputDir, REPACKED, type RepackSpec } from "@catodi/transcode";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { type DiscTitle, readDisc } from "./disc.ts";

export const REPACK = "disc.repack";
/** The worker's half. */
const MAKE = "transcode.repack";
const live = (j: { state: string }) => j.state === "queued" || j.state === "running";
const CHUNK = 8 * 1024 ** 2;
/** The copy is written out this often: a film's worth of unwritten data would hold up everything else on the disk. */
const SYNC_EVERY = 256 * 1024 ** 2;
/** Kept free on both disks beyond the file. */
const SPARE = 1024 ** 3;

export const repackErrors = {
  choose: defineError({
    code: "disc.choose",
    status: 409,
    title: "This disc has more than one film of about the same length. Choose the playlist to make a file from.",
  }),
  exists: defineError({
    code: "disc.exists",
    status: 409,
    title: "There is already an .mkv file with this name next to the disc image. Catodi never overwrites a file.",
  }),
  noSpace: defineError({
    code: "disc.no-space",
    status: 409,
    title:
      "There is not enough free space. The new file is about as large as the film on the disc, and it needs that space twice for a while: on the disk with the cache and on the one with the disc image.",
  }),
  noWorker: defineError({
    code: "disc.no-worker",
    status: 409,
    title: "No worker next to the server can do this now. Start or update the worker of the server's compose file.",
  }),
};

export const repackActivity = {
  started: defineActivity("disc.repack-started", z.object({})),
  cancelled: defineActivity("disc.repack-cancelled", z.object({})),
};

export type DiscRepack = z.infer<typeof contract.DiscRepack>;
type Payload = { fileId: string; path: string; film: DiscTitle };

export const isDisc = (path: string) => /\.iso$/i.test(path);
const targetOf = (iso: string) => `${iso.slice(0, -extname(iso).length)}.mkv`;
/** Our own ending: `.part` may be a download someone else is making. */
const partOf = (iso: string) => `${targetOf(iso)}.catodi-part`;
const there = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );
const codeOf = (err: unknown) => {
  if (err instanceof Problem) return err.def.code;
  const code = (err as { code?: string } | null)?.code ?? "";
  if (code === "ENOSPC" || code === "EDQUOT") return repackErrors.noSpace.code;
  if (/^(EROFS|EACCES|EPERM)$/.test(code)) return scanErrors.readOnly.code;
  return /^[a-z]+\.[a-z-]+$/.test(code) ? code : "disc.failed";
};

export function createRepack(deps: {
  db: Db;
  jobs: Pick<Jobs, "enqueue" | "cancel" | "row">;
  audit: Pick<Audit, "record">;
  files: Pick<Files, "version" | "rescanFolder">;
  workers: () => Promise<{ sameHost: boolean; stale: boolean; capabilities: { kinds: string[] } }[]>;
  /** video.playback: the file on disk, and whether someone plays (the copy waits, as background jobs do). */
  playback: { path(v: Version): Promise<string>; playing(): Promise<boolean> };
  cache: string;
  /** How often the lead looks at the worker's job. */
  pollMs?: number;
  /** Free bytes and the device of a folder's disk; tests set them. */
  disk?: (path: string) => Promise<{ free: number; dev: number }>;
}) {
  const { db, jobs } = deps;
  const pollMs = deps.pollMs ?? 1000;
  const disk =
    deps.disk ??
    (async (path) => {
      const [fs, s] = await Promise.all([statfs(path), stat(path)]);
      return { free: fs.bavail * fs.bsize, dev: s.dev };
    });
  const wait = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(t);
        reject(signal.reason);
      };
      const t = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, ms);
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });

  /** The disc image behind a file ID. */
  async function imageOf(fileId: string): Promise<string> {
    const v = await deps.files.version(fileId);
    if (!v || !isDisc(v.path)) throw new Problem(scanErrors.fileNotFound, { id: fileId });
    return deps.playback.path(v);
  }

  const lastJob = async (kind: string, fileId: string) =>
    (
      await db.db
        .select()
        .from(job)
        .where(and(eq(job.kind, kind), eq(job.dedupeKey, fileId)))
        .orderBy(desc(job.id))
        .limit(1)
    )[0];

  /** Where an image's repackaging stands: its last job, and what lies next to it. */
  async function state(fileId: string, iso?: string): Promise<DiscRepack> {
    const path = iso ?? (await imageOf(fileId));
    const last = await lastJob(REPACK, fileId);
    const p = last?.progress;
    if (last && live(last)) {
      // The job's own progress comes with its heartbeats: until the first one, the worker's half says it started.
      const made = last.state === "running" ? await lastJob(MAKE, fileId) : undefined;
      const running = p || (made && made.createdAt >= last.createdAt && made.state !== "queued");
      return running
        ? { state: "running", progress: p ? Math.min(1, p.done / p.total) : 0, code: null }
        : { state: "waiting", progress: null, code: null };
    }
    if (await there(targetOf(path))) return { state: "done", progress: null, code: null };
    const writable = await access(dirname(path), constants.W_OK).then(
      () => true,
      () => false,
    );
    if (!writable) return { state: "read-only", progress: null, code: scanErrors.readOnly.code };
    if (last?.state === "failed") return { state: "failed", progress: null, code: last.error };
    return { state: "offer", progress: null, code: null };
  }

  /** The films on the disc, once nothing stands in the way of repackaging it. */
  async function look(fileId: string): Promise<{ path: string; films: DiscTitle[] }> {
    const path = await imageOf(fileId);
    if (await there(targetOf(path))) throw new Problem(repackErrors.exists);
    try {
      // A real write: what a mount or its rights say is not always what they do.
      const probe = `${targetOf(path)}.catodi-try`;
      await writeFile(probe, "");
      await rm(probe);
    } catch (err) {
      throw codeOf(err) === scanErrors.readOnly.code ? new Problem(scanErrors.readOnly) : err;
    }
    if (!(await deps.workers()).some((w) => w.sameHost && !w.stale && w.capabilities.kinds.includes("repack")))
      throw new Problem(repackErrors.noWorker);
    return { path, films: await readDisc(path) };
  }

  /** The film to make: the asked playlist, or the only one there is; with room for it on both disks. */
  async function choose(fileId: string, playlist?: number): Promise<Payload> {
    const { path, films } = await look(fileId);
    const film = films.length === 1 && playlist === undefined ? films[0] : films.find((f) => f.playlist === playlist);
    if (!film) throw new Problem(repackErrors.choose, { playlists: films.map((f) => f.playlist) });
    const [cache, media] = await Promise.all([disk(deps.cache), disk(dirname(path))]);
    const need = film.bytes + SPARE;
    if (cache.dev === media.dev ? cache.free < need + film.bytes : Math.min(cache.free, media.free) < need)
      throw new Problem(repackErrors.noSpace, { needBytes: need, cacheFree: cache.free, mediaFree: media.free });
    return { fileId, path, film };
  }

  /** Every trace of an image's repackaging except the finished file: the worker's job and file, the half copy. */
  async function clean(p: Pick<Payload, "fileId" | "path">) {
    const made = await db.db
      .select({ id: job.id })
      .from(job)
      .where(and(eq(job.kind, MAKE), eq(job.dedupeKey, p.fileId)));
    for (const { id } of made) {
      await jobs.cancel(id);
      await rm(join(deps.cache, "jobs", id), { recursive: true, force: true });
    }
    await rm(partOf(p.path), { force: true }).catch(() => {}); // the folder turned read-only: nothing to delete there
  }

  /** The worker's file for this film, from an attempt the server's restart cut short, or a job making it. */
  async function make(p: Payload): Promise<string> {
    const last = await lastJob(MAKE, p.fileId);
    if (
      last?.state === "done" &&
      (last.payload as RepackSpec).playlist === p.film.playlist &&
      (await there(join(outputDir(deps.cache, last.id, last.attempt), REPACKED)))
    )
      return last.id;
    const { playlist, seconds, tracks } = p.film;
    const spec: RepackSpec = { kind: "repack", source: { path: p.path }, playlist, durationS: seconds, tracks };
    return (await jobs.enqueue(MAKE, spec, { dedupeKey: p.fileId })).id;
  }

  /**
   * Copies the finished file next to the image under a temporary name, then gives it its own: whole or not at all.
   * `mine` throws once the job is cancelled; it is asked before the rename, so a cancelled copy never gets its name.
   */
  async function place(
    made: string,
    iso: string,
    signal: AbortSignal,
    mine: () => Promise<void>,
    copied: (share: number) => void,
  ) {
    const part = partOf(iso);
    const [{ size }, image] = await Promise.all([stat(made), stat(iso)]);
    const from = await open(made, "r");
    try {
      const to = await open(part, "w");
      try {
        const buf = Buffer.allocUnsafe(CHUNK);
        let looked = 0;
        for (let at = 0, unsynced = 0; at < size; ) {
          signal.throwIfAborted();
          if (Date.now() - looked >= pollMs) {
            // Never against a film someone watches from the same disk.
            while (await deps.playback.playing()) await wait(pollMs, signal);
            await mine();
            looked = Date.now();
          }
          const { bytesRead } = await from.read(buf, 0, CHUNK, at);
          if (!bytesRead) throw new Error("the worker's file ends too early");
          for (let w = 0; w < bytesRead; ) w += (await to.write(buf, w, bytesRead - w)).bytesWritten;
          at += bytesRead;
          unsynced += bytesRead;
          if (unsynced >= SYNC_EVERY || at >= size) {
            await to.sync();
            unsynced = 0;
          }
          copied(at / size);
        }
      } finally {
        await to.close();
      }
    } finally {
      await from.close();
    }
    // Whoever may change the image may change the new file.
    await chown(part, image.uid, image.gid).catch(() => {});
    await chmod(part, image.mode & 0o777).catch(() => {});
    await mine();
    if (await there(targetOf(iso))) throw new Problem(repackErrors.exists);
    await rename(part, targetOf(iso));
  }

  /** The `disc.repack` job: the first half of its progress is the worker's, the second the copy. */
  const run: JobHandler = async (payload, ctx) => {
    const p = payload as Payload;
    const share = (done: number) => ctx.progress(Math.round(done * 100), 100);
    try {
      const id = await make(p);
      let row = await jobs.row(id);
      while (row && live(row)) {
        if (row.state === "running" && row.progress) share(row.progress.done / row.progress.total / 2);
        await wait(pollMs, ctx.signal);
        row = await jobs.row(id);
      }
      if (row?.state !== "done") throw Object.assign(new Error("not made"), { code: row?.error ?? "disc.failed" });
      const mine = async () => {
        if ((await jobs.row(ctx.id))?.state !== "running") throw new Error("cancelled");
      };
      const made = join(outputDir(deps.cache, id, row.attempt), REPACKED);
      await place(made, p.path, ctx.signal, mine, (copied) => share(0.5 + copied / 2));
      await clean(p);
      await deps.files.rescanFolder(dirname(p.path));
      return { file: basename(targetOf(p.path)) };
    } catch (err) {
      const last = await lastJob(REPACK, p.fileId);
      // The server stops: the worker goes on, and the next start takes its file.
      if (last?.state === "running" && ctx.signal.aborted) throw err;
      // Not when it was cancelled and asked for again: the job's files are the new one's.
      if (last?.id === ctx.id) await clean(p);
      // Cancelled: the runner learns it with its next heartbeat, and then leaves the row alone.
      if ((await jobs.row(ctx.id))?.state === "cancelled")
        while (!ctx.signal.aborted) await wait(pollMs, ctx.signal).catch(() => {});
      throw Object.assign(new Error(String(err)), { code: codeOf(err), retryable: false });
    }
  };

  return {
    state,
    choose,
    run,
    /** The films a person can choose from, the longest first (`choose` takes it when it is the only one). */
    films: async (fileId: string) => (await look(fileId)).films,

    /** Queues the repackaging; one already queued or running stays as it is. */
    async start(fileId: string, playlist: number | undefined, by: string): Promise<DiscRepack> {
      const now = await state(fileId);
      if (now.state === "waiting" || now.state === "running") return now;
      const p = await choose(fileId, playlist);
      await db.db.transaction(async (tx) => {
        const { created } = await jobs.enqueue(REPACK, p, { dedupeKey: fileId, tx });
        if (created) await deps.audit.record(tx, { kind: repackActivity.started, actor: by, subject: fileId });
      });
      return state(fileId, p.path);
    },

    /** Stops a queued or running repackaging and deletes what it made so far. */
    async cancel(fileId: string, by: string): Promise<DiscRepack> {
      const last = await lastJob(REPACK, fileId);
      if (last && live(last)) {
        await db.db.transaction(async (tx) => {
          if (await jobs.cancel(last.id, { tx }))
            await deps.audit.record(tx, { kind: repackActivity.cancelled, actor: by, subject: fileId });
        });
        await clean(last.payload as Payload);
      }
      return state(fileId);
    },

    /** Cache folders the LRU must leave: finished files still waiting to be copied. */
    async held(): Promise<string[]> {
      const rows = await db.db
        .select({ id: job.id })
        .from(job)
        .where(
          and(
            eq(job.kind, MAKE),
            inArray(
              job.dedupeKey,
              db.db
                .select({ key: job.dedupeKey })
                .from(job)
                .where(and(eq(job.kind, REPACK), inArray(job.state, ["queued", "running"]))),
            ),
          ),
        );
      return rows.map((r) => r.id);
    },
  };
}

export type Repack = ReturnType<typeof createRepack>;
