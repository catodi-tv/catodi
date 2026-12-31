// Repackaging a disc image with a fake worker, on a temp media root with generated images (spec.md "Disc images").
import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mediaFile } from "@catodi/files";
import { createJobs, job } from "@catodi/jobs";
import { createLogger, type JobDef } from "@catodi/kernel";
import { createEvents } from "@catodi/kernel/events";
import { outputDir, REPACKED, RepackSpec } from "@catodi/transcode";
import { eq } from "drizzle-orm";
import { item } from "../catalog/schema.ts";
import { videoKit } from "../catalog/testkit.ts";
import { audioFingerprint } from "../markers/schema.ts";
import { playbackExtract, playbackKeyframes } from "../playback/schema.ts";
import { clip, image, playlist } from "./disc-fixture.ts";
import { createHealth } from "./health.ts";
import { createRepack, REPACK } from "./repack.ts";

const k = await videoKit({ schema: { playbackKeyframes, playbackExtract, audioFingerprint } });
const cache = join(dirname(k.media), "cache");
mkdirSync(cache);
const log = createLogger("error", () => {});
const events = createEvents({ db: k.db, log });
const kinds = new Map<string, JobDef>([
  [REPACK, { run: (p, ctx) => discs.run(p, ctx), maxAttempts: 20, leaseMs: 300 }],
  ["transcode.repack", { concurrency: Number.POSITIVE_INFINITY }],
]);
/** One server process's queue; `stop` and a new one are a restart. */
const server = () => createJobs({ db: k.db, events, log, kinds });
let jobs = server();
let playing = false;
let free = { cache: 1e12, media: 1e12, devs: [1, 2] };
let workers = [{ sameHost: true, stale: false, capabilities: { kinds: ["repack"] } }];
const recorded: string[] = [];
const discs = createRepack({
  db: k.db,
  jobs: { enqueue: (...a) => jobs.enqueue(...a), cancel: (...a) => jobs.cancel(...a), row: (id) => jobs.row(id) },
  audit: { record: async (_tx, e) => void recorded.push(`${e.kind.kind} ${e.actor}`) },
  files: k.files,
  workers: async () => workers,
  playback: { path: async (v) => join(k.media, "movies", v.path), playing: async () => playing },
  cache,
  pollMs: 10,
  disk: async (path) =>
    path === cache ? { free: free.cache, dev: free.devs[0] ?? 1 } : { free: free.media, dev: free.devs[1] ?? 1 },
});
const health = createHealth({ db: k.db, files: k.files, relanguage: async () => {}, disc: discs.state });

afterEach(async () => {
  await jobs.stop();
  jobs = server();
  await k.db.db.delete(job);
  playing = false;
  free = { cache: 1e12, media: 1e12, devs: [1, 2] };
});
afterAll(() => k.close());

const lb = await k.library("movies", "de");
let n = 0;
/** A scanned disc image with these film lengths, and where its file would go. */
async function disc(...seconds: number[]) {
  const name = `Film ${++n} (2001)/Film.${n}.2001`;
  const files: Record<string, Buffer> = { "BDMV/STREAM/00001.m2ts": clip(4) };
  for (const [i, s] of seconds.entries())
    files[`BDMV/PLAYLIST/0080${i}.mpls`] = playlist({ items: [{ clip: "00001", seconds: s }], audio: ["deu"] });
  const iso = join(k.media, "movies", `${name}.iso`);
  mkdirSync(dirname(iso), { recursive: true });
  writeFileSync(iso, image(files, true));
  await k.scan(lb.id);
  const v = (await k.files.unplaced(lb.id, 100)).concat(await k.files.versionsOf(await items()));
  const id = v.find((x) => x.path === `${name}.iso`)?.id;
  if (!id) throw new Error("not scanned");
  return { id, iso, folder: dirname(iso), mkv: iso.replace(/iso$/, "mkv") };
}
const items = async () => (await k.db.db.select({ id: item.id }).from(item)).map((i) => i.id);
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => e.def?.code ?? String(e),
  );
