// Two live-job cases as CI runs, on the real composition (servers/catodi buildApp), the real worker process as a
// same-host CPU worker and a generated MKV (H.264 with 4 s GOPs, DTS 5.1) that the LG C1's profile copies:
// - PLAY-13: the far seek is served within a second (its restartAt rides a held heartbeat).
// - PLAY-3: start, far seek forward past a gap, let the job reach the file's end, then seek back into the gap the far
//   seek skipped. The segment must come (not 404) and start where the playlist says.
// - PLAY-16: on a one-unit worker, a session ended right after its first segment frees the unit at once: its
//   ffmpeg is gone within a second and the next session's first segment comes at once (it took 19-29 s in W4.0).
// - PLAY-5: the live ffmpeg hangs (SIGSTOP), the player reports an error and the session ends a moment later. The kept
//   report must still have the live job's ffmpeg argv and stderr tail. Needs ffmpeg 7 (AGENTS.md §7).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createFakeTmdb } from "@catodi/fake-tmdb";
import { createLogger } from "@catodi/kernel";
import { buildApp, IDLE_TIMEOUT_S, MAX_BODY_BYTES } from "@catodi/server/app.ts";
import { outputDir } from "@catodi/transcode";
import { fragmentStartS, indexAt, parseMedia } from "./live-player.ts";
import { C1 } from "./live-resume.ts";

const ROOT = resolve(import.meta.dir, "../..");
const PATH = [resolve(ROOT, ".local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
// Long enough that the first copy run (hundreds of times real time) cannot reach the far seek before it restarts.
const FILM_S = 1800;

let base = "";
let token = "";
let itemId = "";
let schema = "";
let pg: Bun.SQL;
let cache = "";
const cleanup: (() => Promise<unknown> | unknown)[] = [];

const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const until = async <T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 120_000) => {
  for (const end = Date.now() + ms; ; await Bun.sleep(200)) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  }
};
/** A segment as hls.js asks for it: 503 is retried after its Retry-After, anything else is the answer. */
const getSeg = async (url: string, ms = 30_000, retryMs = 1000) => {
  const t0 = performance.now();
  for (const end = Date.now() + ms; ; ) {
    const r = await fetch(url);
    if (r.status !== 503 || Date.now() > end)
      return { status: r.status, body: await r.arrayBuffer(), ms: performance.now() - t0 };
    await r.arrayBuffer();
    await Bun.sleep(retryMs);
  }
};
const jobOf = async (id: string) =>
  (await pg.unsafe(`SELECT state, attempt FROM "${schema}".job WHERE id = $1`, [id]))[0] as {
    state: string;
    attempt: number;
  };
const open = (startMs: number) =>
  call("POST", "/api/v1/playback-sessions", { itemId, startMs, deviceProfile: C1 }) as Promise<{
    id: string;
    url: string;
    mode: string;
    startMs: number;
  }>;

beforeAll(async () => {
  if (!ffmpeg) return;
  const dir = mkdtempSync(join(tmpdir(), "catodi-live-gap-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const media = join(dir, "media");
  const film = join(media, "films/The Matrix (1999)/The Matrix (1999).mkv");
  mkdirSync(join(film, ".."), { recursive: true });
  const gen = Bun.spawnSync(
    [
      ffmpeg,
      ...["-hide_banner", "-loglevel", "error", "-y"],
      ...["-f", "lavfi", "-i", `testsrc2=size=320x180:rate=24:duration=${FILM_S}`],
      ...["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${FILM_S}`],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-g", "96", "-keyint_min", "96", "-sc_threshold", "0"],
      ...["-c:a", "dca", "-strict", "-2", "-ac", "6", film],
    ],
    { env: { ...process.env, PATH } },
  );
  expect(gen.exitCode).toBe(0);

  const tmdb = createFakeTmdb();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const host = new URL(req.url).hostname;
    if (host === "api.themoviedb.org" || host === "image.tmdb.org") return tmdb.handle(req);
    if (host === "127.0.0.1") return realFetch(req);
    throw new Error(`live-gap run: no outside call allowed (${host})`);
  }) as typeof fetch;
  cleanup.push(() => {
    globalThis.fetch = realFetch;
  });

  schema = `live_gap_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
  pg = new Bun.SQL(DB, { max: 1 });
  await pg.unsafe(`CREATE SCHEMA "${schema}"`);
  const data = join(dir, "data");
  cache = join(dir, "cache");
  const lines: string[] = [];
  const { app, close } = await buildApp({
    env: {
      CATODI_DATA: data,
      CATODI_CACHE: cache,
      CATODI_MEDIA: media,
      CATODI_TMDB_TOKEN: "fake-tmdb-token-0001",
      DATABASE_URL: `${DB}?search_path=${schema}`,
    },
    log: createLogger("warn", (l) => lines.push(l)),
  });
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: IDLE_TIMEOUT_S,
    maxRequestBodySize: MAX_BODY_BYTES,
    fetch: (req) => app.fetch(req),
  });
  base = `http://127.0.0.1:${server.port}`;
  cleanup.unshift(async () => {
    await server.stop(true);
    await close();
    await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.close();
  });

  const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
  const tv = { name: "LG TV", platform: "webos", appVersion: "0.1.0" };
  ({ token } = await call("POST", "/api/v1/setup", {
    code,
    name: "Anna",
    password: "a good password",
    language: "en",
    libraries: [],
    device: tv,
  }));
  const worker = Bun.spawn(["bun", join(ROOT, "workers/transcode/main.ts")], {
    env: {
      ...process.env,
      PATH,
      CATODI_SERVER: base,
      CATODI_DATA: data,
      CATODI_CACHE: cache,
      CATODI_FFMPEG: ffmpeg,
      // One unit, as the Arrow Lake iGPU's speed probe gives (PLAY-16): every live job needs the one the last freed.
      CATODI_WORKER_UNITS: "1",
    },
    stdout: "ignore",
    stderr: "inherit",
  });
  cleanup.unshift(async () => {
    worker.kill("SIGKILL");
    await worker.exited;
    Bun.spawnSync(["pkill", "-9", "-f", cache]);
  });
  const lib = await call("POST", "/api/v1/libraries", { name: "Films", language: "en", paths: [join(media, "films")] });
  await call("POST", `/api/v1/libraries/${lib.id}/scans`, {});
  const [file] = await until("the probe and the keyframe index", async () => {
    const rows = await pg.unsafe(
      `SELECT f.item_id FROM "${schema}".media_file f JOIN "${schema}".playback_keyframes k ON k.file_id = f.id WHERE f.item_id IS NOT NULL`,
    );
    return rows.length ? rows : null;
  });
  itemId = file.item_id;
}, 180_000);

