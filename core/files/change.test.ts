// Renaming, moving, trashing and restoring real files in a temp folder, against a real Postgres (spec.md "Changing
// files"): what goes along, what is refused, and that nothing is overwritten or lost when a step fails.
import { afterAll, beforeEach, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type ActivityEntry, type Audit, activity, createAudit } from "@catodi/audit";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger, Problem } from "@catodi/kernel";
import { createEvents, event, type Tx } from "@catodi/kernel/events";
import { testDb } from "@catodi/testdb";
import { eq } from "drizzle-orm";
import { bring, companions, followTo, freeBytes, leftover, mountOf } from "./disk.ts";
import { createFiles } from "./files.ts";
import { createScanner, PROBE, SCAN } from "./scanner.ts";
import * as schema from "./schema.ts";

const db = await testDb({ activity, ...schema, event, job, jobState });
const log = createLogger("error", () => {});
const events = createEvents({ db, log });
const jobs = createJobs({ db, events, log, kinds: new Map([PROBE, SCAN].map((k) => [k, {}])) });
const recorded: { kind: string; params?: unknown }[] = [];
let recordFails = false;
const real = createAudit({ db });
const audit = {
  record: async (tx: Tx, e: ActivityEntry) => {
    if (recordFails) throw new Error("the database went away");
    await real.record(tx, e);
    recorded.push({ kind: e.kind.kind, params: e.params });
  },
} as unknown as Audit;
const tmp = mkdtempSync(join(tmpdir(), "catodi-change-"));
const root = join(tmp, "media");
mkdirSync(root);
const files = createFiles({ db, events, audit, mediaRoot: root });
/** Folders named `far…` are another disk. */
const disk = (p: string) => (p.includes("/far") ? "far" : "near");
let copies = 0;
const move = (async (a: string, b: string) => {
  if (disk(a) !== disk(b)) {
    copies++;
    throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
  }
  return rename(a, b);
}) as typeof rename;
const sc = createScanner({ db, events, audit, jobs, mediaRoot: root, log, move });

