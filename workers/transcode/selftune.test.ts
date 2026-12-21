// The real worker on a generated file over HTTP range requests (spec.md "Self-tuning"): with steady reads it runs
// more than the old two sprite jobs at once; when every read gets slower it steps back. The server is a fake that
// hands out sprite jobs without end.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSupervisor, OWN_TOKEN_FILE } from "./supervisor.ts";
import type { Change } from "./tune.ts";

const ffmpeg = Bun.which("ffmpeg");
const ffprobe = Bun.which("ffprobe");
const dir = mkdtempSync(join(tmpdir(), "catodi-selftune-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test.skipIf(!process.env.CATODI_LOCAL_CHECK || !ffmpeg || !ffprobe)(
  "steady reads ramp trickplay beyond 2 at once; reads slowed fourfold make it step back [local]",
  async () => {
    const file = join(dir, "a.mkv");
    Bun.spawnSync([
      ffmpeg as string,
      ...["-v", "error", "-f", "lavfi", "-i", "testsrc=s=160x120:r=24", "-t", "60"],
      ...["-c:v", "libx264", "-preset", "ultrafast", "-g", "48", file],
    ]);
    const size = statSync(file).size;
    // Each range answers after `delayMs`: a NAS whose latency the test turns up.
    let delayMs = 25;
    const media = Bun.serve({
      port: 0,
      idleTimeout: 0,
      async fetch(req) {
        const m = /bytes=(\d+)-(\d*)/.exec(req.headers.get("range") ?? "");
        const from = Number(m?.[1] ?? 0);
        const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
        await Bun.sleep(delayMs);
        return new Response(Bun.file(file).slice(from, end + 1), {
          status: 206,
          headers: { "content-range": `bytes ${from}-${end}/${size}` },
        });
      },
    });
    const data = mkdtempSync(join(dir, "w-"));
    writeFileSync(join(data, OWN_TOKEN_FILE), `ctk_w_${"s".repeat(43)}\n`);
    let n = 0;
    let running = 0;
    let most = 0;
    const sent: unknown[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/api/v1/workers") return Response.json({ workerId: "wk_1", protocol: 1 }, { status: 201 });
      if (path.endsWith("/claims")) {
        sent.push(JSON.parse(init.body as string).parallel);
        running++;
        most = Math.max(most, running);
        return Response.json({
          jobId: `jb_${++n}`,
          attempt: 1,
          kind: "trickplay",
          spec: { kind: "trickplay", source: { path: "/not/here", url: `http://127.0.0.1:${media.port}/f` } },
          leaseMs: 60_000,
        });
      }
      if (path.endsWith("/heartbeat")) return Response.json({ leaseUntil: new Date().toISOString(), cancel: false });
      if (path.endsWith("/complete") || path.endsWith("/fail")) running--;
      return new Response(null, { status: 204 });
    }) as unknown as typeof globalThis.fetch;
    const changes: Change[] = [];
    const finished: Record<string, unknown>[] = [];
    const ctrl = new AbortController();
    const sup = createSupervisor({
      server: "http://catodi:7787",
      data,
      cache: join(data, "cache"),
      // Four CPUs: the ceiling is 8.
      env: { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: data, threads: 4 },
      name: "box",
      version: "0.1.0",
      capabilities: { backend: "cpu", host: "box", ffmpeg: "ffmpeg version 7", kinds: ["trickplay"], units: 8 },
      log: (_l, msg, f) => {
        if (msg === "parallelism changed") changes.push(f as Change);
        if (msg === "attempt finished") finished.push(f ?? {});
      },
      signal: ctrl.signal,
      fetch,
      retryMs: 10,
      memory: () => undefined,
    });
    const loop = sup.loop();
    const until = async (cond: () => boolean, ms: number) => {
      for (const end = Date.now() + ms; !cond() && Date.now() < end; ) await Bun.sleep(50);
      expect(cond()).toBe(true);
    };
    try {
      await until(() => (sup.state.parallel.trickplay ?? 0) >= 4, 60_000);
      const peak = sup.state.parallel.trickplay ?? 0;
      expect(most).toBeGreaterThan(2);
      // Every attempt took the keyframe read, and the claims told the server how many it runs.
      expect(finished.every((f) => f.outcome === "done" && f.path === "keyread")).toBe(true);
      expect(sent.at(-1)).toEqual({ trickplay: sup.state.parallel.trickplay });
      delayMs = 100;
      await until(() => changes.some((c) => c.reason === "slower per attempt"), 90_000);
      expect(sup.state.parallel.trickplay ?? 0).toBeLessThan(peak);
      expect(changes.filter((c) => c.to > c.from).every((c) => c.reason === "steady per attempt")).toBe(true);
    } finally {
      ctrl.abort();
      await loop;
      media.stop(true);
    }
  },
  180_000,
);
