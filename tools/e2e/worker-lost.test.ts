// Playback just works when the worker goes away (27 Nov): a TV plays a converted MKV, the worker process dies
// (SIGKILL, its ffmpeg too) on the live job's last attempt and starts again; its first claim finds the job lost
// (`job.lost`), which ends the session. The server answers `playback.interrupted` (not `playback.failed`: the file is
// fine), and a player-like client running the players' rules (apps/app/src/player.ts `goneAction`, `retryBudget`,
// `keptPick`, twins of apps/tv-web/src/play.ts) opens a new session at the position by itself and plays on within a
// few seconds. The lost job's report stays, marked recovered by the new session. Needs ffmpeg 7 (AGENTS.md §7).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createFakeTmdb } from "@catodi/fake-tmdb";
import { createLogger } from "@catodi/kernel";
import { buildApp, IDLE_TIMEOUT_S, MAX_BODY_BYTES } from "@catodi/server/app.ts";
import { goneAction, keptPick, retryBudget } from "../../apps/app/src/player.ts";
import { playLike } from "./live-player.ts";
import { C1 } from "./live-resume.ts";

const ROOT = resolve(import.meta.dir, "../..");
const PATH = [resolve(ROOT, ".local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const FILM_S = 1800;

test.skipIf(!process.env.CATODI_LOCAL_CHECK || !ffmpeg)(
  "a worker lost mid-playback: playback.interrupted, and the player goes on at the position by itself [local]",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-worker-lost-"));
    const media = join(dir, "media");
    const film = join(media, "films/The Matrix (1999)/The Matrix (1999).mkv");
    mkdirSync(join(film, ".."), { recursive: true });
    // DTS 5.1: the C1 cannot play it, so the sound is converted by a live job.
    const gen = Bun.spawnSync(
      [
        ffmpeg as string,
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
      throw new Error(`worker-lost run: no outside call allowed (${host})`);
    }) as typeof fetch;

    const schema = `worker_lost_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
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
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: IDLE_TIMEOUT_S,
      maxRequestBodySize: MAX_BODY_BYTES,
      fetch: (req) => app.fetch(req),
    });
    const base = `http://127.0.0.1:${server.port}`;
    let worker: ReturnType<typeof Bun.spawn> | undefined;
    const spawnWorker = () =>
      Bun.spawn(["bun", join(ROOT, "workers/transcode/main.ts")], {
        env: {
          ...process.env,
          PATH,
          CATODI_SERVER: base,
          CATODI_DATA: data,
          CATODI_CACHE: cache,
          CATODI_FFMPEG: ffmpeg as string,
        },
        stdout: "ignore",
        stderr: "inherit",
      });
    // The worker's ffmpeg runs on after a SIGKILL of the worker: stop every process writing into this run's cache.
    const killFfmpeg = () => Bun.spawnSync(["pkill", "-9", "-f", cache]);
    afterAll(async () => {
      worker?.kill("SIGKILL");
      await worker?.exited;
      killFfmpeg();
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
      if (r.status >= 300) throw Object.assign(new Error(`${method} ${path} → ${r.status} ${text}`), { body: text });
      return text ? JSON.parse(text) : null;
    };
    const until = async <T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 120_000) => {
      for (const end = Date.now() + ms; ; await Bun.sleep(200)) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      }
    };
    const liveJob = async (id: string) =>
      (await pg.unsafe(`SELECT id, state, error, attempt FROM "${schema}".job WHERE id = $1`, [id]))[0];

    const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
    const tv = { name: "LG TV", platform: "webos", appVersion: "0.1.0" };
    const { token } = await call("POST", "/api/v1/setup", {
      body: { code, name: "Anna", password: "a good password", language: "en", libraries: [], device: tv },
    });
    worker = spawnWorker();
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

    // The TV's player, reduced to what this is about: play; when the stream ends, ask the server why (a heartbeat)
    // and act on the answer the way apps/tv-web/src/player.tsx and apps/app/app/play/[it].tsx do.
    const open = (startMs: number, copyId?: string, copyPick?: string) =>
      call("POST", "/api/v1/playback-sessions", {
        token,
        body: {
          itemId: file.item_id,
          startMs,
          deviceProfile: C1,
          ...(copyId ? { copyId } : {}),
          ...(copyPick ? { copyPick } : {}),
        },
      });
    const play = (s: { id: string; url: string; startMs: number }, playMs: number) =>
      playLike({
        master: base + s.url,
        get: (u) => fetch(u),
        beat: (body) => call("PATCH", `/api/v1/playback-sessions/${s.id}`, { token, body }),
        heartbeatS: 2,
        startMs: s.startMs,
        playMs,
      });
    const why = async (ps: string, positionMs: number) => {
      const r = await fetch(`${base}/api/v1/playback-sessions/${ps}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ positionMs, paused: false, buffering: false, events: [] }),
      });
      return r.ok ? undefined : ((await r.json()) as { code: string }).code;
    };

    // A copy picked in the Audio menu, so the recovery must keep it (`once`) without remembering it again.
    const s1 = await open(60_000);
    const first = await open(60_000, s1.copyId, "chosen");
    await call("DELETE", `/api/v1/playback-sessions/${s1.id}`, { token });
    await pg.unsafe(`UPDATE "${schema}".job SET state = 'cancelled' WHERE kind = 'transcode.prepare'`);
    const jb = /\/hls\/(jb_[0-9a-z]+)\//.exec(first.url)?.[1] as string;
    const playing = play(first, 120_000);
    await until("the live job playing a while", async () => {
      const segs = await pg.unsafe(`SELECT 1 FROM "${schema}".job WHERE id = $1 AND state = 'running'`, [jb]);
      return segs.length > 0;
    });
    await Bun.sleep(1_500);

    // The worker dies on the job's last attempt, and comes back: its first claim finds the job lost.
    worker.kill("SIGKILL");
    await worker.exited;
    killFfmpeg();
    await pg.unsafe(`UPDATE "${schema}".job SET max_attempts = attempt WHERE id = $1`, [jb]);
    worker = spawnWorker();
    const res = await playing;
    const brokeAt = performance.now();
    expect(await liveJob(jb)).toMatchObject({ state: "failed", error: "job.lost" });
    expect(res.error).toContain("410");

    const answer = await why(first.id, res.positionMs);
    expect(answer).toBe("playback.interrupted");
    expect(goneAction(answer, false)).toBe("reopen");
    const budget = retryBudget();
    const wait = budget.next(res.positionMs) as number;
    expect(wait).toBe(1000);
    await Bun.sleep(wait);
    const second = await open(res.positionMs, first.copyId, keptPick("chosen"));
    expect(second.copyId).toBe(first.copyId);
    expect(Math.abs(second.startMs - res.positionMs)).toBeLessThan(8_000); // the segment that holds the position
    const after = await play(second, 12_000);
    const t = await until("a new live job", async () => {
      const [row] = await pg.unsafe(`SELECT job_id FROM "${schema}".playback_session WHERE id = $1`, [second.id]);
      return row?.job_id as string;
    });
    console.log(
      "worker lost:",
      JSON.stringify({
        lostAtMs: res.positionMs,
        resumedAtMs: second.startMs,
        firstSegmentMs: after.firstSegmentMs,
        firstStartS: after.firstStartS,
        segments: after.segments.length,
        error: after.error,
      }),
    );
    expect(after.error).toBeUndefined();
    expect(after.segments.length).toBeGreaterThan(1);
    // Within a few seconds of the break, without user action, at the position.
    expect(wait + after.firstSegmentMs).toBeLessThan(10_000);
    expect(Math.abs((after.firstStartS ?? -100) * 1000 - res.positionMs)).toBeLessThan(8_000);
    expect(performance.now() - brokeAt).toBeLessThan(30_000);
    expect(t).not.toBe(jb);

    // The lost job's report stays, marked recovered by the session that played on.
    await call("DELETE", `/api/v1/playback-sessions/${second.id}`, { token });
    const reports = await call("GET", "/api/v1/playback-reports?limit=20", { token });
    const lost = reports.items.find((r: { sessionId: string }) => r.sessionId === first.id);
    expect(lost).toMatchObject({ triggers: ["job-failed"], errorCode: "job.lost", recoveredBy: second.id });
  },
  300_000,
);
