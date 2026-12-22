// `catodi-worker`: the transcode worker. Reads its environment once, probes what this machine can do, and runs the
// supervisor until SIGTERM or SIGINT (running attempts are handed back as retryable).
// `catodi-worker selftest [case[=source] …]` runs the golden set here and prints the result as JSON (matrix, W3.10).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { availableParallelism, hostname, release, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type Capabilities, GOLDEN, GoldenCaseId, JobKind } from "@catodi/transcode";
import { cpuQuota, type Machine, machine, type Probed, probe, probeKey, readProbed, writeProbed } from "./caps.ts";
import { type Env, parseMediaMap } from "./jobs.ts";
import pkg from "./package.json" with { type: "json" };
import { runSelftest } from "./selftest.ts";
import { createSupervisor, type Log } from "./supervisor.ts";

/** The worker's environment (each has a default that fits the bundled compose file). */
export const ENV = {
  CATODI_SERVER: { default: "http://catodi:7787", effect: "The server to pull jobs from." },
  CATODI_DATA: {
    default: "/data",
    effect:
      "Where a worker on another machine keeps its token. Not needed next to the server: the join token is in the cache volume.",
  },
  CATODI_CACHE: {
    default: "/cache",
    effect: "The server's cache volume, with the join token; used only on the server's host.",
  },
  CATODI_FFMPEG: {
    default: "ffmpeg",
    effect: "The ffmpeg binary (macOS: Homebrew's `ffmpeg-full`). ffprobe is taken from the same folder.",
  },
  CATODI_RENDER_NODE: {
    default: "",
    effect:
      "Only when the container sees several render nodes: the one this worker drives (`renderD129`). One worker per node.",
  },
  CATODI_MEDIA_MAP: {
    default: "",
    effect:
      "Only for a worker whose media mount differs from the server's: `server-prefix=worker-prefix`, comma-separated (`/media=/mnt/nas`).",
  },
  CATODI_WORKER_UNITS: {
    default: "",
    effect:
      "Only when a shared GPU (several servers on one card) needs a limit below what the worker measures: at most this many units (transcodes at once).",
  },
} as const;

const env = (k: keyof typeof ENV) => process.env[k] || ENV[k].default;

/** `CATODI_WORKER_UNITS`: the cap on the measured units, or none when unset; anything but a whole number ≥ 1 throws. */
export function unitsCap(raw: string): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1)
    throw new Error(`CATODI_WORKER_UNITS must be a whole number of at least 1, not "${raw}"`);
  return n;
}

/** ffprobe next to the given ffmpeg, or from PATH. */
export const ffprobeFor = (ffmpeg: string) => (ffmpeg.includes("/") ? join(dirname(ffmpeg), "ffprobe") : "ffprobe");

/** Every kind the worker runs. */
const KINDS = JobKind.options;

export type Detected = { env: Env; capabilities: Capabilities; missing?: string[] };

/** The worker's environment and the capabilities it registers with, from a probe. */
function fromProbe(ffmpeg: string, ffmpegVersion: string, scratch: string, p: Probed): Detected {
  const threads = cpuQuota();
  return {
    ...(p.missing ? { missing: p.missing } : {}),
    env: {
      backend: p.backend,
      ffmpeg,
      ffprobe: ffprobeFor(ffmpeg),
      ...(p.device?.startsWith("/dev/") ? { device: p.device } : {}),
      mediaMap: parseMediaMap(env("CATODI_MEDIA_MAP")),
      scratch,
      ffmpegVersion,
      ...(threads ? { threads } : {}),
    },
    // `tonemap` is left out: the server derives it from this worker's passed self-test cases.
    capabilities: {
      backend: p.backend,
      host: hostname(),
      ffmpeg: ffmpegVersion,
      ...(p.device ? { device: p.device } : {}),
      ...(p.driver ? { driver: p.driver } : {}),
      kinds: KINDS,
      units: Math.min(p.units, unitsCap(env("CATODI_WORKER_UNITS")) ?? p.units),
      encode: p.encode,
      ...(p.encodeHdr ? { encodeHdr: p.encodeHdr } : {}),
      ...(p.sessionCap ? { sessionCap: p.sessionCap } : {}),
    },
  };
}

/** `ffmpeg -version`: all of it (the build, for the probe cache) and its first line (shown and registered). */
function ffmpegVersionOf(ffmpeg: string) {
  const all = Bun.spawnSync([ffmpeg, "-hide_banner", "-version"]).stdout.toString();
  return { all, line: (all.split("\n")[0] ?? "").slice(0, 300) || "unknown" };
}

/** Probes the machine fully (a few seconds idle, half a minute under load): the `selftest` command. */
export async function detect(ffmpeg: string): Promise<Detected> {
  const scratch = tmpdir();
  return fromProbe(ffmpeg, ffmpegVersionOf(ffmpeg).line, scratch, await probe(ffmpeg, scratch));
}

const stamp = (path: string) => {
  try {
    const s = statSync(path);
    return `${s.size}-${Math.round(s.mtimeMs)}`;
  } catch {
    return ""; // the compiled binary's own sources: its executable's stamp covers them
  }
};
const readOr = (path: string) => {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return undefined;
  }
};

/** Which GPUs these are (ProbeFacts `gpus`): each render node's PCI ids, and NVIDIA's model per card. */
const gpuIds = (m: Machine) => {
  const dev = (n: string, f: string) => readOr(`/sys/class/drm/${basename(n)}/device/${f}`) ?? "";
  const nodes = m.nodes.map((n) => `${basename(n)}=${dev(n, "vendor")}:${dev(n, "device")}`);
  let cards: string[] = [];
  try {
    const dir = "/proc/driver/nvidia/gpus";
    cards = readdirSync(dir)
      .sort()
      .map((g) => /^Model:\s*(.+)$/m.exec(readOr(join(dir, g, "information")) ?? "")?.[1] ?? g);
  } catch {}
  return [...nodes, ...cards].join(" ");
};

