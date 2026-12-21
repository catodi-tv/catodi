// Content problem reports on the test catalogue (spec.md, acceptance W4.8): report, report again (one row, note
// replaced), the cap of 20, resolve and the reporter sees it, a title outside the person's libraries is refused, a
// mismatched item and title is refused, the yearly prune.
import { afterAll, expect, test } from "bun:test";
import type { Audit } from "@catodi/audit";
import { Problem } from "@catodi/kernel";
import { eq } from "drizzle-orm";
import { item } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { createContentReports, KEEP_MS } from "./reports.ts";
import { contentReport } from "./schema.ts";

const k = await videoKit({ schema: { contentReport } });
afterAll(() => k.close());
let clock = Date.parse("2026-11-24T10:00:00Z");
const emitted: { type: string; audience: string }[] = [];
const recorded: string[] = [];
const reports = createContentReports({
  db: k.db,
  events: { emit: async (_tx, e) => void emitted.push(e) },
  audit: { record: async (_tx: unknown, e: { kind: { kind: string } }) => void recorded.push(e.kind.kind) } as Pick<
    Audit,
    "record"
  >,
  catalog: k.catalog,
  personName: async (id) => (id === k.me().person.id ? "Me" : undefined),
  now: () => clock,
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    if (e instanceof Problem) return e.def.code;
    throw e;
  }
};

k.write(
  "tv/de/Friends (1994) [tvdbid-79168]/Season 1/Friends.S01E01.mkv",
  "movies/it/Il padrino (1972)/Il.Padrino.1972.ITA.mkv",
);
const tv = await k.library("tv/de", "de");
const movies = await k.library("movies/it", "it");
await k.scan(tv.id);
await k.scan(movies.id);
await k.refreshAll();
const [ep] = await k.db.db.select().from(item).where(eq(item.kind, "episode"));
const [film] = await k.db.db.select().from(item).where(eq(item.kind, "movie"));
if (!ep || !film) throw new Error("not placed");
const me = await k.catalog.viewer(k.me());
const tvOnly = await k.catalog.viewer(k.me({ libraries: [tv.id] }));

test("report, report again (one row, note replaced), resolve, and the reporter sees it", async () => {
  const [copy] = await k.catalog.copies(me, ep.id);
  const a = await reports.create(me, {
    titleId: ep.titleId,
    itemId: ep.id,
    copyId: copy?.id,
    problem: "audio-out-of-sync",
    note: "half a second",
  });
  expect(a.created).toBe(true);
  expect(a.report).toMatchObject({ state: "open", name: "Friends S01E01", reporter: { name: "Me" } });
  expect(emitted.at(-1)).toMatchObject({ type: "content-report.created", audience: "admins" });
  const b = await reports.create(me, { titleId: ep.titleId, itemId: ep.id, problem: "audio-out-of-sync", note: "1 s" });
  expect(b).toMatchObject({ created: false, report: { id: a.report.id, note: "1 s", copyId: copy?.id } });
  expect((await reports.list({ limit: 50 })).items).toHaveLength(1);

  const r = await reports.resolve(a.report.id, "fixed", "Re-synced the audio.", "us_admin");
  expect(r).toMatchObject({ state: "fixed", resolution: "Re-synced the audio." });
  expect(recorded).toContain("content-report.resolved");
  expect(emitted.at(-1)).toMatchObject({ type: "content-report.resolved", audience: k.me().person.id });
  expect((await reports.mine(k.me().person.id, { limit: 10 })).items[0]).toMatchObject({
    id: a.report.id,
    state: "fixed",
    resolution: "Re-synced the audio.",
  });
  expect(await code(reports.resolve("cr_01kav9ft00b9d5mpjtb9d5mpjt", "fixed", "x", "us_admin"))).toBe(
    "content-report.not-found",
  );
});

test("a title outside the person's libraries is refused; a mismatched item or copy is refused", async () => {
  expect(await code(reports.create(tvOnly, { titleId: film.titleId, problem: "wrong-match" }))).toBe(
    "catalog.not-found",
  );
  expect(await code(reports.create(me, { titleId: film.titleId, itemId: ep.id, problem: "other" }))).toBe(
    "content-report.mismatch",
  );
  const [filmCopy] = await k.catalog.copies(me, film.id);
  expect(
    await code(reports.create(me, { titleId: ep.titleId, itemId: ep.id, copyId: filmCopy?.id, problem: "other" })),
  ).toBe("content-report.mismatch");
  expect(await code(reports.create(me, { titleId: ep.titleId, copyId: filmCopy?.id, problem: "other" }))).toBe(
    "content-report.mismatch",
  );
});

test("at most 20 open reports per person; open first in the admin list; resolved ones go after a year", async () => {
  const problems = ["wrong-match", "wrong-language", "bad-subtitles", "audio-out-of-sync", "bad-quality", "other"];
  let made = 0;
  for (const target of [{ titleId: film.titleId }, { titleId: film.titleId, itemId: film.id }, { titleId: ep.titleId }])
    for (const problem of problems)
      if (made < 20) {
        await reports.create(me, { ...target, problem: problem as "other" });
        made++;
      }
  for (const problem of ["wrong-match", "missing-episode"] as const)
    if (made < 20) {
      await reports.create(me, { titleId: ep.titleId, itemId: ep.id, problem });
      made++;
    }
  expect(made).toBe(20);
  expect(await code(reports.create(me, { titleId: ep.titleId, itemId: ep.id, problem: "bad-quality" }))).toBe(
    "content-report.too-many",
  );
  const list = (await reports.list({ limit: 200 })).items;
  expect(list.map((r) => r.state)).toEqual([...Array(20).fill("open"), "fixed"]);
  expect(list.find((r) => !r.itemId && r.titleId === film.titleId)?.name).toBe("The Godfather");

  clock += KEEP_MS + 1;
  expect(await reports.prune()).toEqual({ deleted: 1 });
  expect((await reports.list({ limit: 200 })).items).toHaveLength(20);
});
