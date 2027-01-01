// Cleaning up a library with real files on a temp media root and the fake TMDB (spec.md): plans, tidy names, moves,
// the trash, what the request service hears, and a job that a restart or a cancel cuts short.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { activity, createAudit } from "@catodi/audit";
import { mediaFile } from "@catodi/files";
import { createJobs, job } from "@catodi/jobs";
import { createLogger, type JobDef } from "@catodi/kernel";
import { createEvents } from "@catodi/kernel/events";
import { and, eq } from "drizzle-orm";
import { item, textI18n, title } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { CHANGE, createCleanup, type FilePlan } from "./cleanup.ts";

const k = await videoKit({ schema: { activity } });
afterAll(() => k.close());
const log = createLogger("error", () => {});
const events = createEvents({ db: k.db, log });
const kinds = new Map<string, JobDef>([[CHANGE, { run: (p, ctx) => c.run(p, ctx), maxAttempts: 20, leaseMs: 300 }]]);
let jobs = createJobs({ db: k.db, events, log, kinds });
let watched = new Set<string>();
let playing = false;
const told: Record<string, unknown>[] = [];
const followed: [string, string][] = [];
const c = createCleanup({
  db: k.db,
  files: k.files,
  jobs: { enqueue: (...a) => jobs.enqueue(...a), cancel: (...a) => jobs.cancel(...a), row: (id) => jobs.row(id) },
  events,
  audit: createAudit({ db: k.db }),
  relanguage: (ids) => k.catalog.relanguage(ids),
  requests: { toldOf: async () => "told", filesChanged: async (x) => void told.push(x) },
  playback: {
    playing: async () => playing,
    inUse: async (ids) => new Set(ids.filter((id) => watched.has(id))),
    moved: (from, to) => void followed.push([from, to]),
  },
  mediaRoot: k.media,
  log,
  pollMs: 10,
});
k.files.guard(c.inUse);

const at = (p: string) => join(k.media, p);
const tree = (dir: string) =>
  readdirSync(at(dir), { recursive: true, withFileTypes: true })
    .filter((x) => !x.isDirectory())
    .map((x) => join(x.parentPath, x.name).slice(at(dir).length + 1))
    .filter((p) => !p.startsWith(".catodi-trash"))
    .sort();
const row = async (p: string) =>
  (
    await k.db.db
      .select()
      .from(mediaFile)
      .where(eq(mediaFile.path, at(p)))
  )[0];
const titleAt = async (p: string) => {
  const [r] = await k.db.db
    .select({ id: item.titleId })
    .from(item)
    .innerJoin(mediaFile, eq(mediaFile.itemId, item.id))
    .where(eq(mediaFile.path, at(p)));
  if (!r) throw new Error(`no title at ${p}`);
  return r.id;
};
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => e.def?.code ?? String(e),
  );
type Change = Parameters<typeof c.start>[0];
const plan = (x: Change) => c.plan(x, { limit: 50 });
const moves = (p: FilePlan) => Object.fromEntries(p.items.map((i) => [i.from, i.code ?? i.to]));
/** Carries a plan out, as the app does. */
async function go(x: Change) {
  const p = await plan(x);
  const s = c.start(x, "us_1", p.id);
  let answered = false;
  const end = () => {
    answered = true;
  };
  s.then(end, end);
  // Queued after a while only on a slow machine.
  while (!answered) {
    await jobs.runDue();
    await Bun.sleep(5);
  }
  return s;
}

