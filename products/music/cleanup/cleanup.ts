// music.cleanup (spec.md): what an admin or an agent does with the files of the music library. `plan` says what would
// happen, file by file; `start` queues exactly that plan as one job (`files.change`), which carries it out over
// core/files and moves what hung on a duplicate to the file that stays. The job holds its steps, so a restart goes on
// where it stopped.
import { createHash } from "node:crypto";
import { lstat, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { type Audit, defineActivity } from "@catodi/audit";
import type { cleanup as contract } from "@catodi/contract/music";
import { diskErrors, type Files, GRACE_MS, type Located, mediaFile, scanErrors } from "@catodi/files";
import { type Jobs, job, jobErrors } from "@catodi/jobs";
import { defineError, type JobHandler, kernelErrors, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { blocked, type Copy, type Differs, duplicates, type Group } from "../library/duplicates.ts";
import { album, track } from "../scan/schema.ts";

export const CHANGE = "files.change";
/** `start` answers with the finished change when it takes no longer than this, else with the running one. */
const ANSWER_MS = 2000;

const err409 = (code: string, title: string) => defineError({ code, status: 409, title });
export const cleanupErrors = {
  changed: err409(
    "files.plan-changed",
    "The files changed since this list was made. Look at the new one and confirm again.",
  ),
  nothing: err409("files.nothing-to-do", "There is no file to change."),
  keptGone: err409("files.kept-gone", "The file that should stay is gone or changed, so this one stays too."),
  failed: err409("files.change-failed", "This file could not be changed. The server's log says why."),
};
/** core.files says these for the video server; here the compose file and what people do are others. */
const own = {
  [scanErrors.readOnly.code]:
    "This music folder is mounted read-only, so Catodi Music cannot move files in it. To allow it, take :ro off the folder's line under catodi-music in compose.music.yaml and run docker compose -f compose.music.yaml up -d. User 1000 must be able to write to it, too.",
  [scanErrors.inUse.code]: "Someone is playing this song on a device or speaker. Try again when it is over.",
};
export const cleanupActivity = {
  changed: defineActivity(
    "files.changed",
    z.object({ action: z.enum(["trash", "restore", "purge"]), files: z.number(), failed: z.number() }),
  ),
};

export type Change = z.infer<typeof contract.FileChange>;
export type FilePlan = z.infer<typeof contract.FilePlan>;
export type FileChangeState = z.infer<typeof contract.FileChangeState>;
export type TrashAlbum = z.infer<typeof contract.TrashAlbum>;

/** `stays`: the copy that takes over what hangs on this file; it must be there when this one goes. */
type Step = Pick<Located, "id" | "libraryId" | "root" | "path" | "size"> & {
  stays?: { id: string; path: string; size: number };
};
type Work = { change: Change; by: string; name: string; total: number; steps: Step[] };
type Outcome = { done: number; failed: number; failures: { path: string; code: string }[] };

const uniq = <T>(xs: T[]) => [...new Set(xs)];
/** `fn` for each, a few at a time: hundreds of looks at a network disk one by one take a while. */
async function each<T>(xs: T[], fn: (x: T) => Promise<void>) {
  for (let i = 0; i < xs.length; i += 32) await Promise.all(xs.slice(i, i + 32).map(fn));
}
const pathOf = (c: Copy) => join(c.root, c.path);

export function createCleanup(deps: {
  db: Db;
  files: Pick<Files, "located" | "trash" | "restore" | "restorable" | "purge" | "clear">;
  jobs: Pick<Jobs, "enqueue" | "cancel" | "row">;
  events: Pick<Events, "emit">;
  audit: Pick<Audit, "record">;
  /** The tracks that play right now, on any device or speaker. */
  playing: () => Promise<string[]>;
  /** Moves what hangs on track `from` (its file was at `path`) to track `to`. */
  follow: (tx: Tx, from: { track: string; path: string }, to: string) => Promise<void>;
  /** After files went or came back: these albums' covers, and a placer run per library. */
  settle: (albums: string[], libraries: string[]) => Promise<void>;
  mediaRoot: string;
  log?: Logger;
  pollMs?: number;
}) {
  const { files, jobs } = deps;
  const d = deps.db.db;
  const pollMs = deps.pollMs ?? 200;
  const show = (path: string) => relative(resolve(deps.mediaRoot), path);

  async function inUse(fileIds: string[]): Promise<Set<string>> {
    const playing = await deps.playing();
    if (!playing.length) return new Set();
    const rows = await d.select({ file: track.fileId }).from(track).where(inArray(track.id, playing));
    const asked = new Set(fileIds);
    return new Set(rows.flatMap((r) => (asked.has(r.file) ? [r.file] : [])));
  }

  // --- The plan -----------------------------------------------------------------------------------------------

  /** In each group all files but one go: `keep` names that one, else the group's first when they are the same. */
  function goers(groups: Group[], keep: string[]): Step[] {
    return groups.flatMap((g) => {
      const stays = g.copies.find((c) => keep.includes(c.fileId)) ?? (g.differs.length ? undefined : g.copies[0]);
      if (!stays) return [];
      const at = { id: stays.fileId, path: pathOf(stays), size: stays.size };
      return g.copies
        .filter((c) => c !== stays)
        .map((c) => ({
          id: c.fileId,
          libraryId: c.libraryId,
          root: c.root,
          path: pathOf(c),
          size: c.size,
          stays: at,
        }));
    });
  }

  /** Everything `c` would do, before anything on the disk is looked at. */
  async function work(c: Change, by: string): Promise<Work & { left: Group[] }> {
    const made = (name: string, steps: Step[], left: Group[] = []) => ({
      change: c,
      by,
      name,
      total: steps.length,
      steps: steps.sort((a, b) => (a.path < b.path ? -1 : 1)),
      left,
    });
    const keep = c.keep ?? [];
    if (c.duplicates === "all") {
      const groups = await duplicates(deps.db);
      const same = groups.filter((g) => !g.differs.length);
      return made(
        "",
        goers(same, keep),
        groups.filter((g) => g.differs.length),
      );
    }
    if (c.duplicates) {
      const g = (await duplicates(deps.db)).find((x) => x.id === c.duplicates);
      if (!g) throw new Problem(cleanupErrors.changed);
      const steps = goers([g], keep);
      if (!steps.length || keep.some((id) => !g.copies.some((x) => x.fileId === id)))
        throw new Problem(kernelErrors.invalidInput, { field: "keep" });
      return made(g.copies[0]?.title ?? "", steps);
    }

    const trashed = c.action !== "trash";
    const which = c.album ? eq(track.albumId, c.album) : c.track ? eq(track.id, c.track) : undefined;
    const ids = which
      ? (
          await d
            .select({ id: mediaFile.id })
            .from(track)
            .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
            .where(and(which, trashed ? isNotNull(mediaFile.trashedAt) : isNull(mediaFile.trashedAt)))
        ).map((r) => r.id)
      : [c.file as string];
    const found = ids.length ? await files.located({ ids, trashed }) : [];
    if (!found.length) throw new Problem(c.file ? scanErrors.fileNotFound : cleanupErrors.nothing, { id: c.file });
    const steps = found.map(({ id, libraryId, root, path, size }): Step => ({ id, libraryId, root, path, size }));
    // A single file that has a double: the song stays in its album, and keeps its likes and playlists.
    const [one] = steps;
    if (c.action === "trash" && !c.album && one) {
      const g = (await duplicates(deps.db)).find((x) => !x.differs.length && x.copies.some((y) => y.fileId === one.id));
      const stays = g?.copies.find((x) => x.fileId !== one.id);
      if (stays) one.stays = { id: stays.fileId, path: pathOf(stays), size: stays.size };
    }
    const [al] = c.album ? await d.select({ title: album.title }).from(album).where(eq(album.id, c.album)) : [];
    return made(al?.title || basename(found[0]?.path ?? ""), steps);
  }

  const there = async (f: { path: string; size: number }) => {
    const st = await stat(f.path).catch(() => null);
    return st ? st.size === f.size : null;
  };

  /** What stands in the way, per file. */
  async function check(w: Work) {
    const problems = new Map<string, string>();
    let linked = 0;
    const roots = new Map(
      await Promise.all(uniq(w.steps.map((s) => s.root)).map(async (r) => [r, await blocked(r)] as const)),
    );
    const trash = w.change.action === "trash";
    const used = trash ? await inUse(w.steps.map((s) => s.id)) : new Set<string>();
    const kept = new Map<string, Promise<boolean | null>>();
    await each(w.steps, async (s) => {
      const bad = async () => {
        const code = roots.get(s.root);
        if (code) return code;
        if (w.change.action === "purge") return null;
        if (!trash)
          return files.restorable(s.id).then(
            () => null,
            (err) => codeOf(err, s.path),
          );
        if (used.has(s.id)) return scanErrors.inUse.code;
        const ok = await there(s);
        if (!ok) return ok === null ? scanErrors.fileNotFound.code : cleanupErrors.changed.code;
        if (s.stays) {
          if (!kept.has(s.stays.id)) kept.set(s.stays.id, there(s.stays));
          if (!(await kept.get(s.stays.id))) return cleanupErrors.keptGone.code;
        }
        return null;
      };
      const code = await bad();
      if (code) problems.set(s.id, code);
      else if (trash && ((await lstat(s.path).catch(() => null))?.nlink ?? 1) > 1) linked++;
    });
    return { problems, linked };
  }

  /** The error behind a plan's code. */
  const reason = (code: string | null) => {
    const def = [...Object.values(diskErrors), ...Object.values(scanErrors), ...Object.values(cleanupErrors)].find(
      (x) => x.code === code,
    );
    return new Problem(def ? { ...def, title: own[def.code] ?? def.title } : cleanupErrors.nothing);
  };

  const digest = (w: Work, problems: Map<string, string>) =>
    createHash("sha256")
      .update(JSON.stringify([w.change, w.steps, [...problems].sort()]))
      .digest("hex")
      .slice(0, 32);

  function codeOf(err: unknown, path: string): string {
    if (err instanceof Problem) return err.def.code;
    deps.log?.("error", "a file was not changed", { path, err });
    return cleanupErrors.failed.code;
  }

  async function plan(c: Change, page: { cursor?: string; limit: number }): Promise<FilePlan> {
    const w = await work(c, "");
    const { problems, linked } = await check(w);
    const go = w.steps.filter((s) => !problems.has(s.id));
    // What needs a look first, then by path.
    const rows = [...w.steps.filter((s) => problems.has(s.id)), ...go];
    const offset = Number(page.cursor ?? 0) || 0;
    const left: Record<Differs, number> = { length: 0, explicit: 0, version: 0, library: 0, edition: 0 };
    for (const g of w.left) left[g.differs[0] as Differs]++;
    return {
      id: digest(w, problems),
      files: go.length,
      bytes: go.reduce((n, s) => n + s.size, 0),
      problems: problems.size,
      code: go.length ? null : ([...problems.values()][0] ?? null),
      items: rows.slice(offset, offset + page.limit).map((s) => ({
        file: s.id,
        path: show(s.path),
        stays: s.stays ? show(s.stays.path) : null,
        bytes: s.size,
        code: problems.get(s.id) ?? null,
      })),
      nextCursor: rows.length > offset + page.limit ? String(offset + page.limit) : null,
      linked,
      left,
    };
  }

  // --- Carrying it out ----------------------------------------------------------------------------------------

  /** `planId`: only when it is still what that plan said. */
  async function start(c: Change, by: string, planId?: string): Promise<FileChangeState> {
    const { left: _, ...w } = await work(c, by);
    const { problems } = await check(w);
    const key = digest(w, problems);
    if (planId && key !== planId) throw new Problem(cleanupErrors.changed);
    const steps = w.steps.filter((s) => !problems.has(s.id));
    if (!steps.length) throw reason([...problems.values()][0] ?? null);
    const payload: Work = { ...w, steps, total: steps.length };
    const { id } = await jobs.enqueue(CHANGE, payload, { dedupeKey: key, priority: 0 });
    for (let waited = 0; waited < ANSWER_MS; waited += pollMs) {
      const s = await state(id);
      if (s.state !== "queued" && s.state !== "running") return s;
      await Bun.sleep(pollMs);
    }
    return state(id);
  }

  const rowOf = async (id: string) =>
    (
      await d
        .select({
          path: mediaFile.path,
          trashedAt: mediaFile.trashedAt,
          missingSince: mediaFile.missingSince,
          track: track.id,
        })
        .from(mediaFile)
        .leftJoin(track, eq(track.fileId, mediaFile.id))
        .where(eq(mediaFile.id, id))
    )[0];

  /** One file, looked at again right before. What an earlier attempt did already is done. */
  async function carry(w: Work, s: Step, signal: AbortSignal) {
    const now = await rowOf(s.id);
    const o = { quiet: true, signal };
    if (w.change.action === "purge") {
      if (now) await files.purge(s.id, w.by, o);
      return;
    }
    if (w.change.action === "restore") {
      if (!now || now.trashedAt) await files.restore(s.id, w.by, o);
      return;
    }
    const stays = s.stays && (await rowOf(s.stays.id));
    if (!now?.trashedAt) {
      // Never the last one: the copy that stays is known, where it was, and whole.
      if (
        s.stays &&
        (!stays?.track ||
          stays.trashedAt ||
          stays.missingSince ||
          stays.path !== s.stays.path ||
          !(await there(s.stays)))
      )
        throw new Problem(cleanupErrors.keptGone);
      if (now && (now.path !== s.path || (await there(s)) === false)) throw new Problem(cleanupErrors.changed);
      await files.trash(s.id, w.by, o);
    }
    const [from, to] = [now?.track, stays?.track];
    if (from && to) await d.transaction((tx) => deps.follow(tx, { track: from, path: s.path }, to));
  }

  /** The folders the files left: with what a cover or a log still says in them they go along, up to the library's. */
  async function clear(done: Step[]) {
    const last = new Map(done.map((s) => [dirname(s.path), s]));
    for (const [from, s] of last)
      for (let dir = from; dir.startsWith(`${s.root}/`); dir = dirname(dir)) {
        // A look in the database spares a walk through an artist's whole folder.
        const [other] = await d
          .select({ id: mediaFile.id })
          .from(mediaFile)
          .where(and(sql`starts_with(${mediaFile.path}, ${`${dir}/`})`, isNull(mediaFile.trashedAt)))
          .limit(1);
        if (other) break;
        await files
          .clear(s.libraryId, dir, { trashed: s.id })
          .catch((err) => deps.log?.("warn", "what a folder still holds stays", { dir, err }));
      }
  }

  const run: JobHandler = async (payload, ctx) => {
    const w = payload as Work;
    const failures: Outcome["failures"] = [];
    const done: Step[] = [];
    let failed = 0;
    for (const s of w.steps) {
      if (ctx.signal.aborted) break;
      try {
        await carry(w, s, ctx.signal);
        done.push(s);
      } catch (err) {
        if (ctx.signal.aborted) break;
        failed++;
        if (failures.length < 50) failures.push({ path: show(s.path), code: codeOf(err, s.path) });
      }
      ctx.progress(done.length + failed, w.total);
    }
    // The server stops: the next start goes on here. Cancelled: what is done is done, and everyone has to know.
    if (ctx.signal.aborted && (await jobs.row(ctx.id))?.state !== "cancelled") throw ctx.signal.reason;
    const { action } = w.change;
    if (action === "trash") await clear(done);
    const libraries = uniq(done.map((s) => s.libraryId));
    const albums = done.length
      ? await d
          .selectDistinct({ id: track.albumId })
          .from(track)
          .where(
            inArray(
              track.fileId,
              done.flatMap((s) => [s.id, ...(s.stays ? [s.stays.id] : [])]),
            ),
          )
      : [];
    await deps.settle(
      albums.map((a) => a.id),
      libraries,
    );
    await d.transaction(async (tx) => {
      await deps.audit.record(tx, {
        kind: cleanupActivity.changed,
        actor: w.by,
        subject: w.change.file ?? w.change.track ?? w.change.album,
        params: { action, files: done.length, failed },
      });
      for (const subject of libraries)
        for (const type of ["library.changed", "music-library.changed"])
          await deps.events.emit(tx, { type, subject, audience: "everyone" });
    });
    ctx.signal.throwIfAborted();
    return { done: done.length, failed, failures } satisfies Outcome;
  };

  // --- How it goes --------------------------------------------------------------------------------------------

  const columns = {
    id: job.id,
    state: job.state,
    progress: job.progress,
    result: job.result,
    error: job.error,
    createdAt: job.createdAt,
    /** Without the steps: a whole library's duplicates are hundreds. */
    work: sql<Omit<Work, "steps">>`${job.payload} - 'steps'`,
  };
  function out(r: {
    id: string;
    state: FileChangeState["state"];
    progress: { done: number; total: number } | null;
    result: unknown;
    error: string | null;
    createdAt: Date;
    work: Omit<Work, "steps">;
  }): FileChangeState {
    const end = r.state === "done" ? (r.result as Outcome) : null;
    const share = end ? 1 : r.progress ? Math.min(1, r.progress.done / r.progress.total) : 0;
    return {
      id: r.id,
      action: r.work.change.action,
      name: r.work.name,
      state: r.state,
      progress: share,
      done: end?.done ?? r.progress?.done ?? 0,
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

    /** The trash by album, the next purge first; a file without a track is a row of its own. `cursor` is an offset. */
    async trash(q: { cursor?: string; limit: number }): Promise<{ items: TrashAlbum[]; nextCursor: string | null }> {
      const offset = Number(q.cursor ?? 0) || 0;
      const rows = [
        ...(await d.execute(sql`select a.id as album, a.title as name,
            coalesce((select string_agg(r.name, ', ' order by x.position) from album_artist x
              join artist r on r.id = x.artist_id where x.album_id = a.id), '') as artist,
            array_agg(f.id order by t.disc_number, t.track_number, f.path) as ids,
            (extract(epoch from min(f.trashed_at)) * 1000)::float8 as at
          from media_file f left join track t on t.file_id = f.id left join album a on a.id = t.album_id
          where f.trashed_at is not null
          group by a.id, case when a.id is null then f.id end
          order by min(f.trashed_at), min(f.id) limit ${q.limit + 1} offset ${offset}`)),
      ] as { album: string | null; name: string | null; artist: string; ids: string[]; at: number }[];
      const page = rows.slice(0, q.limit);
      const ids = page.flatMap((r) => r.ids);
      const at = new Map((ids.length ? await files.located({ ids, trashed: true }) : []).map((f) => [f.id, f]));
      const titles = new Map(
        ids.length
          ? (await d.select({ f: track.fileId, t: track.title }).from(track).where(inArray(track.fileId, ids))).map(
              (r) => [r.f, r.t],
            )
          : [],
      );
      return {
        items: page.flatMap((r) => {
          // A file whose folder left the library cannot come back; the daily purge waits for the folder, too.
          const found = r.ids.flatMap((id) => at.get(id) ?? []);
          const [first] = found;
          if (!first) return [];
          return {
            album: r.album as TrashAlbum["album"],
            name: r.name || basename(first.path),
            artist: r.artist,
            files: found.map((f) => ({
              file: f.id,
              title: titles.get(f.id) ?? basename(f.path),
              path: f.path.slice(f.root.length + 1),
              bytes: f.size,
            })),
            bytes: found.reduce((n, f) => n + f.size, 0),
            trashedAt: new Date(r.at).toISOString(),
            purgeAt: new Date(r.at + GRACE_MS).toISOString(),
          };
        }),
        nextCursor: rows.length > q.limit ? String(offset + q.limit) : null,
      };
    },
  };
}

export type Cleanup = ReturnType<typeof createCleanup>;
