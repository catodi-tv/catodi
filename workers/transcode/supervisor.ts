// The worker supervisor (architecture §12): finds its token, registers, long-polls for jobs, runs up to `units`
// attempts at once with a heartbeat each, and sends results, outputs and the ffmpeg capture back. Live work pauses
// all batch work. Pull only: the worker never listens.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import {
  type Capabilities,
  ClaimedJob,
  Enrolment,
  EnrolToken,
  HeartbeatAnswer,
  type JobKind,
  outputDir,
  PROTOCOL,
  Registered,
} from "@catodi/transcode";
import { memoryShare } from "./caps.ts";
import { type Attempt, type Env, type Outcome, runJob } from "./jobs.ts";
import type { Tool } from "./tool.ts";
import { createTuner, TUNED } from "./tune.ts";

export const OWN_TOKEN_FILE = "worker-token";
export const JOIN_TOKEN_FILE = "worker-join-token";
const RETRY_MS = 5000;
export const LIVE_BEAT_MS = 1000;

export type Log = (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;

export type SupervisorOptions = {
  /** `http://catodi:7787` in the bundled compose file. */
  server: string;
  /** Holds the worker's own token. */
  data: string;
  /** The shared cache volume, used only on the server's host: outputs, and the join token. */
  cache: string;
  /** Backend, tools and scratch: what `runJob` needs. */
  env: Env;
  name: string;
  version: string;
  capabilities: Capabilities;
  /**
   * What the full probe found, when `env` and `capabilities` came from a cached or a fast one (main.ts detectFast):
   * taken over when it settles, registered again when it differs. Until then `liveOnly` claims live work only.
   */
  next?: Promise<{ env: Env; capabilities: Capabilities }>;
  liveOnly?: boolean;
  log: Log;
  /** Aborting stops the loop; running attempts fail as retryable `worker.stopping`. */
  signal: AbortSignal;
  fetch?: typeof fetch;
  retryMs?: number;
  /** Stands in for `runJob` in tests. */
  run?: (env: Env, att: Attempt) => Promise<Outcome>;
  /** Memory use as a share of the container's limit (cgroup v2), read every `MEMORY_EVERY_MS`; tests fake it. */
  memory?: () => number | undefined;
};

/** How often the worker looks at its memory use against the container's limit (tune.ts `MEM_SOFT`, `MEM_HARD`). */
export const MEMORY_EVERY_MS = 5000;

/** A call the server refused because this attempt no longer holds the job (409) or the job is gone (404). */
class Lost extends Error {}

/** Batch kinds: paused while live work needs their units (preemption). */
const BATCH = new Set<JobKind>([
  ...(["prepare", "trickplay", "selftest", "keyframes", "keyframes-scan", "fingerprint", "repack"] as const),
]);
/**
 * Light kinds read little and need no encoder or GPU (ffprobe of the header, a demux to WebVTT, the container's
 * keyframe index and 10 s). They run beside the units, as many as the units but at least `LIGHT_MIN`, so a one-unit
 * worker (the iGPU) still extracts subtitles while it plays (W3.10: 14 of 146 tracks in 2 minutes) and a scan probes
 * as before, and a self-test or a prepare holding that unit never keeps a file's keyframe index waiting (a first
 * play then re-encoded instead of copying, 17.7 s behind the start-up self-test). They are never paused, except
 * `keyframes`, which is batch work too: paused for live work like the rest of it.
 */
const LIGHT = new Set<JobKind>(["probe", "subtitles", "frame", "keyframes"]);
export const LIGHT_MIN = 2;

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
};

type Running = {
  job: ClaimedJob;
  tool?: Tool;
  throttled: boolean;
  preempted: boolean;
  /** In (or waiting for) the heavy whole-file read: trickplay's fallback (`heavyRead`). */
  heavy?: boolean;
  /** Paused at some point, or live work ran beside it: its time says nothing about how many fit (tune.ts). */
  disturbed?: boolean;
  /** When it was claimed (`performance.now()`): a young attempt does not show in the memory readings yet. */
  since: number;
  done: Promise<void>;
};

