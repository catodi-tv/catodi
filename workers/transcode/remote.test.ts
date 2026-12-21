// An enrolled worker on another machine, end to end but for the server: the real supervisor and jobs with real ffmpeg
// against a fake server that keeps what is uploaded. A remote worker's file is gone once handed over, which fakes with
// an empty `publish` never show. Needs ffmpeg (AGENTS.md §7).
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { type JobSpec, TranscodeSpec } from "@catodi/transcode";
import { createSupervisor, OWN_TOKEN_FILE } from "./supervisor.ts";

const PATH = [resolve(import.meta.dir, "../../.local/tools"), process.env.PATH].join(delimiter);
const ffmpeg = Bun.which("ffmpeg", { PATH });
const ffprobe = Bun.which("ffprobe", { PATH });
const dir = mkdtempSync(join(tmpdir(), "catodi-remote-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test.skipIf(!ffmpeg || !ffprobe)(
  "a remote worker uploads a whole live stream, text subtitles with their cues and sprites with their height",
  async () => {
    const srt = join(dir, "s.srt");
    writeFileSync(srt, "1\n00:00:01,000 --> 00:00:03,000\none\n\n2\n00:00:05,000 --> 00:00:07,000\ntwo\n");
    const clip = join(dir, "clip.mkv");
    const made = Bun.spawnSync([
      ffmpeg as string,
      ...["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=24", "-f", "lavfi", "-i", "sine=d=24"],
      ...["-i", srt, "-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-preset", "ultrafast"],
      ...["-g", "48", "-c:a", "aac", "-c:s", "srt", clip],
    ]);
    expect(made.stderr.toString()).toBe("");

    const source = { path: clip };
    const specs = [
      TranscodeSpec.parse({
        kind: "live",
        source,
        sourceVideo: { codec: "h264" },
        video: { codec: "h264", width: 1920, height: 1080, bitrateKbps: 5000 },
        audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
        segmentS: 6,
      }),
      { kind: "subtitles", source, tracks: [0], sidecars: [] },
      { kind: "trickplay", source, intervalS: 10, width: 160, cols: 5, rows: 5 },
    ] as JobSpec[];
    const uploads = new Map<string, number>();
    const ended: { path: string; body: { code?: string; result?: unknown } }[] = [];
    const ctrl = new AbortController();
    let next = 0;
    const fetch = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      const json = (b: unknown, status = 200) => Response.json(b, { status });
      if (path === "/api/v1/workers") return json({ workerId: "wk_r", protocol: 1 }, 201);
      if (path.endsWith("/claims")) {
        const spec = next === ended.length ? specs[next] : undefined;
        if (spec) return json({ jobId: `jb_${++next}`, attempt: 1, kind: spec.kind, spec, leaseMs: 60_000 });
        await Bun.sleep(20);
        return new Response(null, { status: 204 });
      }
      if (path.endsWith("/heartbeat")) return json({ cancel: false });
      if (init.method === "PUT") {
        const bytes = await new Response(init.body).arrayBuffer();
        uploads.set(path.split("/").at(-1) ?? "", bytes.byteLength);
      } else {
        ended.push({ path, body: JSON.parse(String(init.body)) });
        if (ended.length === specs.length) ctrl.abort();
      }
      return new Response(null, { status: 204 });
    }) as unknown as typeof globalThis.fetch;

    writeFileSync(join(dir, OWN_TOKEN_FILE), `ctk_w_${"o".repeat(43)}\n`);
    await createSupervisor({
      server: "http://catodi:7787",
      data: dir,
      cache: join(dir, "cache"),
      env: { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: ffprobe as string, scratch: dir, threads: 2 },
      name: "pc",
      version: "0.1.0",
      capabilities: {
        backend: "cpu",
        host: "pc",
        ffmpeg: "ffmpeg",
        kinds: ["live", "subtitles", "trickplay"],
        units: 1,
      },
      log: () => {},
      signal: ctrl.signal,
      fetch,
      memory: () => undefined,
    }).loop();

    expect(ended.map((e) => [e.path.split("/").at(-1), e.body.code])).toEqual(specs.map(() => ["complete", undefined]));
    expect([...uploads.keys()].sort()).toEqual([
      "init.mp4",
      "seg_00000.m4s",
      "seg_00001.m4s",
      "seg_00002.m4s",
      "seg_00003.m4s",
      "sprite_00000.jpg",
      "sub_0.vtt",
    ]);
    for (const [name, bytes] of uploads) expect([name, bytes > 0]).toEqual([name, true]);
    expect(ended[1]?.body.result).toMatchObject({ tracks: [{ track: 0, output: "sub_0.vtt", cues: 2 }], failed: [] });
    expect(ended[2]?.body.result).toMatchObject({ width: 160, height: 90, sprites: 1 });
  },
  60_000,
);
