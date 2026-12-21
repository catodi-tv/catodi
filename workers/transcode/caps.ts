// The capability probe (architecture §12): which backend this worker drives (one per render node), the codecs it
// encodes, NVENC's session cap and the capacity units, measured with the worker's own buildArgv on a generated clip.
// No setting picks the backend: the probe does, and the self-test then proves each case.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { basename, dirname, join } from "node:path";
import { type Backend, TranscodeSpec, type VideoCodec } from "@catodi/transcode";
import { buildArgv } from "./argv.ts";
import { inputArgv } from "./selftest.ts";
import { runTool } from "./tool.ts";

export type Candidate = { backend: Backend; device?: string };

/** What the machine offers, as facts (so the choice is a pure, tested function). */
export type Machine = {
  platform: string;
  /** `/dev/dri/renderD*` nodes visible in this container. */
  nodes: string[];
  /** Kernel driver of a node (`i915`, `xe`, `nvidia`, `amdgpu`). */
  driverOf: (node: string) => string | undefined;
  /** The NVIDIA runtime is present (`/dev/nvidiactl`). */
  nvidia: boolean;
  /** `CATODI_RENDER_NODE`: picks one node when several are visible. */
  node?: string;
  /** macOS only: the chip (`Apple M4`) and the OS version (`15.1`), shown as the worker's device and driver. */
  chip?: string;
  os?: string;
};

/**
 * The CPUs the container's quota allows (cgroup v2 `cpu.max`, v1 `cpu.cfs_quota_us`; compose `cpus: 2`), rounded
 * up, never more than the cores this process may use; undefined without a quota. ffmpeg sizes its decoder and encoder threads from
 * the host's cores, not the quota, and every thread holds frames of its own: on a 20-core host a 1080p 10-bit HEVC
 * transcode with a burned-in PGS track took 1.3 GB, and staging's 1 GB worker was killed after a few seconds
 * (W9b.1). Two threads took 470 MB.
 */
export function cpuQuota(read = (p: string) => readFileSync(p, "utf8"), cores = availableParallelism()) {
  const quota = () => {
    try {
      return read("/sys/fs/cgroup/cpu.max").trim().split(/\s+/);
    } catch {
      // cgroup v1 (Synology DSM, older hosts): -1 is no quota.
      return [read("/sys/fs/cgroup/cpu/cpu.cfs_quota_us"), read("/sys/fs/cgroup/cpu/cpu.cfs_period_us")];
    }
  };
  try {
    const [q, period] = quota().map((x) => Number(x));
    const n = Math.ceil(Number(q) / Number(period));
    return Number.isFinite(n) && n > 0 ? Math.min(n, cores) : undefined;
  } catch {
    return undefined;
  }
}

/** A cgroup v1 limit at or above this is "no limit" (the kernel shows its page counter's maximum). */
const NO_LIMIT = 2 ** 60;

/**
 * Memory in use as a share of the container's limit, undefined without a limit. cgroup v2: `anon` from `memory.stat`
 * (ffmpeg's frames, the worker's heap) over `memory.max`, not `memory.current`: that counts the page cache too,
 * which whole-file reads fill to the limit and the kernel takes back at once. cgroup v1 (Synology DSM, older hosts):
 * `total_rss` over `memory.limit_in_bytes`, the same split. Two small reads every 5 s.
 */
export function memoryShare(read = (p: string) => readFileSync(p, "utf8")) {
  const v2 = () => ({ max: read("/sys/fs/cgroup/memory.max"), stat: read("/sys/fs/cgroup/memory.stat"), key: "anon" });
  const v1 = () => ({
    max: read("/sys/fs/cgroup/memory/memory.limit_in_bytes"),
    stat: read("/sys/fs/cgroup/memory/memory.stat"),
    key: "total_rss",
  });
  try {
    let c: ReturnType<typeof v2>;
    try {
      c = v2();
    } catch {
      c = v1();
    }
    const max = Number(c.max.trim());
    const used = Number(c.stat.match(new RegExp(`^${c.key} (\\d+)$`, "m"))?.[1]);
    return max > 0 && max < NO_LIMIT && Number.isFinite(used) ? used / max : undefined;
  } catch {
    return undefined;
  }
}

