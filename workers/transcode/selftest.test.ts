import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOLDEN } from "@catodi/transcode";
import {
  candidates,
  cpuQuota,
  type Machine,
  memoryShare,
  type ProbeFacts,
  probeKey,
  readProbed,
  speedOf,
  unitsFrom,
  writeProbed,
} from "./caps.ts";
import { pgsBox } from "./pgs.ts";
import { inputArgv, parseSsim, runSelftest, writeSubs } from "./selftest.ts";

const intel = (o: Partial<Machine> = {}): Machine => ({
  platform: "linux",
  nodes: ["/dev/dri/renderD128", "/dev/dri/renderD129"],
  driverOf: (n) => (n.endsWith("128") ? "nvidia" : "i915"),
  nvidia: false,
  ...o,
});

test("backend candidates: one render node per worker, NVIDIA first, QSV after VAAPI on Intel, the CPU last", () => {
  expect(candidates(intel())).toEqual([
    { backend: "vaapi", device: "/dev/dri/renderD129" },
    { backend: "qsv", device: "/dev/dri/renderD129" },
    { backend: "cpu" },
  ]);
  expect(candidates(intel({ nvidia: true, nodes: [] }))).toEqual([{ backend: "nvenc" }, { backend: "cpu" }]);
  // The node named in CATODI_RENDER_NODE wins; an NVIDIA node means NVENC only.
  expect(candidates(intel({ nvidia: true, node: "renderD128" }))).toEqual([{ backend: "nvenc" }, { backend: "cpu" }]);
  expect(candidates(intel({ nvidia: true, node: "renderD129" }))).toEqual([
    { backend: "vaapi", device: "/dev/dri/renderD129" },
    { backend: "qsv", device: "/dev/dri/renderD129" },
    { backend: "cpu" },
  ]);
  expect(candidates(intel({ nodes: ["/dev/dri/renderD128"], driverOf: () => "amdgpu" }))).toEqual([
    { backend: "vaapi", device: "/dev/dri/renderD128" },
    { backend: "cpu" },
  ]);
  expect(candidates(intel({ platform: "darwin" }))).toEqual([{ backend: "videotoolbox" }, { backend: "cpu" }]);
  expect(candidates(intel({ nodes: [] }))).toEqual([{ backend: "cpu" }]);
});

test("units: half the measured speed, at least one, at most the session cap", () => {
  expect(unitsFrom(1.4)).toBe(1);
  expect(unitsFrom(21)).toBe(10);
  expect(unitsFrom(21, 8)).toBe(8);
  expect(unitsFrom(200)).toBe(16);
});

test("SSIM is read from ffmpeg's summary line", () => {
  expect(
    parseSsim("frame=100\n[Parsed_ssim_2 @ 0x1] SSIM Y:0.97 (15.2) U:0.98 (17) V:0.98 (17) All:0.972466 (15.6)\n"),
  ).toBe(0.972466);
  expect(parseSsim("no summary")).toBeUndefined();
});

test("golden inputs: HDR10 carries PQ, BT.2020 and mastering metadata; interlaced is coded as fields", () => {
  const hdr = GOLDEN.find((g) => g.id === "hdr10-4k")?.input;
  const i = GOLDEN.find((g) => g.id === "h264-interlaced")?.input;
  const pgs = GOLDEN.find((g) => g.id === "pgs-burn-in")?.input;
  if (!hdr || !i || !pgs) throw new Error("golden set changed");
  const a = inputArgv("ffmpeg", hdr, "/w").argv.join(" ");
  expect(a).toContain("-pix_fmt yuv420p10le");
  expect(a).toContain("transfer=smpte2084");
  expect(a).toContain("master-display=");
  expect(a).toContain("-color_trc smpte2084");
  expect(inputArgv("ffmpeg", i, "/w").argv.join(" ")).toContain("-flags +ildct+ilme -x264-params tff=1");
  expect(inputArgv("ffmpeg", pgs, "/w").argv).toContain("/w/sub.sup");
});

test("golden inputs are encoded lean: no encoder sizes its frame queue by the host's cores (2.15 GB at 4K)", () => {
  for (const g of GOLDEN) {
    if (!g.input) continue;
    const a = inputArgv("ffmpeg", g.input, "/w").argv.join(" ");
    if (g.input.video.codec === "hevc") expect(a).toContain("bframes=0:rc-lookahead=0:frame-threads=2");
    if (g.input.video.codec === "av1") expect(a).toContain("-svtav1-params lp=1");
    if (g.input.video.codec === "h264") expect(a).toContain("-threads 4");
  }
});