/**
 * At most this many attempts of a kind at once, whatever the units: the units measure the encoder, and none of these
 * uses it. A worker with 16 units took 16 keyframe scans and 12 subtitle demuxes at once from the same disks, and a
 * live copy beside them ran at 1.1x on staging's 4 CPUs (27 Nov, El Dorado); 16 sprite runs went over its 2 GB.
 * Whole-file readers (`keyframes-scan`, `subtitles`) stay few. `trickplay`, `keyframes` and
 * `fingerprint` are tuned instead (tune.ts: they start at these and follow what the machine takes); trickplay's
 * whole-file fallback is one at a time on top (`heavyRead`).
 */
export const PER_KIND: Partial<Record<JobKind, number>> = { ...TUNED, "keyframes-scan": 1, subtitles: 2, repack: 1 };

/**
 * Batch attempts at most while a live attempt runs a minute ahead (throttled). Paused batch ffmpegs cost nothing, but
 * their steps off the main thread (hashing, index parsing) cannot be paused: on 4 CPUs one beside a libx264 encode
 * cost it nothing measurable (2.92 s → 2.94 s for 20 s of 1080p), three cost 44 % (4.20 s), just when the live job
 * has to catch up again.
 */
export const LIVE_BATCH = 1;

/**
 * What to ask for: every kind while units are free; only `live` while batch attempts fill the units (their units count
 * as free for live work, which then pauses them); nothing otherwise. Live wins: while a live attempt catches up, no
 * batch work is claimed at all (W14.10).
 */
export function claimable(
  units: number,
  all: JobKind[],
  running: { kind: JobKind; throttled?: boolean; heavy?: boolean }[],
  caps: Partial<Record<JobKind, number>> = PER_KIND,
) {
  const playing = catchingUp(running);
  const batchFull = live(running) && running.filter((r) => BATCH.has(r.kind)).length >= LIVE_BATCH;
  const kinds = all.filter(
    (k) => !((playing || batchFull) && BATCH.has(k)) && perKind(running, k) < (caps[k] ?? Infinity),
  );
  const light = kinds.filter((k) => LIGHT.has(k));
  // A heavy whole-file read takes no light slot: a long subtitles read keeps no played file's subtitles waiting (PLAY-4).
  const lightFree = Math.max(units, LIGHT_MIN) - running.filter((r) => LIGHT.has(r.kind) && !r.heavy).length;
  const unit = running.filter((r) => !LIGHT.has(r.kind));
  const lives = unit.filter((r) => !BATCH.has(r.kind)).length;
  const heavy = kinds.filter((k) => !LIGHT.has(k));
  const ask = (free: number, ks: JobKind[]) => {
    const all = lightFree > 0 ? [...ks, ...light] : ks;
    return all.length ? { freeUnits: Math.max(free, lightFree > 0 ? 1 : 0), kinds: all } : { freeUnits: 0, kinds: [] };
  };
  if (unit.length < units) return ask(units - unit.length, heavy);
  if (lives < units && kinds.includes("live")) return ask(units - lives, ["live"]);
  return ask(0, []);
}

/**
 * Attempts of kind `k` against its cap. The one heavy whole-file read and the next one waiting behind it take no
 * light slot (the read is capped on its own, `heavyRead`); further waiters do: at most cap + 2 attempts of the kind.
 * At a tuned cap of 1 a waiter that held the only slot kept every keyframe read out, a played file's too, for as long
 * as the read before it took (staging, 28 Nov: two 8 to 14 GB files, 16 minutes, no sample to tune up from).
 */
const perKind = (running: { kind: JobKind; heavy?: boolean }[], k: JobKind) => {
  const mine = running.filter((r) => r.kind === k);
  return mine.length - Math.min(2, mine.filter((r) => r.heavy).length);
};

/**
 * A live attempt that is not throttled: the player waits on it or soon will. A throttled one is a minute ahead of the
 * player, so batch work may use the machine until it runs again.
 */
const catchingUp = (running: { kind: JobKind; throttled?: boolean }[]) =>
  running.some((r) => !BATCH.has(r.kind) && !LIGHT.has(r.kind) && !r.throttled);
/** Any live attempt, throttled or not. */
const live = (running: { kind: JobKind }[]) => running.some((r) => !BATCH.has(r.kind) && !LIGHT.has(r.kind));