const films = await k.library("movies", "de");
const shows = await k.library("tv", "en");
const other = await k.library("other", "de");
const FILM = "movies/The.Godfather.1972.German.DL.1080p.BluRay.x264-GRP";
const SHOW = "tv/Friends [tvdbid-79168]";
beforeEach(async () => {
  await k.db.db.delete(job);
  await k.db.db.delete(title);
  await k.db.db.delete(mediaFile);
  for (const dir of ["movies", "tv", "other"])
    for (const x of readdirSync(at(dir))) rmSync(at(join(dir, x)), { recursive: true, force: true });
  k.write(
    `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`,
    `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.de.forced.srt`,
    `${FILM}/poster.jpg`,
    `${SHOW}/friends.s01e01.720p.web.h264-abc.mkv`,
    `${SHOW}/friends.s01e02e03.720p.web.h264-abc.mkv`,
    `${SHOW}/Season 2/Friends - S02E01 - Name.mkv`,
    `${SHOW}/tvshow.nfo`,
  );
  for (const l of [films, shows, other]) await k.scan(l.id);
  await k.refreshAll();
  watched = new Set();
  playing = false;
  await k.db.db.delete(activity);
  for (const x of [told, followed]) x.length = 0;
});

test("rename with a season renames the folder that season lies in, and touches no other", async () => {
  k.write("tv/Friends.S02.720p-ABC/friends.s02e01.720p.web.h264-abc.mkv");
  rmSync(at(`${SHOW}/Season 2`), { recursive: true });
  await k.scan(shows.id);
  await k.refreshAll();
  const ti = await titleAt("tv/Friends.S02.720p-ABC/friends.s02e01.720p.web.h264-abc.mkv");
  const p = await plan({ action: "rename", title: ti, season: 2, name: "Friends 2" });
  expect(moves(p)).toEqual({
    "tv/Friends.S02.720p-ABC/friends.s02e01.720p.web.h264-abc.mkv": "tv/Friends 2/friends.s02e01.720p.web.h264-abc.mkv",
  });
});

test("tidy a film: folder, file, subtitle and poster; the ID, the item and its state stay, and a second time does nothing", async () => {
  const from = `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`;
  const before = await row(from);
  const ti = await titleAt(from);
  const to = "movies/Der Pate (1972)/Der Pate (1972) [German DL 1080p BluRay]-grp.mkv";
  const p = await plan({ action: "tidy", title: ti });
  expect(p).toMatchObject({ files: 1, problems: 0, skipped: 0, code: null, copies: 0, service: "told" });
  expect(moves(p)).toEqual({ [from]: to });
  expect(existsSync(at(from))).toBe(true); // a plan changes nothing

  expect(await go({ action: "tidy", title: ti })).toMatchObject({
    state: "done",
    done: 1,
    failed: 0,
    name: "Der Pate",
  });
  expect(tree("movies")).toEqual([
    "Der Pate (1972)/Der Pate (1972) [German DL 1080p BluRay]-grp.de.forced.srt",
    "Der Pate (1972)/Der Pate (1972) [German DL 1080p BluRay]-grp.mkv",
    "Der Pate (1972)/poster.jpg",
  ]);
  expect(existsSync(at(FILM))).toBe(false);
  expect(await row(to)).toMatchObject({ id: before?.id, itemId: before?.itemId });
  expect(followed).toEqual([[at(from), at(to)]]);
  expect(told).toEqual([
    {
      kind: "movie",
      subjects: ["tmdb:movie:238", "imdb:tt0068646"],
      library: films.id,
      folder: at(FILM),
      to: { library: films.id, folder: at("movies/Der Pate (1972)") },
    },
  ]);
  expect(await k.db.db.select({ kind: activity.kind, params: activity.params }).from(activity)).toEqual([
    { kind: "files.changed", params: { action: "tidy", files: 1, failed: 0 } },
  ]);
  expect(await plan({ action: "tidy", title: ti })).toMatchObject({ files: 0, skipped: 1 });
  expect(await k.scan(films.id)).toMatchObject({ placed: 0 });
  expect((await row(to))?.id).toBe(before?.id as string);
});

test("a film in its library's language is called by its original name, not the English one", async () => {
  const from = `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`;
  const ti = await titleAt(from);
  await k.db.db.update(title).set({ originalName: "Der Pate", originalLanguage: "de" }).where(eq(title.id, ti));
  await k.db.db
    .update(textI18n)
    .set({ name: null })
    .where(and(eq(textI18n.owner, ti), eq(textI18n.lang, "de")));
  expect(moves(await plan({ action: "tidy", title: ti }))).toEqual({
    [from]: "movies/Der Pate (1972)/Der Pate (1972) [German DL 1080p BluRay]-grp.mkv",
  });
});