afterAll(async () => {
  for (const f of cleanup) await f();
});

test.skipIf(!ffmpeg)(
  "PLAY-3: a seek back into the gap a far seek skipped plays after the job reached the file's end",
  async () => {
    const s = await open(0);
    // Nothing prepared (a TV-safe MP4 would play directly next time and the session would not need the job).
    await pg.unsafe(`UPDATE "${schema}".job SET state = 'cancelled' WHERE kind = 'transcode.prepare'`);
    expect(s.mode).toBe("direct-stream");
    const jb = /\/hls\/(jb_[0-9a-z]+)\//.exec(s.url)?.[1] as string;
    const hls = base + s.url.replace("master.m3u8", "");
    const { starts, names } = parseMedia(await (await fetch(`${hls}media.m3u8`)).text());
    const init = await getSeg(`${hls}init.mp4`);
    expect(init.status).toBe(200);
    for (const i of [0, 1]) expect((await getSeg(hls + names[i])).status).toBe(200);

    // Far forward, near the end: the run restarts there and reaches the end of the file.
    const far = indexAt(starts, (FILM_S - 20) * 1000);
    const seek = await getSeg(hls + names[far], 30_000, 50);
    console.log("PLAY-13:", JSON.stringify({ far, ms: Math.round(seek.ms) }));
    expect(seek.status).toBe(200);
    // PLAY-13: the restartAt reaches the worker on a held heartbeat, not the next beat (it took 1.5 s before).
    expect(seek.ms).toBeLessThan(1000);
    await call("PATCH", `/api/v1/playback-sessions/${s.id}`, {
      positionMs: starts[far],
      paused: false,
      buffering: false,
      events: [],
    });
    await until("the live job at the end of the file", async () => (await jobOf(jb)).state === "done", 60_000);

    // Back into the gap: a segment neither run wrote, read from the attempt's folder (the first run is fast).
    const doneAttempt = (await jobOf(jb)).attempt;
    const dir = outputDir(cache, jb, doneAttempt);
    const written = new Set(existsSync(dir) ? readdirSync(dir) : []);
    const missing = names.slice(2, far).filter((n) => !written.has(n));
    expect(missing.length).toBeGreaterThan(0);
    const gap = names.indexOf(missing[Math.floor(missing.length / 2)] as string);
    const back = await getSeg(hls + names[gap]);
    console.log("PLAY-3:", JSON.stringify({ far, gap, status: back.status, ms: Math.round(back.ms) }));
    expect(back.status).toBe(200);
    expect(back.ms).toBeLessThan(15_000);
    // Served by the job run again from the gap (a new attempt), not by something left on disk.
    expect((await jobOf(jb)).attempt).toBeGreaterThan(doneAttempt);
    expect(Math.abs((fragmentStartS(init.body, back.body) ?? -100) * 1000 - (starts[gap] as number))).toBeLessThan(500);
    // Playing on from there works too, and so does the start (written by the first run, an older folder).
    expect((await getSeg(hls + names[gap + 1])).status).toBe(200);
    const start = await getSeg(hls + names[0]);
    expect(start.status).toBe(200);
    await call("DELETE", `/api/v1/playback-sessions/${s.id}`);
  },
  120_000,
);

