// video.content-reports (spec.md): problems with the content (wrong match, bad subtitles, audio out of sync…) that
// anyone signed in reports from a title, episode or copy they can see; admins resolve them. No notifications (D6).
import { type Audit, defineActivity } from "@catodi/audit";
import type { health as contract } from "@catodi/contract";
import { newId } from "@catodi/ids";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events } from "@catodi/kernel/events";
import { and, desc, eq, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { type Catalog, catalogErrors, type Viewer } from "../catalog/index.ts";
import { namesOf } from "../health/health.ts";
import { contentReport } from "./schema.ts";

export type ContentReport = z.infer<typeof contract.ContentReport>;
export type ContentReportInput = z.infer<typeof contract.ContentReportInput>;
type State = ContentReport["state"];
type Row = typeof contentReport.$inferSelect;
type Page<T> = { items: T[]; nextCursor: string | null };

export const contentReportErrors = {
  notFound: defineError({ code: "content-report.not-found", status: 404, title: "There is no such content report." }),
  tooMany: defineError({
    code: "content-report.too-many",
    status: 409,
    title: "You have 20 open reports; wait until some are resolved.",
  }),
  mismatch: defineError({
    code: "content-report.mismatch",
    status: 400,
    title: "The episode or copy does not belong to that title.",
  }),
};

export const contentReportActivity = {
  resolved: defineActivity("content-report.resolved", z.object({})),
};

export const MAX_OPEN = 20;
/** Resolved reports are kept this long, then the daily prune deletes them. */
export const KEEP_MS = 365 * 24 * 3600_000;

export function createContentReports(deps: {
  db: Db;
  events: Pick<Events, "emit">;
  audit: Pick<Audit, "record">;
  catalog: Pick<Catalog, "title" | "items" | "copies">;
  /** Display names of people (core/identity). */
  personName(id: string): Promise<string | undefined>;
  now?: () => number;
}) {
  const { db, events, audit, catalog } = deps;
  const now = deps.now ?? Date.now;

  async function view(rows: Row[]): Promise<ContentReport[]> {
    const names = await namesOf(db, {
      titleIds: rows.filter((r) => !r.itemId).map((r) => r.titleId),
      itemIds: rows.flatMap((r) => r.itemId ?? []),
    });
    const people = new Map(
      await Promise.all(
        [...new Set(rows.map((r) => r.personId))].map(async (id) => [id, (await deps.personName(id)) ?? ""] as const),
      ),
    );
    return rows.map((r) => ({
      id: r.id,
      problem: r.problem as ContentReport["problem"],
      state: r.state,
      titleId: r.titleId,
      itemId: r.itemId,
      copyId: r.copyId,
      name: names.get(r.itemId ?? r.titleId)?.name ?? "",
      note: r.note,
      reporter: { id: r.personId, name: people.get(r.personId) ?? "" },
      resolution: r.resolution,
      createdAt: r.createdAt.toISOString(),
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
    }));
  }
  const one = async (r: Row) => (await view([r]))[0] as ContentReport;

  /** The title, item and copy must be visible to the viewer and belong together. */
  async function check(v: Viewer, input: ContentReportInput) {
    if (!(await catalog.title(v, input.titleId))) throw new Problem(catalogErrors.notFound);
    if (input.copyId && !input.itemId) throw new Problem(contentReportErrors.mismatch);
    if (!input.itemId) return;
    const [it] = await catalog.items(v, [input.itemId]);
    if (!it) throw new Problem(catalogErrors.notFound);
    if (it.item.titleId !== input.titleId) throw new Problem(contentReportErrors.mismatch);
    if (input.copyId && !(await catalog.copies(v, input.itemId)).some((c) => c.id === input.copyId))
      throw new Problem(contentReportErrors.mismatch);
  }

  return {
    /** `created` false: the same open problem was already reported by this person; its note is replaced. */
    async create(v: Viewer, input: ContentReportInput): Promise<{ report: ContentReport; created: boolean }> {
      await check(v, input);
      const personId = v.personId;
      const res = await db.db.transaction(async (tx) => {
        // One reporter at a time: a double tap finds the first row, and the cap holds.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`catodi.content-report:${personId}`}))`);
        const open = await tx
          .select()
          .from(contentReport)
          .where(and(eq(contentReport.personId, personId), eq(contentReport.state, "open")));
        const same = open.find(
          (r) => r.titleId === input.titleId && r.itemId === (input.itemId ?? null) && r.problem === input.problem,
        );
        if (same) {
          const [row] = await tx
            .update(contentReport)
            .set({ note: input.note || null, copyId: input.copyId ?? same.copyId })
            .where(eq(contentReport.id, same.id))
            .returning();
          return { row: row as Row, created: false };
        }
        if (open.length >= MAX_OPEN) throw new Problem(contentReportErrors.tooMany);
        const [row] = await tx
          .insert(contentReport)
          .values({
            id: newId("cr", now()),
            personId,
            titleId: input.titleId,
            itemId: input.itemId ?? null,
            copyId: input.copyId ?? null,
            problem: input.problem,
            note: input.note || null,
            state: "open",
            createdAt: new Date(now()),
          })
          .returning();
        await events.emit(tx, { type: "content-report.created", subject: (row as Row).id, audience: "admins" });
        return { row: row as Row, created: true };
      });
      return { report: await one(res.row), created: res.created };
    },

    /** The person's own reports, newest first. */
    async mine(personId: string, q: { cursor?: string; limit: number }): Promise<Page<ContentReport>> {
      const rows = await db.db
        .select()
        .from(contentReport)
        .where(and(eq(contentReport.personId, personId), q.cursor ? lt(contentReport.id, q.cursor) : undefined))
        .orderBy(desc(contentReport.id))
        .limit(q.limit + 1);
      const page = rows.slice(0, q.limit);
      return { items: await view(page), nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
    },

    /** Admins: open first, newest first; `cursor` is an offset. */
    async list(q: { state?: State; cursor?: string; limit: number }): Promise<Page<ContentReport>> {
      const offset = Number(q.cursor ?? 0) || 0;
      const rows = await db.db
        .select()
        .from(contentReport)
        .where(q.state ? eq(contentReport.state, q.state) : undefined)
        .orderBy(sql`${contentReport.state} <> 'open'`, desc(contentReport.id))
        .limit(q.limit + 1)
        .offset(offset);
      return {
        items: await view(rows.slice(0, q.limit)),
        nextCursor: rows.length > q.limit ? String(offset + q.limit) : null,
      };
    },

    async get(id: string): Promise<ContentReport> {
      const [r] = await db.db.select().from(contentReport).where(eq(contentReport.id, id));
      if (!r) throw new Problem(contentReportErrors.notFound);
      return one(r);
    },

    /** Closes (or re-closes) a report; the reporter sees state and resolution in their list. */
    async resolve(id: string, state: "fixed" | "wont-fix", resolution: string, by: string): Promise<ContentReport> {
      const row = await db.db.transaction(async (tx) => {
        const [r] = await tx
          .update(contentReport)
          .set({ state, resolution, resolvedBy: by, resolvedAt: new Date(now()) })
          .where(eq(contentReport.id, id))
          .returning();
        if (!r) throw new Problem(contentReportErrors.notFound);
        await audit.record(tx, { kind: contentReportActivity.resolved, actor: by, subject: id });
        // The reporter's own event; admins see every event.
        await events.emit(tx, { type: "content-report.resolved", subject: id, audience: r.personId, data: { state } });
        return r;
      });
      return one(row);
    },

    /** The daily `content-reports.prune` job: resolved reports older than a year. */
    async prune(): Promise<{ deleted: number }> {
      const gone = await db.db
        .delete(contentReport)
        .where(and(ne(contentReport.state, "open"), lt(contentReport.resolvedAt, new Date(now() - KEEP_MS))))
        .returning({ id: contentReport.id });
      return { deleted: gone.length };
    },
  };
}

export type ContentReports = ReturnType<typeof createContentReports>;