test("tidy a library of series: season folders, names in its language; the match of every episode stays", async () => {
  const items = async () => (await k.db.db.select().from(mediaFile)).map((f) => `${f.id} ${f.itemId}`).sort();
  const before = await items();
  const p = await plan({ action: "tidy", library: shows.id });
  expect(moves(p)).toEqual({
    [`${SHOW}/friends.s01e01.720p.web.h264-abc.mkv`]:
      "tv/Friends (1994) [tvdbid-79168]/Season 1/Friends - S01E01 - The Pilot [720p WEB]-abc.mkv",
    [`${SHOW}/friends.s01e02e03.720p.web.h264-abc.mkv`]:
      "tv/Friends (1994) [tvdbid-79168]/Season 1/Friends - S01E02-E03 - The One with the Sonogram at the End [720p WEB]-abc.mkv",
    [`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`]:
      "tv/Friends (1994) [tvdbid-79168]/Season 2/Friends - S02E01 - Name.mkv",
  });
  await go({ action: "tidy", library: shows.id });
  expect(tree("tv")).toHaveLength(4);
  expect(tree("tv")).toContain("Friends (1994) [tvdbid-79168]/tvshow.nfo");
  await k.scan(shows.id);
  expect(await items()).toEqual(before);
});

test("move a series to another library; the service follows it, and one season goes alone", async () => {
  const ti = await titleAt(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`);
  const x: Change = { action: "move", title: ti, season: 2, toLibrary: other.id };
  expect(moves(await plan(x))).toEqual({
    [`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`]:
      "other/Friends [tvdbid-79168]/Season 2/Friends - S02E01 - Name.mkv",
  });
  expect(await go(x)).toMatchObject({ state: "done", done: 1 });
  const base = { kind: "series", subjects: ["tmdb:tv:1668", "tvdb:series:79168", "imdb:tt0108778"] };
  expect(told).toEqual([
    { ...base, library: shows.id, folder: at(SHOW), gone: { seasons: [2] } },
    { ...base, library: other.id, folder: at("other/Friends [tvdbid-79168]") },
  ]);
  expect((await k.db.db.select().from(title).where(eq(title.id, ti)))[0]?.libraries).toEqual(
    [shows.id, other.id].sort(),
  );
  told.length = 0;
  await go({ action: "move", title: ti, library: shows.id, toLibrary: other.id, toFolder: at("other/Kids") });
  expect(tree("tv")).toEqual([]);
  expect(tree("other")).toContain("Kids/Friends [tvdbid-79168]/tvshow.nfo");
  expect(told).toMatchObject([{ library: shows.id, to: { library: other.id } }]);
});

test("a deleted series is one row in the trash and comes back whole; its state waits with it", async () => {
  const ti = await titleAt(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`);
  const before = tree("tv");
  const p = await plan({ action: "trash", title: ti });
  expect(p).toMatchObject({ files: 3, linked: 0, service: "told" });
  await go({ action: "trash", title: ti });
  expect(tree("tv")).toEqual([]);
  expect(existsSync(at(SHOW))).toBe(false);
  expect(told).toMatchObject([{ library: shows.id, folder: at(SHOW), gone: {} }]);
  expect((await c.trash({ limit: 10 })).items).toMatchObject([{ title: ti, file: null, name: "Friends", files: 3 }]);

  // The daily clean-up drops titles without files, but not one that can still come back.
  k.tick(3 * 24 * 3600_000);
  await k.catalog.daily();
  expect(await k.db.db.select().from(title).where(eq(title.id, ti))).toHaveLength(1);

  told.length = 0;
  expect(await go({ action: "restore", title: ti })).toMatchObject({ state: "done", done: 3 });
  expect(tree("tv")).toEqual(before);
  expect(told).toMatchObject([{ library: shows.id }]);
  expect(told[0]).not.toHaveProperty("gone");
  expect((await k.db.db.select().from(title).where(eq(title.id, ti)))[0]?.libraries).toEqual([shows.id]);
  expect((await c.trash({ limit: 10 })).items).toEqual([]);
});