test("the PGS writer makes two display sets: show (PCS, WDS, PDS, ODS, END) and clear (PCS, WDS, END)", () => {
  const b = pgsBox({ width: 1920, height: 1080, x: 860, y: 960, w: 200, h: 40, fromS: 0.5, toS: 1.5 });
  const types: number[] = [];
  for (let i = 0; i < b.length; ) {
    expect([b[i], b[i + 1]]).toEqual([0x50, 0x47]);
    types.push(b[i + 10] as number);
    i += 13 + (((b[i + 11] as number) << 8) | (b[i + 12] as number));
  }
  expect(types).toEqual([0x16, 0x17, 0x14, 0x15, 0x80, 0x16, 0x17, 0x80]);
  // PTS of the first segment: 0.5 s at 90 kHz.
  expect(new DataView(b.buffer).getUint32(2)).toBe(45_000);
});

// The real thing, when an ffmpeg with libx264 and libass is on PATH (the agent container: .local/tools). The full
// golden set runs per backend in the worker image (docs/hardware.md, the matrix).
const ffmpeg = Bun.which("ffmpeg");
test.skipIf(!ffmpeg)(
  "CPU self-test passes the cases a plain ffmpeg can run: H.264, PGS burn-in, text subtitles, trickplay",
  async () => {
    const r = await runSelftest(
      { backend: "cpu", ffmpeg: ffmpeg as string, ffprobe: Bun.which("ffprobe") ?? "ffprobe", scratch: tmpdir() },
      [{ id: "h264-sdr" }, { id: "pgs-burn-in" }, { id: "text-subtitles" }, { id: "trickplay" }, { id: "dv-5" }],
    );
    expect(r.cases.map((c) => [c.id, c.outcome, c.code])).toEqual([
      ["h264-sdr", "pass", undefined],
      ["pgs-burn-in", "pass", undefined],
      ["text-subtitles", "pass", undefined],
      ["trickplay", "pass", undefined],
      ["dv-5", "skipped", "selftest.needs-source"],
    ]);
    expect(r.cases[0]?.ssim).toBeGreaterThan(0.95);
  },
  60_000,
);