/**
 * Batch attempts to pause: every one while a live attempt catches up (live wins: a keyframe scan beside it took the
 * disk and the CPUs, W14.10), otherwise those beyond the units and, beside a live attempt, beyond `LIVE_BATCH` (the
 * newest first).
 */
export function toPreempt<T extends { kind: JobKind; throttled?: boolean }>(units: number, running: T[]): T[] {
  const batch = running.filter((r) => BATCH.has(r.kind));
  if (catchingUp(running)) return batch;
  const newest = batch.reverse();
  // Beyond the units: only batch work that takes one. Beside live work: any batch work beyond LIVE_BATCH. Never a
  // negative count: `slice(0, -2)` keeps all but two, and on staging (566fc57, 9 units) seven batch attempts with
  // no live work paused five of them.
  const paused = new Set(newest.filter((r) => !LIGHT.has(r.kind)).slice(0, overUnits(units, running)));
  const liveOver = live(running) ? batch.length - LIVE_BATCH : 0;
  for (const r of newest) if (paused.size < liveOver) paused.add(r);
  return newest.filter((r) => paused.has(r));
}

/** Attempts that take a unit beyond the units (0 when they fit). */
const overUnits = (units: number, running: { kind: JobKind }[]) =>
  Math.max(0, running.filter((r) => !LIGHT.has(r.kind)).length - units);

/** Why `toPreempt` pauses batch work now, for the log. Per-kind caps never pause: they only limit claims. */
export function pauseReason(units: number, running: { kind: JobKind; throttled?: boolean }[]) {
  if (catchingUp(running)) return "live work catching up";
  const liveOver = live(running) ? running.filter((r) => BATCH.has(r.kind)).length - LIVE_BATCH : 0;
  return liveOver > overUnits(units, running) ? "beside live work (LIVE_BATCH)" : "over units";
}

/** A stall of the event loop this long is logged and reported with the next heartbeat (`stalledMs`). */
export const STALL_MS = 500;

/**
 * This process's main-thread CPU time in ms (Linux: /proc/self/task/<pid>/stat utime + stime, in 10 ms ticks), or
 * undefined where there is none (macOS). Other threads (offThread Workers, Bun's own) are not counted.
 */