test("one episode, one season, and what stays wanted", async () => {
  const e = await row(`${SHOW}/friends.s01e02e03.720p.web.h264-abc.mkv`);
  const ti = await titleAt(`${SHOW}/friends.s01e02e03.720p.web.h264-abc.mkv`);
  await go({ action: "trash", file: e?.id });
  expect(told).toMatchObject([
    {
      gone: {
        episodes: [
          { season: 1, episode: 2 },
          { season: 1, episode: 3 },
        ],
      },
    },
  ]);
  told.length = 0;
  await go({ action: "trash", title: ti, season: 2, keepWanted: true });
  expect(existsSync(at(`${SHOW}/Season 2`))).toBe(false);
  expect(existsSync(at(`${SHOW}/tvshow.nfo`))).toBe(true);
  expect(told).toHaveLength(1);
  expect(told[0]).not.toHaveProperty("gone");
  // Deleted for good, one file at once: only then is it gone.
  expect(await go({ action: "purge", file: e?.id })).toMatchObject({ state: "done", done: 1 });
  expect((await c.trash({ limit: 10 })).items).toMatchObject([{ title: ti, files: 1 }]);
  expect(await code(plan({ action: "restore", file: e?.id }))).toBe("files.file-not-found");
});

test("a restored file whose title went away is placed anew", async () => {
  const p = `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`;
  const before = await row(p);
  await go({ action: "trash", file: before?.id });
  await k.db.db.delete(title);
  expect((await c.trash({ limit: 10 })).items).toMatchObject([{ title: null, file: before?.id }]);
  await go({ action: "restore", file: before?.id });
  expect(await row(p)).toMatchObject({ id: before?.id, itemId: null, trashedAt: null });
  expect(await k.scan(films.id)).toMatchObject({ placed: 1 });
});

test("typed names: a file keeps its ending, a folder goes with all in it; bad and taken names are refused", async () => {
  const p = `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`;
  const f = await row(p);
  const ti = await titleAt(p);
  const file = (name: string): Change => ({ action: "rename", file: f?.id, name });
  expect(moves(await plan(file("Mein Film")))).toEqual({ [p]: `${FILM}/Mein Film.mkv` });
  expect(moves(await plan(file("Mein Film.MKV")))).toEqual({ [p]: `${FILM}/Mein Film.mkv` });
  for (const bad of ["../x", "a/b", ".versteckt", "Was?", "x".repeat(250), "..", ".mkv"])
    expect([bad, await code(plan(file(bad)))]).toEqual([bad, "files.bad-name"]);
  await go(file("Mein Film"));
  expect(tree("movies").map((x) => x.split("/")[1])).toEqual([
    "Mein Film.de.forced.srt",
    "Mein Film.mkv",
    "poster.jpg",
  ]);

  await go({ action: "rename", title: ti, name: "Ein Ordner" });
  expect(tree("movies")).toEqual([
    "Ein Ordner/Mein Film.de.forced.srt",
    "Ein Ordner/Mein Film.mkv",
    "Ein Ordner/poster.jpg",
  ]);

  // Two titles never share a folder.
  k.write("movies/Ziemlich beste Freunde (2011)/Ziemlich beste Freunde (2011).mkv");
  await k.scan(films.id);
  const taken = await plan({ action: "rename", title: ti, name: "Ziemlich beste Freunde (2011)" });
  expect(taken).toMatchObject({ files: 0, problems: 1, items: [{ code: "files.exists" }] });
  expect(await code(c.start({ action: "rename", title: ti, name: "Ziemlich beste Freunde (2011)" }, "us_1"))).toBe(
    "files.exists",
  );
});

