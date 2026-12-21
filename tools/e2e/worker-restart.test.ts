// A restarted worker takes over live playback within seconds, even on a loaded machine (28 Nov): before, it ran the
// full capability probe (encode trials on a 1080p clip) before its first claim, 3.5 s idle and ~30 s at 3x CPU
// oversubscription, and a TV's 25 s stall watch ended the stream first. Now it claims with the probe it cached at
// the last start, or after a fast one, and the full probe follows. The real server and the real worker process: a
// queued live job is claimed within ~2 s of the worker's start, with a warm cache and with a cold one whose full
// probe is held back (CATODI_TEST_PROBE_DELAY_MS) like a slow machine's, which claims only live work meanwhile.
// Needs ffmpeg 7 (AGENTS.md §7).
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createLogger } from "@catodi/kernel";
import { buildApp, IDLE_TIMEOUT_S, MAX_BODY_BYTES } from "@catodi/server/app.ts";
import { probeFile } from "../../workers/transcode/main.ts";

const ROOT = resolve(import.meta.dir, "../..");
const PATH = [resolve(ROOT, ".local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
/** From the worker's start to its claim of the queued live job. */
const CLAIM_MS = 2_000;

test.skipIf(!process.env.CATODI_LOCAL_CHECK || !ffmpeg)(
  "a restarted worker claims a queued live job within ~2 s: warm probe cache, and cold with a slow full probe [local]",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-worker-restart-"));
    const clip = join(dir, "clip.mkv");
    const gen = Bun.spawnSync([
      ffmpeg as string,
      ...["-hide_banner", "-loglevel", "error", "-y"],
      ...["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=60"],
      ...["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=60"],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", clip],
    ]);
    expect(gen.exitCode).toBe(0);

    const schema = `worker_restart_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const pg = new Bun.SQL(DB, { max: 1 });
    await pg.unsafe(`CREATE SCHEMA "${schema}"`);
    const data = join(dir, "data");
    const cache = join(dir, "cache");
    const { app, close } = await buildApp({
      env: {
        CATODI_DATA: data,
        CATODI_CACHE: cache,
        CATODI_MEDIA: join(dir, "media"),
        CATODI_TMDB_TOKEN: "fake-tmdb-token-0001",
        DATABASE_URL: `${DB}?search_path=${schema}`,
      },
      log: createLogger("warn", () => {}),
    });
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: IDLE_TIMEOUT_S,
      maxRequestBodySize: MAX_BODY_BYTES,
      fetch: (req) => app.fetch(req),
    });
    let worker: ReturnType<typeof Bun.spawn> | undefined;
    const log: string[] = [];
    const stop = async () => {
      worker?.kill("SIGKILL");
      await worker?.exited;
      Bun.spawnSync(["pkill", "-9", "-f", cache]); // its ffmpeg outlives a SIGKILL
    };
    afterAll(async () => {
      await stop();
      await server.stop(true);
      await close();
      await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await pg.close();
      rmSync(dir, { recursive: true, force: true });
    });
    /** A worker process with its own scratch folder (where it keeps the probe), as a restarted container has. */
    const start = (scratch: string, extra: Record<string, string> = {}) => {
      mkdirSync(scratch, { recursive: true });
      worker = Bun.spawn(["bun", join(ROOT, "workers/transcode/main.ts")], {
        env: {
          ...process.env,
          PATH,
          TMPDIR: scratch,
          CATODI_SERVER: `http://127.0.0.1:${server.port}`,
          CATODI_DATA: data,
          CATODI_CACHE: cache,
          CATODI_FFMPEG: ffmpeg as string,
          ...extra,
        },
        stdout: "pipe",
        stderr: "inherit",
      });
      void (async () => {
        const dec = new TextDecoder();
        for await (const chunk of worker.stdout as ReadableStream<Uint8Array>) log.push(dec.decode(chunk));
      })();
      return performance.now();
    };
    const until = async <T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 120_000) => {
      for (const end = Date.now() + ms; ; await Bun.sleep(20)) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      }
    };
    const { newId } = await import(join(ROOT, "packages/ids/index.ts"));
    const queue = async (kind: string, payload: unknown) => {
      const id = newId("jb", Date.now()) as string;
      await pg.unsafe(
        `INSERT INTO "${schema}".job (id, kind, payload, state, run_at, max_attempts, created_at)
         VALUES ($1, $2, $3::jsonb, 'queued', now(), 3, now())`,
        [id, kind, JSON.stringify(payload)],
      );
      return id;
    };
    const live = () =>
      queue("transcode.live", {
        kind: "live",
        source: { path: clip },
        sourceVideo: { codec: "h264" },
        video: { codec: "h264", width: 320, height: 180, bitrateKbps: 500 },
        audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
        segmentS: 2,
      });
    const stateOf = async (id: string) =>
      (await pg.unsafe(`SELECT state FROM "${schema}".job WHERE id = $1`, [id]))[0]?.state as string;
    const claimed = (id: string) => until(`job ${id} claimed`, async () => (await stateOf(id)) !== "queued");
    const probed = (how: string, ms?: number) =>
      until(`a ${how} probe`, async () => log.join("").includes(`"probe":"${how}"`), ms);

    // First start: no cache yet; the full probe writes it.
    const warm = join(dir, "tmp-warm");
    start(warm);
    await probed("full");
    await until("the probe cache", async () => existsSync(probeFile(warm)));
    await stop();

    // The worker dies and comes back while a live job waits: the cached probe, a claim within ~2 s.
    const a = await live();
    log.length = 0;
    const t0 = start(warm);
    await claimed(a);
    const warmMs = Math.round(performance.now() - t0);
    // The claim can land before the stdout reader has the line (the full check saw it empty at 4 loaded cores).
    await probed("cached", 5_000);
    await stop();

    // A new container (no cache) on a machine whose full probe takes long: a fast probe, live work only meanwhile.
    await pg.unsafe(`UPDATE "${schema}".job SET state = 'cancelled' WHERE state IN ('queued', 'running')`);
    const b = await live();
    const probeJob = await queue("transcode.probe", { kind: "probe", source: { path: clip } });
    log.length = 0;
    const t1 = start(join(dir, "tmp-cold"), { CATODI_TEST_PROBE_DELAY_MS: "60000" });
    await claimed(b);
    const coldMs = Math.round(performance.now() - t1);
    await probed("fast", 5_000);
    await Bun.sleep(1_000);
    expect(await stateOf(probeJob)).toBe("queued");

    console.log("worker restart → live claim:", JSON.stringify({ warmMs, coldMs }));
    expect(warmMs).toBeLessThan(CLAIM_MS);
    expect(coldMs).toBeLessThan(CLAIM_MS);
  },
  300_000,
);
