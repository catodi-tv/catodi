// Jobs (architecture §4, §12): a Postgres queue that both the server process and transcode workers claim from.
// Claims use FOR UPDATE SKIP LOCKED; every claim starts a new attempt whose number fences later calls. See spec.md.
import { type Audit, auditModule, defineActivity } from "@catodi/audit";
import { jobs as contract } from "@catodi/contract";
import { idPattern, newId } from "@catodi/ids";
import { defineError, defineModule, type JobDef, type Logger, Problem } from "@catodi/kernel";
import { type Db, dbModule } from "@catodi/kernel/db";
import { type Events, eventsModule, type Tx } from "@catodi/kernel/events";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, desc, eq, gte, inArray, lt, lte, max, not, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { type JobRow, job, jobState } from "./schema.ts";

export { type JobRow, job, jobState } from "./schema.ts";

export const DEFAULT_LEASE_MS = 60_000;
export const DEFAULT_MAX_ATTEMPTS = 3;
/** Priorities from here up are background work: a claim with `below` (core.workers, while someone plays) skips them. */
export const BACKGROUND = 20;
/** Ended jobs are deleted after this. */
export const KEEP_ENDED_MS = 30 * 24 * 3600_000;
const TICK_MS = 5_000;
/** Free releases per job (`release`): a worker that keeps giving a job back never spins it for ever. */
const RELEASES = 3;
const SCHEDULE = "schedule";
const CODE = /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/;

export const jobErrors = {
  notFound: defineError({ code: "job.not-found", status: 404, title: "There is no such job." }),
  attemptStale: defineError({
    code: "job.attempt-stale",
    status: 409,
    title: "This attempt no longer holds the job: its lease expired and it was claimed again, or it ended.",
  }),
};

export type Claim = { id: string; kind: string; payload: unknown; attempt: number; leaseUntil: Date };
export type Job = Pick<
  JobRow,
  | "id"
  | "kind"
  | "state"
  | "attempt"
  | "maxAttempts"
  | "progress"
  | "error"
  | "runAt"
  | "createdAt"
  | "startedAt"
  | "finishedAt"
>;

/** Wait before retry n+1: 30 s, 1 min, 2 min, … at most 1 h. */
export const backoffMs = (attempt: number) => Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 3600_000);

export type Jobs = ReturnType<typeof createJobs>;