test("nothing leaves the library folders, and nothing goes where a scan would not see it", async () => {
  const ti = await titleAt(`${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`);
  const to = (toFolder: string): Change => ({ action: "move", title: ti, toLibrary: other.id, toFolder });
  for (const bad of ["/etc", at("movies"), at("other/../movies"), at("other2"), "other"])
    expect([bad, await code(plan(to(bad)))]).toEqual([bad, "files.no-folder"]);
  for (const hidden of [at("other/.catodi-trash"), at("other/trash")])
    expect(await plan(to(hidden))).toMatchObject({ code: "files.bad-name" });
});

test("a file someone watches stays; the plan says so, and a plan that no longer holds is refused", async () => {
  const f = await row(`${SHOW}/friends.s01e01.720p.web.h264-abc.mkv`);
  const ti = await titleAt(`${SHOW}/friends.s01e01.720p.web.h264-abc.mkv`);
  const free = await plan({ action: "trash", title: ti });
  watched.add(f?.id as string);
  expect(await code(c.start({ action: "trash", title: ti }, "us_1", free.id))).toBe("files.plan-changed");
  const p = await plan({ action: "trash", title: ti });
  expect(p).toMatchObject({ files: 2, problems: 1 });
  expect(p.items[0]).toMatchObject({ file: f?.id, code: "files.in-use" });
  await go({ action: "trash", title: ti });
  expect(tree("tv").sort()).toEqual([
    "Friends [tvdbid-79168]/friends.s01e01.720p.web.h264-abc.mkv",
    "Friends [tvdbid-79168]/tvshow.nfo",
  ]);
  // The series is not given up while an episode is left: only the deleted ones.
  expect(told).toMatchObject([
    {
      gone: {
        episodes: [
          { season: 1, episode: 2 },
          { season: 1, episode: 3 },
          { season: 2, episode: 1 },
        ],
      },
    },
  ]);
  // A disc image a file is being made from is in use, too.
  await k.db.db.insert(job).values({
    id: "jb_1",
    kind: "disc.repack",
    dedupeKey: "mf_x",
    state: "running",
    runAt: new Date(),
    maxAttempts: 1,
    createdAt: new Date(),
  });
  expect([...(await c.inUse(["mf_x", "mf_y"]))]).toEqual(["mf_x"]);
});

test("hardlinks are counted, a read-only folder and an unmatched title say what to do", async () => {
  const p = `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`;
  linkSync(at(p), join(dirname(k.media), "seed.mkv"));
  const ti = await titleAt(p);
  expect(await plan({ action: "trash", title: ti })).toMatchObject({ files: 1, linked: 1 });
  k.write("movies/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv");
  await k.scan(films.id);
  const unknown = await titleAt("movies/Totally Unknown Film (2003)/Totally.Unknown.Film.2003.mkv");
  expect(await code(plan({ action: "tidy", title: unknown }))).toBe("files.unmatched");
  expect((await c.titleFiles(unknown)).name).toBe("Totally Unknown Film");
  // A library's tidy leaves it out.
  expect(await plan({ action: "tidy", library: films.id })).toMatchObject({ files: 1, skipped: 1 });
  if (process.getuid?.() !== 0) {
    chmodSync(at("movies"), 0o555);
    expect(await plan({ action: "trash", title: ti })).toMatchObject({ code: "files.read-only" });
    expect(await code(c.start({ action: "trash", title: ti }, "us_1"))).toBe("files.read-only");
    expect((await c.titleFiles(ti)).folders).toMatchObject([{ writable: false }]);
    chmodSync(at("movies"), 0o755);
  }
});

