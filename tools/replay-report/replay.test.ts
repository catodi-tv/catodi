// replay-report's acceptance: a report of a failed transcode becomes two tests that fail, the decision
// one because nobody wrote the expected decision yet and the argv one because buildArgv still makes the failed argv;
// the reproduction and the snapshot pass. The generated files are run with `bun test` where they would live.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { decide } from "@catodi/playback-decision";
import { reference } from "@catodi/playback-decision/reference";
import { TranscodeSpec } from "@catodi/transcode";
import { buildArgv } from "../../workers/transcode/argv.ts";
import { argvTest, decisionTest, type ReplayInput } from "./replay.ts";

const root = resolve(import.meta.dir, "../..");
const rp = `rp_replaytest${process.pid}`.padEnd(29, "0").slice(0, 29);
const written: string[] = [];
afterAll(() => {
  for (const p of written) rmSync(p, { force: true });
  rmSync(join(root, "workers/transcode/replays/__snapshots__", `${rp}.test.ts.snap`), { force: true });
  // The folders too when this test made them (a real replay keeps its files there).
  for (const d of [
    "workers/transcode/replays/__snapshots__",
    "workers/transcode/replays",
    "packages/playback-decision/replays",
  ])
    try {
      rmdirSync(join(root, d));
    } catch {}
});

const stream = (o: Partial<ReplayInput["file"]["streams"][number]>): ReplayInput["file"]["streams"][number] => ({
  index: 0,
  kind: "video",
  codec: "h264",
  profile: null,
  level: null,
  width: null,
  height: null,
  bitDepth: null,
  hdr: null,
  dvProfile: null,
  channels: null,
  interlaced: false,
  external: false,
  ...o,
});
const file: ReplayInput["file"] = {
  versionId: "mf_5vsyf9485m92keng",
  container: "matroska,webm",
  bitrateKbps: 20000,
  streams: [
    stream({ codec: "hevc", profile: "Main 10", level: 153, width: 3840, height: 2160, bitDepth: 10, hdr: "hdr10" }),
    stream({ index: 1, kind: "audio", codec: "truehd", channels: 8 }),
  ],
};
const device = reference("chrome");
const limits = { encode: ["h264" as const], tonemap: ["hdr10" as const], dv5: false, audioTrack: 0, subtitle: null };
const decision = decide([{ id: file.versionId, ...file }], device, limits);
const target = decision.target;
if (!target) throw new Error("the fixture needs a worker");
const io = { ffmpeg: "ffmpeg", input: "/media/Glass Harbour (2021).mkv", outDir: "/cache/jobs/jb_x/a1" };
const spec = TranscodeSpec.parse({
  kind: "live",
  source: { path: io.input },
  sourceVideo: { codec: "hevc", bitDepth: 10, hdr: "hdr10", interlaced: false },
  ...target,
  startSegment: 20,
});
const failed = buildArgv("cpu", spec, io);

const report: ReplayInput = {
  id: rp,
  triggers: ["job-failed"],
  deviceProfile: device,
  file,
  decision: decision as ReplayInput["decision"],
  worker: { backend: "cpu", device: null },
  ffmpeg: [
    {
      attempt: 1,
      argv: failed,
      exitCode: 187,
      stderrTail: "line 1\nzscale: no path between colorspaces\rthrow new Error('cr')\u2028throw new Error('ls')",
    },
  ],
};

async function run(dir: string, source: string) {
  const path = join(root, dir, `${rp}.test.ts`);
  mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(path, source);
  written.push(path);
  // As a developer runs it: in CI Bun writes no new snapshot.
  const env = { ...process.env, CI: "false", GITHUB_ACTIONS: undefined };
  const p = Bun.spawn(["bun", "test", path], { cwd: join(root, dir, ".."), env, stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
  return { code: await p.exited, out };
}

test("the decision replay reproduces the report and fails until the expected decision is written", async () => {
  const { code, out } = await run("packages/playback-decision/replays", decisionTest(report));
  expect(code).not.toBe(0);
  // The reproduction itself passed.
  expect(out).toContain(`(fail) ${rp}: decide() makes the expected decision`);
  expect(out).not.toMatch(/\(fail\).*reproduces the reported decision/);
  expect(out).toMatch(/ 1 pass\n 1 fail/);
}, 30_000);

test("the argv replay rebuilds the spec and fails while buildArgv makes the failed argv", async () => {
  const source = argvTest(report);
  // Every line terminator in the untrusted tail starts a new comment, so the injected throws stay comments.
  expect(source).toContain(
    "// zscale: no path between colorspaces\n// throw new Error('cr')\n// throw new Error('ls')",
  );
  const { code, out } = await run("workers/transcode/replays", source ?? "");
  expect(code).not.toBe(0);
  expect(out).toContain(`(fail) ${rp}: buildArgv no longer makes the argv that failed`);
  expect(out).not.toMatch(/\(fail\).*argv snapshot/);
  expect(out).toMatch(/ 1 pass\n 1 fail/);
}, 30_000);

test("direct play has no argv case", () => {
  expect(argvTest({ ...report, worker: null, decision: { ...report.decision, mode: "direct-play" } })).toBeNull();
  expect(argvTest({ ...report, ffmpeg: [] })).toBeNull();
});