const until = async (what: () => Promise<boolean>) => {
  for (let i = 0; i < 500; i++) {
    if (await what()) return;
    await Bun.sleep(10);
  }
  throw new Error("waited too long");
};
const is = (id: string, state: string) => async () => (await discs.state(id)).state === state;
/** The worker takes the job and is halfway through. */
async function claim() {
  let c = await jobs.claim({ kinds: ["transcode.repack"], by: "wk_1" });
  for (let i = 0; !c && i < 500; i++) {
    await Bun.sleep(10);
    c = await jobs.claim({ kinds: ["transcode.repack"], by: "wk_1" });
  }
  if (!c) throw new Error("nothing to claim");
  const dir = outputDir(cache, c.id, c.attempt);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, REPACKED), `the film of ${c.id}`);
  await jobs.heartbeat(c.id, c.attempt, { done: 50, total: 100 });
  return c;
}

test("a disc image becomes a file next to it; the image stays as it was, and nothing else is left", async () => {
  const d = await disc(3600);
  const download = `${d.mkv}.part`; // someone else's, half done
  writeFileSync(download, "half");
  const before = { bytes: readFileSync(d.iso), mtime: statSync(d.iso).mtimeMs };
  expect(await discs.state(d.id)).toEqual({ state: "offer", progress: null, code: null });
  expect(await discs.start(d.id, undefined, "us_1")).toMatchObject({ state: "waiting" });
  expect(await discs.start(d.id, undefined, "us_1")).toMatchObject({ state: "waiting" }); // a second tap changes nothing
  expect(recorded).toEqual(["disc.repack-started us_1"]);

  const running = jobs.runDue();
  const c = await claim();
  expect(RepackSpec.parse(c.payload)).toMatchObject({
    source: { path: d.iso },
    playlist: 800,
    durationS: 3600,
    tracks: [{ kind: "video" }, { kind: "audio", lang: "deu" }],
  });
  // Running as soon as the worker works, although this job's own progress comes only with its next heartbeat.
  expect(await discs.state(d.id)).toMatchObject({ state: "running" });
  await until(async () => (await discs.state(d.id)).progress === 0.25);

  // Someone plays: the finished file waits in the cache (kept from its clean-up) and is not copied yet.
  playing = true;
  await jobs.complete(c.id, c.attempt);
  await Bun.sleep(60);
  expect(existsSync(d.mkv)).toBe(false);
  expect(await discs.held()).toEqual([c.id]);
  playing = false;
  await running;
  expect(readFileSync(d.mkv, "utf8")).toBe(`the film of ${c.id}`);
  expect(readFileSync(download, "utf8")).toBe("half");
  expect(readdirSync(d.folder).sort()).toEqual(
    [d.iso, d.mkv, download].map((p) => p.slice(d.folder.length + 1)).sort(),
  );
  expect(existsSync(join(cache, "jobs", c.id))).toBe(false);
  expect(await discs.held()).toEqual([]);
  expect({ bytes: readFileSync(d.iso), mtime: statSync(d.iso).mtimeMs }).toEqual(before);
  expect(await discs.state(d.id)).toEqual({ state: "done", progress: null, code: null });
  expect(await code(discs.start(d.id, undefined, "us_1"))).toBe("disc.exists");

  // The scan of the folder makes it a second version of the same film; the image can go to the trash.
  await k.scan(lb.id);
  const both = (await k.files.versionsOf(await items())).filter((v) => v.path.startsWith(`Film ${n} `));
  expect(both.length).toBe(2);
  expect(new Set(both.map((v) => v.itemId)).size).toBe(1);
  await k.files.trash(d.id, "us_1");
  expect(existsSync(d.iso)).toBe(false);
  expect(existsSync(d.mkv)).toBe(true);
});

test("Health lists a disc image with where it stands, any other unreadable file without", async () => {
  const d = await disc(3600);
  k.write("movies/Broken (2002)/Broken.2002.mkv");
  await k.scan(lb.id);
  await k.db.db.update(mediaFile).set({ probeError: "probe.unreadable" });
  const rows = (await health.issues({ kind: "probe-failed", limit: 100 })).items;
  expect(rows.find((r) => r.fileId === d.id)).toMatchObject({ code: "probe.bluray-iso", disc: { state: "offer" } });
  expect(rows.find((r) => r.path.startsWith("Broken"))).toMatchObject({ code: "probe.unreadable", disc: null });
});