export function createJobs(deps: {
  db: Db;
  events: Pick<Events, "emit" | "onEvent">;
  log: Logger;
  kinds: ReadonlyMap<string, JobDef>;
  now?: () => number;
}) {
  const { db, events, log, kinds } = deps;
  const now = deps.now ?? Date.now;
  const at = (plusMs = 0) => new Date(now() + plusMs);
  const def = (kind: string) => {
    const d = kinds.get(kind);
    if (!d) throw new Error(`job kind "${kind}" is not declared by any enabled module`);
    return d;
  };
  const tx = <T>(given: Tx | undefined, fn: (t: Tx) => Promise<T>) =>
    given ? fn(given) : (db.db.transaction((t) => fn(t)) as Promise<T>);
  /** Claim order across kinds: the job's own `priority`, else its kind's (default 1), then age. A hurried job (`hurry`:
   *  its `run_at` is before its `created_at`, which nothing else writes) ranks at most 1, so it waits only for live
   *  streams. */
  const rank = (ks: string[]) => {
    const p = sql`coalesce(${job.priority}, case ${job.kind} ${sql.join(
      ks.map((k) => sql`when ${k} then ${kinds.get(k)?.priority ?? 1}::int`),
      sql` `,
    )} else 1 end)`;
    return sql`case when ${job.runAt} < ${job.createdAt} then least(${p}, 1) else ${p} end`;
  };
  /** Before every queued job not hurried itself and before the job's own creation: first in line, behind the jobs
   *  hurried earlier (they keep their older `run_at`). LEAST skips an empty subquery's null. */
  const first = () =>
    sql`least(${at().toISOString()}::timestamptz, ${job.createdAt} - interval '1 millisecond',
      (select min(q.run_at) - interval '1 millisecond' from job q where q.state = 'queued' and q.run_at >= q.created_at))`;
  /** Kinds whose result may be known before a worker runs them (`answerFrom`). */
  const answers = new Map<string, (payload: unknown, id: string) => Promise<unknown>>();
  /** Not a failed job that a later one with its kind and dedupe key made good: that is history, not a problem. */
  // Joined to one row per key: a job of every minute has 43,000 done ones, and each failed one met them all (minutes).
  const standing = sql`(${job.state} <> 'failed' or ${job.id} not in (select f.id from job f
    join (select kind, dedupe_key, max(created_at) as at from job where state = 'done' group by kind, dedupe_key) n
      on n.kind = f.kind and n.dedupe_key = f.dedupe_key and n.at > f.created_at
    where f.state = 'failed'))`;
  const emit = (t: Tx, type: string, id: string, data: unknown) =>
    events.emit(t, { type, subject: id, audience: "admins", data });

  /** The row as the current attempt sees it; throws 404 or 409 when the attempt no longer holds it. */
  async function held(t: Tx, id: string, attempt: number): Promise<JobRow> {
    const [row] = await t.select().from(job).where(eq(job.id, id)).for("update");
    if (!row) throw new Problem(jobErrors.notFound, { id });
    if (row.attempt !== attempt || row.state !== "running") throw new Problem(jobErrors.attemptStale, { id, attempt });
    return row;
  }

  /** Releases per job (`release`): past `RELEASES` one costs an attempt like any other. */
  const released = new Map<string, number>();

  async function finish(t: Tx, id: string, state: "done" | "failed" | "cancelled", extra: Partial<JobRow> = {}) {
    released.delete(id);
    await t
      .update(job)
      .set({ state, finishedAt: at(), leaseUntil: null, ...extra })
      .where(eq(job.id, id));
    await emit(t, "job.finished", id, { state, ...(extra.error ? { error: extra.error } : {}) });
  }

  const api = {
    /**
     * Queues a job, in `opts.tx` when given so it commits with the caller's change. With a `dedupeKey`, a queued or
     * running job of the same kind and key is returned instead (`created: false`). `priority` orders this job instead
     * of its kind's priority.
     */
    async enqueue(
      kind: string,
      payload: unknown = null,
      opts: { dedupeKey?: string; runAt?: Date; tx?: Tx; priority?: number } = {},
    ): Promise<{ id: string; created: boolean }> {
      const d = def(kind);
      const answer = answers.get(kind);
      if (answer) {
        const id = newId("jb", now());
        const result = await answer(payload, id).catch((err) => log("warn", "job answer failed", { kind, err }));
        if (result !== undefined)
          return tx(opts.tx, async (t) => {
            const done = at();
            await t.insert(job).values({
              id,
              kind,
              payload: payload ?? null,
              dedupeKey: opts.dedupeKey ?? null,
              state: "done",
              runAt: done,
              maxAttempts: d.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
              result,
              createdAt: done,
              startedAt: done,
              finishedAt: done,
            });
            await emit(t, "job.finished", id, { state: "done" });
            return { id, created: true };
          });
      }
      return tx(opts.tx, async (t) => {
        for (let i = 0; i < 3; i++) {
          // One instant for both: a runAt before createdAt marks a hurried job (`rank`), and two clock reads a
          // millisecond apart made a fresh background job jump the queue (and past `below` while someone plays).
          const t0 = at();
          const id = newId("jb", t0.getTime());
          const [made] = await t
            .insert(job)
            .values({
              id,
              kind,
              payload: payload ?? null,
              dedupeKey: opts.dedupeKey ?? null,
              runAt: opts.runAt ?? t0,
              priority: opts.priority ?? null,
              maxAttempts: d.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
              createdAt: t0,
            })
            .onConflictDoNothing()
            .returning({ id: job.id });
          if (made) {
            await emit(t, "job.queued", id, { kind });
            return { id, created: true };
          }
          const [same] = await t
            .select({ id: job.id })
            .from(job)
            .where(
              and(
                eq(job.kind, kind),
                eq(job.dedupeKey, opts.dedupeKey ?? ""),
                inArray(job.state, ["queued", "running"]),
              ),
            );
          if (same) return { id: same.id, created: false };
          // The other job ended between the insert and the select: try again.
        }
        throw new Error(`enqueue ${kind}: dedupe key kept conflicting`);
      });
    },

    /**
     * Claims the oldest due job of `kinds` that has room under its concurrency, or one whose lease expired, and starts
     * a new attempt. Null when nothing is due.
     */
    async claim(opts: {
      kinds: string[];
      by: string;
      /** Kinds pinned to one claimer: their jobs carry the claimer's ID as dedupe key, and only it claims them. */
      pinned?: string[];
      /**
       * The full list of jobs the claimer still runs: never failed or claimed again for it, however long their lease
       * has expired (a stalled worker whose claim waited through the stall); its next heartbeat renews the lease. Any
       * other running job claimed by it is one it lost (a claim answer it gave up on, a restart): handed back to it at
       * once as a new attempt instead of waiting out the lease. Omitted: no such list (the server's own runner).
       */
      holding?: string[];
      /** Only jobs that rank below this (`rank`: a hurried job ranks at most 1, so it always may). */
      below?: number;
      /** Only jobs whose row passes this filter (what the claimer can run, from its capabilities); not its lost ones. */
      fits?: SQL;
    }): Promise<Claim | null> {
      const wanted = opts.kinds.filter((k) => kinds.has(k));
      if (!wanted.length) return null;
      const listed = opts.holding?.length ? inArray(job.id, opts.holding) : undefined;
      const mine = listed ? not(and(listed, eq(job.claimedBy, opts.by)) as SQL) : undefined;
      const lost = opts.holding ? and(eq(job.claimedBy, opts.by), listed ? not(listed) : undefined) : undefined;
      return db.db.transaction(async (t) => {
        const t0 = at();
        // Kinds with a cap: one claimer at a time per kind. Taken first and sorted, so every path locks kinds before
        // the events lock that emit takes; otherwise a dead-lease emit here could deadlock with another claimer.
        const capped = wanted.filter((k) => Number.isFinite(kinds.get(k)?.concurrency ?? 1)).sort();
        for (const k of capped) await t.execute(sql`select pg_advisory_xact_lock(hashtext(${`catodi.jobs:${k}`}))`);
        // A lost attempt (a restart) on the last one fails: a job that kills its worker never loops for ever. Before the
        // expired leases: the claimer says it lost the job, so a restart slower than the lease is still `job.lost`.
        const gone = lost
          ? await t
              .update(job)
              .set({ state: "failed", error: "job.lost", finishedAt: t0, leaseUntil: null })
              .where(
                and(
                  inArray(job.kind, wanted),
                  eq(job.state, "running"),
                  sql`${job.attempt} >= ${job.maxAttempts}`,
                  lost,
                ),
              )
              .returning({ id: job.id })
          : [];
        for (const { id } of gone) {
          log("warn", "job failed: lost by its claimer on its last attempt", { jobId: id, by: opts.by });
          await emit(t, "job.finished", id, { state: "failed", error: "job.lost" });
        }

        // Other expired leases with no attempts left fail here instead of being claimed again.
        const dead = await t
          .update(job)
          .set({ state: "failed", error: "job.lease-expired", finishedAt: t0, leaseUntil: null })
          .where(
            and(
              inArray(job.kind, wanted),
              eq(job.state, "running"),
              lt(job.leaseUntil, t0),
              sql`${job.attempt} >= ${job.maxAttempts}`,
              mine,
            ),
          )
          .returning({ id: job.id });
        for (const { id } of dead) {
          log("warn", "job failed: lease expired on its last attempt", { jobId: id });
          await emit(t, "job.finished", id, { state: "failed", error: "job.lease-expired" });
        }
        const busy = capped.length
          ? await t
              .select({ kind: job.kind, n: sql<number>`count(*)::int` })
              .from(job)
              .where(and(inArray(job.kind, capped), eq(job.state, "running"), gte(job.leaseUntil, t0)))
              .groupBy(job.kind)
          : [];
        const open = wanted.filter((k) => {
          const cap = kinds.get(k)?.concurrency ?? 1;
          return (busy.find((b) => b.kind === k)?.n ?? 0) < cap;
        });
        if (!open.length) return null;

        const [row] = await t
          .select()
          .from(job)
          .where(
            and(
              inArray(job.kind, open),
              or(
                and(eq(job.state, "queued"), lte(job.runAt, t0), opts.fits),
                and(eq(job.state, "running"), lt(job.leaseUntil, t0), mine, opts.fits),
                // Its own lost job comes back whatever `fits` says: a worker restarted with a fast probe (h264 only)
                // ran it a moment ago on the same machine, and nobody else may take it before the lease runs out.
                lost ? and(eq(job.state, "running"), lost) : undefined,
              ),
              opts.pinned?.length ? or(notInArray(job.kind, opts.pinned), eq(job.dedupeKey, opts.by)) : undefined,
              opts.below === undefined ? undefined : sql`${rank(open)} < ${opts.below}`,
            ),
          )
          .orderBy(rank(open), job.runAt, job.id)
          .limit(1)
          .for("update", { skipLocked: true });
        if (!row) return null;
        const leaseUntil = new Date(t0.getTime() + (kinds.get(row.kind)?.leaseMs ?? DEFAULT_LEASE_MS));
        const attempt = row.attempt + 1;
        // A running job claimed again: why its attempt ended, so a log reader can tell an attempt 2 from a retry.
        if (row.state === "running")
          log("info", "job claimed again", {
            jobId: row.id,
            kind: row.kind,
            attempt,
            reason: row.leaseUntil && row.leaseUntil < t0 ? "lease-expired" : "lost by its claimer",
            from: row.claimedBy,
            by: opts.by,
          });
        await t
          .update(job)
          .set({ state: "running", attempt, leaseUntil, claimedBy: opts.by, startedAt: t0, progress: null })
          .where(eq(job.id, row.id));
        await emit(t, "job.started", row.id, { kind: row.kind, attempt });
        return { id: row.id, kind: row.kind, payload: row.payload, attempt, leaseUntil };
      });
    },

    /**
     * Gives back an attempt that never reached its claimer (the long poll was aborted while it claimed): queued again
     * in its place, and the attempt does not count against the retry budget (the number still grows: it fences).
     * Only `RELEASES` times per job: after that a release costs the attempt, and on the last one fails as `job.lost`.
     */
    async release(id: string, attempt: number) {
      await db.db.transaction(async (t) => {
        const row = await held(t, id, attempt);
        // ponytail: counted in this process only (a restart forgets); enough to stop a worker spinning a job.
        const n = (released.get(id) ?? 0) + 1;
        released.set(id, n);
        const free = n <= RELEASES;
        if (!free && row.attempt >= row.maxAttempts) return finish(t, id, "failed", { error: "job.lost" });
        await t
          .update(job)
          .set({ state: "queued", leaseUntil: null, claimedBy: null, maxAttempts: row.maxAttempts + (free ? 1 : 0) })
          .where(eq(job.id, id));
        await emit(t, "job.queued", id, { kind: row.kind, attempt });
      });
    },

    /** Extends the lease and records progress. `cancel: true` tells the attempt to stop. */
    async heartbeat(
      id: string,
      attempt: number,
      progress?: { done: number; total: number },
    ): Promise<{ leaseUntil: Date; cancel: boolean }> {
      return db.db.transaction(async (t) => {
        const [row] = await t.select().from(job).where(eq(job.id, id)).for("update");
        if (row?.state === "cancelled" && row.attempt === attempt) return { leaseUntil: at(), cancel: true };
        const r = await held(t, id, attempt);
        const leaseUntil = at(kinds.get(r.kind)?.leaseMs ?? DEFAULT_LEASE_MS);
        await t
          .update(job)
          .set({ leaseUntil, ...(progress ? { progress } : {}) })
          .where(eq(job.id, id));
        if (progress) await emit(t, "job.progressed", id, progress);
        return { leaseUntil, cancel: false };
      });
    },

    async complete(id: string, attempt: number, result: unknown = null) {
      await db.db.transaction(async (t) => {
        await held(t, id, attempt);
        await finish(t, id, "done", { result, error: null });
      });
    },

    /**
     * A retryable failure with attempts left is queued again after `backoffMs`; otherwise the job fails. A worker that
     * stopped says nothing about the job: it is queued again at once (someone may be watching it).
     */
    async fail(id: string, attempt: number, f: { code: string; retryable: boolean }) {
      const code = CODE.test(f.code) ? f.code : "job.failed";
      await db.db.transaction(async (t) => {
        const row = await held(t, id, attempt);
        if (!f.retryable || row.attempt >= row.maxAttempts) return finish(t, id, "failed", { error: code });
        await t
          .update(job)
          .set({
            state: "queued",
            error: code,
            leaseUntil: null,
            runAt: at(code === "worker.stopping" ? 0 : backoffMs(row.attempt)),
          })
          .where(eq(job.id, id));
        await emit(t, "job.queued", id, { kind: row.kind, attempt: row.attempt, error: code });
      });
    },

    /** Cancels a queued or running job; a running attempt learns it at its next heartbeat. False when it had ended. */
    async cancel(id: string, opts: { tx?: Tx } = {}): Promise<boolean> {
      return tx(opts.tx, async (t) => {
        const [row] = await t.select().from(job).where(eq(job.id, id)).for("update");
        if (!row) throw new Problem(jobErrors.notFound, { id });
        if (row.state !== "queued" && row.state !== "running") return false;
        await finish(t, id, "cancelled");
        return true;
      });
    },

    /** A file has a new path: the jobs that wait or run read it there (a running one from its next attempt on). */
    async sourceMoved(t: Tx, from: string, to: string): Promise<void> {
      await t
        .update(job)
        .set({ payload: sql`jsonb_set(${job.payload}, '{source,path}', to_jsonb(${to}::text))` })
        .where(and(inArray(job.state, ["queued", "running"]), sql`${job.payload} #>> '{source,path}' = ${from}`));
    },

    /** Makes a queued job due now and first in line after live streams (`rank`). False when it is not queued. */
    async runNow(id: string, opts: { tx?: Tx } = {}): Promise<boolean> {
      const [row] = await (opts.tx ?? db.db)
        .update(job)
        .set({ runAt: first() })
        .where(and(eq(job.id, id), eq(job.state, "queued")))
        .returning({ id: job.id });
      return !!row;
    },

    /**
     * Queues a done or cancelled job again, due now: its next claim is a new attempt in a new folder (W14.10: a live
     * job whose ffmpeg reached the end of the file, then the player seeks back before where that run began; a live
     * job stopped after a long pause, then resumed), with `payload` in
     * place of the old one when given, and the kind's full retry budget from here (the attempt number only grows, it
     * fences old attempts; without the new budget a third seek back left a live job no retry for a worker restart).
     * False when the job is neither done nor cancelled.
     */
    async requeue(id: string, payload?: unknown): Promise<boolean> {
      return db.db.transaction(async (t) => {
        const [old] = await t.select({ kind: job.kind }).from(job).where(eq(job.id, id));
        if (!old) return false;
        const budget = kinds.get(old.kind)?.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
        const [row] = await t
          .update(job)
          .set({
            state: "queued",
            runAt: at(),
            finishedAt: null,
            result: null,
            maxAttempts: sql`${job.attempt} + ${budget}`,
            ...(payload === undefined ? {} : { payload }),
          })
          .where(and(eq(job.id, id), inArray(job.state, ["done", "cancelled"])))
          .returning({ kind: job.kind, attempt: job.attempt });
        if (row) await emit(t, "job.queued", id, { kind: row.kind, attempt: row.attempt });
        return !!row;
      });
    },

    /** `runNow` for every queued job with one of these dedupe keys, whatever its kind (Play: a file's analysis,
     *  W10.1). Returns how many moved. */
    async hurry(keys: string[]): Promise<number> {
      if (!keys.length) return 0;
      const rows = await db.db
        .update(job)
        .set({ runAt: first() })
        .where(and(inArray(job.dedupeKey, keys), eq(job.state, "queued")))
        .returning({ id: job.id });
      return rows.length;
    },

    /**
     * Lets `fn` answer a job of `kind` when it is queued (W10.1: the analysis cache). A result other than undefined
     * stores the job as done with it at once, attempt 0, and emits `job.finished`; no worker ever sees it. `fn` gets
     * the job's ID so it can lay out the job's outputs first. A throw is logged and the job queued as usual.
     */
    answerFrom(kind: string, fn: (payload: unknown, id: string) => Promise<unknown>) {
      answers.set(kind, fn);
    },

    async get(id: string): Promise<Job | null> {
      const [row] = await db.db.select().from(job).where(eq(job.id, id));
      return row ? view(row) : null;
    },

    /** The whole row (payload, result, holder) for the module that queued the job; never sent over the API. */
    async row(id: string): Promise<JobRow | null> {
      const [row] = await db.db.select().from(job).where(eq(job.id, id));
      return row ?? null;
    },

    /** Newest first, at most 100, `standing` only; `kind` is a kind or a kind prefix ending in a dot (`transcode.`). */
    async list(
      opts: { state?: (typeof jobState.enumValues)[number]; kind?: string; limit?: number } = {},
    ): Promise<Job[]> {
      const rows = await db.db
        .select()
        .from(job)
        .where(
          and(
            standing,
            opts.state ? eq(job.state, opts.state) : undefined,
            opts.kind?.endsWith(".") ? sql`starts_with(${job.kind}, ${opts.kind})` : undefined,
            opts.kind && !opts.kind.endsWith(".") ? eq(job.kind, opts.kind) : undefined,
          ),
        )
        .orderBy(desc(job.id))
        .limit(Math.min(opts.limit ?? 100, 100));
      return rows.map(view);
    },

    /**
     * What an admin wants to see: everything running, and of each kind the next queued job (`waiting`: how many
     * queue) and the one that ended last, newest first.
     */
    async overview(): Promise<(Job & { waiting?: number })[]> {
      const ended = inArray(job.state, ["done", "failed", "cancelled"]);
      const one = (which: SQL | undefined, ...order: (SQL | PgColumn)[]) =>
        db.db
          .selectDistinctOn([job.kind], { id: job.id })
          .from(job)
          .where(which)
          .orderBy(job.kind, ...order);
      const [rows, queued] = await Promise.all([
        db.db
          .select()
          .from(job)
          .where(
            or(
              eq(job.state, "running"),
              inArray(job.id, one(eq(job.state, "queued"), job.runAt, job.id)),
              inArray(job.id, one(ended, desc(job.finishedAt))),
            ),
          )
          .orderBy(desc(job.id)),
        db.db
          .select({ kind: job.kind, n: sql<number>`count(*)::int` })
          .from(job)
          .where(eq(job.state, "queued"))
          .groupBy(job.kind),
      ]);
      const waiting = new Map(queued.map((q) => [q.kind, q.n]));
      return rows.map((r) => (r.state === "queued" ? { ...view(r), waiting: waiting.get(r.kind) ?? 1 } : view(r)));
    },

    /** How many `standing` jobs of each kind are in each state (ended jobs are deleted after a while, so recent ones). */
    async summary() {
      const rows = await db.db
        .select({ kind: job.kind, state: job.state, n: sql<number>`count(*)::int` })
        .from(job)
        .where(standing)
        .groupBy(job.kind, job.state)
        .orderBy(job.kind);
      const out: Record<string, Partial<Record<Job["state"], number>>> = {};
      for (const r of rows) out[r.kind] = { ...out[r.kind], [r.state]: r.n };
      return out;
    },

    /** Queues the scheduled kinds that are due and deletes old ended jobs. */
    async tick() {
      // One read for every kind: one each (20 reads of the whole table every 5 s) kept Postgres busy all day.
      const runs = await db.db
        .select({ kind: job.kind, last: max(job.runAt) })
        .from(job)
        .where(eq(job.dedupeKey, SCHEDULE))
        .groupBy(job.kind);
      const lastOf = new Map(runs.map((r) => [r.kind, r.last]));
      for (const [kind, d] of kinds) {
        if (!d.everyMs) continue;
        const last = lastOf.get(kind);
        const next = last ? Math.max(now(), last.getTime() + d.everyMs) : now();
        await api.enqueue(kind, null, { dedupeKey: SCHEDULE, runAt: new Date(next) });
      }
      await db.db
        .delete(job)
        .where(and(inArray(job.state, ["done", "failed", "cancelled"]), lt(job.finishedAt, at(-KEEP_ENDED_MS))));
    },
  };

  // The in-process runner: claims the kinds that have a `run` and runs them, heartbeating each attempt.
  const handled = [...kinds].filter(([, d]) => d.run).map(([k]) => k);
  const running = new Map<string, { ctrl: AbortController; done: Promise<void> }>();
  let stopping = false;
  const stops: (() => void)[] = [];

  function launch(c: Claim) {
    const d = def(c.kind);
    const run = d.run;
    if (!run) return;
    const ctrl = new AbortController();
    let progress: { done: number; total: number } | undefined;
    const beat = setInterval(
      () =>
        api.heartbeat(c.id, c.attempt, progress).then(
          (r) => r.cancel && ctrl.abort(),
          () => ctrl.abort(),
        ),
      (d.leaseMs ?? DEFAULT_LEASE_MS) / 3,
    );
    beat.unref?.();
    const done = (async () => {
      try {
        const result = await run(c.payload, {
          id: c.id,
          attempt: c.attempt,
          log,
          signal: ctrl.signal,
          progress: (doneN, total) => {
            progress = { done: doneN, total };
          },
        });
        await api.complete(c.id, c.attempt, result ?? null);
      } catch (err) {
        if (ctrl.signal.aborted && !stopping) return; // cancelled or lost the lease: someone else owns it now.
        const e = err as { code?: unknown; retryable?: unknown } | null;
        const code = stopping ? "job.interrupted" : typeof e?.code === "string" ? e.code : "job.failed";
        if (!stopping) log("error", "job failed", { kind: c.kind, id: c.id, attempt: c.attempt, err });
        await api.fail(c.id, c.attempt, { code, retryable: stopping || e?.retryable !== false }).catch(() => {});
      } finally {
        clearInterval(beat);
        running.delete(c.id);
      }
    })();
    running.set(c.id, { ctrl, done });
  }

  let draining: Promise<void> | null = null;
  /** Asked for since the last look began: a job queued during it may have been missed, so look once more. */
  let again = false;
  return {
    ...api,
    /** Claims and starts every due job the server runs itself. Resolves when the started ones have finished. */
    async runDue(): Promise<void> {
      if (!handled.length || stopping) return;
      again = true;
      if (!draining)
        draining = (async () => {
          try {
            while (again && !stopping) {
              again = false;
              for (let c = await api.claim({ kinds: handled, by: "server" }); c; ) {
                launch(c);
                c = stopping ? null : await api.claim({ kinds: handled, by: "server" });
              }
            }
          } finally {
            draining = null;
          }
        })();
      await draining;
      await Promise.all([...running.values()].map((r) => r.done));
    },
    /** Ticks every 5 s and runs jobs as soon as one is queued (after its commit). */
    start() {
      stopping = false;
      const go = () =>
        api
          .tick()
          .then(() => this.runDue())
          .catch((err) => log("error", "job tick failed", { err }));
      const t = setInterval(go, TICK_MS);
      t.unref?.();
      stops.push(() => clearInterval(t));
      stops.push(
        events.onEvent((e) => {
          if (e.type === "job.queued" || e.type === "job.finished") void this.runDue().catch(() => {});
        }) as () => void,
      );
      void go();
    },
    /** Stops claiming, aborts running attempts (they fail as retryable `job.interrupted`) and waits for them. */
    async stop() {
      stopping = true;
      for (const s of stops.splice(0)) s();
      await draining?.catch(() => {}); // a claim under way still starts its job: abort that one too
      for (const r of running.values()) r.ctrl.abort();
      await Promise.all([...running.values()].map((r) => r.done));
    },
  };
}