test("a server that stops goes on where it was; a cancelled change says what it did", async () => {
  const ti = await titleAt(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`);
  const p = await plan({ action: "tidy", title: ti });
  const { id } = await c.start({ action: "tidy", title: ti }, "us_1", p.id);
  // The first file is done, as if the server had stopped after it.
  const work = (await jobs.row(id))?.payload as { groups: { steps: { id: string; to: string }[] }[] } | undefined;
  const first = work?.groups[0]?.steps[0];
  await k.files.relocate(first?.id as string, { libraryId: shows.id, path: first?.to as string }, "us_1");
  jobs = createJobs({ db: k.db, events, log, kinds });
  await jobs.runDue();
  expect(await c.state(id)).toMatchObject({ state: "done", done: 3, failed: 0 });
  expect(tree("tv").every((x) => x.startsWith("Friends (1994) [tvdbid-79168]/"))).toBe(true);

  const again = await c.start({ action: "trash", title: ti }, "us_1");
  expect(again.state).toBe("queued");
  expect(await c.cancel(again.id)).toMatchObject({ state: "cancelled" });
  expect(tree("tv")).toHaveLength(4);
  expect((await c.list()).map((x) => x.state)).toEqual(["cancelled", "done"]);
}, 20_000);

test("a series' folder gets its new name with all its files or not at all; one season stays in it", async () => {
  const ti = await titleAt(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`);
  const f = await row(`${SHOW}/friends.s01e01.720p.web.h264-abc.mkv`);
  const before = tree("tv");
  watched.add(f?.id as string);
  const p = await plan({ action: "tidy", title: ti });
  expect(p).toMatchObject({ files: 0, problems: 3 });
  expect(p.items.map((i) => i.code)).toEqual(["files.in-use", "files.held", "files.held"]);
  expect(await code(c.start({ action: "tidy", title: ti }, "us_1", p.id))).toBe("files.in-use");
  expect(tree("tv")).toEqual(before);

  watched = new Set();
  await go({ action: "tidy", title: ti, season: 1 });
  expect(tree("tv")).toEqual([
    "Friends [tvdbid-79168]/Season 1/Friends - S01E01 - The Pilot [720p WEB]-abc.mkv",
    "Friends [tvdbid-79168]/Season 1/Friends - S01E02-E03 - The One with the Sonogram at the End [720p WEB]-abc.mkv",
    "Friends [tvdbid-79168]/Season 2/Friends - S02E01 - Name.mkv",
    "Friends [tvdbid-79168]/tvshow.nfo",
  ]);
  expect(told).toHaveLength(1);
  expect(told[0]).toMatchObject({ folder: at(SHOW) });
  for (const x of ["gone", "to"]) expect(told[0]).not.toHaveProperty(x);
});

test("someone starts an episode while its series moves: the rest waits; a tidy that was stopped goes on from the old folder", async () => {
  const ti = await titleAt(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`);
  const last = await row(`${SHOW}/friends.s01e02e03.720p.web.h264-abc.mkv`);
  const before = tree("tv");
  watched.add(last?.id as string);
  // Before its first file, and after an earlier try had moved one.
  for (const begun of [false, true]) {
    watched.clear();
    const s = await c.start({ action: "tidy", title: ti }, "us_1");
    const work = (await jobs.row(s.id))?.payload as { groups: { steps: { id: string; to: string }[] }[] };
    const first = work.groups[0]?.steps.find((x) => x.id !== last?.id);
    if (begun) await k.files.relocate(first?.id as string, { libraryId: shows.id, path: first?.to as string }, "us_1");
    watched.add(last?.id as string);
    const run = jobs.runDue();
    await Bun.sleep(400);
    expect(await c.state(s.id)).toMatchObject({ state: "running" });
    expect(existsSync(at(`${SHOW}/friends.s01e02e03.720p.web.h264-abc.mkv`))).toBe(true);
    if (!begun) expect(tree("tv")).toEqual(before);
    await c.cancel(s.id);
    await run;
  }
  expect(tree("tv").filter((x) => x.startsWith("Friends [tvdbid"))).not.toEqual([]);
  told.length = 0;
  watched = new Set();
  await go({ action: "tidy", title: ti });
  expect(tree("tv").every((x) => x.startsWith("Friends (1994) [tvdbid-79168]/"))).toBe(true);
  expect(told).toMatchObject([{ folder: at(SHOW), to: { folder: at("tv/Friends (1994) [tvdbid-79168]") } }]);
}, 20_000);

test("purge and restore take only the season and library asked for; a file wins over a title that is not its own", async () => {
  const ti = await titleAt(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`);
  const film = await titleAt(`${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`);
  await go({ action: "trash", title: ti });
  expect(await plan({ action: "purge", title: ti, season: 2 })).toMatchObject({ files: 1 });
  expect(await plan({ action: "restore", title: ti, season: 1, library: shows.id })).toMatchObject({ files: 2 });
  expect(await code(plan({ action: "purge", title: ti, library: films.id }))).toBe("files.nothing-to-do");
  const [f] = await k.files.located({ library: shows.id, trashed: true });
  expect(await go({ action: "restore", file: f?.id, title: film })).toMatchObject({ title: ti, done: 1 });
});