afterAll(async () => {
  await db.close();
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(async () => {
  recorded.length = 0;
  copies = 0;
  await db.db.delete(job);
});

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => {
      if (e instanceof Problem) return e.def.code;
      throw e;
    },
  );
const at = (rel: string) => join(root, rel);
const put = (rel: string, body = rel) => {
  mkdirSync(dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), body);
};
const read = (rel: string) => readFileSync(at(rel), "utf8");
/** Every file below a folder, relative to it. */
const tree = (rel: string): string[] =>
  existsSync(at(rel))
    ? (readdirSync(at(rel), { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[])
        .filter((x) => !x.isDirectory())
        .map((x) => join(x.parentPath, x.name).slice(at(rel).length + 1))
        .sort()
    : [];
let n = 0;
const lib = async (...folders: string[]) => {
  for (const f of folders) mkdirSync(at(f), { recursive: true });
  return (await files.add({ name: `C${++n}`, language: null, paths: folders }, "system")).id;
};
const idAt = async (rel: string) =>
  (
    await db.db
      .select()
      .from(schema.mediaFile)
      .where(eq(schema.mediaFile.path, at(rel)))
  ).find((r) => !r.trashedAt)?.id ?? "";
const rowOf = async (id: string) => (await db.db.select().from(schema.mediaFile).where(eq(schema.mediaFile.id, id)))[0];
const sidecars = async (id: string) =>
  (await db.db.select().from(schema.mediaStream).where(eq(schema.mediaStream.fileId, id)))
    .flatMap((s) => (s.externalPath ? [s.externalPath.slice(root.length + 1)] : []))
    .sort();

test("what belongs to a film: its own name set apart, never a longer name's files", async () => {
  for (const f of ["Film.mkv", "Film 2.mkv", "Film.nfo", "Film-poster.jpg", "Film 2.nfo", "Film 2-thumb.jpg"])
    put(`own/${f}`);
  for (const f of ["Filmmusik.txt", "poster.jpg", "Disc.iso", "Disc.mkv", "Disc.nfo"]) put(`own/${f}`);
  const media = (name: string) => /\.(mkv|iso)$/.test(name);
  const names = async (f: string) => (await companions(at(`own/${f}`), media)).map((p) => p.slice(at("own/").length));
  expect(await names("Film.mkv")).toEqual(["Film-poster.jpg", "Film.nfo"]);
  expect(await names("Film 2.mkv")).toEqual(["Film 2-thumb.jpg", "Film 2.nfo"]);
  // Another film Catodi does not know as one, a download, anything that is not a film's own extra.
  for (const f of ["Film Again (2003).divx", "Film Again (2003).nfo", "Film Again.srt", "Film - Theme.flac"])
    put(`own/${f}`);
  for (const f of ["Film.mkv.part", "Film.mk3d"]) put(`own/${f}`);
  expect(await names("Film.mkv")).toEqual(["Film-poster.jpg", "Film.nfo"]);
  const go = (extra: string, to = "/b/New.mkv") => followTo("/a/Old.mkv", to, `/a/${extra}`);
  expect(go("Old.de.srt")).toBe("/b/New.de.srt");
  expect(go("Subs/Old.de.srt")).toBe("/b/Subs/New.de.srt");
  expect(go("Subs/Old/2_German.srt")).toBe("/b/Subs/New/2_German.srt");
  expect(go("Subs/German.srt")).toBe("/b/Subs/New/German.srt");
  expect(go("Subs/German.srt", "/a/New.mkv")).toBe("/a/Subs/German.srt");
  expect(followTo("/a/S.mkv", "/a/T.mkv", "/a/Subs/S.srt")).toBe("/a/Subs/T.srt");
});

for (const where of ["near", "far"])
  test(`relocate to a ${where} disk: same ID, sidecars and companions along, waiting jobs follow, a scan changes nothing`, async () => {
    const [a, b] = [await lib(`${where === "far" ? "one" : "uno"}`), await lib(`${where}-two`)];
    const from = where === "far" ? "one" : "uno";
    put(`${from}/Old/Old.mkv`, "the film");
    put(`${from}/Old/Old.de.srt`);
    put(`${from}/Old/Old.nfo`);
    put(`${from}/Old/Subs/Old.en.idx`);
    put(`${from}/Old/Subs/Old.en.sub`);
    put(`${from}/Old/poster.jpg`);
    utimesSync(at(`${from}/Old/Old.mkv`), 1_600_000_000, 1_600_000_000);
    await sc.run(a);
    const id = await idAt(`${from}/Old/Old.mkv`);
    const to = `${where}-two/New (2001)/New (2001).mkv`;
    expect(await sc.relocate(id, { libraryId: b, path: at(to) }, "us_x")).toEqual({
      from: at(`${from}/Old/Old.mkv`),
      to: at(to),
    });
    expect(copies > 0).toBe(where === "far");
    expect(tree(`${where}-two`)).toEqual([
      "New (2001)/New (2001).de.srt",
      "New (2001)/New (2001).mkv",
      "New (2001)/New (2001).nfo",
      "New (2001)/Subs/New (2001).en.idx",
      "New (2001)/Subs/New (2001).en.sub",
    ]);
    expect(tree(from)).toEqual(["Old/poster.jpg"]);
    expect([read(to), statSync(at(to)).mtimeMs]).toEqual(["the film", 1_600_000_000_000]);
    expect(recorded.at(-1)).toMatchObject({ kind: "file.moved" });
    const row = await rowOf(id);
    expect(row).toMatchObject({ libraryId: b, path: at(to), inode: String(statSync(at(to)).ino) });
    expect(await sidecars(id)).toEqual([
      `${where}-two/New (2001)/New (2001).de.srt`,
      `${where}-two/New (2001)/Subs/New (2001).en.idx`,
    ]);
    const [probe] = await db.db.select().from(job).where(eq(job.kind, PROBE));
    expect(probe?.payload).toMatchObject({ source: { path: at(to) } });
    // The rest of the folder goes after it, and the empty folder with it.
    await sc.clear(a, at(`${from}/Old`), { to: at(`${where}-two/New (2001)`) });
    expect(existsSync(at(`${from}/Old`))).toBe(false);
    expect(read(`${where}-two/New (2001)/poster.jpg`)).toBe(`${from}/Old/poster.jpg`);
    for (const l of [a, b]) expect(await sc.run(l)).toMatchObject({ added: 0, changed: 0, moved: 0, missing: 0 });
    expect((await rowOf(id))?.path).toBe(at(to));
  });

test("nothing is overwritten: a film, a sidecar or a companion in the way refuses the whole move", async () => {
  const l = await lib("over");
  put("over/A/a.mkv", "a");
  put("over/A/a.srt");
  put("over/A/a.nfo");
  await sc.run(l);
  const id = await idAt("over/A/a.mkv");
  const before = tree("over");
  for (const block of ["over/B/b.mkv", "over/B/b.srt", "over/B/b.nfo"]) {
    put(block, "mine");
    expect(await code(sc.relocate(id, { libraryId: l, path: at("over/B/b.mkv") }, "us_x"))).toBe("files.exists");
    expect(read(block)).toBe("mine");
    rmSync(at("over/B"), { recursive: true });
    expect(tree("over")).toEqual(before);
  }
  // A second listed name of the same file (a hardlink) is another file's name, too.
  linkSync(at("over/A/a.mkv"), at("over/A/A.mkv"));
  expect(await code(sc.relocate(id, { libraryId: l, path: at("over/A/A.mkv") }, "us_x"))).toBe("files.exists");
  // `B` is a file, so no folder can have that name.
  put("over/B", "a file");
  expect(await code(sc.relocate(id, { libraryId: l, path: at("over/B/b.mkv") }, "us_x"))).toBe("files.exists");
});

test("only into the library's folders, with a name a scan finds: no way out by dots or links", async () => {
  const l = await lib("safe");
  const other = await lib("safe-other");
  mkdirSync(join(tmp, "outside"), { recursive: true });
  put("safe/a.mkv");
  symlinkSync(join(tmp, "outside"), at("safe/out"));
  symlinkSync(at("safe-other"), at("safe/next"));
  await sc.run(l);
  const id = await idAt("safe/a.mkv");
  const to = (path: string, libraryId = l) => code(sc.relocate(id, { libraryId, path }, "us_x"));
  for (const p of [`${at("safe")}/../x.mkv`, `${at("safe")}/a/../../x.mkv`, "/etc/x.mkv", "x.mkv", at("safe-2/x.mkv")])
    expect(await to(p)).toBe("files.no-folder");
  for (const p of ["safe/out/x.mkv", "safe/out/new/x.mkv", "safe/next/x.mkv"])
    expect(await to(at(p))).toBe("files.no-folder");
  expect(await to(at("safe/b.mkv"), other)).toBe("files.no-folder");
  for (const p of [".b.mkv", ".hidden/b.mkv", ".catodi-trash/b.mkv", "trash/b.mkv", "sample/b.mkv", "b-sample.mkv"])
    expect(await to(at(`safe/${p}`))).toBe("files.bad-name");
  for (const p of ["b.mp4", "b", "b\n.mkv", `${"ü".repeat(130)}.mkv`])
    expect(await to(at(`safe/${p}`))).toBe("files.bad-name");
  expect(read("safe/a.mkv")).toBe("safe/a.mkv");
  expect(readdirSync(join(tmp, "outside"))).toEqual([]);
  // An unmounted disk: its empty folder is not the library.
  put("safe-other/z.mkv");
  await sc.run(other);
  rmSync(at("safe-other/z.mkv"));
  expect(await to(at("safe-other/b.mkv"), other)).toBe("files.folder-unavailable");
});

test("links: a symbolic link moves as one and still points there, its target stays put; hardlinks stay hardlinks", async () => {
  const l = await lib("links", "far-links");
  put("links/real/film.mkv", "behind the link");
  symlinkSync("../real/film.mkv", at("links/real/../rel.mkv"));
  rmSync(at("links/rel.mkv"));
  mkdirSync(at("links/a"));
  symlinkSync("../real/film.mkv", at("links/a/rel.mkv"));
  put("links/hard.mkv", "two names");
  linkSync(at("links/hard.mkv"), join(tmp, "seed.mkv"));
  await sc.run(l);
  const film = await idAt("links/real/film.mkv");
  const rel = await idAt("links/a/rel.mkv");
  expect(await code(sc.relocate(film, { libraryId: l, path: at("links/real/x.mkv") }, "us_x"))).toBe("files.linked");
  expect(await code(sc.trash(film, "us_x"))).toBe("files.linked");
  for (const to of ["links/b/c/rel.mkv", "far-links/rel.mkv"]) {
    await sc.relocate(rel, { libraryId: l, path: at(to) }, "us_x");
    expect(lstatSync(at(to)).isSymbolicLink()).toBe(true);
    expect(read(to)).toBe("behind the link");
  }
  expect(readlinkSync(at("far-links/rel.mkv"))).toBe("../links/real/film.mkv");
  // The link alone goes to the trash and for good; the film stays.
  await sc.trash(rel, "us_x");
  expect((await sc.purgeExpired()).purged).toBe(0);
  await sc.restore(rel, "us_x");
  expect(read("far-links/rel.mkv")).toBe("behind the link");
  await sc.trash(rel, "us_x");
  await sc.purge(rel, "us_x");
  expect([read("links/real/film.mkv"), existsSync(at("far-links/rel.mkv"))]).toEqual(["behind the link", false]);
  const hard = await idAt("links/hard.mkv");
  await sc.relocate(hard, { libraryId: l, path: at("links/named.mkv") }, "us_x");
  expect(statSync(at("links/named.mkv")).nlink).toBe(2);
  await sc.trash(hard, "us_x");
  await sc.purge(hard, "us_x");
  expect(readFileSync(join(tmp, "seed.mkv"), "utf8")).toBe("two names");
});

test("a failed step leaves everything where it was: no space, a failing database, a copy that is cancelled", async () => {
  const l = await lib("fail", "far-fail");
  put("fail/a.mkv", "whole");
  put("fail/a.srt");
  put("fail/big.mkv", "x");
  truncateSync(at("fail/big.mkv"), await freeBytes(root));
  await sc.run(l);
  const [a, big] = [await idAt("fail/a.mkv"), await idAt("fail/big.mkv")];
  const before = tree("fail");
  const same = async () => {
    expect(tree("fail")).toEqual(before);
    expect(readdirSync(at("far-fail"))).toEqual([]);
    expect((await rowOf(a))?.path).toBe(at("fail/a.mkv"));
  };
  expect(await code(sc.relocate(big, { libraryId: l, path: at("far-fail/n/big.mkv") }, "us_x"))).toBe("files.no-space");
  await same();
  for (const to of ["fail/n/b.mkv", "far-fail/n/b.mkv"]) {
    recordFails = true;
    await expect(sc.relocate(a, { libraryId: l, path: at(to) }, "us_x")).rejects.toThrow("went away");
    recordFails = false;
    await same();
  }
  recordFails = true;
  await expect(sc.trash(a, "us_x")).rejects.toThrow("went away");
  recordFails = false;
  await same();
  const pause = async () => {
    throw new Error("cancelled");
  };
  await expect(sc.relocate(a, { libraryId: l, path: at("far-fail/n/b.mkv") }, "us_x", { pause })).rejects.toThrow(
    "cancelled",
  );
  await same();
});

test("a file in use is neither moved nor trashed; a read-only folder says which line to change", async () => {
  const l = await lib("use", "far-use");
  put("use/D/a.mkv");
  await sc.run(l);
  const id = await idAt("use/D/a.mkv");
  sc.guard(async (ids) => new Set(ids));
  expect(await code(sc.trash(id, "us_x"))).toBe("files.in-use");
  expect(await code(sc.relocate(id, { libraryId: l, path: at("use/b.mkv") }, "us_x"))).toBe("files.in-use");
  sc.guard(async () => new Set());
  // root ignores the mode bits (the CI container runs as root).
  if (process.getuid?.() !== 0) {
    chmodSync(at("use/D"), 0o555);
    for (const to of ["use/D/b.mkv", "use/b.mkv", "far-use/b.mkv"])
      expect(await code(sc.relocate(id, { libraryId: l, path: at(to) }, "us_x"))).toBe("files.read-only");
    chmodSync(at("use/D"), 0o755);
    expect([tree("use"), tree("far-use")]).toEqual([["D/a.mkv"], []]);
  }
});

test("a trashed title comes back whole: companions, posters, folders; what is there again meanwhile stays", async () => {
  const l = await lib("whole");
  for (const f of ["Film.mkv", "Film.de.srt", "Film.nfo", "poster.jpg", "extrafanart/1.jpg", "Film-sample.mkv"])
    put(`whole/Film/${f}`);
  put("whole/Other/o.mkv");
  await sc.run(l);
  const id = await idAt("whole/Film/Film.mkv");
  const before = tree("whole/Film");
  await sc.trash(id, "us_x");
  // Another film's folder is not cleared.
  await sc.clear(l, at("whole/Other"), { trashed: id });
  await sc.clear(l, at("whole/Film"), { trashed: id });
  expect(existsSync(at("whole/Film"))).toBe(false);
  expect(tree(`whole/.catodi-trash/${id}/Film`)).toEqual(before);
  await sc.restore(id, "us_x");
  expect(tree("whole/Film")).toEqual(before);
  expect(tree("whole/.catodi-trash")).toEqual([]);
  await sc.trash(id, "us_x");
  await sc.clear(l, at("whole/Film"), { trashed: id });
  put("whole/Film/poster.jpg", "a newer one");
  await sc.restore(id, "us_x");
  expect([tree("whole/Film"), read("whole/Film/poster.jpg")]).toEqual([before, "a newer one"]);
  expect(readdirSync(at("whole/.catodi-trash"))).toEqual([]);
  await sc.trash(id, "us_x");
  await sc.clear(l, at("whole/Film"), { trashed: id });
  await sc.purge(id, "us_x");
  expect([readdirSync(at("whole/.catodi-trash")), tree("whole")]).toEqual([[], ["Other/o.mkv"]]);
});

test("a song takes its lyrics along, an album's folder its covers and rip logs; a film's folder keeps those", async () => {
  for (const f of ["01 - Song.flac", "01 - Song.lrc", "01 - Song.txt", "02 - Song Two.lrc"]) put(`song/${f}`);
  const around = async (music: boolean) =>
    (await companions(at("song/01 - Song.flac"), (x) => x.endsWith(".flac"), music)).map((p) =>
      p.slice(at("song/").length),
    );
  expect(await around(true)).toEqual(["01 - Song.lrc", "01 - Song.txt"]);
  expect(await around(false)).toEqual(["01 - Song.txt"]);
  for (const f of ["Front.jpg", "AlbumArtSmall.jpg", "Scans/p 01.png", "Album.cue", "rip.log", "artist.jpg"])
    expect([f, leftover(f, true), leftover(f)]).toEqual([f, true, false]);
  // Somebody's own: a photo, a playlist, a booklet to read.
  for (const f of ["holiday.jpg", "mix.m3u", "Booklet.pdf"]) expect([f, leftover(f, true)]).toEqual([f, false]);
});

test("a folder with anything but a film's own extras stays when its film is deleted, and goes along when it moves", async () => {
  const l = await lib("rest");
  for (const [i, other] of ["Old cut.divx", "Bonus/x.flv", "Soundtrack/01.flac", "4K.mkv.part"].entries()) {
    const dir = `rest/F${i}`;
    for (const f of ["Film.mkv", "poster.jpg", "Sample/s.mkv", other]) put(`${dir}/${f}`, `${i} ${f}`);
    await sc.run(l);
    const id = await idAt(`${dir}/Film.mkv`);
    await sc.trash(id, "us_x");
    await sc.clear(l, at(dir), { trashed: id });
    expect(tree(dir)).toEqual([other, "Sample/s.mkv", "poster.jpg"].sort());
    await sc.restore(id, "us_x");
    await sc.relocate(id, { libraryId: l, path: at(`rest/G${i}/Film.mkv`) }, "us_x");
    await sc.clear(l, at(dir), { to: at(`rest/G${i}`) });
    // A download that is still being written is looked for where it is.
    expect(existsSync(at(dir))).toBe(other.endsWith(".part"));
  }
});

test("photos and notes in a film's folder are somebody's: they stay, artwork goes", async () => {
  const l = await lib("photos");
  const art = ["poster.jpg", "fanart2.png", "Old.Name-thumb.jpg", "season01-poster.jpg", "Season 2.jpg", "logo.png"];
  const more = ["x.nfo", "extrafanart/a.jpg", ".actors/Some_One.tbn"];
  for (const f of ["Film.mkv", ...art, ...more]) put(`photos/A/${f}`);
  for (const f of ["Film.mkv", "poster.jpg", "IMG_0412.jpg", "Our holiday movie.jpg", "notes.txt"])
    put(`photos/B/${f}`);
  await sc.run(l);
  for (const [dir, left] of [
    ["A", []],
    ["B", ["IMG_0412.jpg", "Our holiday movie.jpg", "notes.txt", "poster.jpg"]],
  ] as const) {
    const id = await idAt(`photos/${dir}/Film.mkv`);
    await sc.trash(id, "us_x");
    await sc.clear(l, at(`photos/${dir}`), { trashed: id });
    expect([dir, tree(`photos/${dir}`)]).toEqual([dir, [...left]]);
  }
});

test("a link at the new name is another file, also when it points at the film: nothing goes", async () => {
  const l = await lib("linked");
  for (const f of ["Film.mkv", "Film.de.srt", "z.mkv"]) put(`linked/${f}`);
  await sc.run(l);
  const id = await idAt("linked/Film.mkv");
  const go = () => code(sc.relocate(id, { libraryId: l, path: at("linked/New.mkv") }, "us_x"));
  for (const [from, to] of [
    ["Film.mkv", "New.mkv"],
    ["Film.de.srt", "New.de.srt"],
  ] as const) {
    symlinkSync(from, at(`linked/${to}`));
    expect(await go()).toBe("files.exists");
    expect([read("linked/Film.mkv"), read("linked/Film.de.srt")]).toEqual(["linked/Film.mkv", "linked/Film.de.srt"]);
    rmSync(at(`linked/${to}`));
  }
  expect(await go()).toBe("ok");
});

test("two films with one name: a subtitle stays with the one that is left", async () => {
  const l = await lib("twins");
  for (const f of ["Film.mkv", "Film.mp4", "Film.de.srt", "Film.nfo"]) put(`twins/${f}`);
  await sc.run(l);
  await sc.trash(await idAt("twins/Film.mkv"), "us_x");
  expect(tree("twins").filter((x) => !x.startsWith("."))).toEqual(["Film.de.srt", "Film.mp4", "Film.nfo"]);
});

// The server's end between the disk and the row: what an earlier try did is on disk, the row knows nothing of it.
for (const scanned of [false, true])
  test(`a trash cut short is finished, ${scanned ? "also after a scan missed the film" : "by a rename or a copy"}`, async () => {
    const dir = `cut${scanned ? 1 : 0}`;
    const l = await lib(dir);
    for (const f of ["a.mkv", "a.nfo", "a.de.srt", "b.mkv", "z.mkv"]) put(`${dir}/${f}`);
    await sc.run(l);
    const [a, b] = [await idAt(`${dir}/a.mkv`), await idAt(`${dir}/b.mkv`)];
    for (const id of [a, b]) mkdirSync(at(`${dir}/.catodi-trash/${id}`), { recursive: true });
    for (const f of ["a.mkv", "a.nfo"]) renameSync(at(`${dir}/${f}`), at(`${dir}/.catodi-trash/${a}/${f}`));
    copyFileSync(at(`${dir}/b.mkv`), at(`${dir}/.catodi-trash/${b}/b.mkv`));
    if (scanned) expect(await sc.run(l)).toMatchObject({ missing: 1 });
    for (const id of [a, b]) await sc.trash(id, "us_x");
    expect(tree(dir).filter((x) => !x.startsWith("."))).toEqual(["z.mkv"]);
    expect((await sc.located({ ids: [a, b], trashed: true })).map((f) => f.id).sort()).toEqual([a, b].sort());
    for (const id of [a, b]) await sc.restore(id, "us_x");
    expect(tree(dir)).toEqual(["a.de.srt", "a.mkv", "a.nfo", "b.mkv", "z.mkv"]);
    expect(await sc.run(l)).toMatchObject({ added: 0, missing: 0 });
  });

test("a move and a restore cut short are finished: the subtitles, too", async () => {
  const [l, far] = [await lib("half"), await lib("far-half")];
  for (const f of ["a.mkv", "a.de.srt", "a.nfo", "c.mkv", "c.nfo"]) put(`half/${f}`);
  await sc.run(l);
  const [a, c] = [await idAt("half/a.mkv"), await idAt("half/c.mkv")];
  mkdirSync(at("half/N"));
  renameSync(at("half/a.de.srt"), at("half/N/n.de.srt"));
  renameSync(at("half/a.mkv"), at("half/N/n.mkv"));
  await sc.relocate(a, { libraryId: l, path: at("half/N/n.mkv") }, "us_x");
  expect(tree("half/N")).toEqual(["n.de.srt", "n.mkv", "n.nfo"]);
  expect([(await rowOf(a))?.path, await sidecars(a)]).toEqual([at("half/N/n.mkv"), ["half/N/n.de.srt"]]);
  // To another disk: what lies next to the film was copied, the film not yet.
  copyFileSync(at("half/c.nfo"), at("far-half/c.nfo"));
  await sc.relocate(c, { libraryId: far, path: at("far-half/c.mkv") }, "us_x");
  expect([tree("far-half"), existsSync(at("half/c.nfo"))]).toEqual([["c.mkv", "c.nfo"], false]);

  await sc.trash(a, "us_x");
  mkdirSync(at("half/N"), { recursive: true });
  renameSync(at(`half/.catodi-trash/${a}/N/n.mkv`), at("half/N/n.mkv"));
  await sc.run(l); // the daily purge and a scan in between take nothing
  await sc.purgeExpired();
  await sc.restore(a, "us_x");
  expect(tree("half/N")).toEqual(["n.de.srt", "n.mkv", "n.nfo"]);
  expect([(await rowOf(a))?.trashedAt, await idAt("half/N/n.mkv")]).toEqual([null, a]);
});

test("the row of a file that went missing keeps no path from a restore or a rename", async () => {
  const l = await lib("stale");
  for (const f of ["a.mkv", "b.mkv", "z.mkv"]) put(`stale/${f}`);
  await sc.run(l);
  const [a, b] = [await idAt("stale/a.mkv"), await idAt("stale/b.mkv")];
  await sc.trash(a, "us_x");
  put("stale/a.mkv", "downloaded again");
  await sc.run(l);
  expect(await code(sc.restore(a, "us_x"))).toBe("files.restore-conflict");
  rmSync(at("stale/a.mkv"));
  await sc.run(l);
  await sc.restore(a, "us_x");
  expect(read("stale/a.mkv")).toBe("stale/a.mkv");
  rmSync(at("stale/a.mkv"));
  await sc.run(l);
  await sc.relocate(b, { libraryId: l, path: at("stale/a.mkv") }, "us_x");
  expect(await idAt("stale/a.mkv")).toBe(b);
});

test("a move while a scan runs is neither lost nor listed twice", async () => {
  const [a, b] = [await lib("race-a"), await lib("race-b")];
  for (const x of ["race-a/1.mkv", "race-a/2.mkv", "race-b/0.mkv"]) put(x);
  await sc.run(a);
  await sc.run(b);
  const id = await idAt("race-a/1.mkv");
  const target = { libraryId: b, path: at("race-b/1.mkv") };
  // While the library it leaves is scanned, and the one it comes to.
  for (const l of [a, b]) {
    await sc.relocate(id, { libraryId: a, path: at("race-a/1.mkv") }, "us_x");
    const [scan] = await Promise.all([sc.run(l), sc.relocate(id, target, "us_x")]);
    expect(scan.removed).toBe(0);
    await sc.run(a);
    await sc.run(b);
    const rows = (await db.db.select().from(schema.mediaFile)).filter((r) => r.path.includes("/race-"));
    expect(rows.map((r) => r.path).sort()).toEqual([at("race-a/2.mkv"), at("race-b/0.mkv"), at("race-b/1.mkv")]);
    expect(rows.filter((r) => r.missingSince)).toEqual([]);
    expect(await idAt("race-b/1.mkv")).toBe(id);
  }
});

test("bring() to a real second disk copies, keeps the time and removes the source only when told", async () => {
  // Another disk than the temp folder's, where this machine has one: memory, or the one the repo lies on.
  const own = join(import.meta.dir, "../../.artifacts");
  mkdirSync(own, { recursive: true });
  let disk: string | undefined;
  for (const d of ["/dev/shm", own])
    if (existsSync(d) && statSync(d).dev !== statSync(tmp).dev && (await freeBytes(d)) > 2 * 1024 ** 3) disk ??= d;
  if (!disk) return;
  const far = mkdtempSync(join(disk, "catodi-change-"));
  try {
    const [from, to] = [join(tmp, "x.bin"), join(far, "x.bin")];
    writeFileSync(from, Buffer.alloc(20 * 1024 ** 2, 7));
    utimesSync(from, 1_500_000_000, 1_500_000_000);
    const same = async (a: string, b: string) => readFileSync(a).equals(readFileSync(b));
    const shares: number[] = [];
    const [here, above, there] = await Promise.all([tmp, dirname(tmp), far].map(mountOf));
    expect([here === above, here === there]).toEqual([true, false]);
    const m = await bring(from, to, same, { onShare: (s) => shares.push(s) });
    expect([existsSync(from), readdirSync(far), statSync(to).mtimeMs]).toEqual([true, ["x.bin"], 1_500_000_000_000]);
    expect(shares.at(-1)).toBe(1);
    await m.done();
    expect(existsSync(from)).toBe(false);
    // A copy that is not the same never gets the name.
    await expect(bring(to, from, async () => false)).rejects.toThrow("differs");
    expect([existsSync(from), readdirSync(tmp).filter((f) => f.startsWith("x.bin"))]).toEqual([false, []]);
  } finally {
    rmSync(far, { recursive: true });
  }
});
