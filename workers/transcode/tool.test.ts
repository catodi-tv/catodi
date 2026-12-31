import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STDERR_BYTES, STDERR_LINES } from "@catodi/transcode";
import { runTool, startTool, tail } from "./tool.ts";

test("the stderr tail keeps the last 200 lines and at most 64 KB", () => {
  const many = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
  const t = tail(`${many}\n`);
  expect(t.trimEnd().split("\n")).toHaveLength(STDERR_LINES);
  expect(t.startsWith("line 300\n") && t.endsWith("line 499\n")).toBe(true);
  expect(tail("x".repeat(STDERR_BYTES * 2)).length).toBe(STDERR_BYTES);
});

test("a run returns stdout, exit code and the stderr tail", async () => {
  const r = await runTool(["sh", "-c", "echo out; echo err >&2; exit 3"]);
  expect(r).toMatchObject({ stdout: "out\n", exitCode: 3, signal: null, stderrTail: "err\n" });
});

test("abort sends q on stdin first, so a polite tool ends on its own", async () => {
  const ctrl = new AbortController();
  const run = runTool(["sh", "-c", "read x; echo got $x >&2"], { signal: ctrl.signal, graceMs: 2000 });
  ctrl.abort();
  expect(await run).toMatchObject({ exitCode: 0, stderrTail: "got q\n" });
});

test("a tool that ignores q and SIGTERM is killed", async () => {
  const ctrl = new AbortController();
  const run = runTool(["sh", "-c", "trap '' TERM; exec sleep 30"], { signal: ctrl.signal, graceMs: 100 });
  setTimeout(() => ctrl.abort(), 50);
  const r = await run;
  expect(r).toMatchObject({ exitCode: null, signal: "SIGKILL" });
  expect(r.durationMs).toBeLessThan(5000);
});

test("pause and resume stop and continue the process; a paused tool still stops", async () => {
  const log = join(mkdtempSync(join(tmpdir(), "catodi-tool-")), "ticks");
  const t = startTool(["sh", "-c", `while :; do echo x >> '${log}'; sleep 0.01; done`], { graceMs: 100 });
  const size = () => (existsSync(log) ? statSync(log).size : 0);
  await Bun.sleep(100);
  t.pause();
  expect(t.paused).toBe(true);
  await Bun.sleep(30);
  const paused = size();
  await Bun.sleep(150);
  expect(size()).toBe(paused);
  t.resume();
  await Bun.sleep(100);
  expect(size()).toBeGreaterThan(paused);
  t.pause();
  await t.stop();
  expect((await t.done).signal).toBe("SIGTERM");
});

// A cancelled live job that was throttled: stop resumed it, then the supervisor's rebalance (a frame job claimed right
// after the session ended) paused it again before it read q. SIGTERM waited on the stopped process and SIGKILL came
// two graces (10 s) later, holding a one-unit worker's only unit (W14.10, "next session" at 10 s).
// Checked by how it ended (q: exit 0; paused again: SIGKILL), not by wall time: under load (avg ~45) the spawn alone
// can eat a 1 s budget, and a grace equal to bun's 5 s timeout made slow and broken look the same.
test("a stopping tool is not paused again: it ends on q, not by SIGKILL", async () => {
  const t = startTool(["sh", "-c", "read x"], { graceMs: 3000 });
  t.pause();
  const stopping = t.stop();
  t.pause();
  expect(t.paused).toBe(false);
  await stopping;
  expect(await t.done).toMatchObject({ exitCode: 0, signal: null });
}, 20_000);

const ffmpeg = Bun.which("ffmpeg");

test.skipIf(!ffmpeg)(
  "kill drops the segment ffmpeg is writing; a polite stop finishes it under its final name",
  async () => {
    // Generated media read at real speed, 2 s segments.
    const run = (out: string) =>
      startTool([
        ffmpeg as string,
        ...["-v", "error", "-re", "-f", "lavfi", "-i", "testsrc=s=64x48:r=10", "-t", "20", "-c:v", "mpeg4", "-g", "10"],
        ...["-f", "hls", "-hls_time", "2", "-hls_segment_type", "fmp4", "-hls_flags", "independent_segments+temp_file"],
        ...[
          "-hls_fmp4_init_filename",
          "init.mp4",
          "-hls_segment_filename",
          `${out}/seg_%05d.m4s`,
          `${out}/ffmpeg.m3u8`,
        ],
      ]);
    const segs = (out: string) =>
      readdirSync(out)
        .filter((n) => /^seg_\d+\.m4s$/.test(n))
        .sort();
    const killed = mkdtempSync(join(tmpdir(), "catodi-kill-"));
    const stopped = mkdtempSync(join(tmpdir(), "catodi-stop-"));
    const k = run(killed);
    const s = run(stopped);
    // Segment 0 closes at 2 s; a second later both are halfway through segment 1 (closes at 4 s).
    while (segs(killed).length + segs(stopped).length < 2) await Bun.sleep(50);
    await Bun.sleep(1000);
    k.kill();
    await Promise.all([s.stop(), k.done]);
    // A far seek's restart: only the whole segment 0 may be served later, never a cut-short segment 1.
    expect(segs(killed)).toEqual(["seg_00000.m4s"]);
    // What the polite stop did before (seg_00001 at 3.5 s of 6 s on staging).
    expect(segs(stopped)).toEqual(["seg_00000.m4s", "seg_00001.m4s"]);
    rmSync(killed, { recursive: true });
    rmSync(stopped, { recursive: true });
  },
);
