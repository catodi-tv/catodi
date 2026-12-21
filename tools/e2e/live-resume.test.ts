// W14.10, the El Dorado bug as a CI run: the real composition (servers/catodi buildApp) on a throwaway schema, the
// real worker process as a same-host CPU worker, the fake TMDB, and a generated MKV like the film (H.264 with 4 s
// GOPs, DTS 5.1). A TV session with the LG C1's profile resumes far into it (video copied at its keyframes, DTS to
// E-AC-3), a player stand-in pulls the segments in real time (live-player.ts), then seeks far back. The first segment
// must come quickly and start where the playlist says, the playlist must name the start (EXT-X-START), and a
// far seek must restart quickly too. Needs ffmpeg 7 (AGENTS.md §7).
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { createFakeTmdb } from "@catodi/fake-tmdb";
import { createLogger } from "@catodi/kernel";
import { buildApp, IDLE_TIMEOUT_S, MAX_BODY_BYTES } from "@catodi/server/app.ts";
import { playLike } from "./live-player.ts";
import { C1, FIRST_BUDGET_MS } from "./live-resume.ts";

const ROOT = resolve(import.meta.dir, "../..");
const PATH = [resolve(ROOT, ".local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const FILM_S = 300;
const START_MS = 240_000;

// Also on a one-unit worker (a loaded machine's speed probe gives one): the start-up self-test holds the unit, the
// keyframe index comes beside it, and a live job gets the unit the moment an attempt ends (the worker claims again
// at once, not after its 25 s long poll; without that the first segment never came).
test.skipIf(!ffmpeg).each([0, 1])(
  "a TV resumes a copied MKV with DTS far in: the first segment comes at once, at its time; a far seek too (units forced: %d)",
  async (units) => {
    const dir = mkdtempSync(join(tmpdir(), "catodi-live-resume-"));
    const media = join(dir, "media");
    const film = join(media, "films/The Matrix (1999)/The Matrix (1999).mkv");
    mkdirSync(join(film, ".."), { recursive: true });
    const gen = Bun.spawnSync(
      [
        ffmpeg as string,
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        `testsrc2=size=320x180:rate=24:duration=${FILM_S}`,
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=440:sample_rate=48000:duration=${FILM_S}`,
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-g",
        "96",
        "-keyint_min",
        "96",
        "-sc_threshold",
        "0",
        "-c:a",
        "dca",
        "-strict",
        "-2",
        "-ac",
        "6",
        film,
      ],
      { env: { ...process.env, PATH } },
    );
    expect(gen.exitCode).toBe(0);

    // Outside calls go to the fake TMDB; the server and the worker talk over loopback.
    const tmdb = createFakeTmdb();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(String(input), init);
      const host = new URL(req.url).hostname;
      if (host === "api.themoviedb.org" || host === "image.tmdb.org") return tmdb.handle(req);
      if (host === "127.0.0.1") return realFetch(req);
      throw new Error(`live-resume run: no outside call allowed (${host})`);
    }) as typeof fetch;

    const schema = `w14_10_live_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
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
      fetch: app.fetch,
    });
    const base = `http://127.0.0.1:${server.port}`;
    const workerLog: string[] = [];
    let worker: ReturnType<typeof Bun.spawn> | undefined;
    afterAll(async () => {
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
    const until = async <T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 60_000) => {
      for (const end = Date.now() + ms; ; await Bun.sleep(100)) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      }
    };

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
        ...(units ? { CATODI_WORKER_UNITS: String(units) } : {}),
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
    // Probed and keyframes indexed by the worker: the video can be copied (D19).
    const [file] = await until("the probe and the keyframe index", async () => {
      const rows = await pg.unsafe(
        `SELECT f.id, f.item_id FROM "${schema}".media_file f JOIN "${schema}".playback_keyframes k ON k.file_id = f.id WHERE f.item_id IS NOT NULL`,
      );
      return rows.length ? rows : null;
    });

    // Two TV sessions at once, so the second is decided before the first leaves anything prepared (a TV-safe MP4
    // that would play directly): the first plays like the C1's native HLS, the second like hls.js.
    const open = () =>
      call("POST", "/api/v1/playback-sessions", {
        token,
        body: { itemId: file.item_id, startMs: START_MS, deviceProfile: C1 },
      });
    const n = await open();
    const s = await open();
    // Nothing prepared either for the session at the end (it would play the TV-safe MP4 directly).
    await pg.unsafe(`UPDATE "${schema}".job SET state = 'cancelled' WHERE kind = 'transcode.prepare'`);
    for (const x of [n, s]) {
      expect(x.mode).toBe("direct-stream");
      // The session starts at the keyframe at or before the resume point (4 s GOPs).
      expect(x.startMs).toBeLessThanOrEqual(START_MS);
      expect(x.startMs).toBeGreaterThan(START_MS - 4_100);
    }
    const media3u8 = await (await fetch(base + s.url.replace("master.m3u8", "media.m3u8"))).text();
    expect(media3u8).toContain(`#EXT-X-START:TIME-OFFSET=${(s.startMs / 1000).toFixed(3)},PRECISE=YES`);

    // The C1's native HLS when it ignores EXT-X-START: the first segment, then the seek to the resume point. Both
    // restarts of the job (to 0:00 and back) together stay within the budget.
    const native = await playLike({
      master: base + n.url,
      get: (u) => fetch(u),
      beat: (body) => call("PATCH", `/api/v1/playback-sessions/${n.id}`, { token, body }),
      heartbeatS: 2,
      startMs: n.startMs,
      playMs: 8_000,
      firstSegmentFirst: true,
    });
    await call("DELETE", `/api/v1/playback-sessions/${n.id}`, { token });
    console.log("W14.10 native start:", JSON.stringify({ ...native, segments: native.segments.length }));
    expect(native.error).toBeUndefined();
    expect(native.firstSegmentMs).toBeLessThan(FIRST_BUDGET_MS);
    expect(native.firstPlaylistS * 1000).toBe(n.startMs);
    expect(Math.abs((native.firstStartS ?? -1) - native.firstPlaylistS)).toBeLessThan(0.5);

    // hls.js: from the start in real time, then far back (the job may have reached the end of the file by then).
    const beats: unknown[] = [];
    const res = await playLike({
      master: base + s.url,
      get: (u) => fetch(u),
      beat: async (body) => {
        beats.push(await call("PATCH", `/api/v1/playback-sessions/${s.id}`, { token, body }));
      },
      heartbeatS: 2,
      startMs: s.startMs,
      playMs: 16_000,
      seekMs: -200_000,
    });
    await call("DELETE", `/api/v1/playback-sessions/${s.id}`, { token });
    console.log("W14.10 live resume:", JSON.stringify({ ...res, segments: res.segments.length }));
    expect(res.error).toBeUndefined();
    expect(res.firstSegmentMs).toBeLessThan(FIRST_BUDGET_MS);
    expect(Math.abs((res.firstStartS ?? -1) - res.firstPlaylistS)).toBeLessThan(0.5);
    expect(res.firstPlaylistS * 1000).toBe(s.startMs);
    expect(res.seekFirstMs ?? Number.POSITIVE_INFINITY).toBeLessThan(FIRST_BUDGET_MS);
    expect(Math.abs((res.seekStartS ?? -1) - (res.seekPlaylistS ?? 0))).toBeLessThan(0.5);
    expect(res.positionMs).toBeGreaterThan(START_MS - 200_000);
    expect(beats.length).toBeGreaterThan(2);

    // A new session right after the last one ended: its live job gets the unit that one freed at once (the worker
    // claims again the moment an attempt ends; a one-unit worker's long poll asked for light work only meanwhile).
    const next = await call("POST", "/api/v1/playback-sessions", {
      token,
      body: { itemId: file.item_id, startMs: 120_000, deviceProfile: C1 },
    });
    expect(next.mode).toBe("direct-stream");
    const again = await playLike({
      master: base + next.url,
      get: (u) => fetch(u),
      beat: (body) => call("PATCH", `/api/v1/playback-sessions/${next.id}`, { token, body }),
      heartbeatS: 2,
      startMs: next.startMs,
      playMs: 4_000,
    });
    await call("DELETE", `/api/v1/playback-sessions/${next.id}`, { token });
    console.log("W14.10 next session:", JSON.stringify({ ...again, segments: again.segments.length }));
    expect(again.error).toBeUndefined();
    expect(again.firstSegmentMs).toBeLessThan(FIRST_BUDGET_MS);
    // The live jobs ran on the worker (not some other path), as the worker logged it.
    expect(workerLog.join("")).toContain('"kind":"live"');
    if (units) expect(workerLog.join("")).toContain('"units":1');
    worker.kill("SIGKILL"); // not beside the next case
  },
  180_000,
);
