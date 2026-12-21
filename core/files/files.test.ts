// Libraries against a real Postgres schema and a generated media root in a temp folder (spec.md, Tests).
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Audit } from "@catodi/audit";
import { createLogger, Problem } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import postgres from "postgres";
import { createFiles } from "./files.ts";
import * as schema from "./schema.ts";

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w1_4_files_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(URL_, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(URL_, { ...schema, event }, { searchPath: name, max: 4 });
const events = createEvents({ db, log: createLogger("error", () => {}) });
const audit = { record: async () => {} } as unknown as Audit;

const tmp = mkdtempSync(join(tmpdir(), "catodi-files-"));
const root = join(tmp, "media");
for (const d of ["de/movies", "de/tv", "it", "Filme (DE)", "english-shows", "mixed", ".hidden", "cdrom"])
  mkdirSync(join(root, d), { recursive: true });
writeFileSync(join(root, "de/movies/film.mkv"), "not really a film");
for (const d of ["de/tv", "it", "Filme (DE)", "english-shows", "mixed"]) writeFileSync(join(root, d, "x.mkv"), "x");
mkdirSync(join(tmp, "elsewhere"));
symlinkSync(join(tmp, "elsewhere"), join(root, "escape"));
const files = createFiles({ db, events, audit, mediaRoot: root });

afterAll(async () => {
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
  rmSync(tmp, { recursive: true, force: true });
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

test("folders: top level and one below, hidden skipped, language from the folder then its parent", async () => {
  const list = (await files.folders()).items;
  const by = Object.fromEntries(list.map((f) => [f.path.slice(root.length + 1), f.language]));
  expect(by).toMatchObject({
    de: "de",
    "de/movies": "de",
    "de/tv": "de",
    it: "it",
    "Filme (DE)": "de",
    "english-shows": "en",
    mixed: null,
  });
  expect(Object.keys(by).some((k) => k.includes(".hidden"))).toBe(false);
  expect(by).not.toHaveProperty("cdrom"); // empty folders (an image's mount points) are never offered
});

test("a path must exist, be a folder and stay under the media root after symlinks", async () => {
  const add = (paths: string[], n = `L${Math.random()}`.slice(0, 20)) =>
    db.db.transaction((tx) => files.create(tx, { name: n, language: null, paths }, "system"));
  expect(await code(add([join(root, "escape")]))).toBe("files.folder-outside-media");
  expect(await code(add(["/etc"]))).toBe("files.folder-outside-media");
  expect(await code(add([join(root, "../elsewhere")]))).toBe("files.folder-outside-media");
  expect(await code(add([join(root, "nope")]))).toBe("files.folder-missing");
  expect(await code(add([join(root, "de/movies/film.mkv")]))).toBe("files.folder-missing");
  expect(await code(add([join(root, "de"), join(root, "de/tv")]))).toBe("files.folder-taken");
});

test("libraries: create, nested and equal paths refused, rename, name taken, folders show the holder", async () => {
  const de = await files.add({ name: "Deutsch", language: "de", paths: [join(root, "de")] }, "system");
  expect(de).toMatchObject({ name: "Deutsch", language: "de", paths: [join(root, "de")] });
  expect(de.id).toMatch(/^lb_/);
  // Relative paths resolve against the media root.
  const add = (n: string, p: string) => code(files.add({ name: n, language: null, paths: [p] }, "system"));
  expect(await add("Nested", "de/movies")).toBe("files.folder-taken");
  expect(await add("Same", join(root, "de"))).toBe("files.folder-taken");
  expect(await add("Deutsch", "it")).toBe("files.name-taken");
  const it = await files.add({ name: "Italiano", language: "it", paths: ["it"] }, "system");
  expect(await code(files.update(it.id, { name: "Deutsch" }, "system"))).toBe("files.name-taken");
  expect(await files.update(it.id, { paths: ["it", "mixed"] }, "system")).toMatchObject({
    paths: [join(root, "it"), join(root, "mixed")],
  });
  const held = (await files.folders()).items.find((f) => f.path === join(root, "de"));
  expect(held?.libraryId).toBe(de.id);
  expect((await files.libraries()).map((l) => l.name)).toEqual(["Deutsch", "Italiano"]);
});

test("deleting a library touches no file", async () => {
  const snapshot = () => {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isSymbolicLink()) out.push(`${p} -> link`);
        else if (e.isDirectory()) {
          out.push(`${p}/ ${statSync(p).mtimeMs}`);
          walk(p);
        } else out.push(`${p} ${createHash("sha256").update(readFileSync(p)).digest("hex")} ${statSync(p).mtimeMs}`);
      }
    };
    walk(root);
    return out;
  };
  const before = snapshot();
  const lib = await files.add({ name: "Gone", language: null, paths: ["english-shows"] }, "system");
  await files.remove(lib.id, "system");
  expect(await files.library(lib.id)).toBeUndefined();
  expect(await code(files.remove(lib.id, "system"))).toBe("files.library-not-found");
  expect(snapshot()).toEqual(before);
});

