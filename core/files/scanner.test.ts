// The scanner against a real Postgres schema and a generated media root in a temp folder (spec.md, Tests).
import { afterAll, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { Audit } from "@catodi/audit";
import { createJobs, job, jobState } from "@catodi/jobs";
import { createLogger, Problem } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import type { Sidecar } from "@catodi/parse-name";
import { desc, eq } from "drizzle-orm";
import postgres from "postgres";
import { createFiles } from "./files.ts";
import { AUDIO, createScanner, fpQuick, GRACE_MS, MIB, matchSidecars, PROBE, SCAN, walk } from "./scanner.ts";
import * as schema from "./schema.ts";

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w2_4_scan_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(URL_, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(URL_, { ...schema, event, job, jobState }, { searchPath: name, max: 4 });
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const log = createLogger("error", () => {});
const events = createEvents({ db, log, now });
const jobs = createJobs({
  db,
  events,
  log,
  kinds: new Map([
    [PROBE, {}],
    [SCAN, {}],
  ]),
  now,
});
const recorded: { kind: string; subject?: string }[] = [];
const audit = {
  record: async (_tx: unknown, e: { kind: { kind: string }; subject?: string }) => {
    recorded.push({ kind: e.kind.kind, subject: e.subject });
  },
} as unknown as Audit;

// Small stand-ins for packages/lang and packages/parse-name, which W2.2 and W2.3 build in parallel.
const CODES: Record<string, string> = { de: "de", ger: "de", deu: "de", en: "en", eng: "en", it: "it", ita: "it" };
const baseCode = (t: string | null | undefined) => (t ? (CODES[t.toLowerCase()] ?? null) : null);
const parseSidecar = (rest: string): Sidecar => {
  const t = rest.toLowerCase().split(/[._]+/);
  return {
    language: t.map(baseCode).find((x) => x) ?? null,
    forced: t.includes("forced"),
    hearingImpaired: t.some((x) => x === "sdh" || x === "cc" || x === "hi"),
    default: t.includes("default"),
  };
};

const tmp = mkdtempSync(join(tmpdir(), "catodi-scan-"));
const root = join(tmp, "media");
mkdirSync(root);
const files = createFiles({ db, events, audit, mediaRoot: root, now });
const scanner = createScanner({ db, events, audit, jobs, mediaRoot: root, now, log, baseCode, parseSidecar });

afterAll(async () => {
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
  chmodSync(tmp, 0o755);
  rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  recorded.length = 0;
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
const put = (rel: string, body: string | Buffer) => {
  const p = join(root, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, body);
  return p;
};
let n = 0;
const lib = async (folders: string[], language: string | null = null) => {
  for (const f of folders) mkdirSync(join(root, f), { recursive: true });
  return files.add({ name: `L${++n}`, language, paths: folders }, "system");
};
const rows = async (libraryId: string) =>
  Object.fromEntries(
    (await db.db.select().from(schema.mediaFile).where(eq(schema.mediaFile.libraryId, libraryId))).map((r) => [
      r.path.slice(root.length + 1),
      r,
    ]),
  );

test("fp_quick: size as 8 bytes big-endian, then 1 MiB at start, middle and end", async () => {
  const big = Buffer.alloc(3 * MIB + 123);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31) % 251;
  const p = join(tmp, "fp.bin");
  writeFileSync(p, big);
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(big.length));
  const mid = Math.floor((big.length - MIB) / 2);
  const expected = createHash("sha256")
    .update(size)
    .update(big.subarray(0, MIB))
    .update(big.subarray(mid, mid + MIB))
    .update(big.subarray(big.length - MIB))
    .digest("hex");
  expect(await fpQuick(p, big.length)).toBe(expected);
  // The pinned vector: any change to the layout (byte order, offsets, read size) changes every mf_ ID.
  expect(expected).toBe("32a3e4a7af16f6d2ebcbb314eaf095eb26dfebd5da5de3914e749dc3f4c3da81");
  // A short file: the three reads overlap and each reads the whole file.
  writeFileSync(p, "tiny");
  const s8 = Buffer.alloc(8);
  s8.writeBigUInt64BE(4n);
  expect(await fpQuick(p, 4)).toBe(createHash("sha256").update(s8).update("tinytinytiny").digest("hex"));
});

test("walk: videos by extension, skipped folders and samples, symlinks only for files under the root", async () => {
  const w = join(root, "walk");
  for (const f of [
    "a/Movie (2001).mkv",
    "a/Movie (2001).ita.forced.srt",
    "a/Movie-sample.mkv",
    "a/sample.mp4",
    "a/notes.txt",
    "a/Clip.ISO",
    "a/Sample/b.mkv",
    "a/@eaDir/c.mkv",
    "a/.hidden.mkv",
    ".catodi-trash/d.mkv",
    "#recycle/e.mkv",
    "trash/f.mkv",
    "Trash/g.mkv",
    "a/trash/h.mkv",
  ])
    put(join("walk", f), "x");
  writeFileSync(join(tmp, "outside.mkv"), "x");
  symlinkSync(join(tmp, "outside.mkv"), join(w, "a/out.mkv"));
  symlinkSync(join(w, "a/Movie (2001).mkv"), join(w, "a/in.mkv"));
  symlinkSync(join(w, "a"), join(w, "linked-folder"));
  const f = await walk(w, root);
  expect(f.videos.map((v) => v.path.slice(w.length + 1))).toEqual([
    "a/Clip.ISO",
    "a/Movie (2001).mkv",
    "a/in.mkv",
    "a/trash/h.mkv",
  ]);
  // A scoped walk below the library folder still skips only the folder's own trash.
  expect((await walk(join(w, "a"), root, undefined, undefined, w)).videos.map((v) => basename(v.path))).toContain(
    "h.mkv",
  );
  // A scan scoped to the library folder's trash (or below it) finds nothing there either.
  expect((await walk(join(w, "trash"), root, undefined, undefined, w)).videos).toEqual([]);
  expect((await walk(join(w, "Trash"), root, undefined, undefined, w)).videos).toEqual([]);
  expect(f.subs.map((s) => s.slice(w.length + 1))).toEqual(["a/Movie (2001).ita.forced.srt"]);
  // Catodi Music's set: audio files only, any case, the same skip rules.
  put("walk/b/01 Song.FLAC", "x");
  put("walk/b/02 Song.mp3", "x");
  put("walk/b/sample.flac", "x");
  put("walk/trash/03 Song.flac", "x");
  const audio = await walk(w, root, undefined, new Set(AUDIO));
  expect(audio.videos.map((v) => v.path.slice(w.length + 1))).toEqual(["b/01 Song.FLAC", "b/02 Song.mp3"]);
  rmSync(w, { recursive: true });
});

test("sidecars: prefix in the same folder (longest wins), Subs folders, .sub only with its .idx", () => {
  const v = ["/m/A/Movie.mkv", "/m/A/Movie.Extended.mkv", "/m/B/Show.S01E01.mkv", "/m/C/Film.mkv", "/m/C/Other.mkv"];
  const subs = [
    "/m/A/Movie.ita.srt",
    "/m/A/Movie.Extended.eng.forced.srt",
    "/m/A/Movie.eng.0.srt",
    "/m/A/Unrelated.srt",
    "/m/B/Subs/2_English.srt",
    "/m/B/Subs/Show.S01E01.de.srt",
    "/m/C/Subs/Film/3_Italian.srt",
    "/m/C/Subs/Loose.srt",
    "/m/A/Movie.idx",
    "/m/A/Movie.sub",
    "/m/A/Movie.en.sub",
  ];
  const got = matchSidecars(v, subs).map((m) => [m.path, m.video, m.rest]);
  expect(got).toEqual([
    ["/m/A/Movie.ita.srt", "/m/A/Movie.mkv", ".ita"],
    ["/m/A/Movie.Extended.eng.forced.srt", "/m/A/Movie.Extended.mkv", ".eng.forced"],
    ["/m/A/Movie.eng.0.srt", "/m/A/Movie.mkv", ".eng.0"],
    ["/m/B/Subs/2_English.srt", "/m/B/Show.S01E01.mkv", ".2_English"],
    ["/m/B/Subs/Show.S01E01.de.srt", "/m/B/Show.S01E01.mkv", ".de"],
    ["/m/C/Subs/Film/3_Italian.srt", "/m/C/Film.mkv", ".3_Italian"],
    ["/m/A/Movie.idx", "/m/A/Movie.mkv", ""],
  ]);
  // Next to a file made from it, a disc image owns no subtitles: in the trash it would take them along.
  expect(matchSidecars(["/m/D/Movie.iso", "/m/D/Movie.mkv"], ["/m/D/Movie.de.srt"])[0]?.video).toBe("/m/D/Movie.mkv");
  // A name that only begins alike is another film's; a year after it too, once there are other films.
  expect(matchSidecars(["/m/Up.mkv"], ["/m/Upstream.de.srt"])).toEqual([]);
  expect(matchSidecars(["/m/Up.mkv", "/m/X.mkv"], ["/m/Up Again (2003).srt"])).toEqual([]);
  // [the subtitle, whether it is Up's: alone in its folder, next to another film]
  for (const [name, alone, among] of [
    ["Up.2009.German", true, true],
    ["Up (2009).de", true, true],
    ["Up de forced", true, true],
    ["Up.2", true, true],
    ["Upv2.de", true, true],
    ["Up Full", true, false],
    ["Up Again.de", true, false],
    ["Up II", true, false],
    ["Up Again (2003).de", false, false],
    ["Up.Again.2003.de", true, false],
  ] as const)
    for (const [others, own] of [
      [[], alone],
      [["/m/D/X.mkv"], among],
    ] as const)
      expect([name, matchSidecars(["/m/D/Up.mkv", ...others], [`/m/D/${name}.srt`]).length]).toEqual([
        name,
        Number(own),
      ]);
  // A name with its episode or year is whole: what follows is no other film, also in a season's folder.
  for (const [video, sub] of [
    ["Show S01E01", "Show S01E01 The Pilot.en"],
    ["Show - S01E01", "Show - S01E01 [BD 1920x1080]"],
    ["Show 1x01", "Show 1x01 1080p WEB.de"],
    ["Show - 05", "Show - 05 The Pilot.en"],
    ["Up (2009)", "Up (2009) 1080p BluRay.de"],
  ])
    expect([sub, matchSidecars([`/m/D/${video}.mkv`, "/m/D/X.mkv"], [`/m/D/${sub}.srt`])[0]?.video]).toEqual([
      sub,
      `/m/D/${video}.mkv`,
    ]);
});

test("identity: L0 rescan changes nothing; rename, move across folders (L1) and copy-then-delete (L2) keep the ID", async () => {
  const l = await lib(["id/one", "id/two"]);
  put("id/one/A (2001)/A.mkv", "film a");
  put("id/one/B (2002)/B.mkv", "film b");
  put("id/one/C (2003)/C.mkv", "film c");
  const first = await scanner.run(l.id);
  expect(first).toMatchObject({ files: 3, added: 3, changed: 0, moved: 0, missing: 0, removed: 0 });
  const ids = Object.fromEntries(Object.entries(await rows(l.id)).map(([p, r]) => [p, r.id]));
  expect(Object.values(ids).every((i) => /^mf_[0-9a-z]{16}$/.test(i))).toBe(true);

  expect(await scanner.run(l.id)).toMatchObject({ files: 3, added: 0, changed: 0, moved: 0 });

  renameSync(join(root, "id/one/A (2001)/A.mkv"), join(root, "id/one/A (2001)/A renamed.mkv"));
  mkdirSync(join(root, "id/two/B (2002)"));
  renameSync(join(root, "id/one/B (2002)/B.mkv"), join(root, "id/two/B (2002)/B.mkv"));
  copyFileSync(join(root, "id/one/C (2003)/C.mkv"), join(root, "id/two/C.mkv"));
  unlinkSync(join(root, "id/one/C (2003)/C.mkv"));
  expect(await scanner.run(l.id)).toMatchObject({ added: 0, moved: 3, missing: 0 });
  const after = await rows(l.id);
  expect(after["id/one/A (2001)/A renamed.mkv"]?.id).toBe(ids["id/one/A (2001)/A.mkv"]);
  expect(after["id/two/B (2002)/B.mkv"]?.id).toBe(ids["id/one/B (2002)/B.mkv"]);
  expect(after["id/two/C.mkv"]?.id).toBe(ids["id/one/C (2003)/C.mkv"]);

  // Same path, other content: same ID, probe fields cleared.
  writeFileSync(join(root, "id/two/C.mkv"), "film c, upgraded");
  expect(await scanner.run(l.id)).toMatchObject({ changed: 1, added: 0 });
  expect((await rows(l.id))["id/two/C.mkv"]?.id).toBe(ids["id/one/C (2003)/C.mkv"]);
});

test("missing: grace of 30 days, back under its ID, then dropped; after that id_key still gives the old ID", async () => {
  const l = await lib(["miss"]);
  put("miss/keep.mkv", "keep");
  const p = put("miss/gone.mkv", "gone");
  await scanner.run(l.id);
  const id = (await rows(l.id))["miss/gone.mkv"]?.id;
  renameSync(p, join(tmp, "parked.mkv"));
  expect(await scanner.run(l.id)).toMatchObject({ missing: 1 });
  expect((await rows(l.id))["miss/gone.mkv"]?.missingSince?.getTime()).toBe(clock);
  renameSync(join(tmp, "parked.mkv"), p);
  expect(await scanner.run(l.id)).toMatchObject({ missing: 0, added: 0 });
  expect((await rows(l.id))["miss/gone.mkv"]).toMatchObject({ id, missingSince: null });

  renameSync(p, join(tmp, "parked.mkv"));
  await scanner.run(l.id);
  clock += GRACE_MS - 1000;
  expect(await scanner.run(l.id)).toMatchObject({ missing: 1, removed: 0 });
  clock += 2000;
  expect(await scanner.run(l.id)).toMatchObject({ missing: 0, removed: 1 });
  expect((await rows(l.id))["miss/gone.mkv"]).toBeUndefined();
  renameSync(join(tmp, "parked.mkv"), join(root, "miss/restored.mkv"));
  expect(await scanner.run(l.id)).toMatchObject({ added: 1 });
  expect((await rows(l.id))["miss/restored.mkv"]?.id).toBe(id);
});

test("an unmounted or emptied folder marks nothing missing and fails with files.folder-unavailable", async () => {
  const l = await lib(["mnt/a", "mnt/b"]);
  put("mnt/a/x.mkv", "x");
  put("mnt/b/y.mkv", "y");
  await scanner.run(l.id);
  renameSync(join(root, "mnt/a"), join(tmp, "unmounted"));
  put("mnt/b/z.mkv", "z");
  expect(await code(scanner.run(l.id))).toBe("files.folder-unavailable");
  const r = await rows(l.id);
  expect(r["mnt/a/x.mkv"]?.missingSince).toBeNull();
  expect(r["mnt/b/z.mkv"]).toBeDefined();
  mkdirSync(join(root, "mnt/a"));
  const err = await scanner.run(l.id).catch((e) => e);
  expect(err.code).toBe("files.folder-unavailable");
  expect(err.retryable).not.toBe(false); // the queue tries again: the disks may mount after the server started
  expect((await rows(l.id))["mnt/a/x.mkv"]?.missingSince).toBeNull();
  rmSync(join(root, "mnt/a"), { recursive: true });
  renameSync(join(tmp, "unmounted"), join(root, "mnt/a"));
  expect(await code(scanner.run(l.id))).toBe("ok");
});

test("an unreadable file or folder is skipped: the scan goes on and marks nothing under it missing", async () => {
  const l = await lib(["deny"]);
  put("deny/Show/a.mkv", "a");
  put("deny/b.mkv", "b");
  await scanner.run(l.id);
  const before = await rows(l.id);
  put("deny/b.mkv", "b grew");
  put("deny/c.mkv", "c");
  // EACCES by injection: root (the CI container) ignores chmod 000.
  const eacces = () => Promise.reject(Object.assign(new Error("EACCES"), { code: "EACCES" }));
  const { readdir, open } = fsp;
  const rd = spyOn(fsp, "readdir").mockImplementation(((p: string, o: never) =>
    p === join(root, "deny/Show") ? eacces() : readdir(p, o)) as never);
  const op = spyOn(fsp, "open").mockImplementation(((p: string, f: never) =>
    p === join(root, "deny/b.mkv") || p === join(root, "deny/c.mkv") ? eacces() : open(p, f)) as never);
  // Each skipped path is counted in the result and logged once with its code.
  const lines: { path: string; code: string }[] = [];
  const logged = createLogger("warn", (line) => lines.push(JSON.parse(line)));
  const watched = createScanner({ db, events, audit, jobs, mediaRoot: root, now, log: logged, baseCode, parseSidecar });
  try {
    expect(await watched.run(l.id)).toMatchObject({ added: 0, changed: 0, skipped: 3 });
  } finally {
    rd.mockRestore();
    op.mockRestore();
  }
  const r = await rows(l.id);
  expect(Object.keys(r).sort()).toEqual(["deny/Show/a.mkv", "deny/b.mkv"]);
  expect(r["deny/Show/a.mkv"]?.missingSince).toBeNull();
  expect(r["deny/b.mkv"]).toMatchObject({ missingSince: null, size: before["deny/b.mkv"]?.size });
  expect(lines.map((x) => [x.path.slice(root.length + 1), x.code])).toEqual([
    ["deny/Show", "EACCES"],
    ["deny/b.mkv", "EACCES"],
    ["deny/c.mkv", "EACCES"],
  ]);
  expect(await scanner.run(l.id)).toMatchObject({ added: 1, changed: 1, skipped: 0 });
});

test("moving the last files out of a folder into the library's other folder is a move, not an unmounted disk (LIB-2)", async () => {
  const l = await lib(["mv/a", "mv/b"]);
  put("mv/a/Show/x.mkv", "moved x");
  put("mv/a/Show/y.mkv", "moved y");
  put("mv/b/z.mkv", "stays");
  await scanner.run(l.id);
  const before = await rows(l.id);
  // Within one filesystem (same inode), then emptied: the folder is left empty, as a file manager leaves it.
  mkdirSync(join(root, "mv/b/Show"), { recursive: true });
  renameSync(join(root, "mv/a/Show/x.mkv"), join(root, "mv/b/Show/x.mkv"));
  // Across filesystems a move is a copy and a delete: a new inode, the same bytes.
  put("mv/b/Show/y.mkv", "moved y");
  rmSync(join(root, "mv/a/Show"), { recursive: true });
  expect(await scanner.run(l.id)).toMatchObject({ moved: 2, added: 0 });
  const after = await rows(l.id);
  expect(Object.keys(after).sort()).toEqual(["mv/b/Show/x.mkv", "mv/b/Show/y.mkv", "mv/b/z.mkv"]);
  expect(after["mv/b/Show/x.mkv"]).toMatchObject({ id: before["mv/a/Show/x.mkv"]?.id, missingSince: null });
  expect(after["mv/b/Show/y.mkv"]).toMatchObject({ id: before["mv/a/Show/y.mkv"]?.id, missingSince: null });
  // The folder removed altogether afterwards: nothing is known under it any more, so the scan stays fine.
  rmSync(join(root, "mv/a"), { recursive: true });
  expect(await code(scanner.run(l.id))).toBe("ok");

  // Only some of an emptied folder's files turned up elsewhere: still a disk to wait for.
  const m = await lib(["mv2/a", "mv2/b"]);
  put("mv2/a/p.mkv", "p bytes");
  put("mv2/a/q.mkv", "q bytes");
  await scanner.run(m.id);
  renameSync(join(root, "mv2/a/p.mkv"), join(root, "mv2/b/p.mkv"));
  unlinkSync(join(root, "mv2/a/q.mkv"));
  expect(await code(scanner.run(m.id))).toBe("files.folder-unavailable");
  expect((await rows(m.id))["mv2/a/q.mkv"]?.missingSince).toBeNull();
});

test("an interrupted scan marks nothing missing", async () => {
  const l = await lib(["intr"]);
  const p = put("intr/x.mkv", "x");
  await scanner.run(l.id);
  unlinkSync(p);
  const ctrl = new AbortController();
  ctrl.abort();
  await expect(scanner.run(l.id, { signal: ctrl.signal })).rejects.toThrow();
  expect((await rows(l.id))["intr/x.mkv"]?.missingSince).toBeNull();
});

test("probes: queued per new file as a worker job; the result lands in media_stream, sidecars after it", async () => {
  const l = await lib(["probe"], "it");
  put("probe/Movie (2001)/Movie (2001).mkv", "movie");
  put("probe/Movie (2001)/Movie (2001).ita.forced.srt", "1");
  put("probe/Movie (2001)/Movie (2001).eng.sdh.srt", "1");
  put("probe/Movie (2001)/Subs/2_English.srt", "1");
  put("probe/Bad.mkv", "bad");
  await scanner.run(l.id);
  const r = await rows(l.id);
  const mf = r["probe/Movie (2001)/Movie (2001).mkv"]?.id ?? "";
  const bad = r["probe/Bad.mkv"]?.id ?? "";
  const queued = await db.db.select().from(job).where(eq(job.kind, PROBE));
  const mine = queued.find((j) => j.dedupeKey === mf);
  expect(mine?.payload).toEqual({ kind: "probe", source: { path: join(root, "probe/Movie (2001)/Movie (2001).mkv") } });
  // A rescan does not queue a second probe.
  await scanner.run(l.id);
  expect((await db.db.select().from(job).where(eq(job.dedupeKey, mf))).length).toBe(1);

  for (let c = await jobs.claim({ kinds: [PROBE], by: "wk" }); c; c = await jobs.claim({ kinds: [PROBE], by: "wk" })) {
    const key = queued.find((j) => j.id === c?.id)?.dedupeKey;
    if (key === mf)
      await jobs.complete(c.id, c.attempt, {
        container: "matroska",
        durationMs: 5_400_000,
        sizeBytes: 5,
        bitrate: 8_000_000,
        chapters: [
          { startMs: 0, endMs: 60_000, title: "Opening" },
          { startMs: 60_000, endMs: 5_400_000, title: "Movie" },
          // int4 limit: the protocol refuses more, so nothing can overflow the column.
          { startMs: 0, endMs: 2_147_483_647, title: "Max" },
        ],
        streams: [
          {
            ...{ index: 0, type: "video", codec: "hevc", width: 3840, height: 2160, default: true, forced: false },
            ...{ hdr: "dv", dvProfile: 8, dvCompat: 4, codecTag: "hvc1" },
          },
          { index: 1, type: "audio", codec: "eac3", channels: 6, language: "ger", default: true, forced: false },
          { index: 2, type: "audio", codec: "aac", channels: 2, default: false, forced: false },
          { index: 3, type: "attachment", codec: "ttf", default: false, forced: false },
          {
            index: 4,
            type: "subtitle",
            codec: "subrip",
            language: "eng",
            title: "English SDH",
            default: false,
            forced: false,
          },
          {
            ...{ index: 8, type: "subtitle", codec: "subrip", language: "ger", title: "german forced" },
            ...{ default: false, forced: false },
          },
        ],
      });
    else if (key === bad) await jobs.fail(c.id, c.attempt, { code: "probe.unreadable", retryable: false });
    else
      await jobs.complete(c.id, c.attempt, {
        container: "x",
        durationMs: null,
        sizeBytes: null,
        bitrate: null,
        streams: [],
      });
    await scanner.applyProbe(c.id);
  }
  const v = await scanner.version(mf);
  expect(v).toMatchObject({
    container: "matroska",
    durationMs: 5_400_000,
    bitrateKbps: 8000,
    path: "Movie (2001)/Movie (2001).mkv",
    folder: "probe", // the library folder below the media root, never the host's absolute path
  });
  expect(v?.streams.map((s) => [s.index, s.kind, s.language, s.hdr, s.hearingImpaired, s.forced, s.external])).toEqual([
    [0, "video", null, "dv", false, false, false],
    [1, "audio", "de", null, false, false, false],
    [2, "audio", null, null, false, false, false],
    [4, "subtitle", "en", null, true, false, false],
    [8, "subtitle", "de", null, false, true, false], // PLAY-5: titled "german forced", not flagged
    [9, "subtitle", "en", null, true, false, true],
    [10, "subtitle", "it", null, false, true, true],
    [11, "subtitle", null, null, false, false, true], // the test scanner's parseSidecar knows ".eng"-style tags only
  ]);
  // PLAY-10/11: the DV base and the sample entry; PLAY-14: each sidecar's path from the video's folder.
  expect(v?.streams[0]).toMatchObject({ dvProfile: 8, dvCompat: 4, codecTag: "hvc1" });
  expect(v?.streams.filter((s) => s.external).map((s) => s.sidecar)).toEqual([
    "Movie (2001).eng.sdh.srt",
    "Movie (2001).ita.forced.srt",
    "Subs/2_English.srt",
  ]);
  expect(v?.streams[1]).not.toHaveProperty("sidecar");
  expect(
    (
      await db.db
        .select()
        .from(schema.mediaChapter)
        .where(eq(schema.mediaChapter.fileId, mf))
        .orderBy(schema.mediaChapter.idx)
    ).map((c) => [c.idx, c.startMs, c.title]),
  ).toEqual([
    [0, 0, "Opening"],
    [1, 60_000, "Movie"],
    [2, 0, "Max"],
  ]);
  expect((await rows(l.id))["probe/Bad.mkv"]?.probeError).toBe("probe.unreadable");
  expect(await scanner.scanSummary(l.id)).toMatchObject({ unreadable: 1, files: 2 });
});

test("duplicates: hardlinks never, true duplicates, the de/en copy never, versions, editions, mismatches, dismiss", async () => {
  const de = await lib(["dup/de"], "de");
  const en = await lib(["dup/en"], "en");
  put("dup/de/SW/sw.mkv", "star wars");
  put("dup/en/SW/sw.mkv", "star wars");
  put("dup/de/Hard/h.mkv", "hardlinked");
  linkSync(join(root, "dup/de/Hard/h.mkv"), join(root, "dup/de/Hard/h2.mkv"));
  put("dup/de/V/v1.mkv", "version one");
  put("dup/de/V/v2.mkv", "version two");
  put("dup/de/V/v3.mkv", "version three");
  put("dup/de/E/cut.mkv", "theatrical");
  put("dup/de/E/dc.mkv", "directors cut");
  put("dup/en/Copy/en.mkv", "english copy");
  put("dup/en/Other/o.mkv", "same bytes"); // matched to another item than its twin below
  put("dup/en/Other/o2.mkv", "same bytes");
  await scanner.run(de.id);
  await scanner.run(en.id);
  const r = { ...(await rows(de.id)), ...(await rows(en.id)) };
  const id = (p: string) => r[`dup/${p}`]?.id ?? "";
  const langs = async (f: string, audio: (string | null)[]) =>
    db.db.transaction((tx) =>
      scanner.writeStreams(tx, id(f), {
        embedded: audio.map((language, index) => ({
          fileId: id(f),
          index,
          kind: "audio" as const,
          codec: "aac",
          language,
        })),
      }),
    );
  await db.db.transaction(async (tx) => {
    for (const [f, item, ed] of [
      ["de/SW/sw.mkv", "it_sw", null],
      ["en/SW/sw.mkv", "it_sw", null],
      ["de/Hard/h.mkv", "it_h", null],
      ["de/Hard/h2.mkv", "it_h", null],
      ["de/V/v1.mkv", "it_v", null],
      ["de/V/v2.mkv", "it_v", null],
      ["de/V/v3.mkv", "it_v", null],
      ["de/E/cut.mkv", "it_e", null],
      ["de/E/dc.mkv", "it_e", "Director's Cut"],
      ["en/Copy/en.mkv", "it_v", null],
      ["en/Other/o.mkv", "it_o1", null],
      ["en/Other/o2.mkv", "it_o2", null],
    ] as const)
      await scanner.setItem(tx, id(f), item, ed);
  });
  await langs("de/V/v1.mkv", ["de", "en"]);
  await langs("de/V/v2.mkv", ["en"]);
  await langs("de/V/v3.mkv", ["it"]); // disjoint from v2 ({en}) but overlaps nothing: a copy of each
  await langs("en/Copy/en.mkv", [null]); // untagged in the en library: en, but another library anyway

  const pair = (d: { class: string; a: { id: string }; b: { id: string } }) =>
    [d.class, ...[d.a.id, d.b.id].map((x) => Object.keys(r).find((k) => r[k]?.id === x))].join(" ");
  const listed = (await scanner.duplicates(de.id)).map(pair);
  const sw = [
    "true-duplicate",
    ...[id("de/SW/sw.mkv"), id("en/SW/sw.mkv")].sort().map((x) => Object.keys(r).find((k) => r[k]?.id === x)),
  ].join(" ");
  expect(listed).toContain(sw);
  expect(listed.filter((p) => p.includes("Hard"))).toEqual([]);
  expect(listed.filter((p) => p.includes("/E/"))).toEqual([]);
  expect(listed.filter((p) => p.includes("Copy"))).toEqual([]);
  expect(listed.filter((p) => p.startsWith("version"))).toHaveLength(1);
  expect(listed.find((p) => p.startsWith("version"))).toContain("v1.mkv");
  expect(listed.find((p) => p.startsWith("version"))).toContain("v2.mkv");
  // The byte-identical pair is listed under the en library too; the twins on two items are a mismatch.
  const enList = (await scanner.duplicates(en.id)).map(pair);
  expect(enList).toContain(sw);
  expect(enList.filter((p) => p.startsWith("possible-mismatch"))).toHaveLength(1);
  expect((await scanner.duplicates(en.id, "possible-mismatch"))[0]?.action).toBe("review");
  expect((await scanner.duplicates(de.id, undefined, 1)).map(pair)).toEqual(listed.slice(0, 1));
  // Health counts the pairs to act on apart from the items with several versions (ADMIN-4).
  expect((await scanner.health()).libraries.get(de.id)).toMatchObject({
    duplicates: listed.filter((p) => !p.startsWith("version")).length,
    versions: 1,
  });

  expect(await code(scanner.dismissDuplicate(id("de/V/v1.mkv"), id("de/V/v1.mkv"), "us_x"))).toBe("files.same-file");
  await scanner.dismissDuplicate(id("de/V/v2.mkv"), id("de/V/v1.mkv"), "us_x");
  await scanner.dismissDuplicate(id("de/V/v2.mkv"), id("de/V/v1.mkv"), "us_x");
  expect(recorded.filter((a) => a.kind === "duplicate.dismissed")).toHaveLength(1);
  expect(await scanner.duplicates(de.id, "version")).toEqual([]);
});

test("duplicates: a caller asking for 500 and one more learns there are more", async () => {
  const many = await lib(["many"]);
  for (let i = 0; i < 33; i++) put(`many/M${i}/m.mkv`, "the same bytes in every file"); // 528 pairs
  await scanner.run(many.id);
  expect(await scanner.duplicates(many.id)).toHaveLength(500);
  expect(await scanner.duplicates(many.id, undefined, 501)).toHaveLength(501);
  expect(await scanner.duplicates(many.id, undefined, 10_000)).toHaveLength(501);
});

test("a byte-identical second file gets its own ID through the collision rule", async () => {
  const l = await lib(["twin"]);
  put("twin/a.mkv", "twin bytes");
  put("twin/b.mkv", "twin bytes");
  await scanner.run(l.id);
  const r = await rows(l.id);
  expect(r["twin/a.mkv"]?.id).not.toBe(r["twin/b.mkv"]?.id);
});

test("trash moves the file and its sidecars into .catodi-trash and keeps the row trashed; read-only answers files.read-only", async () => {
  const l = await lib(["trash"]);
  put("trash/M/m.mkv", "trash me");
  put("trash/M/m.ita.srt", "1");
  put("trash/K/k.mkv", "keep me");
  await scanner.run(l.id);
  const r = await rows(l.id);
  await scanner.trash(r["trash/M/m.mkv"]?.id ?? "", "us_x");
  const dir = `trash/.catodi-trash/${r["trash/M/m.mkv"]?.id}/M`;
  expect(existsSync(join(root, dir, "m.mkv"))).toBe(true);
  expect(existsSync(join(root, dir, "m.ita.srt"))).toBe(true);
  expect(existsSync(join(root, "trash/M/m.mkv"))).toBe(false);
  expect((await rows(l.id))["trash/M/m.mkv"]?.trashedAt?.getTime()).toBe(clock);
  expect(await scanner.version(r["trash/M/m.mkv"]?.id ?? "")).toBeUndefined();
  expect(recorded.map((a) => a.kind)).toContain("file.trashed");
  expect(await scanner.run(l.id)).toMatchObject({ files: 1, missing: 0 });

  // A read-only folder by chmod; root ignores the mode bits (the CI container runs as root), so only as a user.
  if (process.getuid?.() !== 0) {
    chmodSync(join(root, "trash/K"), 0o555);
    chmodSync(join(root, "trash"), 0o555);
    expect(await code(scanner.trash(r["trash/K/k.mkv"]?.id ?? "", "us_x"))).toBe("files.read-only");
    expect(existsSync(join(root, "trash/K/k.mkv"))).toBe(true);
    chmodSync(join(root, "trash"), 0o755);
    chmodSync(join(root, "trash/K"), 0o755);
  }
  expect(await code(scanner.trash("mf_0000000000000000", "us_x"))).toBe("files.file-not-found");
});

test("scan requests dedupe on the library and leave one activity entry; the summary follows the job", async () => {
  const l = await lib(["req"]);
  expect(await scanner.scanSummary(l.id)).toMatchObject({ state: "never", jobId: null });
  const a = await scanner.scan(l.id, "us_x");
  const b = await scanner.scan(l.id, "us_x");
  expect(a.state).toBe("queued");
  expect(b.jobId).toBe(a.jobId);
  expect(recorded.filter((e) => e.kind === "library.scan-requested")).toHaveLength(1);
  await scanner.scan(l.id, "system");
  expect(recorded.filter((e) => e.kind === "library.scan-requested")).toHaveLength(1);
  expect(await code(scanner.scan("lb_00000000000000000000000000", "us_x"))).toBe("files.library-not-found");
  const c = await jobs.claim({ kinds: [SCAN], by: "server" });
  if (!c) throw new Error("no scan job");
  await jobs.complete(c.id, c.attempt, await scanner.run(l.id));
  expect(await scanner.scanSummary(l.id)).toMatchObject({ state: "done", jobId: a.jobId, added: 0 });
});

// --- M4 (W4.8): restore, purge, health counts -------------------------------------------------------------------

test("restore puts a trashed file and its sidecar back under the same ID and item; a taken path is a conflict", async () => {
  const l = await lib(["rest"]);
  put("rest/F/f.mkv", "restore me");
  put("rest/F/f.ita.srt", "1");
  await scanner.run(l.id);
  const id = (await rows(l.id))["rest/F/f.mkv"]?.id ?? "";
  await db.db.transaction((tx) => scanner.setItem(tx, id, "it_aaaaaaaaaaaaaaaa", null));
  await scanner.trash(id, "us_x");
  expect((await scanner.trashList({ libraryId: l.id, limit: 10 })).items).toEqual([
    {
      id,
      libraryId: l.id,
      itemId: "it_aaaaaaaaaaaaaaaa",
      path: "F/f.mkv",
      size: 10,
      trashedAt: new Date(clock).toISOString(),
      purgeAt: new Date(clock + GRACE_MS).toISOString(),
    },
  ]);
  // A scan while it is in the trash neither sees it missing nor finds it in .catodi-trash.
  expect(await scanner.run(l.id)).toMatchObject({ files: 0, missing: 0, added: 0 });

  put("rest/F/f.mkv", "someone else");
  expect(await code(scanner.restore(id, "us_x"))).toBe("files.restore-conflict");
  expect(existsSync(join(root, `rest/.catodi-trash/${id}/F/f.mkv`))).toBe(true);
  await scanner.run(l.id); // the newcomer takes the path as a new row while the old one waits in the trash
  unlinkSync(join(root, "rest/F/f.mkv"));
  await scanner.run(l.id); // it went again: its row waits out its grace, and holds no path meanwhile

  expect(await scanner.restore(id, "us_y")).toMatchObject({ itemId: "it_aaaaaaaaaaaaaaaa" });
  expect(existsSync(join(root, "rest/F/f.mkv"))).toBe(true);
  expect(existsSync(join(root, "rest/F/f.ita.srt"))).toBe(true);
  expect(recorded.map((a) => a.kind)).toContain("file.restored");
  expect(await scanner.version(id)).toMatchObject({ id, itemId: "it_aaaaaaaaaaaaaaaa", path: "F/f.mkv" });
  expect(await scanner.run(l.id)).toMatchObject({ files: 1, added: 0, changed: 0, missing: 0 });
  expect(await code(scanner.restore(id, "us_x"))).toBe("files.file-not-found");
});

test("a missing file is forgotten on request: only its entry, never one that is there again or on a disk that is away", async () => {
  const l = await lib(["forget"]);
  for (const x of ["gone", "back", "stays"]) put(`forget/${x}.mkv`, x);
  await scanner.run(l.id);
  const r = await rows(l.id);
  const [gone, back, stays] = ["gone", "back", "stays"].map((x) => r[`forget/${x}.mkv`]?.id ?? "") as string[];
  for (const x of ["gone", "back"]) unlinkSync(join(root, `forget/${x}.mkv`));
  await scanner.run(l.id);
  const ids = [gone, back, stays] as string[];
  renameSync(join(root, "forget"), join(tmp, "forget-away"));
  expect(await code(scanner.forget(ids, "us_x"))).toBe("files.folder-unavailable");
  renameSync(join(tmp, "forget-away"), join(root, "forget"));
  put("forget/back.mkv", "back");
  expect(await scanner.forget(ids, "us_x")).toBe(1);
  expect(Object.keys(await rows(l.id)).sort()).toEqual(["forget/back.mkv", "forget/stays.mkv"]);
  expect(readFileSync(join(root, "forget/back.mkv"), "utf8")).toBe("back");
  expect(recorded.filter((a) => a.kind === "file.forgotten").map((a) => a.subject)).toEqual([gone as string]);
});

test("the purge job deletes only files trashed over 30 days ago, also when their trash copy is not there today", async () => {
  const l = await lib(["purge"]);
  put("purge/old.mkv", "old one");
  put("purge/new.mkv", "new one");
  put("purge/gone.mkv", "gone one");
  await scanner.run(l.id);
  const r = await rows(l.id);
  const [oldId, newId, goneId] = ["old", "new", "gone"].map((x) => r[`purge/${x}.mkv`]?.id ?? "");
  await scanner.trash(oldId ?? "", "us_x");
  clock += 20 * 24 * 3600_000;
  await scanner.trash(newId ?? "", "us_x");
  await scanner.trash(goneId ?? "", "us_x");
  unlinkSync(join(root, `purge/.catodi-trash/${goneId}/gone.mkv`));
  clock += 10 * 24 * 3600_000 + 1;
  expect((await scanner.purgeExpired()).purged).toBeGreaterThanOrEqual(1); // earlier tests' trash is due too
  expect(existsSync(join(root, `purge/.catodi-trash/${oldId}/old.mkv`))).toBe(false);
  expect(existsSync(join(root, `purge/.catodi-trash/${newId}/new.mkv`))).toBe(true);
  expect(Object.keys(await rows(l.id)).sort()).toEqual(["purge/gone.mkv", "purge/new.mkv"]);
  const purged = recorded.filter((a) => a.kind === "file.purged").map((a) => a.subject);
  expect(purged).toContain(oldId);
  expect(purged).not.toContain(goneId); // one disk of a pool may be off
  expect(purged).not.toContain(newId);
  // A person may purge earlier; only trashed files can be purged.
  await scanner.purge(newId ?? "", "us_x");
  expect(existsSync(join(root, `purge/.catodi-trash/${newId}/new.mkv`))).toBe(false);
  expect(await code(scanner.purge(newId ?? "", "us_x"))).toBe("files.file-not-found");
});

test("the purge job leaves the trash of an unmounted or emptied folder alone", async () => {
  const l = await lib(["unmounted"]);
  put("unmounted/a.mkv", "on a disk that goes away");
  put("unmounted/b.mkv", "stays put");
  await scanner.run(l.id);
  const id = (await rows(l.id))["unmounted/a.mkv"]?.id ?? "";
  await scanner.trash(id, "us_x");
  clock += 31 * 24 * 3600_000;
  renameSync(join(root, "unmounted"), join(tmp, "unmounted-away"));
  await scanner.purgeExpired();
  expect(await code(scanner.purge(id, "us_x"))).toBe("files.folder-unavailable");
  mkdirSync(join(root, "unmounted")); // an empty mount point
  await scanner.purgeExpired();
  rmSync(join(root, "unmounted"), { recursive: true });
  renameSync(join(tmp, "unmounted-away"), join(root, "unmounted"));
  expect((await rows(l.id))["unmounted/a.mkv"]?.trashedAt).toBeTruthy();
  await scanner.purgeExpired();
  expect(existsSync(join(root, `unmounted/.catodi-trash/${id}/a.mkv`))).toBe(false);
  expect((await rows(l.id))["unmounted/a.mkv"]).toBeUndefined();
});

/** Writes `m.mkv` and its sidecar with this body, scans and trashes them; returns its ID. */
async function trashAs(l: { id: string }, dir: string, body: string) {
  put(`${dir}/m.mkv`, body);
  put(`${dir}/m.ita.srt`, `${body} sub`);
  await scanner.run(l.id);
  const mine = await db.db.select().from(schema.mediaFile).where(eq(schema.mediaFile.libraryId, l.id));
  const id = mine.find((r) => !r.trashedAt)?.id ?? "";
  await scanner.trash(id, "us_x");
  clock += 1000;
  return id;
}
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("two files trashed from the same path each come back as themselves", async () => {
  const l = await lib(["twice"]);
  const a = await trashAs(l, "twice", "first");
  const b = await trashAs(l, "twice", "second one");
  await scanner.restore(a, "us_x");
  expect([read("twice/m.mkv"), read("twice/m.ita.srt")]).toEqual(["first", "first sub"]);
  await scanner.trash(a, "us_x");
  await scanner.purge(a, "us_x");
  await scanner.restore(b, "us_x");
  expect([read("twice/m.mkv"), read("twice/m.ita.srt")]).toEqual(["second one", "second one sub"]);
});

test("files trashed by 1.0.0 (no ID folder): the last one trashed from a path owns what lies there", async () => {
  const l = await lib(["legacy"]);
  const a = await trashAs(l, "legacy", "first");
  const b = await trashAs(l, "legacy", "second one");
  // As 1.0.0 left it: b's copies overwrote a's.
  const trash = join(root, "legacy/.catodi-trash");
  for (const f of ["m.mkv", "m.ita.srt"]) renameSync(join(trash, b, f), join(trash, f));
  for (const id of [a, b]) rmSync(join(trash, id), { recursive: true });
  // A file trashed since from the same path changes nothing about that.
  const c = await trashAs(l, "legacy", "third, by now");
  expect(await code(scanner.restore(a, "us_x"))).toBe("files.file-not-found");
  await scanner.purge(a, "us_x");
  await scanner.restore(b, "us_x");
  expect([read("legacy/m.mkv"), read("legacy/m.ita.srt")]).toEqual(["second one", "second one sub"]);
  await scanner.trash(b, "us_x");
  await scanner.restore(c, "us_x");
  expect(read("legacy/m.mkv")).toBe("third, by now");
});

test("a cut-off Matroska file is probed as ever but listed with the reason, until it is replaced", async () => {
  await db.db.delete(job);
  const l = await lib(["cut"]);
  // The Segment says 1000 bytes; the file ends behind its header (cutoff.ts).
  const head = [0x1a, 0x45, 0xdf, 0xa3, 0x83, 0x42, 0x86, 0x80, 0x18, 0x53, 0x80, 0x67, 0x43, 0xe8];
  put("cut/a.mkv", Buffer.from(head));
  await scanner.run(l.id);
  const probed = async () => {
    const c = await jobs.claim({ kinds: [PROBE], by: "wk" });
    if (!c) throw new Error("no probe queued");
    const result = { container: "matroska", durationMs: 8_000_000, sizeBytes: 5, bitrate: null, streams: [] };
    await jobs.complete(c.id, c.attempt, result);
    await scanner.applyProbe(c.id);
    return (await rows(l.id))["cut/a.mkv"];
  };
  expect(await probed()).toMatchObject({ probeError: "probe.incomplete", durationMs: 8_000_000 });
  expect((await scanner.health()).libraries.get(l.id)?.probeFailed).toBe(1);
  // "Read again" looks again instead of only dropping the mark.
  expect(await scanner.retryUnreadable("us_x", "probe.incomplete")).toBe(1);
  await scanner.run(l.id);
  expect((await probed())?.probeError).toBe("probe.incomplete");
  put("cut/a.mkv", Buffer.concat([Buffer.from(head), Buffer.alloc(1000)]));
  await scanner.run(l.id);
  expect((await probed())?.probeError).toBeNull();
});

test("health counts missing, failed probes, duplicates and trash; a missing folder comes back on remount", async () => {
  const l = await lib(["hl"]);
  put("hl/a.mkv", "health twin");
  put("hl/b.mkv", "health twin");
  put("hl/disk2/c.mkv", "on the second disk");
  put("hl/t.mkv", "to trash");
  await scanner.run(l.id);
  const r = await rows(l.id);
  await db.db
    .update(schema.mediaFile)
    .set({ probeError: "probe.unreadable" })
    .where(eq(schema.mediaFile.id, r["hl/b.mkv"]?.id ?? ""));
  await scanner.trash(r["hl/t.mkv"]?.id ?? "", "us_x");
  renameSync(join(root, "hl/disk2"), join(tmp, "disk2-away"));
  await scanner.run(l.id);
  const h = await scanner.health();
  expect(h.libraries.get(l.id)).toEqual({
    files: 2,
    missing: 1,
    probeFailed: 1,
    duplicates: 1,
    versions: 0,
    trashed: 1,
  });
  expect(h.totals.missing).toBeGreaterThanOrEqual(1);
  expect((await scanner.issues({ kind: "missing", libraryId: l.id, limit: 10 })).items).toEqual([
    {
      fileId: r["hl/disk2/c.mkv"]?.id ?? "",
      libraryId: l.id,
      itemId: null,
      path: "disk2/c.mkv",
      since: new Date(clock).toISOString(),
      code: null,
    },
  ]);
  expect((await scanner.issues({ kind: "probe-failed", libraryId: l.id, limit: 10 })).items).toMatchObject([
    { fileId: r["hl/b.mkv"]?.id, path: "b.mkv", code: "probe.unreadable" },
  ]);
  // By code: a worker that registers has only the files no worker found read again.
  expect(await scanner.retryUnreadable("system", "probe.file-not-found")).toBe(0);
  await db.db
    .update(schema.mediaFile)
    .set({ probeError: "probe.file-not-found" })
    .where(eq(schema.mediaFile.id, r["hl/b.mkv"]?.id ?? ""));
  expect(await scanner.retryUnreadable("system", "probe.file-not-found")).toBe(1);
  expect((await rows(l.id))["hl/b.mkv"]?.probeError).toBeNull();
  renameSync(join(tmp, "disk2-away"), join(root, "hl/disk2"));
  await scanner.run(l.id);
  expect((await scanner.health()).libraries.get(l.id)?.missing).toBe(0);
  expect((await rows(l.id))["hl/disk2/c.mkv"]).toMatchObject({ id: r["hl/disk2/c.mkv"]?.id, missingSince: null });
});

test("folder rescans and move pairs (arr signals): only the folder is touched, a renamed file keeps its ID", async () => {
  const l = await lib(["sig"]);
  put("sig/A/a.mkv", "a-bytes");
  put("sig/B/b.mkv", "b-bytes");
  await scanner.run(l.id);
  await db.db.delete(job);
  const before = await rows(l.id);
  const queued = async () => {
    const [j] = await db.db
      .select()
      .from(job)
      .where(eq(job.kind, SCAN))
      .orderBy(desc(job.createdAt), desc(job.id))
      .limit(1);
    const p = j?.payload as { libraryId: string; folders: string[]; moves?: [string, string][] };
    await db.db.delete(job);
    return p;
  };

  // A new file in A; b vanishes from B, which is outside the rescanned folder and so is not marked missing.
  put("sig/A/a2.mkv", "a2-bytes");
  unlinkSync(join(root, "sig/B/b.mkv"));
  expect(await scanner.rescanFolder(join(root, "sig/A"))).toBe(l.id);
  const p = await queued();
  expect(p.folders).toEqual([join(root, "sig/A")]);
  const r = await scanner.run(p.libraryId, {}, { folders: p.folders });
  expect(r).toMatchObject({ files: 2, added: 1, moved: 0 });
  const after = await rows(l.id);
  expect(after["sig/A/a2.mkv"]).toBeDefined();
  expect(after["sig/B/b.mkv"]?.missingSince).toBeNull();

  // A rename into another folder: the exact pair moves the row, and the ID stays.
  mkdirSync(join(root, "sig/C"));
  renameSync(join(root, "sig/A/a.mkv"), join(root, "sig/C/a.mkv"));
  expect(await scanner.moved(join(root, "sig/A/a.mkv"), join(root, "sig/C/a.mkv"))).toEqual([l.id]);
  const m = await queued();
  expect(m.moves).toEqual([[join(root, "sig/A/a.mkv"), join(root, "sig/C/a.mkv")]]);
  const r2 = await scanner.run(m.libraryId, {}, { folders: m.folders, moves: m.moves });
  expect(r2).toMatchObject({ moved: 1, added: 0 });
  expect((await rows(l.id))["sig/C/a.mkv"]?.id).toBe(before["sig/A/a.mkv"]?.id as string);

  // A signal while that folder's scan runs (the arr imports the next episode): one more scan after it, not dropped.
  await scanner.rescanFolder(join(root, "sig/C"));
  await db.db.update(job).set({ state: "running" }).where(eq(job.kind, SCAN));
  for (let i = 0; i < 3; i++) await scanner.rescanFolder(join(root, "sig/C"));
  const open = await db.db.select({ state: job.state, payload: job.payload }).from(job).where(eq(job.kind, SCAN));
  expect(open.map((j) => j.state).sort()).toEqual(["queued", "running"]);
  expect(open.map((j) => (j.payload as { folders: string[] }).folders)).toEqual([
    [join(root, "sig/C")],
    [join(root, "sig/C")],
  ]);
  await db.db.delete(job);

  // Outside every library: nothing is queued.
  expect(await scanner.rescanFolder(join(tmp, "elsewhere"))).toBeNull();
  expect(await scanner.rescanFolder(join(root, "sig/../../x"))).toBeNull();
});

test("unplaced reads only the files it returns, the oldest first, however many wait (a first scan of 66,000)", async () => {
  const l = await lib(["backlog"]);
  await pg.unsafe(`insert into "${name}".media_file
    (id, library_id, path, size, mtime, dev, inode, fp_quick, added_at, seen_at)
    select 'mf_many' || i, '${l.id}', '${root}/backlog/' || i || '.mkv', 1, now(), 1, i::text, 'many' || i,
      now() - i * interval '1 second', now() from generate_series(1, 66000) i`);
  await pg.unsafe(`insert into "${name}".media_stream (file_id, index, kind, codec)
    values ('mf_many66000', 0, 'video', 'h264'), ('mf_many65999', 0, 'video', 'hevc'), ('mf_many65999', 1, 'audio', 'aac')`);
  const got = await scanner.unplaced(l.id, 2);
  expect(got.map((v) => [v.path, v.streams.map((s) => s.codec)])).toEqual([
    ["66000.mkv", ["h264"]],
    ["65999.mkv", ["hevc", "aac"]],
  ]);
  await files.remove(l.id, "system");
});

test("a folder that moves to another library keeps its files' IDs: identical files, changed ones, not yet missing", async () => {
  for (const missing of [true, false]) {
    const dir = `handed-${missing}`;
    const a = await lib([`${dir}/a`]);
    const b = await lib([`${dir}/b`]);
    put(`${dir}/a/stays.mkv`, "stays");
    put(`${dir}/a/x/1.mkv`, "the very same bytes");
    put(`${dir}/a/x/2.mkv`, "the very same bytes");
    put(`${dir}/a/x/3.mkv`, "before");
    await scanner.run(a.id);
    const before = await rows(a.id);
    await db.db.update(schema.mediaFile).set({ probedAt: new Date(clock), container: "matroska" });
    // The admin hands the folder over; `a` may or may not be scanned before `b`.
    await db.db.delete(schema.libraryPath).where(eq(schema.libraryPath.libraryId, a.id));
    if (missing) await scanner.run(a.id);
    await db.db.insert(schema.libraryPath).values({ path: join(root, dir, "a/x"), libraryId: b.id });
    put(`${dir}/a/x/3.mkv`, "after, longer");
    put(`${dir}/a/x/0.mkv`, "the very same bytes"); // walked first, same bytes: must not take 1's or 2's row

    expect(await scanner.run(b.id)).toMatchObject({ files: 4, added: 1, moved: 3 });
    const after = await rows(b.id);
    for (const f of ["1", "2", "3"]) expect(after[`${dir}/a/x/${f}.mkv`]?.id).toBe(before[`${dir}/a/x/${f}.mkv`]?.id);
    expect(after[`${dir}/a/x/1.mkv`]?.container).toBe("matroska");
    expect(after[`${dir}/a/x/3.mkv`]).toMatchObject({ probedAt: null, container: null, missingSince: null });
  }
});

test("a folder the scan cannot look into keeps its files' sidecar subtitles", async () => {
  const l = await lib(["subs-off/a", "subs-off/b"]);
  put("subs-off/a/x.mkv", "x");
  put("subs-off/a/x.ita.srt", "1");
  put("subs-off/b/y.mkv", "y");
  put("subs-off/b/Subs/y.ger.srt", "1");
  await scanner.run(l.id);
  const sidecars = async () =>
    (await scanner.unplaced(l.id, 10)).flatMap((v) => v.streams.map((s) => s.sidecar)).toSorted();
  expect(await sidecars()).toEqual(["Subs/y.ger.srt", "x.ita.srt"]);
  // One folder unmounted, and the other's Subs unreadable (by injection: root ignores chmod).
  renameSync(join(root, "subs-off/a"), join(tmp, "subs-away"));
  mkdirSync(join(root, "subs-off/a"));
  const { readdir } = fsp;
  const rd = spyOn(fsp, "readdir").mockImplementation(((p: string, o: never) =>
    p === join(root, "subs-off/b/Subs")
      ? Promise.reject(Object.assign(new Error("EACCES"), { code: "EACCES" }))
      : readdir(p, o)) as never);
  try {
    expect(await code(scanner.run(l.id))).toBe("files.folder-unavailable");
  } finally {
    rd.mockRestore();
  }
  expect(await sidecars()).toEqual(["Subs/y.ger.srt", "x.ita.srt"]);
});