/** Backends to try, best first; the CPU always comes last. QSV follows VAAPI on Intel and wins only when faster. */
export function candidates(m: Machine): Candidate[] {
  if (m.platform === "darwin") return [{ backend: "videotoolbox" }, { backend: "cpu" }];
  const out: Candidate[] = [];
  const want = m.node ? (m.node.includes("/") ? m.node : `/dev/dri/${m.node}`) : undefined;
  const node = want ?? m.nodes.find((n) => m.driverOf(n) !== "nvidia");
  if (m.nvidia && (!want || m.driverOf(want) === "nvidia")) out.push({ backend: "nvenc" });
  if (node && m.driverOf(node) !== "nvidia") {
    out.push({ backend: "vaapi", device: node });
    if (["i915", "xe"].includes(m.driverOf(node) ?? "")) out.push({ backend: "qsv", device: node });
  }
  out.push({ backend: "cpu" });
  return out;
}

const sh = (argv: string[]) => {
  try {
    return Bun.spawnSync(argv).stdout.toString().trim() || undefined;
  } catch {
    return undefined;
  }
};

export function machine(): Machine {
  if (process.platform === "darwin")
    return {
      platform: "darwin",
      nodes: [],
      driverOf: () => undefined,
      nvidia: false,
      chip: sh(["sysctl", "-n", "machdep.cpu.brand_string"]),
      os: sh(["sw_vers", "-productVersion"]),
    };
  const dri = "/dev/dri";
  let nodes: string[] = [];
  try {
    nodes = readdirSync(dri)
      .filter((n) => n.startsWith("renderD"))
      .sort()
      .map((n) => join(dri, n));
  } catch {}
  return {
    platform: process.platform,
    nodes,
    driverOf: (node) => {
      try {
        return basename(readlinkSync(`/sys/class/drm/${basename(node)}/device/driver`));
      } catch {
        return undefined;
      }
    },
    nvidia: existsSync("/dev/nvidiactl"),
    node: process.env.CATODI_RENDER_NODE || undefined,
  };
}

/** Units from measured speed: one live 720p job needs real time with headroom, so half the speed, at most the cap. */
export const unitsFrom = (speed: number, cap = 16) => Math.max(1, Math.min(cap, Math.floor(speed / 2)));

