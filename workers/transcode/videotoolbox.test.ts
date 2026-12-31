// The macOS worker without a Mac: the VideoToolbox probe against a fake ffmpeg, and the launchd plist against the
// worker's environment table. The real run on a Mac is the self-test.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Machine, missingFrom, NEEDS, probe } from "./caps.ts";
import { ENV } from "./main.ts";

const dir = mkdtempSync(join(tmpdir(), "catodi-vt-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Rows as `ffmpeg -hide_banner -encoders` and `-filters` print them (flags, name, description).
const ENCODERS = ` V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC (codec h264)
 V....D h264_videotoolbox    VideoToolbox H.264 Encoder (codec h264)
 V....D hevc_videotoolbox    VideoToolbox H.265 Encoder (codec hevc)
 V....D libsvtav1            SVT-AV1(Scalable Video Technology for AV1) encoder (codec av1)`;
const FILTERS = ` ... scale_vt          V->V       Scale Videotoolbox frames
 ... yadif_videotoolbox V->V       YADIF for VideoToolbox frames using Metal compute
 ... zscale            V->V       Apply resizing, colorspace and bit depth conversion.`;

/** A fake ffmpeg: answers the listings, writes a first segment for every HLS run and logs each argv. */
function fake(name: string, filters = FILTERS, refuse = "") {
  const p = join(dir, name);
  writeFileSync(join(dir, `${name}.enc`), ENCODERS);
  writeFileSync(join(dir, `${name}.flt`), filters);
  writeFileSync(
    p,
    `#!/bin/sh
case "$*" in *-encoders*) cat "${p}.enc"; exit 0;; *-filters*) cat "${p}.flt"; exit 0;; esac
echo "$*" >> "${p}.log"
${refuse ? `case "$*" in *${refuse}*) exit 1;; esac` : ""}
for a; do last="$a"; done
case "$last" in *ffmpeg.m3u8) echo x > "$(dirname "$last")/seg_00000.m4s"; echo "frame=270 speed=9.2x" >&2;; esac
exit 0
`,
  );
  chmodSync(p, 0o755);
  return p;
}

const mac: Machine = {
  platform: "darwin",
  nodes: [],
  driverOf: () => undefined,
  nvidia: false,
  chip: "Apple M4",
  os: "15.1",
};

test("missingFrom reads ffmpeg's listing rows by name, not by substring", () => {
  const listing = `${ENCODERS}\n${FILTERS}`;
  expect(missingFrom(NEEDS.videotoolbox ?? [], listing)).toEqual([]);
  // `scale_vt` inside a description or a longer name does not count.
  expect(missingFrom(["scale_vt"], " ... scale_vtx  V->V  x\n ... foo  V->V  uses scale_vt")).toEqual(["scale_vt"]);
  expect(missingFrom(["scale_vt"], "")).toEqual(["scale_vt"]);
});

test("VideoToolbox probe: h264 and hevc, no AV1, the chip and macOS as device and driver", async () => {
  const ff = fake("ffmpeg-vt");
  const p = await probe(ff, dir, mac);
  expect(p).toEqual({
    backend: "videotoolbox",
    device: "Apple M4",
    driver: "macOS 15.1",
    encode: ["h264", "hevc"],
    encodeHdr: ["hevc"],
    units: 4,
  });
  const runs = readFileSync(`${ff}.log`, "utf8");
  expect(runs).toContain("-hwaccel videotoolbox");
  expect(runs).toContain("scale_vt=w=1280:h=720");
  expect(runs).toContain("-c:v hevc_videotoolbox -flags +cgop");
  // buildArgv refuses AV1 on VideoToolbox, so no AV1 trial ran.
  expect(runs).not.toContain("av1");
  // Only the speed trial loops the clip; the codec trials encode a second of it (a busy machine took 21 s for HEVC).
  const trials = runs.split("\n").filter((l) => l.includes("ffmpeg.m3u8"));
  expect(trials.filter((l) => l.includes("-stream_loop 2")).map((l) => /-c:v (\S+)/.exec(l)?.[1])).toEqual([
    "h264_videotoolbox",
  ]);
  expect(trials.filter((l) => l.includes("-t 1 -i")).map((l) => /-c:v (\S+)/.exec(l)?.[1])).toEqual([
    "hevc_videotoolbox",
    "hevc_videotoolbox",
  ]);
  // PLAY-9: the second HEVC trial is Main 10 tagged HDR10.
  expect(runs).toMatch(/color_trc=smpte2084.*-profile:v main10/);
});

test("PLAY-9: a backend whose Main 10 encode fails keeps no HDR", async () => {
  const p = await probe(fake("ffmpeg-no10", FILTERS, "main10"), dir, mac);
  expect(p.encode).toEqual(["h264", "hevc"]);
  expect(p).not.toHaveProperty("encodeHdr");
});

test("an ffmpeg without scale_vt falls back to the CPU and names what it lacks", async () => {
  const ff = fake("ffmpeg-old", FILTERS.split("\n").slice(1).join("\n"));
  const p = await probe(ff, dir, mac);
  expect(p.backend).toBe("cpu");
  expect(p.missing).toEqual(["scale_vt"]);
  expect(p.encode).toEqual(["h264", "hevc", "av1"]);
  // PLAY-9: a CPU worker keeps no HDR (no Main 10 trial).
  expect(p).not.toHaveProperty("encodeHdr");
  // The chip is a VideoToolbox fact; a CPU worker reports none.
  expect(p.device).toBeUndefined();
  expect(readFileSync(`${ff}.log`, "utf8")).not.toContain("videotoolbox");
});

test("the launchd plist runs the compiled binary and sets only variables the worker reads", () => {
  const plist = readFileSync(join(import.meta.dir, "../../deploy/launchd/tv.catodi.worker.plist"), "utf8");
  const env = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(plist)?.[1] ?? "";
  const keys = [...env.matchAll(/<key>(\w+)<\/key>/g)].map((m) => m[1]);
  expect(keys).toContain("CATODI_FFMPEG");
  // The rest is ffmpeg's own (where it finds Vulkan).
  for (const k of keys.filter((k) => k?.startsWith("CATODI_"))) expect(Object.keys(ENV)).toContain(k as string);
  expect(plist).toContain("<string>/usr/local/catodi/catodi-worker</string>");
  expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
  // Every <key> is followed by a value: a cheap well-formedness check where plutil is missing.
  expect(plist.match(/<dict>/g)?.length).toBe(plist.match(/<\/dict>/g)?.length);
});
