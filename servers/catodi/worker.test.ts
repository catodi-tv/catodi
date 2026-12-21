// W0.10 acceptance, end to end: the real server on a test database, the real worker process as a same-host CPU worker
// (join token from the shared cache folder), ffprobe on a generated fixture. Needs ffmpeg 7 (AGENTS.md §7).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import type { Jobs } from "@catodi/jobs";
import { LONG_POLL_MS, type Workers } from "@catodi/jobs/workers";
import { createLogger } from "@catodi/kernel";
import { outputDir, PROTOCOL } from "@catodi/transcode";
import postgres from "postgres";
import { buildApp, IDLE_TIMEOUT_S, MAX_BODY_BYTES } from "./app.ts";

const ROOT = resolve(import.meta.dir, "../..");
const TOOLS = resolve(ROOT, ".local/tools");
const PATH = [TOOLS, process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
const dir = mkdtempSync(join(tmpdir(), "catodi-e2e-"));
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `server_e2e_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const admin = postgres(DB, { max: 1, onnotice: () => {} });
await admin.unsafe(`CREATE SCHEMA "${schema}"`);
const data = join(dir, "data");
const cache = join(dir, "cache");
const { app, booted, close } = await buildApp({
  env: { CATODI_DATA: data, CATODI_CACHE: cache, DATABASE_URL: `${DB}?search_path=${schema}` },
  log: createLogger("error", () => {}),
});
const jobs = booted.handles.get("core.jobs") as Jobs;
const workers = booted.handles.get("core.workers") as Workers;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: IDLE_TIMEOUT_S,
  maxRequestBodySize: MAX_BODY_BYTES,
  fetch: app.fetch,
});
let worker: ReturnType<typeof Bun.spawn> | undefined;

afterAll(async () => {
  worker?.kill("SIGKILL");
  await worker?.exited;
  await server.stop(true);
  await close();
  await admin.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
});

test("the server keeps an idle long-poll claim open (Bun's idleTimeout is in seconds)", () => {
  expect(IDLE_TIMEOUT_S * 1000).toBeGreaterThan(LONG_POLL_MS);
  expect(IDLE_TIMEOUT_S).toBeLessThanOrEqual(255); // Bun's maximum
});

// Runs before the same-host worker starts, so nothing else claims the job. Bun.serve refused bodies over 128 MiB by
// default; a prepared MP4 from a remote worker is far bigger. A sparse file streams from disk, never into memory.
test("a remote worker uploads an output over 128 MiB; other routes refuse far smaller bodies", async () => {
  const url = (p: string) => `http://127.0.0.1:${server.port}/api/v1/workers${p}`;
  const post = (p: string, body: unknown, token?: string) =>
    fetch(url(p), {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  const start = (await (await post("/enrolments", { name: "pc" })).json()) as { userCode: string; deviceCode: string };
  await workers.approve(start.userCode.replace(" ", ""), "us_admin");
  const { token } = (await (await post("/enrolments/token", { deviceCode: start.deviceCode })).json()) as {
    token: string;
  };
  const caps = { backend: "cpu", host: "pc", ffmpeg: "ffmpeg version 7", kinds: ["probe"], units: 1 };
  const reg = await post("", { version: "0.1.0", protocol: PROTOCOL, name: "pc", capabilities: caps }, token);
  const { workerId } = (await reg.json()) as { workerId: string };
  const { id } = await jobs.enqueue("transcode.probe", { kind: "probe", source: { path: "/media/a.mkv" } });
  const claim = (await (await post(`/${workerId}/claims`, { freeUnits: 1, kinds: ["probe"] }, token)).json()) as {
    jobId: string;
  };
  expect(claim.jobId).toBe(id);

  const big = join(dir, "prepared.mp4");
  writeFileSync(big, "");
  const size = 130 * 1024 * 1024;
  truncateSync(big, size);
  const up = await fetch(url(`/${workerId}/jobs/${id}/attempts/1/outputs/prepared.mp4`), {
    method: "PUT",
    headers: { authorization: `Bearer ${token}` },
    body: Bun.file(big),
  });
  expect(up.status).toBe(204);
  expect(statSync(join(outputDir(cache, id, 1), "prepared.mp4")).size).toBe(size);
  await jobs.cancel(id);
  await workers.revoke(workerId, "us_admin"); // the tests below expect the same-host worker alone

  const json = await fetch(url("/enrolments"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: Bun.file(big).slice(0, 9 * 1024 * 1024),
  });
  expect(json.status).toBe(413);
  expect(((await json.json()) as { code: string }).code).toBe("server.body-too-large");
}, 30_000);

// Waits as long as the test may run: the first probe comes after the worker's start-up probe, which a busy machine
// slows (15 s were too few at load 50, 28 Nov).
const settled = async (id: string) => {
  for (let i = 0; i < 1800; i++) {
    const j = await jobs.get(id);
    if (j && j.state !== "queued" && j.state !== "running") return j;
    await Bun.sleep(50);
  }
  throw new Error(`job ${id} did not finish`);
};

test.skipIf(!ffmpeg)(
  "a same-host CPU worker probes a fixture and the server stores the result; a broken file stores a masked capture",
  async () => {
    const fixtures = join(dir, "fixtures");
    const gen = Bun.spawnSync(["bun", join(ROOT, "tools/fixtures/generate.ts"), fixtures], {
      env: { ...process.env, PATH },
    });
    expect(gen.exitCode).toBe(0);

    worker = Bun.spawn(["bun", join(ROOT, "workers/transcode/main.ts")], {
      env: {
        ...process.env,
        PATH,
        CATODI_SERVER: `http://127.0.0.1:${server.port}`,
        CATODI_DATA: data,
        CATODI_CACHE: cache,
        CATODI_FFMPEG: ffmpeg ?? "ffmpeg",
      },
      stdout: "ignore",
      stderr: "inherit",
    });

    const fixture = join(fixtures, "movies/Paper Lanterns (2019)/Paper Lanterns (2019).mkv");
    const ok = await jobs.enqueue("transcode.probe", { kind: "probe", source: { path: fixture } });
    const done = await settled(ok.id);
    expect(done.state).toBe("done");
    const result = (await admin.unsafe(`SELECT result FROM "${schema}".job WHERE id = $1`, [ok.id]))[0]?.result;
    expect(result.container).toContain("matroska");
    const audio = result.streams.filter((s: { type: string }) => s.type === "audio");
    expect(audio.map((s: { language?: string }) => s.language ?? null)).toEqual(["eng", "ger", null]);
    expect(result.streams.filter((s: { type: string }) => s.type === "subtitle")).toHaveLength(4);
    expect((await workers.list()).workers).toMatchObject([{ sameHost: true, capabilities: { backend: "cpu" } }]);
    expect((await workers.list()).workers[0]?.capabilities.kinds).toContain("probe");

    // A file whose name carries a planted session token: ffprobe repeats the path on stderr.
    const planted = `ctk_s_${"P".repeat(43)}`;
    const broken = join(dir, `${planted}.mkv`);
    writeFileSync(broken, "not a video");
    const bad = await jobs.enqueue("transcode.probe", { kind: "probe", source: { path: broken } });
    const failed = await settled(bad.id);
    expect(failed).toMatchObject({ state: "failed", error: "probe.unreadable" });
    const gone = await jobs.enqueue("transcode.probe", {
      kind: "probe",
      source: { path: join(dir, "not mounted.mkv") },
    });
    expect(await settled(gone.id)).toMatchObject({ state: "failed", error: "probe.file-not-found" });
    const [cap] = await workers.captures([bad.id]);
    const text = JSON.stringify(cap?.capture);
    expect(text).not.toContain(planted);
    expect(text).toContain("ctk_s_[redacted]");
    expect(cap?.capture).toMatchObject({ exitCode: 1, argv: expect.arrayContaining(["-show_streams"]) });
    expect(text).toMatch(/Invalid data|could not find|failed/i);
  },
  120_000,
);

// W3.3: registration queued the worker's own self-test; it runs the golden set with this ffmpeg and the server keeps
// the result and derives what the worker may tone-map. Runs after the probe test (same worker process).
test.skipIf(!ffmpeg)(
  "the worker's self-test runs after registration; the server stores it and derives tonemap from it",
  async () => {
    let rows: Awaited<ReturnType<Workers["selftests"]>> = [];
    for (let i = 0; i < 1200 && !rows.length; i++) {
      rows = await workers.selftests();
      if (!rows.length) await Bun.sleep(100);
    }
    const r = rows[0]?.result;
    expect(r?.backend).toBe("cpu");
    const outcome = Object.fromEntries((r?.cases ?? []).map((c) => [c.id, c.outcome]));
    expect(outcome).toMatchObject({
      "h264-sdr": "pass",
      "hdr10-4k": "pass",
      "dv-5": "skipped",
      "pgs-burn-in": "pass",
      "text-subtitles": "pass",
      trickplay: "pass",
    });
    expect((await workers.list()).workers[0]?.capabilities).toMatchObject({
      tonemap: expect.arrayContaining(["hdr10"]),
    });
  },
  150_000,
);