/** The last `speed=12.3x` ffmpeg printed. */
export const speedOf = (stderr: string) => {
  const all = [...stderr.matchAll(/speed=\s*([0-9.]+)x/g)];
  const n = Number(all.at(-1)?.[1]);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/**
 * What a backend needs from the ffmpeg build beyond the CPU basics. Only VideoToolbox: the Linux image pins its
 * ffmpeg, while macOS takes whatever Homebrew installed (`scale_vt` came with ffmpeg 7.0, `yadif_videotoolbox` needs
 * Metal).
 */
export const NEEDS: Partial<Record<Backend, string[]>> = {
  videotoolbox: ["h264_videotoolbox", "hevc_videotoolbox", "scale_vt", "yadif_videotoolbox"],
};

/** The names in `needs` that `ffmpeg -encoders` and `-filters` (one ` FLAGS name  description` row each) lack. */
export const missingFrom = (needs: string[], listing: string) =>
  needs.filter((n) => !new RegExp(`^\\s*\\S+\\s+${n}\\s`, "m").test(listing));

export type Probed = {
  backend: Backend;
  device?: string;
  driver?: string;
  encode: VideoCodec[];
  /** Codecs it encodes as 10-bit with HDR kept (PLAY-9): HEVC Main 10 when the trial passed. */
  encodeHdr?: VideoCodec[];
  sessionCap?: number;
  units: number;
  /** Pieces a better backend needed that this ffmpeg lacks (`scale_vt`), so the worker fell back. */
  missing?: string[];
};

const CLIP_S = 3;
const LOOPS = 3;

export type ProbeOptions = {
  /**
   * Only whether the best backend opens and encodes h264 at all: a 1 s 360p clip, no speed, no other codecs, one
   * unit. What a worker without a cached probe claims live work with while the full probe runs (well under a second
   * idle, where the full one took 3.5 s, and 30 s at 3x CPU oversubscription).
   */
  fast?: boolean;
};

/** Runs the trials in `scratch` and picks the backend. Takes a few seconds per candidate (`fast`: one short trial). */
export async function probe(ffmpeg: string, scratch: string, m = machine(), o: ProbeOptions = {}): Promise<Probed> {
  const dir = join(scratch, `probe-${process.pid}${o.fast ? "-fast" : ""}`);
  mkdirSync(dir, { recursive: true });
  const [clipS, loops] = o.fast ? [1, 1] : [CLIP_S, LOOPS];
  try {
    const clip = inputArgv(
      ffmpeg,
      {
        durationS: clipS,
        video: {
          codec: "h264",
          ...(o.fast ? { width: 640, height: 360 } : { width: 1920, height: 1080 }),
          bitDepth: 8,
        },
        audio: { codec: "aac", channels: 2 },
      },
      dir,
    );
    if ((await runTool(clip.argv)).exitCode !== 0) throw new Error("cannot make the probe clip; is libx264 there?");
    /**
     * One encode of the clip. `measure`: looped LOOPS times for the speed the units come from. Otherwise a second of
     * it, only to learn whether the encoder works: the looped CPU HEVC trial took 21 of the 23 s a busy machine
     * (load 50) spent before the worker registered (28 Nov), and playback waited all of that after every restart.
     */
    const trial = async (c: Candidate, codec: VideoCodec, measure = false, hdr = false) => {
      const out = join(dir, `${c.backend}-${codec}${hdr ? "-hdr" : ""}`);
      rmSync(out, { recursive: true, force: true });
      mkdirSync(out);
      const spec = TranscodeSpec.parse({
        kind: "live",
        source: { path: clip.out },
        sourceVideo: { codec: "h264" },
        video: { codec, width: 1280, height: 720, bitrateKbps: 2500, ...(hdr ? { hdr: "hdr10" } : {}) },
        audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 128 },
        segmentS: 2,
      });
      let argv: string[];
      try {
        argv = buildArgv(c.backend, spec, { ffmpeg, input: clip.out, outDir: out, device: c.device });
      } catch {
        return undefined;
      }
      // Verbose for the VAAPI driver line; the clip looped LOOPS times so start-up does not dominate the speed.
      argv.splice(1, 0, "-v", "verbose");
      const looped = measure && loops > 1;
      argv.splice(
        argv.indexOf("-i"),
        0,
        ...(looped ? ["-stream_loop", String(loops - 1)] : measure ? [] : ["-t", "1"]),
      );
      const t0 = performance.now();
      const r = await runTool(argv);
      const ok = r.exitCode === 0 && existsSync(join(out, "seg_00000.m4s"));
      // ffmpeg's own speed leaves out device start-up (CUDA takes a second), which a 3 s clip would otherwise drown in.
      const speed =
        speedOf(r.stderrTail) ?? (measure ? clipS * loops : Math.min(clipS, 1)) / ((performance.now() - t0) / 1000);
      return ok ? { speed, log: r.stderrTail } : undefined;
    };
    let best: { c: Candidate; speed: number; log: string } | undefined;
    const missing: string[] = [];
    for (const c of candidates(m)) {
      if (best && (o.fast || c.backend !== "qsv")) break;
      const needs = NEEDS[c.backend];
      if (needs) {
        const listing = ["-encoders", "-filters"].map((f) =>
          Bun.spawnSync([ffmpeg, "-hide_banner", f]).stdout.toString(),
        );
        const lacks = missingFrom(needs, listing.join("\n"));
        if (lacks.length) {
          missing.push(...lacks);
          continue;
        }
      }
      // CUDA compiles its kernels on first use in a fresh container (3.4 s on the RTX 5090): warm up, then measure.
      if (c.backend === "nvenc" && !o.fast) await trial(c, "h264");
      const t = await trial(c, "h264", true);
      if (!t) continue;
      // QSV replaces VAAPI on the same node only when clearly faster (docs/hardware.md: VAAPI won on the Arc).
      if (!best || (c.backend === "qsv" && t.speed > best.speed * 1.1)) best = { c, ...t };
    }
    if (!best) throw new Error("not even the CPU encodes; check the ffmpeg build");
    const encode: VideoCodec[] = ["h264"];
    if (!o.fast) for (const codec of ["hevc", "av1"] as const) if (await trial(best.c, codec)) encode.push(codec);
    // A Main 10 encode of the same clip, tagged HDR10: what keeping HDR needs (the colour tags come from the frames).
    // GPU backends only: libx265 Main 10 is no real-time encoder on a household CPU, where the tone map to H.264 is.
    const hdr = best.c.backend !== "cpu" && encode.includes("hevc") && (await trial(best.c, "hevc", false, true));
    const sessionCap = best.c.backend === "nvenc" && !o.fast ? await nvencSessions(ffmpeg) : undefined;
    const gpu = best.c.backend === "nvenc" ? await nvidiaSmi() : undefined;
    const vaDriver = /VAAPI driver: (.+?)\.?$/m.exec(best.log)?.[1];
    const vt = best.c.backend === "videotoolbox";
    const device = best.c.device ?? gpu?.name ?? (vt ? m.chip : undefined);
    const driver =
      vaDriver?.slice(0, 200) ?? (gpu?.driver ? `nvidia ${gpu.driver}` : vt && m.os ? `macOS ${m.os}` : undefined);
    return {
      backend: best.c.backend,
      ...(device ? { device } : {}),
      ...(driver ? { driver } : {}),
      encode,
      ...(hdr ? { encodeHdr: ["hevc" as const] } : {}),
      ...(sessionCap ? { sessionCap } : {}),
      units: o.fast ? 1 : unitsFrom(best.speed, sessionCap),
      ...(missing.length ? { missing } : {}),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** How many NVENC sessions open at once: one ffmpeg with `n` tiny outputs, the largest `n` that works (1-32). */
async function nvencSessions(ffmpeg: string): Promise<number | undefined> {
  const opens = async (n: number) =>
    (
      await runTool([
        ffmpeg,
        ...["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=256x144:r=25:d=0.4"],
        ...Array.from({ length: n }, () => ["-map", "0:v", "-c:v", "h264_nvenc", "-f", "null", "-"]).flat(),
      ])
    ).exitCode === 0;
  if (!(await opens(1))) return undefined;
  let [lo, hi] = [1, 33];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (await opens(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

async function nvidiaSmi(): Promise<{ name?: string; driver?: string } | undefined> {
  try {
    const r = await runTool(["nvidia-smi", "--query-gpu=name,driver_version", "--format=csv,noheader"]);
    const [name, driver] = (r.stdout.split("\n")[0] ?? "").split(",").map((s) => s.trim());
    return r.exitCode === 0 ? { name, driver } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What a cached probe is valid for: the worker build, the ffmpeg build, and the machine's backends with their
 * drivers (the render nodes and their kernel driver, the kernel, the NVIDIA driver). Any change probes afresh before
 * the cache is trusted again; the full probe after every start corrects what the key misses.
 */
export type ProbeFacts = {
  worker: string;
  ffmpeg: string;
  machine: Machine;
  kernel: string;
  nvidiaDriver?: string;
  /**
   * The GPUs themselves (PCI vendor and device of each render node, NVIDIA's model lines): a card swapped for another
   * on the same driver and node must not inherit the old card's codecs and units.
   */
  gpus?: string;
  /** The CPUs the worker may use (the quota, else the cores): the units follow them. */
  cpus: number;
};

export const probeKey = (f: ProbeFacts) =>
  JSON.stringify({
    worker: f.worker,
    ffmpeg: Bun.hash(f.ffmpeg).toString(36),
    platform: f.machine.platform,
    nodes: f.machine.nodes.map((n) => [n, f.machine.driverOf(n) ?? null]),
    nvidia: f.machine.nvidia,
    node: f.machine.node ?? null,
    chip: f.machine.chip ?? null,
    os: f.machine.os ?? null,
    kernel: f.kernel,
    nvidiaDriver: f.nvidiaDriver ?? null,
    gpus: f.gpus ?? null,
    cpus: f.cpus,
  });

/** The cached probe in `file` when it was made under `key`; undefined when missing, stale or unreadable. */
export function readProbed(file: string, key: string): Probed | undefined {
  try {
    const c = JSON.parse(readFileSync(file, "utf8")) as { key?: string; probed?: Probed };
    return c.key === key && c.probed?.backend && c.probed.encode?.length && c.probed.units >= 1 ? c.probed : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps a full probe for the next start (written aside and renamed, so a crash never leaves half a file). */
export function writeProbed(file: string, key: string, probed: Probed) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ key, probed }));
    renameSync(`${file}.tmp`, file);
  } catch {}
}