test("the household layout on disk: six suggestions that create without a clash, then none left", async () => {
  const media = join(tmp, "household");
  for (const r of ["movies-nas", "tv-nas", "movies-one18T", "tv-one18T"])
    for (const d of ["de", "en", "it", "trash", ...(r === "movies-nas" ? ["scripts"] : [])]) {
      mkdirSync(join(media, r, d), { recursive: true });
      writeFileSync(join(media, r, d, "x.mkv"), "x");
    }
  // A nested layout two kinds deep, an empty language folder and a title that names a language.
  for (const d of ["nas/movies/fr", "nas/movies/es", "nas/movies/It (2017)"])
    mkdirSync(join(media, d), { recursive: true });
  writeFileSync(join(media, "nas/movies/fr/x.mkv"), "x");
  writeFileSync(join(media, "nas/movies/It (2017)/x.mkv"), "x");
  const house = createFiles({ db, events, audit, mediaRoot: media });
  const { items, suggestions } = await house.folders();
  expect(items.map((f) => f.path.slice(media.length + 1))).toContain("nas/movies/fr");
  expect(items.map((f) => f.path.slice(media.length + 1))).not.toContain("nas/movies/es"); // empty
  expect(suggestions.map((s) => s.name)).toEqual([
    "Movies · de",
    "Movies · en",
    "Movies · it",
    "Movies · fr",
    "TV · de",
    "TV · en",
    "TV · it",
  ]);
  await db.db.transaction(async (tx) => {
    for (const s of suggestions) await house.create(tx, s, "system");
  });
  expect((await house.folders()).suggestions).toEqual([]);
  for (const l of (await house.libraries()).filter((l) => suggestions.some((s) => s.name === l.name)))
    await house.remove(l.id, "system");
});

test("flat layouts: a folder of titles is offered alone, a root of titles only as itself", async () => {
  const media = join(tmp, "flat");
  // filme-de/<Title (Year)>/film.mkv, serien-de/<Show>/Season 1, a nested nas/movies/de of titles, 40 films.
  for (let i = 0; i < 40; i++) {
    mkdirSync(join(media, "filme-de", `Film ${i} (20${String(i).padStart(2, "0")})`), { recursive: true });
    writeFileSync(join(media, "filme-de", `Film ${i} (20${String(i).padStart(2, "0")})`, "f.mkv"), "x");
  }
  for (const s of ["Dark", "Babylon Berlin", "Tatort"])
    mkdirSync(join(media, "serien-de", s, "Season 1"), { recursive: true });
  mkdirSync(join(media, "nas/movies/de/Heat"), { recursive: true });
  writeFileSync(join(media, "nas/movies/de/Heat/heat.mkv"), "x");
  const flat = createFiles({ db, events, audit, mediaRoot: media });
  const { items, suggestions } = await flat.folders();
  expect(items.map((f) => f.path.slice(media.length + 1)).sort()).toEqual([
    "filme-de",
    "nas",
    "nas/movies",
    "nas/movies/de",
    "serien-de",
  ]);
  expect(suggestions.map((s) => s.name).sort()).toEqual(["Movies · de", "TV · de"]);

  // The media root itself is a folder of titles: only the root is offered.
  const titles = join(tmp, "titles");
  for (const t of ["Alien (1979)", "Heat (1995)", "Up"]) mkdirSync(join(titles, t), { recursive: true });
  writeFileSync(join(titles, "Up", "up.mkv"), "x");
  writeFileSync(join(titles, "Heat (1995)", "h.mkv"), "x");
  const one = await createFiles({ db, events, audit, mediaRoot: titles }).folders();
  expect(one.items.map((f) => f.path)).toEqual([titles]);
});

test("flat layouts: libraries of loose files are never taken for titles, so their roots stay offered", async () => {
  const media = join(tmp, "loose");
  for (const lib of ["Anime", "Concerts", "Home videos"])
    for (const f of ["a.mkv", "b.mp4"]) {
      mkdirSync(join(media, lib), { recursive: true });
      writeFileSync(join(media, lib, f), "x");
    }
  const { items } = await createFiles({ db, events, audit, mediaRoot: media }).folders();
  expect(items.map((f) => f.path.slice(media.length + 1)).sort()).toEqual(["Anime", "Concerts", "Home videos"]);
});