/**
 * Where the probe is kept between starts: the scratch folder, which outlives the process and a container restart
 * but not a new container (an image update probes afresh).
 */
export const probeFile = (scratch: string) => {
  const node = process.env.CATODI_RENDER_NODE;
  return join(scratch, `catodi-worker-probe${node ? `-${basename(node)}` : ""}.json`);
};

/**
 * Detects fast, so a restarted worker takes over live playback within a second or two (a full probe before the first
 * claim took 3.5 s idle, 16 s at 2x and 30 s at 3x CPU oversubscription, and a TV's 25 s stall watch ended the
 * stream): the probe cached under the same worker build, ffmpeg and machine (every kind claimed at once), else a
 * fast one (one short h264 trial, live work only). The full probe runs behind it (at normal priority: niced, it took
 * 151 s instead of 18 s at 2x oversubscription, and batch work waits on it after a fast probe), is cached, and
 * `full` gives what it found.
 */
export async function detectFast(
  ffmpeg: string,
  o: { scratch?: string; machine?: Machine; delayMs?: number } = {},
): Promise<Detected & { cached: boolean; full: Promise<Detected> }> {
  const scratch = o.scratch ?? tmpdir();
  const m = o.machine ?? machine();
  const version = ffmpegVersionOf(ffmpeg);
  const key = probeKey({
    worker: [
      pkg.version,
      stamp(process.execPath),
      ...["caps.ts", "argv.ts"].map((f) => stamp(join(import.meta.dir, f))),
    ].join(" "),
    ffmpeg: version.all,
    machine: m,
    kernel: release(),
    nvidiaDriver: readOr("/proc/driver/nvidia/version"),
    gpus: gpuIds(m),
    cpus: cpuQuota() ?? availableParallelism(),
  });
  const file = probeFile(scratch);
  const cached = readProbed(file, key);
  const first = cached ?? (await probe(ffmpeg, scratch, m, { fast: true }));
  const full = (async () => {
    if (o.delayMs) await Bun.sleep(o.delayMs);
    const p = await probe(ffmpeg, scratch, m);
    // ponytail: beside live work the probe measures fewer units than the machine has, so the units only grow on the
    // same build and machine (the key); a measured drop waits for a key change. Measure idle if that ever misleads.
    const kept = cached?.backend === p.backend ? { ...p, units: Math.max(p.units, cached.units) } : p;
    writeProbed(file, key, kept);
    return fromProbe(ffmpeg, version.line, scratch, kept);
  })();
  return { ...fromProbe(ffmpeg, version.line, scratch, first), cached: !!cached, full };
}

if (import.meta.main) {
  const log: Log = (level, msg, fields = {}) =>
    // The selftest command prints its result on stdout, so its log goes to stderr.
    (process.argv[2] === "selftest" ? console.error : console.log)(
      JSON.stringify({ ...fields, time: new Date().toISOString(), level, msg }),
    );
  try {
    unitsCap(env("CATODI_WORKER_UNITS"));
  } catch (e) {
    log("error", (e as Error).message);
    process.exit(1);
  }
  const ffmpeg = env("CATODI_FFMPEG");
  const selftest = process.argv[2] === "selftest";
  const t0 = performance.now();
  const found = selftest
    ? { ...(await detect(ffmpeg)), cached: false, full: undefined }
    : // Tests only (not a setting, not in ENV): delays the full probe, as a loaded machine does.
      await detectFast(ffmpeg, { delayMs: Number(process.env.CATODI_TEST_PROBE_DELAY_MS) || 0 });
  const { env: wenv, capabilities, missing } = found;
  const warnMissing = (m?: string[]) =>
    m && log("warn", "this ffmpeg lacks what the hardware backend needs; using the next one", { ffmpeg, missing: m });
  log("info", "probed", {
    ...capabilities,
    probe: selftest ? "full" : found.cached ? "cached" : "fast",
    ms: Math.round(performance.now() - t0),
  });
  warnMissing(missing);
  const full = found.full?.then((d) => {
    log("info", "probed", { ...d.capabilities, probe: "full", ms: Math.round(performance.now() - t0) });
    warnMissing(d.missing);
    return d;
  });

  if (selftest) {
    const args = process.argv.slice(3);
    const cases = (args.length ? args : GOLDEN.map((g) => g.id)).map((a) => {
      const [id, path] = a.split(/=(.*)/s);
      return { id: GoldenCaseId.parse(id), ...(path ? { source: { path } } : {}) };
    });
    console.log(JSON.stringify(await runSelftest(wenv, cases)));
    process.exit(0);
  }

  const ctrl = new AbortController();
  for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => ctrl.abort());
  const sup = createSupervisor({
    server: env("CATODI_SERVER").replace(/\/+$/, ""),
    data: env("CATODI_DATA"),
    cache: env("CATODI_CACHE"),
    env: wenv,
    // One worker per render node, so the node is part of the name under one token.
    name: `${hostname()}${wenv.device ? `-${wenv.device.split("/").at(-1)}` : ""}`.slice(0, 80),
    version: pkg.version,
    capabilities,
    // A fast probe proved only that live work runs; a cached one proved every kind on this build and machine.
    ...(full ? { next: full, liveOnly: !found.cached } : {}),
    log,
    signal: ctrl.signal,
  });
  log("info", "worker starting", { version: pkg.version, server: env("CATODI_SERVER") });
  await sup.loop();
  log("info", "worker stopped");
  process.exit(0);
}