test.skipIf(!ffmpeg || !Bun.which("ffprobe"))(
  "the PGS golden keeps its box at 0.5-1.5 s, so the burn-in check at 1 s is mid-box (ffmpeg 8.1 failed it at the edge)",
  async () => {
    const g = GOLDEN.find((x) => x.id === "pgs-burn-in")?.input;
    if (!g) throw new Error("no pgs golden");
    const dir = mkdtempSync(join(tmpdir(), "pgs-golden-"));
    try {
      writeSubs(g, dir);
      const { argv, out } = inputArgv(ffmpeg as string, g, dir);
      expect((await Bun.spawn(argv, { stderr: "ignore" }).exited) === 0).toBe(true);
      const p = Bun.spawnSync([
        ...["ffprobe", "-v", "error", "-select_streams", "s", "-show_entries", "packet=pts_time"],
        ...["-of", "csv=p=0", out],
      ]);
      const [on, off] = p.stdout.toString().trim().split("\n").map(Number);
      expect(on).toBeCloseTo(0.5, 1);
      expect(off).toBeCloseTo(1.5, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30_000,
);

test("probe speed comes from ffmpeg's last progress line", () => {
  expect(speedOf("frame=10 speed=0.5x\nframe=75 fps=0.0 speed=17.5x    \n")).toBe(17.5);
  expect(speedOf("no progress")).toBeUndefined();
});

test("cpuQuota: the container's CPU quota rounded up, capped at the cores; none without one", () => {
  const at = (text: string) => () => text;
  expect(cpuQuota(at("200000 100000\n"), 20)).toBe(2);
  expect(cpuQuota(at("150000 100000"), 20)).toBe(2);
  expect(cpuQuota(at("50000 100000"), 20)).toBe(1);
  expect(cpuQuota(at("800000 100000"), 4)).toBe(4);
  expect(cpuQuota(at("max 100000"), 20)).toBeUndefined();
  expect(
    cpuQuota(() => {
      throw new Error("ENOENT");
    }, 20),
  ).toBeUndefined();
});

test("cpuQuota and memoryShare read cgroup v1 too (Synology DSM); no limit there is none", () => {
  const fs = (files: Record<string, string>) => (p: string) => {
    const f = files[p];
    if (f === undefined) throw new Error(`ENOENT ${p}`);
    return f;
  };
  const v1 = {
    "/sys/fs/cgroup/cpu/cpu.cfs_quota_us": "150000\n",
    "/sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000\n",
    "/sys/fs/cgroup/memory/memory.limit_in_bytes": "2147483648\n",
    "/sys/fs/cgroup/memory/memory.stat": "cache 1900000000\nrss 1\ntotal_cache 1900000000\ntotal_rss 1073741824\n",
  };
  expect(cpuQuota(fs(v1), 20)).toBe(2);
  expect(memoryShare(fs(v1))).toBe(0.5);
  const unlimited = {
    "/sys/fs/cgroup/cpu/cpu.cfs_quota_us": "-1\n",
    "/sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000\n",
    "/sys/fs/cgroup/memory/memory.limit_in_bytes": "9223372036854771712\n",
    "/sys/fs/cgroup/memory/memory.stat": "total_rss 1073741824\n",
  };
  expect(cpuQuota(fs(unlimited), 20)).toBeUndefined();
  expect(memoryShare(fs(unlimited))).toBeUndefined();
  // cgroup v2: anon, not the page cache; "max" is no limit; no cgroup at all is no limit.
  const v2 = {
    "/sys/fs/cgroup/memory.max": "1073741824\n",
    "/sys/fs/cgroup/memory.stat": "anon 268435456\nfile 900000000\n",
  };
  expect(memoryShare(fs(v2))).toBe(0.25);
  expect(memoryShare(fs({ ...v2, "/sys/fs/cgroup/memory.max": "max\n" }))).toBeUndefined();
  expect(memoryShare(fs({}))).toBeUndefined();
  expect(cpuQuota(fs({}), 20)).toBeUndefined();
});

test("probe cache: keyed by worker build, ffmpeg build, render nodes and drivers, GPUs, kernel, NVIDIA driver and CPUs", () => {
  const facts: ProbeFacts = {
    worker: "0.1.0 123-456",
    ffmpeg: "ffmpeg version 8.1\nconfiguration: --enable-vaapi",
    machine: intel(),
    kernel: "6.12.0",
    cpus: 4,
  };
  const key = probeKey(facts);
  expect(probeKey({ ...facts, machine: intel() })).toBe(key);
  const changes: Partial<ProbeFacts>[] = [
    { worker: "0.1.0 124-456" },
    { ffmpeg: "ffmpeg version 8.1\nconfiguration: --enable-vaapi --enable-nvenc" },
    { machine: intel({ driverOf: () => "xe" }) },
    { machine: intel({ nodes: ["/dev/dri/renderD129"] }) },
    { machine: intel({ node: "renderD129" }) },
    { machine: intel({ nvidia: true }) },
    { kernel: "6.13.0" },
    { nvidiaDriver: "NVRM version: 615.78" },
    { cpus: 2 },
    { gpus: "renderD128=0x8086:0xe20b" }, // the same node and driver, another card
  ];
  for (const c of changes) expect(probeKey({ ...facts, ...c })).not.toBe(key);
});

test("probe cache: read back only under the same key; a stale, broken or missing file is no cache", () => {
  const dir = mkdtempSync(join(tmpdir(), "catodi-probe-cache-"));
  try {
    const file = join(dir, "sub", "probe.json");
    const probed = { backend: "vaapi" as const, device: "/dev/dri/renderD128", encode: ["h264" as const], units: 3 };
    expect(readProbed(file, "k1")).toBeUndefined();
    writeProbed(file, "k1", probed);
    expect(readProbed(file, "k1")).toEqual(probed);
    expect(readProbed(file, "k2")).toBeUndefined();
    writeProbed(file, "k2", { ...probed, units: 5 });
    expect(readProbed(file, "k1")).toBeUndefined();
    expect(readProbed(file, "k2")?.units).toBe(5);
    writeFileSync(file, "{not json");
    expect(readProbed(file, "k2")).toBeUndefined();
    writeFileSync(file, JSON.stringify({ key: "k2", probed: { ...probed, encode: [] } }));
    expect(readProbed(file, "k2")).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