test("one file of a series changed since the yes: the job leaves all of them where they are", async () => {
  const ti = await titleAt(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`);
  const before = tree("tv");
  const s = await c.start({ action: "tidy", title: ti }, "us_1");
  writeFileSync(at(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`), "a better copy, with another size than before");
  await jobs.runDue();
  const end = await c.state(s.id);
  expect(end).toMatchObject({ state: "done", done: 0, failed: 3 });
  expect(end.failures.map((f) => f.code).sort()).toEqual(["files.held", "files.held", "files.plan-changed"]);
  expect([tree("tv"), told]).toEqual([before, []]);
});

test("a film somebody put back by hand can be restored, with what went with it", async () => {
  const p = `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`;
  const f = await row(p);
  const before = tree("movies");
  await go({ action: "trash", file: f?.id });
  const back = () => plan({ action: "restore", file: f?.id });
  k.write("movies/z.mkv");
  mkdirSync(dirname(at(p)), { recursive: true });
  writeFileSync(at(p), "another film");
  expect(await back()).toMatchObject({ files: 0, items: [{ code: "files.restore-conflict" }] });
  k.write(p);
  expect(await back()).toMatchObject({ files: 1, problems: 0 });
  await go({ action: "restore", file: f?.id });
  expect(tree("movies")).toEqual([...before, "z.mkv"]);
  expect((await row(p))?.trashedAt).toBeNull();
});

test("another file under the same name since the yes is not the one that was meant", async () => {
  const p = `${FILM}/the.godfather.1972.german.dl.1080p.bluray.x264-grp.mkv`;
  const f = await row(p);
  const s = await c.start({ action: "trash", file: f?.id }, "us_1");
  writeFileSync(at(p), "a better copy, imported just now, with another size than the one the person saw in the list");
  await jobs.runDue();
  expect(await c.state(s.id)).toMatchObject({ state: "done", failed: 1, failures: [{ code: "files.plan-changed" }] });
  expect(existsSync(at(p))).toBe(true);
});

test("a title's files as the app lists them", async () => {
  const ti = await titleAt(`${SHOW}/Season 2/Friends - S02E01 - Name.mkv`);
  expect(await c.titleFiles(ti)).toMatchObject({
    name: "Friends",
    kind: "series",
    seasons: [1, 2],
    trashed: 0,
    folders: [
      {
        library: shows.id,
        root: at("tv"),
        folder: "Friends [tvdbid-79168]",
        writable: true,
        files: [
          { season: 1, episode: 1 },
          { season: 1, episode: 2 },
          { season: 2, episode: 1 },
        ],
      },
    ],
  });
  expect(await code(c.titleFiles("ti_0000000000000000"))).toBe("catalog.not-found");

  // TMDB gave the first episode a later number, and it took its file along: the list still goes by the files' names.
  const first = await row(`${SHOW}/friends.s01e01.720p.web.h264-abc.mkv`);
  await k.db.db
    .update(item)
    .set({ number: 5 })
    .where(eq(item.id, first?.itemId ?? ""));
  const [folder] = (await c.titleFiles(ti)).folders;
  expect(folder?.files.map((f) => [f.path.slice(SHOW.length - 2), f.episode])).toEqual([
    ["friends.s01e01.720p.web.h264-abc.mkv", 5],
    ["friends.s01e02e03.720p.web.h264-abc.mkv", 2],
    ["Season 2/Friends - S02E01 - Name.mkv", 1],
  ]);
});