const view = (r: JobRow): Job => ({
  id: r.id,
  kind: r.kind,
  state: r.state,
  attempt: r.attempt,
  maxAttempts: r.maxAttempts,
  progress: r.progress,
  error: r.error,
  runAt: r.runAt,
  createdAt: r.createdAt,
  startedAt: r.startedAt,
  finishedAt: r.finishedAt,
});

/** The JSON shape of a job (contract `Job`). */
export const wireJob = <J extends Job>(j: J) => ({
  ...j,
  runAt: j.runAt.toISOString(),
  createdAt: j.createdAt.toISOString(),
  startedAt: j.startedAt?.toISOString() ?? null,
  finishedAt: j.finishedAt?.toISOString() ?? null,
});

export const jobActivity = {
  ranNow: defineActivity("job.run-now", z.object({})),
  cancelled: defineActivity("job.cancelled", z.object({})),
};

// The admin routes and tools need the started handles; the latest boot wins (one server per process).
let admin: { jobs: Jobs; db: Db; audit: Audit } | undefined;
const started = () => {
  if (!admin) throw new Error("core.jobs has not started");
  return admin;
};

/** Run now or cancel, with its activity entry in the same transaction; the job after the call. */
async function act(what: "runNow" | "cancel", id: string, by: string) {
  const { jobs, db, audit } = started();
  await db.db.transaction(async (t) => {
    const changed = what === "runNow" ? await jobs.runNow(id, { tx: t }) : await jobs.cancel(id, { tx: t });
    if (changed)
      await audit.record(t, {
        kind: what === "runNow" ? jobActivity.ranNow : jobActivity.cancelled,
        actor: by,
        subject: id,
      });
  });
  const j = await jobs.get(id);
  if (!j) throw new Problem(jobErrors.notFound, { id });
  return wireJob(j);
}