test.skipIf(!process.env.CATODI_LOCAL_CHECK || !ffmpeg)(
  "PLAY-5: a player error and the session's end a moment later still leave the live ffmpeg's argv and stderr [local]",
  async () => {
    const s = await open(30_000);
    await pg.unsafe(`UPDATE "${schema}".job SET state = 'cancelled' WHERE kind = 'transcode.prepare'`);
    const jb = /\/hls\/(jb_[0-9a-z]+)\//.exec(s.url)?.[1] as string;
    const hls = base + s.url.replace("master.m3u8", "");
    const { names, starts } = parseMedia(await (await fetch(`${hls}media.m3u8`)).text());
    expect((await getSeg(`${hls}init.mp4`)).status).toBe(200);
    expect((await getSeg(hls + names[indexAt(starts, s.startMs)])).status).toBe(200);
    // The live ffmpeg hangs: the player runs dry and gives up.
    const att = (await jobOf(jb)).attempt;
    Bun.spawnSync(["pkill", "-STOP", "-f", join(cache, jb)]);
    const at = new Date().toISOString();
    await call("PATCH", `/api/v1/playback-sessions/${s.id}`, {
      positionMs: s.startMs + 2_000,
      paused: false,
      buffering: true,
      events: [{ at, kind: "error", positionMs: s.startMs + 2_000, detail: "media.decode" }],
      error: { code: "media.decode", message: "the stream stalled" },
    });
    await call("DELETE", `/api/v1/playback-sessions/${s.id}`);
    Bun.spawnSync(["pkill", "-CONT", "-f", join(cache, jb)]);

    const reports = await call("GET", "/api/v1/playback-reports?limit=20");
    const rp = reports.items.find((r: { sessionId: string }) => r.sessionId === s.id);
    expect(rp?.triggers).toContain("player-error");
    const report = await until(
      "the capture in the report",
      async () => {
        const r = await call("GET", `/api/v1/playback-reports/${rp.id}`);
        return r.ffmpeg.length ? r : null;
      },
      10_000,
    );
    const cap = report.ffmpeg.find((c: { jobId: string; attempt: number }) => c.jobId === jb && c.attempt === att);
    console.log("PLAY-5:", JSON.stringify({ jobs: report.ffmpeg.length, argv: cap?.argv.length }));
    expect(cap.argv.length).toBeGreaterThan(5);
    expect(cap.argv.join(" ")).toContain("-i");
    expect(cap.stderrTail.length).toBeGreaterThan(0);
    expect(report.worker?.backend).toBe("cpu");
    // Still there once the report froze (it copies the captures at the end; jobs and captures are pruned later).
    await Bun.sleep(6_000);
    const frozen = await call("GET", `/api/v1/playback-reports/${rp.id}`);
    expect(frozen.ffmpeg.some((c: { jobId: string }) => c.jobId === jb)).toBe(true);
  },
  120_000,
);

test.skipIf(!ffmpeg)(
  "PLAY-16: a one-unit worker frees the unit as soon as a session ends; the next play's first segment comes at once",
  async () => {
    const first = async (startMs: number) => {
      const s = await open(startMs);
      await pg.unsafe(`UPDATE "${schema}".job SET state = 'cancelled' WHERE kind = 'transcode.prepare'`);
      const jb = /\/hls\/(jb_[0-9a-z]+)\//.exec(s.url)?.[1] as string;
      const hls = base + s.url.replace("master.m3u8", "");
      const { names, starts } = parseMedia(await (await fetch(`${hls}media.m3u8`)).text());
      const t0 = performance.now();
      expect((await getSeg(`${hls}init.mp4`, 30_000, 50)).status).toBe(200);
      expect((await getSeg(hls + names[indexAt(starts, s.startMs)], 30_000, 50)).status).toBe(200);
      return { s, jb, ms: performance.now() - t0 };
    };
    const a = await first(60_000);
    const ended = performance.now();
    await call("DELETE", `/api/v1/playback-sessions/${a.s.id}`);
    const running = () => Bun.spawnSync(["pgrep", "-f", join(cache, a.jb)]).exitCode === 0;
    await until("the ended session's ffmpeg to stop", async () => !running(), 5_000);
    const goneMs = performance.now() - ended;
    const b = await first(900_000);
    console.log(
      "PLAY-16:",
      JSON.stringify({ firstA: Math.round(a.ms), goneMs: Math.round(goneMs), firstB: Math.round(b.ms) }),
    );
    expect(goneMs).toBeLessThan(1_500);
    expect(b.ms).toBeLessThan(3_000);
    await call("DELETE", `/api/v1/playback-sessions/${b.s.id}`);
  },
  60_000,
);