export function mainThreadCpuMs(read = (p: string) => readFileSync(p, "utf8")): number | undefined {
  try {
    const f = read(`/proc/self/task/${process.pid}/stat`);
    const rest = f.slice(f.lastIndexOf(")") + 2).split(" ");
    // Fields 14 and 15 of stat; `rest` starts at field 3 (state).
    const ticks = Number(rest[11]) + Number(rest[12]);
    return Number.isFinite(ticks) ? ticks * 10 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Watches the event loop: a tick that comes `STALL_MS` or more late means heartbeats and claims waited that long.
 * `cause` tells why when the main thread's CPU time is known: `busy`, it used `STALL_MS` of CPU or more in that
 * time (something ran on the main thread that should not; CPU-heavy work belongs in `offThread`), whatever share of
 * the CPUs a loaded host gave it; `starved`, it used less (the host gave it no CPU: a busy machine, or the process
 * stopped). Returns the stop.
 */
export function watchLoop(
  onStall: (ms: number, cause?: "busy" | "starved") => void,
  everyMs = 100,
  cpu: () => number | undefined = mainThreadCpuMs,
) {
  let last = performance.now();
  let lastCpu = cpu();
  const t = setInterval(() => {
    const now = performance.now();
    const nowCpu = cpu();
    const late = now - last - everyMs;
    const used = nowCpu !== undefined && lastCpu !== undefined ? nowCpu - lastCpu : undefined;
    last = now;
    lastCpu = nowCpu;
    if (late >= STALL_MS)
      onStall(Math.round(late), used === undefined ? undefined : used >= STALL_MS ? "busy" : "starved");
  }, everyMs);
  t.unref?.();
  return () => clearInterval(t);
}

export function createSupervisor(o: SupervisorOptions) {
  const f = o.fetch ?? fetch;
  const retryMs = o.retryMs ?? RETRY_MS;
  const runJobFn = o.run ?? runJob;
  let token = "";
  let sameHost = false;
  let workerId = "";
  const running = new Map<string, Running>();
  let liveOnly = !!o.liveOnly;
  /** The capabilities changed since the server saw them. */
  let stale = false;
  /** The last call failed: the loop registers again, so the first answer comes at once and not after a long poll. */
  let down = false;
  const tuner = createTuner({
    cpus: o.env.threads ?? availableParallelism(),
    kinds: o.capabilities.kinds,
    onChange: (c) => {
      o.log("info", "parallelism changed", c);
      wakeUp();
    },
  });
  /** The heavy whole-file read's one slot: resolves when the read before it ended. */
  let heavyTail: Promise<void> = Promise.resolve();
  /** The worst event-loop stall not reported yet; the next heartbeat takes it. */
  let stalled = 0;
  /** Resolves when an attempt ends, so the loop can claim again. */
  let wake: () => void = () => {};
  /** The claim waiting at the server (a long poll), and the kinds it asked for. */
  let polling: { ctrl: AbortController; kinds: string } | undefined;
  const attempts = () =>
    [...running.values()].map((r) => ({ id: r.job.jobId, kind: r.job.kind, ageMs: performance.now() - r.since }));
  const asking = () => {
    const caps: Partial<Record<JobKind, number>> = { ...PER_KIND, ...tuner.limits() };
    // A tuned kind whose next attempt would not fit in memory is not asked for (tune.ts `room`).
    const now = attempts();
    for (const k of Object.keys(TUNED) as JobKind[]) if (!tuner.room(k, now)) caps[k] = 0;
    return claimable(
      o.capabilities.units,
      liveOnly ? o.capabilities.kinds.filter((k) => k === "live") : o.capabilities.kinds,
      [...running.values()].map((r) => ({ kind: r.job.kind, throttled: r.throttled, heavy: r.heavy })),
      caps,
    );
  };
  /**
   * After an attempt ends or a throttle changes: claim again at once, and give up a waiting long poll that asks for
   * other kinds than now (else a freed batch slot waited up to 25 s for the poll to come back). A job the server
   * claimed for us in the instant of the abort is not lost: the next claim (at once) lists `holding` without it, and
   * the server hands it back.
   */
  const wakeUp = () => {
    wake();
    if (polling && asking().kinds.join() !== polling.kinds) polling.ctrl.abort();
  };

  o.next?.then(
    (d) => {
      const changed = JSON.stringify(d.capabilities) !== JSON.stringify(o.capabilities);
      o.env = d.env;
      o.capabilities = d.capabilities;
      liveOnly = false;
      // Registered again by the loop before its next claim (the same worker id: token and name).
      if (changed) stale = true;
      rebalance(); // more (or fewer) units: resume (or pause) batch attempts now, not at the next event
      wakeUp();
    },
    (err) => {
      o.log("error", "the full probe failed; keeping what the first one found", { err: String(err).slice(0, 500) });
      liveOnly = false;
      wakeUp();
    },
  );

  const raw = (b: unknown): b is Uint8Array | Blob => b instanceof Uint8Array || b instanceof Blob;
  const call = (method: string, path: string, body?: unknown, signal?: AbortSignal) =>
    f(`${o.server}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(raw(body) ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : raw(body) ? body : JSON.stringify(body),
      signal: signal ?? o.signal,
    });

  /**
   * The same-host join token from the shared cache folder; else from the server's data folder, where a server up to
   * 1.0.0 left it and compose files of that time mount it.
   */
  const joinToken = () => read(join(o.cache, JOIN_TOKEN_FILE)) || read(join(o.data, JOIN_TOKEN_FILE));

  /** Our own token, else the join token, else a device-code enrolment. */
  async function findToken() {
    const own = read(join(o.data, OWN_TOKEN_FILE));
    const joined = joinToken();
    if (own) [token, sameHost] = [own, false];
    else if (joined) [token, sameHost] = [joined, true];
    else {
      [token, sameHost] = [await enrol(), false];
      if (!token) return findToken();
    }
    // Folders a crash (or a kill) left behind: nothing runs yet, so none is in use. Same host has no work folder.
    if (!sameHost && !running.size) rmSync(join(o.data, "work"), { recursive: true, force: true });
  }

  /** The token an admin's approval gave; "" once a join token appeared meanwhile (the server was updated after us). */
  async function enrol(): Promise<string> {
    for (;;) {
      const res = await call("POST", "/api/v1/workers/enrolments", { name: o.name });
      if (!res.ok) throw new Error(`enrolment refused: ${res.status}`);
      const e = Enrolment.parse(await res.json());
      o.log("warn", `This worker waits to join. Approve code ${e.userCode} (MCP tool worker_enrol).`, {
        userCode: e.userCode,
        expiresInS: e.expiresInS,
      });
      for (let left = e.expiresInS; left > 0; left -= e.intervalS) {
        await Bun.sleep(e.intervalS * 1000);
        if (o.signal.aborted) throw new Error("stopped while enrolling");
        if (joinToken()) return "";
        const poll = await call("POST", "/api/v1/workers/enrolments/token", { deviceCode: e.deviceCode });
        if (poll.status === 404) break; // expired: start again
        const r = EnrolToken.parse(await poll.json());
        if ("token" in r) {
          const path = join(o.data, OWN_TOKEN_FILE);
          mkdirSync(o.data, { recursive: true });
          writeFileSync(path, `${r.token}\n`, { mode: 0o600 });
          o.log("info", "joined the server");
          return r.token;
        }
      }
    }
  }

  async function register() {
    const res = await call("POST", "/api/v1/workers", {
      version: o.version,
      protocol: PROTOCOL,
      name: o.name,
      capabilities: o.capabilities,
      sameHost,
    });
    if (res.status === 401 && !sameHost) {
      // The server forgot us (reset): enrol again.
      rmSync(join(o.data, OWN_TOKEN_FILE), { force: true });
      token = "";
      throw new Error("the server does not know this worker's token; enrolling again");
    }
    // The server made a new join token (its data was reset): read it again.
    if (res.status === 401) token = "";
    if (!res.ok) throw new Error(`register refused: ${res.status} ${await res.text()}`);
    workerId = Registered.parse(await res.json()).workerId;
    o.log("info", "registered", { workerId, sameHost, backend: o.capabilities.backend });
  }

  /** Pauses a tool while throttled or preempted, resumes it otherwise. */
  const apply = (r: Running) => (r.throttled || r.preempted ? r.tool?.pause() : r.tool?.resume());

  /** Keeps at most `units` attempts unpaused: preempts the newest batch ones, resumes the rest. */
  function rebalance() {
    const all = [...running.values()];
    const now = all.map((r) => ({ kind: r.job.kind, throttled: r.throttled, r }));
    const paused = new Set(toPreempt(o.capabilities.units, now).map((x) => x.r));
    const anyLive = live(now);
    for (const r of all) {
      if (anyLive || paused.has(r)) r.disturbed = true;
      if (r.preempted !== paused.has(r)) {
        r.preempted = paused.has(r);
        const fields = { jobId: r.job.jobId, kind: r.job.kind };
        if (r.preempted)
          o.log("info", "batch attempt paused", { ...fields, reason: pauseReason(o.capabilities.units, now) });
        else o.log("info", "batch attempt resumed", fields);
      }
      apply(r);
    }
  }

  /** Runs one claimed attempt to its end. */
  async function run(job: ClaimedJob, r: Running) {
    const base = `/api/v1/workers/${workerId}/jobs/${job.jobId}/attempts/${job.attempt}`;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([ctrl.signal, o.signal]);
    let lost = false;
    let wantCapture = false;
    let restartAt: number | undefined;
    // Same host: write straight into the shared cache. Remote: a local folder, uploaded file by file.
    const dir = sameHost
      ? outputDir(o.cache, job.jobId, job.attempt)
      : join(o.data, "work", job.jobId, `a${job.attempt}`);
    mkdirSync(dir, { recursive: true });
    const att: Attempt = {
      job,
      signal,
      dir,
      publish: async (name) => {
        if (sameHost) return;
        // A prepared MP4 runs to gigabytes: streamed from disk, never read into memory.
        await upload(job, name, Bun.file(join(dir, name)));
        // Segments are on the server now; keep the remote worker's disk small.
        if (name !== "init.mp4") rmSync(join(dir, name), { force: true });
      },
      attach: (tool) => {
        r.tool = tool;
        apply(r);
      },
      takeRestart: () => {
        const n = restartAt;
        restartAt = undefined;
        return n;
      },
      heavyRead: async (wait = true) => {
        if (r.heavy) return;
        r.heavy = true;
        wakeUp(); // its light slot is free for the next file while it waits or reads
        if (!wait) return;
        const before = heavyTail;
        const mine = new Promise<void>((done) => (heavyDone = done));
        // The next one waits for this one and every one before it: one that gave up waiting never lets two read.
        heavyTail = before.then(() => mine);
        await Promise.race([before, new Promise((ok) => signal.addEventListener("abort", ok, { once: true }))]);
      },
    };
    /** Frees the heavy slot; called when the attempt ends (run's finally). */
    let heavyDone = () => {};
    // A live attempt beats every second: a seek's restartAt and the unthrottle for a segment the player waits on reach
    // ffmpeg within a second, not a third of the lease (3.3 s, W14.10).
    const every = Math.min(job.leaseMs / 3, job.kind === "live" ? LIVE_BEAT_MS : Number.POSITIVE_INFINITY);
    // One beat at a time, each at most a third of the lease: a slow server never gets a pile of beats whose answers
    // (throttle on, throttle off) arrive out of order and leave ffmpeg paused while the server thinks it runs.
    // A tick that came while a beat was on its way is not dropped: the next beat goes as soon as the answer is in,
    // so a slow answer (2.1 s on a busy machine) spaces the beats by its own time, not by the next whole tick (3 s).
    let beating = false;
    let missed = false;
    let over = false;
    const tick = async () => {
      if (beating) {
        missed = true;
        return;
      }
      beating = true;
      try {
        const body = {
          // Not while a restart is on its way: until ffmpeg starts again, lastSegment is the old run's (APP-65).
          ...(att.lastSegment !== undefined && restartAt === undefined ? { lastSegment: att.lastSegment } : {}),
          ...(att.progress ? { progress: att.progress } : {}),
          ...(wantCapture && r.tool ? { capture: r.tool.capture() } : {}),
          ...(stalled ? { stalledMs: stalled } : {}),
        };
        stalled = 0;
        if (body.capture) wantCapture = false;
        const res = await call(
          "POST",
          `${base}/heartbeat`,
          body,
          AbortSignal.any([o.signal, AbortSignal.timeout(job.leaseMs / 3)]),
        );
        if (res.status === 404 || res.status === 409) {
          lost = true;
          return ctrl.abort();
        }
        if (!res.ok) return; // the lease still has two beats of room
        const a = HeartbeatAnswer.parse(await res.json());
        if (a.capture) wantCapture = true;
        if (a.throttle !== undefined && a.throttle !== r.throttled) {
          r.throttled = a.throttle;
          // A live job a minute ahead lets the batch work run; caught up again, it pauses it.
          rebalance();
          wakeUp();
        }
        if (a.restartAt !== undefined) {
          restartAt = a.restartAt;
          // Killed, not stopped: a polite stop closes the half-written segment under its final name, and a later seek
          // back is served that cut-short segment (seg_00001 at 3.5 s of 6) and the player stalls.
          r.tool?.kill();
        }
        if (a.cancel) {
          // A capture asked for (now or on an earlier beat) goes out before the attempt stops: the session that ended
          // right after a player error keeps a report with ffmpeg's argv and stderr (PLAY-5).
          if ((a.capture || wantCapture) && r.tool)
            await call(
              "POST",
              `${base}/heartbeat`,
              { capture: r.tool.capture() },
              AbortSignal.any([o.signal, AbortSignal.timeout(job.leaseMs / 3)]),
            ).catch(() => {});
          // Killed like a restart: the job may run again (a paused stream resumed after PARK_MS) from where this
          // attempt's folder ends, and a polite stop would leave a cut-short last segment under its final name.
          r.tool?.kill();
          ctrl.abort();
        }
      } catch {
      } finally {
        beating = false;
        if (missed && !over && !lost) {
          missed = false;
          void tick();
        }
      }
    };
    const beat = setInterval(tick, every);
    // A live attempt beats at once too: the server holds a beat with no news (PLAY-13), so a seek right after the
    // claim reaches ffmpeg without waiting for the first interval.
    if (job.kind === "live") void tick();
    const send = async (path: string, body: unknown) => {
      const res = await call("POST", `${base}/${path}`, body, AbortSignal.timeout(30_000));
      if (res.status === 404 || res.status === 409) throw new Lost();
      if (!res.ok) throw new Error(`${path} refused: ${res.status}`);
    };
    const started = performance.now();
    /** How the attempt ended, for its one `attempt finished` line. */
    let end: { outcome: "done" | "failed" | "cancelled" | "lost" | "stopped"; code?: string; err?: string } = {
      outcome: "done",
    };
    try {
      const out = await runJobFn({ ...o.env, server: o.server }, att);
      if ("aborted" in out) {
        if (lost) end = { outcome: "lost" };
        else if (o.signal.aborted) {
          end = { outcome: "stopped", code: "worker.stopping" };
          await send("fail", {
            code: "worker.stopping",
            message: "the worker stopped",
            retryable: true,
            ...(out.capture ? { capture: out.capture } : {}),
          });
        } else end = { outcome: "cancelled" };
        return; // cancelled or lost: the server already moved on
      }
      if (!out.ok) {
        const { ok: _, ...fail } = out;
        end = { outcome: "failed", code: fail.code };
        return await send("fail", fail);
      }
      // The capture goes with `complete` only when an answer asked for it (a stall or a tap).
      await send("complete", {
        ...(out.result !== undefined ? { result: out.result } : {}),
        ...(wantCapture && out.capture ? { capture: out.capture } : {}),
      });
    } catch (err) {
      if (err instanceof Lost) {
        ctrl.abort();
        end = { ...end, outcome: "lost" };
        return;
      }
      end = { outcome: "failed", code: end.code ?? "worker.error", err: String(err).slice(0, 500) };
      await send("fail", { code: "worker.error", message: String(err).slice(0, 2000), retryable: true }).catch(
        () => {},
      );
    } finally {
      // One line per attempt, never per tick: how it ended, how long it took, and what its kind found.
      o.log(end.outcome === "failed" || end.outcome === "lost" ? "warn" : "info", "attempt finished", {
        jobId: job.jobId,
        kind: job.kind,
        attempt: job.attempt,
        ...end,
        ms: Math.round(performance.now() - started),
        ...att.facts,
      });
      over = true;
      clearInterval(beat);
      heavyDone();
      tuner.ended(job.jobId, end.outcome === "done");
      learn(r, end, Math.round(performance.now() - started), att.facts);
      if (!sameHost) rmSync(join(o.data, "work", job.jobId), { recursive: true, force: true });
    }
  }

  /**
   * Hands an output to the server: written into the shared cache on the server's host, uploaded otherwise (an
   * idempotent PUT). Throws when the attempt no longer holds the job, so the caller stops.
   */
  async function upload(job: Pick<ClaimedJob, "jobId" | "attempt">, name: string, bytes: Uint8Array | Blob) {
    const res = await call(
      "PUT",
      `/api/v1/workers/${workerId}/jobs/${job.jobId}/attempts/${job.attempt}/outputs/${name}`,
      bytes,
    );
    if (res.status === 404 || res.status === 409) throw new Lost(`attempt ${job.attempt} no longer holds the job`);
    if (!res.ok) throw new Error(`upload refused: ${res.status}`);
  }

  async function output(job: Pick<ClaimedJob, "jobId" | "attempt">, name: string, bytes: Uint8Array) {
    if (!sameHost) return upload(job, name, bytes);
    const dir = outputDir(o.cache, job.jobId, job.attempt);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), bytes);
  }

  /** What a finished attempt tells the tuner: an undisturbed light attempt's time, or trouble. */
  function learn(r: Running, end: { outcome: string; code?: string }, ms: number, facts?: Record<string, unknown>) {
    const kind = r.job.kind;
    if (tuner.limit(kind) === undefined) return;
    // Only a read that timed out: one that failed on the file's own bytes (a broken index) says nothing about load.
    if (facts?.fallback === "read-timeout") tuner.trouble(kind, "read timed out");
    else if (end.code === "worker.error") tuner.trouble(kind, "attempt failed in the worker");
    if (end.outcome !== "done" || r.disturbed || r.heavy || facts?.path === "full") return;
    const same = [...running.values()].filter((x) => x.job.kind === kind && !x.heavy).length;
    tuner.sample(kind, {
      ms,
      ...(typeof facts?.bytes === "number" ? { bytes: facts.bytes } : {}),
      full: same >= (tuner.limit(kind) ?? 1),
    });
  }

  function launch(job: ClaimedJob) {
    const r = { job, throttled: false, preempted: false, since: performance.now() } as Running;
    running.set(job.jobId, r);
    rebalance();
    r.done = run(job, r).finally(() => {
      // Only our own entry: a newer attempt of the same job may have replaced it.
      if (running.get(job.jobId) === r) running.delete(job.jobId);
      rebalance();
      wakeUp();
    });
  }

  return {
    output,
    get state() {
      return {
        workerId,
        sameHost,
        running: [...running.values()].map((r) => ({ jobId: r.job.jobId, kind: r.job.kind, paused: !!r.tool?.paused })),
        parallel: tuner.limits(),
      };
    },
    /** Joins, registers, then claims and runs jobs until the signal aborts; waits for running attempts to end. */
    async loop() {
      const readMemory = o.memory ?? memoryShare;
      // At once too: the first claims carry the reading, and memory is highest at start (the probe, the self-test).
      const look = () => tuner.memory(readMemory(), attempts());
      look();
      // Each reading may make room for a kind the last one held back (tune.ts `room`): ask again.
      const mem = setInterval(() => {
        look();
        wakeUp();
      }, MEMORY_EVERY_MS);
      mem.unref?.();
      const unwatch = watchLoop((ms, cause) => {
        stalled = Math.max(stalled, ms);
        tuner.stalled(ms);
        o.log("warn", "event loop stalled", {
          stalledMs: ms,
          ...(cause ? { cause } : {}),
          running: [...running.values()].map((r) => r.job.kind),
        });
      });
      while (!o.signal.aborted) {
        try {
          if (!token) await findToken();
          if (!workerId || stale || down) {
            const sent = o.capabilities;
            await register();
            // Only once the server took them: a refused registration tries again with the new ones.
            if (o.capabilities === sent) stale = false;
            if (down) o.log("info", "reconnected to the server");
            down = false;
          }
          // A fresh reading before every claim: two small reads, and the claim weighs what runs now.
          look();
          const ask = asking();
          if (!ask.kinds.length) {
            await new Promise<void>((resolve) => {
              wake = resolve;
              o.signal.addEventListener("abort", () => resolve(), { once: true });
            });
            continue;
          }
          // The attempts we run: the server never hands them out again to us, so a stall that outlasts a lease
          // (the claim was sent before it) leaves the attempt with us instead of starting it over.
          const poll = { ctrl: new AbortController(), kinds: ask.kinds.join() };
          polling = poll;
          const res = await call(
            "POST",
            `/api/v1/workers/${workerId}/claims`,
            { ...ask, holding: [...running.keys()], parallel: tuner.limits(), memoryPct: tuner.memoryPct() },
            AbortSignal.any([o.signal, poll.ctrl.signal]),
          )
            .catch((err) => {
              if (poll.ctrl.signal.aborted && !o.signal.aborted) return null;
              throw err;
            })
            .finally(() => {
              polling = undefined;
            });
          if (!res || res.status === 204) continue;
          if (res.status === 401 || res.status === 404) {
            [token, workerId] = sameHost ? [token, ""] : ["", ""];
            throw new Error(`claim refused: ${res.status}`);
          }
          if (!res.ok) throw new Error(`claim refused: ${res.status}`);
          const job = ClaimedJob.parse(await res.json());
          o.log("info", "claimed", { jobId: job.jobId, kind: job.kind, attempt: job.attempt });
          launch(job);
        } catch (err) {
          if (o.signal.aborted) break;
          down = true;
          o.log("warn", "server call failed; retrying", { err: String(err) });
          await Bun.sleep(retryMs);
        }
      }
      await Promise.all([...running.values()].map((r) => r.done));
      unwatch();
      clearInterval(mem);
    },
  };
}
