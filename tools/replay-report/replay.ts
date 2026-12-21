// replay-report (products/video/reports/spec.md "Replay"): turns a playback report into two failing tests, so a fix
// starts with one. Pure: a report in, test sources out; index.ts fetches and writes them.
//   - `packages/playback-decision/replays/<rp>.test.ts`: decide() on the report's file and device profile, against
//     an expected decision the fixer writes in (null until then, so it fails).
//   - `workers/transcode/replays/<rp>.test.ts` (transcode or direct stream with a worker): buildArgv on the spec
//     rebuilt from the report must differ from the argv that failed, plus a snapshot of the new argv.

/** The parts of a `PlaybackReport` (contract) the replay reads; the API answers the whole report. */
export type ReplayInput = {
  id: string;
  triggers: string[];
  deviceProfile: unknown;
  file: {
    versionId: string;
    container: string | null;
    bitrateKbps: number | null;
    streams: {
      index: number;
      kind: "video" | "audio" | "subtitle";
      codec: string;
      profile: string | null;
      level: number | null;
      width: number | null;
      height: number | null;
      bitDepth: number | null;
      hdr: "sdr" | "hdr10" | "hdr10plus" | "hlg" | "dv" | null;
      dvProfile: number | null;
      channels: number | null;
      interlaced: boolean;
      external: boolean;
    }[];
  };
  decision: {
    mode: string;
    versionId: string | null;
    reasons: unknown[];
    target?: {
      video: { copy: true } | { codec: string; tonemap: boolean };
      audio: { track: number };
      burnIn?: { track: number; image: boolean };
      segmentType: "fmp4" | "ts";
    };
  };
  worker: { backend: string; device: string | null } | null;
  ffmpeg: { attempt: number; argv: string[]; exitCode: number | null; stderrTail: string }[];
};

const SEGMENT_S = 6;
const json = (v: unknown) => JSON.stringify(v, null, 2);
/** The last lines of stderr as line comments. Splits on every JS line terminator (CR, LF, U+2028, U+2029): the tail
 *  echoes untrusted paths and titles, and any of them would end the comment and leave runnable code. */
const comment = (text: string, lines = 12) =>
  text
    .split(/\r\n|[\r\n\u2028\u2029]/)
    .slice(-lines)
    .map((l) => `// ${l}`)
    .join("\n");

/** What the household could do when it decided, as far as the report shows it: the codec it encoded and the HDR it
 *  tone-mapped. A worker with more would not change a decision that took this path. */
function limitsOf(r: ReplayInput) {
  const t = r.decision.target;
  const video = r.file.streams.find((s) => s.kind === "video");
  const encode = t && "codec" in t.video ? [t.video.codec] : ["h264"];
  const hdr = video?.hdr === "hdr10plus" ? "hdr10" : video?.hdr;
  const tonemap = t && "codec" in t.video && t.video.tonemap && hdr && hdr !== "sdr" ? [hdr] : [];
  return {
    encode,
    tonemap,
    dv5: false,
    audioTrack: Math.max(0, t ? t.audio.track : 0),
    subtitle: t?.burnIn ? { track: t.burnIn.track, image: t.burnIn.image, ass: false } : null,
  };
}

export function decisionTest(r: ReplayInput): string {
  const limits = limitsOf(r);
  const version = {
    id: r.file.versionId,
    container: r.file.container,
    bitrateKbps: r.file.bitrateKbps,
    streams: r.file.streams,
  };
  return `// Replay of playback report ${r.id} (${r.triggers.join(", ")}), written by tools/replay-report.
// It fails until EXPECTED says what decide() should have done; then fix decide() until it passes.
import { expect, test } from "bun:test";
import { type Decision, DeviceProfile, decide, type Limits, type VersionInput } from "../index.ts";

const version: VersionInput = ${json(version)};
const device = DeviceProfile.parse(${json(r.deviceProfile)});
const limits: Limits = ${json(limits)} as Limits;
/** What the server decided when it failed. */
const REPORTED: Decision = ${json(r.decision)} as Decision;
/** Write the decision it should have made. */
const EXPECTED: Decision | null = null;

test("${r.id}: decide() reproduces the reported decision", () => {
  expect(decide([version], device, limits)).toEqual(REPORTED);
});

test("${r.id}: decide() makes the expected decision", () => {
  expect(EXPECTED).not.toBeNull();
  expect(decide([version], device, limits)).toEqual(EXPECTED as Decision);
});
`;
}

/** null when no worker ran (direct play) or no attempt sent a capture. */
export function argvTest(r: ReplayInput): string | null {
  const t = r.decision.target;
  const cap = r.ffmpeg.at(-1);
  if (!t || !r.worker || !cap) return null;
  const argv = cap.argv;
  const input = argv[argv.indexOf("-i") + 1] ?? "/media/source.mkv";
  const out = argv.at(-1) ?? "/cache/out/ffmpeg.m3u8";
  const ss = argv.indexOf("-ss");
  const video = r.file.streams.find((s) => s.kind === "video");
  const spec = {
    kind: "live",
    source: { path: input },
    ...(video
      ? {
          sourceVideo: {
            codec: video.codec,
            bitDepth: video.bitDepth ?? 8,
            ...(video.hdr && video.hdr !== "sdr" ? { hdr: video.hdr } : {}),
            ...(video.dvProfile ? { dvProfile: video.dvProfile } : {}),
            interlaced: video.interlaced,
            ...(video.width && video.height ? { width: video.width, height: video.height } : {}),
          },
        }
      : {}),
    ...t,
    segmentS: SEGMENT_S,
    startSegment: ss >= 0 ? Math.round(Number(argv[ss + 1]) / SEGMENT_S) : 0,
  };
  const io = {
    ffmpeg: argv[0] ?? "ffmpeg",
    input,
    outDir: out.slice(0, out.lastIndexOf("/")),
    ...(r.worker.device?.startsWith("/dev/") ? { device: r.worker.device } : {}),
  };
  return `// Replay of playback report ${r.id} (${r.triggers.join(", ")}), written by tools/replay-report.
// ffmpeg exited with ${cap.exitCode ?? "a signal"} on attempt ${cap.attempt}; the end of its stderr:
${comment(cap.stderrTail)}
// It fails until buildArgv makes another argv for this spec; the snapshot then records the fix (bun test -u).
import { expect, test } from "bun:test";
import { Backend, TranscodeSpec } from "@catodi/transcode";
import { buildArgv } from "../argv.ts";

const backend = Backend.parse(${json(r.worker.backend)});
const spec = TranscodeSpec.parse(${json(spec)});
const io = ${json(io)};
const FAILED: string[] = ${json(argv)};

test("${r.id}: buildArgv no longer makes the argv that failed", () => {
  expect(buildArgv(backend, spec, io)).not.toEqual(FAILED);
});

test("${r.id}: argv snapshot", () => {
  expect(buildArgv(backend, spec, io)).toMatchSnapshot();
});
`;
}