test("several films: a person chooses; cancel deletes what was made", async () => {
  const d = await disc(7024, 7220);
  expect((await discs.films(d.id)).map((f) => f.playlist)).toEqual([801, 800]);
  expect(await code(discs.start(d.id, undefined, "us_1"))).toBe("disc.choose");
  expect(await code(discs.start(d.id, 9, "us_1"))).toBe("disc.choose");
  await discs.start(d.id, 800, "us_1");
  const running = jobs.runDue();
  const c = await claim();
  expect(c.payload).toMatchObject({ playlist: 800 });
  expect(await discs.cancel(d.id, "us_2")).toMatchObject({ state: "offer" });
  expect(recorded.at(-1)).toBe("disc.repack-cancelled us_2");
  expect(await code(jobs.complete(c.id, c.attempt))).toBe("job.attempt-stale");
  expect(existsSync(join(cache, "jobs", c.id))).toBe(false);

  // Asked for again at once, while the cancelled one still winds down: the new one's work is its own.
  await discs.start(d.id, 801, "us_1");
  const again = jobs.runDue();
  const c2 = await claim();
  await running;
  expect(existsSync(join(cache, "jobs", c2.id))).toBe(true);
  await jobs.complete(c2.id, c2.attempt);
  await again;
  await until(is(d.id, "done"));
  expect(readdirSync(d.folder).length).toBe(2);
});

test("a failed worker job says why, leaves nothing, and can be tried again", async () => {
  const d = await disc(3600);
  await discs.start(d.id, undefined, "us_1");
  let running = jobs.runDue();
  const c = await claim();
  await jobs.fail(c.id, c.attempt, { code: "disc.incomplete", retryable: false });
  await running;
  expect(await discs.state(d.id)).toEqual({ state: "failed", progress: null, code: "disc.incomplete" });
  expect(existsSync(join(cache, "jobs", c.id))).toBe(false);
  expect(readdirSync(d.folder).length).toBe(1);

  await discs.start(d.id, undefined, "us_1");
  running = jobs.runDue();
  const c2 = await claim();
  // A file of that name turned up meanwhile: it is never overwritten.
  writeFileSync(d.mkv, "someone else's");
  await jobs.complete(c2.id, c2.attempt);
  await running;
  expect(readFileSync(d.mkv, "utf8")).toBe("someone else's");
  expect(readdirSync(d.folder).length).toBe(2);
});

test("a server restart goes on with the worker's file instead of starting over", async () => {
  const d = await disc(3600);
  await discs.start(d.id, undefined, "us_1");
  void jobs.runDue();
  const c = await claim();
  await jobs.stop();
  jobs = server();
  expect(await discs.state(d.id)).toMatchObject({ state: "waiting" });
  await jobs.complete(c.id, c.attempt); // the worker finished while the server was away
  await k.db.db
    .update(job)
    .set({ runAt: new Date(0) })
    .where(eq(job.kind, REPACK));
  await jobs.runDue();
  expect(readFileSync(d.mkv, "utf8")).toBe(`the film of ${c.id}`);
  expect((await k.db.db.select().from(job).where(eq(job.kind, "transcode.repack"))).length).toBe(1);
});

test("what stands in the way is said before anything starts", async () => {
  const d = await disc(3600);
  workers = [{ sameHost: false, stale: false, capabilities: { kinds: ["repack"] } }];
  expect(await code(discs.start(d.id, undefined, "us_1"))).toBe("disc.no-worker");
  workers = [{ sameHost: true, stale: false, capabilities: { kinds: ["repack"] } }];
  free.media = 1e6;
  expect(await code(discs.start(d.id, undefined, "us_1"))).toBe("disc.no-space");
  // Room for the film once is not enough when the cache lies on the same disk.
  free = { cache: 1024 ** 3 + 5 * 6144, media: 1024 ** 3 + 5 * 6144, devs: [1, 2] };
  expect(await code(discs.choose(d.id))).toBe("ok");
  free.devs = [1, 1];
  expect(await code(discs.start(d.id, undefined, "us_1"))).toBe("disc.no-space");
  expect(readdirSync(d.folder).length).toBe(1);
});

test.skipIf(process.getuid?.() === 0)("a read-only folder offers nothing and says so", async () => {
  const d = await disc(3600);
  chmodSync(d.folder, 0o555);
  try {
    expect(await discs.state(d.id)).toEqual({ state: "read-only", progress: null, code: "files.read-only" });
    expect(await code(discs.start(d.id, undefined, "us_1"))).toBe("files.read-only");
  } finally {
    chmodSync(d.folder, 0o755);
  }
});
