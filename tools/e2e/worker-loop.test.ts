// The worker's control path keeps its pace (27 Nov, 0666c1d on staging and the C1: fingerprint hashing on the
// worker's main thread froze it 14 to 21 s, the live job's lease expired three times and the TV got
// playback.failed). The real composition and the real worker process: a TV plays a copied MKV in real time while
// the CPU-heaviest batch kinds run beside it (fingerprints of long audio, a whole-file keyframes scan); the live
// attempt's heartbeats, as the server receives them, never pause over 2 s and its lease never goes stale. Then the
// worker process is stopped (SIGSTOP) for longer than the live lease, like a stall: the attempt survives it, the
// player plays on, and the worker reports the stall. Needs ffmpeg 7 (AGENTS.md §7).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createFakeTmdb } from "@catodi/fake-tmdb";
import { createLogger } from "@catodi/kernel";
import { buildApp, IDLE_TIMEOUT_S, MAX_BODY_BYTES } from "@catodi/server/app.ts";
import { playLike } from "./live-player.ts";
import { C1 } from "./live-resume.ts";

const ROOT = resolve(import.meta.dir, "../..");
const PATH = [resolve(ROOT, ".local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const FILM_S = 600;
/**
 * FILM_S are encoded, then looped this many times by a stream copy (an hour, in seconds of work). The live copy of
 * 600 s ran at over 300x on an idle machine and reached the end before its first heartbeat (1 s) could throttle it:
 * the job was done, the batch ran with no live job beside it and the test saw one heartbeat.
 */
const LOOPS = 6;
/** The live lease (core/jobs/workers KINDS): the stall below outlasts it. */
const LIVE_LEASE_MS = 10_000;

test.skipIf(!process.env.CATODI_LOCAL_CHECK || !ffmpeg)(
  "heavy batch work beside a live job never delays its heartbeats, and a stall past the lease keeps the attempt [local]",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-worker-loop-"));
    const media = join(dir, "media");
    const film = join(media, "films/The Matrix (1999)/The Matrix (1999).mkv");
    mkdirSync(join(film, ".."), { recursive: true });
    mkdirSync(join(dir, "audio"));
    const gen = (args: string[]) =>
      expect(
        Bun.spawnSync([ffmpeg as string, "-hide_banner", "-loglevel", "error", "-y", ...args], {
          env: { ...process.env, PATH },
        }).exitCode,
      ).toBe(0);
    gen([
      ...["-f", "lavfi", "-i", `testsrc2=size=320x180:rate=24:duration=${FILM_S}`],
      ...["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${FILM_S}`],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-g", "96", "-keyint_min", "96", "-sc_threshold", "0"],
      ...["-c:a", "dca", "-strict", "-2", "-ac", "6", join(dir, "part.mkv")],
    ]);
    gen(["-stream_loop", String(LOOPS - 1), "-i", join(dir, "part.mkv"), "-map", "0", "-c", "copy", film]);
    // Episodes as long as a film: 600 s head and 300 s tail to hash, the most a fingerprint job does.
    const audio = [0, 1, 2].map((i) => join(dir, "audio", `ep${i}.mka`));
    for (const [i, a] of audio.entries())
      gen(["-f", "lavfi", "-i", `anoisesrc=d=1500:c=pink:seed=${i + 1}:r=22050`, "-c:a", "aac", "-b:a", "32k", a]);

    const tmdb = createFakeTmdb();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const host = new URL(req.url).hostname;
      if (host === "api.themoviedb.org" || host === "image.tmdb.org") return tmdb.handle(req);
      if (host === "127.0.0.1") return realFetch(req);
      throw new Error(`worker-loop run: no outside call allowed (${host})`);
    }) as typeof fetch;

    const schema = `worker_loop_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const pg = new Bun.SQL(DB, { max: 1 });
    await pg.unsafe(`CREATE SCHEMA "${schema}"`);
    const data = join(dir, "data");
    const cache = join(dir, "cache");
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
    // Every heartbeat as the server receives it: when, which attempt, and the answer's status.
    const beats: { at: number; job: string; attempt: number; status: number; ms: number }[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: IDLE_TIMEOUT_S,
      maxRequestBodySize: MAX_BODY_BYTES,
      fetch: async (req) => {
        const at = performance.now();
        const res = await app.fetch(req);
        const m = /\/jobs\/(jb_\w+)\/attempts\/(\d+)\/heartbeat$/.exec(new URL(req.url).pathname);
        if (m)
          beats.push({
            at,
            job: m[1] as string,
            attempt: Number(m[2]),
            status: res.status,
            ms: performance.now() - at,
          });
        return res;
      },
    });
    const base = `http://127.0.0.1:${server.port}`;
    const workerLog: string[] = [];
    let worker: ReturnType<typeof Bun.spawn> | undefined;
    afterAll(async () => {
      worker?.kill("SIGCONT");
      worker?.kill("SIGKILL");
      await worker?.exited;
      await server.stop(true);
      await close();
      globalThis.fetch = realFetch;
      await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await pg.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const call = async (method: string, path: string, o: { token?: string; body?: unknown } = {}) => {
      const r = await fetch(base + path, {
        method,
        headers: {
          ...(o.body === undefined ? {} : { "content-type": "application/json" }),
          ...(o.token ? { authorization: `Bearer ${o.token}` } : {}),
        },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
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
    const busy = async () =>
      (
        await pg.unsafe(
          `SELECT count(*)::int n FROM "${schema}".job WHERE kind LIKE 'transcode.%' AND kind <> 'transcode.live' AND state IN ('queued','running')`,
        )
      )[0].n as number;

    const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
    const tv = { name: "LG TV", platform: "webos", appVersion: "0.1.0" };
    const { token } = await call("POST", "/api/v1/setup", {
      body: { code, name: "Anna", password: "a good password", language: "en", libraries: [], device: tv },
    });
    worker = Bun.spawn(["bun", join(ROOT, "workers/transcode/main.ts")], {
      env: {
        ...process.env,
        PATH,
        CATODI_SERVER: base,
        CATODI_DATA: data,
        CATODI_CACHE: cache,
        CATODI_FFMPEG: ffmpeg as string,
      },
      stdout: "pipe",
      stderr: "inherit",
    });
    void (async () => {
      const dec = new TextDecoder();
      for await (const chunk of worker.stdout as ReadableStream<Uint8Array>) workerLog.push(dec.decode(chunk));
    })();
    const lib = await call("POST", "/api/v1/libraries", {
      token,
      body: { name: "Films", language: "en", paths: [join(media, "films")] },
    });
    await call("POST", `/api/v1/libraries/${lib.id}/scans`, { token, body: {} });
    const [file] = await until("the keyframe index", async () => {
      const rows = await pg.unsafe(
        `SELECT f.id, f.item_id FROM "${schema}".media_file f JOIN "${schema}".playback_keyframes k ON k.file_id = f.id WHERE f.item_id IS NOT NULL`,
      );
      return rows.length ? rows : null;
    });
    await until("the scan's own analysis", async () => (await busy()) === 0, 300_000);

    const s = await call("POST", "/api/v1/playback-sessions", {
      token,
      body: { itemId: file.item_id, startMs: 0, deviceProfile: C1 },
    });
    // The session's TV-safe MP4 is batch work too, and long: not what this test is about.
    await pg.unsafe(`UPDATE "${schema}".job SET state = 'cancelled' WHERE kind = 'transcode.prepare'`);
    // The heavy kinds, queued straight into the job table as the markers and playback modules would.
    const { newId } = await import(join(ROOT, "packages/ids/index.ts"));
    const queue = (kind: string, payload: unknown) =>
      pg.unsafe(
        `INSERT INTO "${schema}".job (id, kind, payload, state, run_at, max_attempts, created_at)
         VALUES ($1, $2, $3::jsonb, 'queued', now(), 3, now())`,
        [newId("jb", Date.now()), kind, JSON.stringify(payload)],
      );
    for (const a of audio)
      await queue("transcode.fingerprint", {
        kind: "fingerprint",
        source: { path: a },
        track: 0,
        headS: 600,
        tailS: 300,
      });
    await queue("transcode.keyframes-scan", { kind: "keyframes", source: { path: film } });
    const player = playLike({
      master: base + s.url,
      get: (u) => fetch(u),
      beat: (body) => call("PATCH", `/api/v1/playback-sessions/${s.id}`, { token, body }),
      heartbeatS: 2,
      startMs: s.startMs,
      playMs: 90_000,
    });
    const t0 = performance.now();
    await until("the batch work beside the live job", async () => (await busy()) === 0, 60_000);
    const t1 = performance.now();
    const fps = await pg.unsafe(`SELECT state FROM "${schema}".job WHERE kind = 'transcode.fingerprint'`);
    expect(fps.map((r: { state: string }) => r.state)).toEqual(["done", "done", "done"]);
    // Only a stall the worker caused itself (its main thread ran: `busy`) counts here. At load 60 (28 Nov) one run
    // logged a 10.7 s stall beside a fingerprint with no way to tell the host's doing from the worker's; a `starved`
    // one (the host gave the thread no CPU) is the machine's, and is logged with the rest below.
    const stallsWhileBatch = workerLog
      .join("")
      .split("\n")
      .some((l) => l.includes('"msg":"event loop stalled"') && !l.includes('"cause":"starved"'));
    const starvedWhileBatch = workerLog.join("").includes('"cause":"starved"');

    // A stall longer than the lease: the worker process stops (its ffmpeg children run on), then comes back.
    worker.kill("SIGSTOP");
    await Bun.sleep(LIVE_LEASE_MS + 5_000);
    worker.kill("SIGCONT");
    const res = await player;
    const [live] = await pg.unsafe(`SELECT id, state, attempt FROM "${schema}".job WHERE kind = 'transcode.live'`);
    await call("DELETE", `/api/v1/playback-sessions/${s.id}`, { token });

    const mine = beats.filter((b) => b.job === live.id);
    const gaps = (from: number, to: number) => {
      const b = mine.filter((x) => x.at >= from && x.at <= to);
      return b.slice(1).map((x, i) => Math.round(x.at - (b[i]?.at ?? x.at)));
    };
    const batchGaps = gaps(t0, t1);
    console.log(
      "worker loop:",
      JSON.stringify({
        batchS: Math.round((t1 - t0) / 1000),
        maxBeatGapMs: Math.max(...batchGaps),
        // How long the server took to answer a beat: the worker sends the next one only after the answer.
        maxBeatServerMs: Math.round(Math.max(...mine.map((b) => b.ms))),
        stalls: workerLog
          .join("")
          .split("\n")
          .filter((l) => l.includes('"msg":"event loop stalled"') && l.includes('"running"'))
          .slice(0, 3),
        beats: mine.length,
        live,
        stale: mine.filter((b) => b.status === 409).length,
        player: { error: res.error, stalls: res.stalls, segments: res.segments.length },
      }),
    );
    expect(batchGaps.length).toBeGreaterThan(5);
    // The worker's own loop first: a stall there names the cause; a long gap without one points at the server side.
    expect(stallsWhileBatch).toBe(false);
    // A host that starved the worker delays its beats too; the lease (no stale beat, below) is what must hold then.
    if (!starvedWhileBatch) expect(Math.max(...batchGaps)).toBeLessThanOrEqual(2000);
    // Through the stall too: one attempt, never stale, renewed when the worker came back; the TV played on.
    expect(live).toMatchObject({ state: "running", attempt: 1 });
    expect(mine.every((b) => b.attempt === 1 && b.status === 200)).toBe(true);
    expect(res.error).toBeUndefined();
    // SIGSTOP: the thread got no CPU at all.
    expect(workerLog.join("")).toMatch(/"stalledMs":\d+,"cause":"starved"/);
  },
  400_000,
);
