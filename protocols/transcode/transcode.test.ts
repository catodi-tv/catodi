import { expect, test } from "bun:test";
import {
  Backend,
  ClaimedJob,
  EXPECTED,
  Fail,
  GOLDEN,
  GoldenCaseId,
  Heartbeat,
  JobSpec,
  PROTOCOL,
  Register,
  SelftestResult,
  STDERR_BYTES,
  SubtitlesResult,
} from "./index.ts";

test("the protocol has one number", () => expect(PROTOCOL).toBe(3));

test("a probe claim parses and a transcode spec gets its defaults", () => {
  expect(
    ClaimedJob.parse({
      jobId: "jb_x",
      attempt: 1,
      kind: "probe",
      spec: { kind: "probe", source: { path: "/m/a.mkv" } },
      leaseMs: 60000,
    }).spec,
  ).toEqual({ kind: "probe", source: { path: "/m/a.mkv" } });
  const t = JobSpec.parse({
    kind: "live",
    source: { path: "/m/a.mkv" },
    video: { codec: "h264", width: 1920, height: 1080, bitrateKbps: 8000 },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 192 },
  });
  expect(t).toMatchObject({ segmentS: 6, startSegment: 0, video: { tonemap: false } });
});

test("bodies with unknown kinds, oversized stderr or no capabilities are refused", () => {
  expect(JobSpec.safeParse({ kind: "dance", source: { path: "/a" } }).success).toBe(false);
  const capture = {
    argv: ["ffprobe"],
    exitCode: 1,
    signal: null,
    stderrTail: "x".repeat(STDERR_BYTES + 1),
    durationMs: 5,
  };
  expect(Fail.safeParse({ code: "probe.unreadable", message: "", retryable: false, capture }).success).toBe(false);
  expect(Register.safeParse({ version: "0.1.0", protocol: 1, name: "w" }).success).toBe(false);
});

test("every golden case has an expectation per backend and a target the protocol accepts", () => {
  expect(GOLDEN.map((c) => c.id).sort()).toEqual([...GoldenCaseId.options].sort());
  for (const c of GOLDEN) {
    expect(Object.keys(EXPECTED[c.id]).sort()).toEqual([...Backend.options].sort());
    const spec =
      c.run.kind === "live"
        ? { kind: "live", source: { path: "/g" }, ...c.run.target }
        : c.run.kind === "subtitles"
          ? { kind: "subtitles", source: { path: "/g" }, tracks: c.run.tracks }
          : { source: { path: "/g" }, ...c.run };
    expect(JobSpec.safeParse(spec).success).toBe(true);
    // A case that needs a real file cannot run from the worker's own generated input.
    if (c.input === null) expect(c.id.startsWith("dv-")).toBe(true);
  }
});

test("wave 3 kinds, results and heartbeats parse", () => {
  const t = JobSpec.parse({ kind: "trickplay", source: { path: "/m/a.mkv" } });
  expect(t).toMatchObject({ intervalS: 10, width: 320, cols: 10, rows: 10 });
  expect(JobSpec.safeParse({ kind: "subtitles", source: { path: "/a" }, tracks: [] }).success).toBe(false);
  const copy = JobSpec.parse({
    kind: "live",
    source: { path: "/a" },
    video: { copy: true },
    audio: { track: 1, copy: true },
  });
  expect(copy).toMatchObject({ segmentType: "fmp4", audio: { copy: true } });
  expect(JobSpec.safeParse({ kind: "selftest", cases: [{ id: "nope" }] }).success).toBe(false);
  const capture = { argv: ["ffmpeg"], exitCode: null, signal: null, stderrTail: "", durationMs: 1 };
  expect(Heartbeat.parse({ lastSegment: 3, capture }).capture?.exitCode).toBeNull();
  expect(
    SelftestResult.parse({
      backend: "cpu",
      ffmpeg: "ffmpeg version 7",
      cases: [{ id: "dv-5", outcome: "skipped", durationMs: 0 }],
    }).cases[0]?.outcome,
  ).toBe("skipped");
});

test("a subtitles result names its outputs, never a path", () => {
  const r = (output: string) => SubtitlesResult.safeParse({ tracks: [{ track: 0, output, cues: 1 }] }).success;
  expect(r("sub_0.vtt")).toBe(true);
  for (const bad of ["../../../../data/share.key", "/etc/passwd", "a/b.vtt", ".hidden", ""]) expect(r(bad)).toBe(false);
});