/** `core.jobs`: runs the job kinds every enabled module declares (`jobs` in `defineModule`). */
export const jobsModule = defineModule<OpenAPIHono, Jobs>({
  id: "core.jobs",
  needs: ["core.db", "core.events", "core.audit"],
  schema: { jobState, job },
  errors: Object.values(jobErrors),
  start: (ctx) => {
    const db = ctx.need(dbModule);
    const jobs = createJobs({ db, events: ctx.need(eventsModule), log: ctx.log, kinds: ctx.jobs });
    admin = { jobs, db, audit: ctx.need(auditModule) };
    // Not started here: the server calls jobs.start() after every module has started, so a due job never runs
    // before the module that owns it (a fresh database used to fail identity.prune-sessions, mcp.prune, share.prune).
    return jobs;
  },
  routes: (app) => {
    const gate = (req: Request) => started().audit.admin(req);
    app.openapi(contract.listJobs, async (c) => {
      await gate(c.req.raw);
      const { jobs } = started();
      const { state } = c.req.valid("query");
      const items = state ? await jobs.list({ state }) : await jobs.overview();
      return c.json({ items: items.map(wireJob) }, 200);
    });
    app.openapi(contract.runJobNow, async (c) => {
      const by = await gate(c.req.raw);
      return c.json(await act("runNow", c.req.valid("param").jb, by), 200);
    });
    app.openapi(contract.cancelJob, async (c) => {
      const by = await gate(c.req.raw);
      return c.json(await act("cancel", c.req.valid("param").jb, by), 200);
    });
  },
  mcpTools: [
    {
      name: "jobs",
      description: {
        video:
          "Background jobs (scans, probes, transcodes, maintenance). Without arguments: how many of each kind are in each state, when each kind runs next (with the job for job_manage), and the 5 newest failed ones. With state, kind (`files.scan`, or a prefix such as `transcode.`) or limit: those jobs newest first (default 20, at most 100), with attempts, progress and the error code of the last failed attempt. A failed job is left out once a later one for the same thing went well.",
        music:
          "Background jobs (scans, loudness, enrichment, maintenance). Without arguments: how many of each kind are in each state, when each kind runs next (with the job for job_manage), and the 5 newest failed ones. With state, kind (`files.scan`, or a prefix such as `music.`) or limit: those jobs newest first (default 20, at most 100), with attempts, progress and the error code of the last failed attempt. A failed job is left out once a later one for the same thing went well.",
      },
      scope: "admin.read",
      input: z.object({
        state: contract.JobState.optional(),
        kind: z.string().trim().min(1).max(60).optional(),
        limit: z.int().min(1).max(100).optional(),
      }),
      covers: ["listJobs"],
      run: async (input: { state?: Job["state"]; kind?: string; limit?: number }) => {
        const { jobs } = started();
        if (input.state || input.kind || input.limit)
          return { items: (await jobs.list({ ...input, limit: input.limit ?? 20 })).map(wireJob) };
        const [summary, all, failed] = await Promise.all([
          jobs.summary(),
          jobs.overview(),
          jobs.list({ state: "failed", limit: 5 }),
        ]);
        const next = all.filter((j) => j.state === "queued").map((j) => ({ job: j.id, kind: j.kind, runAt: j.runAt }));
        return { summary, next, failed: failed.map(wireJob) };
      },
    },
    {
      name: "job_manage",
      description:
        "Run a queued job now (instead of waiting for its retry time), or cancel a queued or running job. Returns the job after the call; an ended job is returned unchanged. Job IDs come from jobs.",
      scope: "admin.write",
      input: z.object({ action: z.enum(["run_now", "cancel"]), job: z.string().regex(idPattern("jb")) }),
      covers: ["runJobNow", "cancelJob"],
      run: async (input: { action: "run_now" | "cancel"; job: string }, ctx) =>
        act(input.action === "run_now" ? "runNow" : "cancel", input.job, ctx.agent),
    },
  ],
});
