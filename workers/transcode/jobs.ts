// What a worker does with each claimed job kind: probe, live (HLS segments, restartAt, outputs handed over as they
// appear), prepare (one MP4 for a download, handed over at the end), subtitles to WebVTT, trickplay sprites and the self-test. The supervisor owns the calls to the
// server; this file owns the tools.
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { RATE } from "@catodi/fingerprint";
import type {
  Backend,
  Capture,
  ClaimedJob,
  FingerprintResult,
  FingerprintSpec,
  FrameSpec,
  KeyframesSpec,
  PrepareSpec,
  RepackSpec,
  SubtitlesResult,
  SubtitlesSpec,
  TranscodeSpec,
  TrickplayResult,
  TrickplaySpec,
} from "@catodi/transcode";
import { CPU_MAX_HEIGHT, fingerprintWindows, REPACKED } from "@catodi/transcode";
import {
  buildArgv,
  discInput,
  frameArgv,
  type Io,
  keyreadArgv,
  lookArgv,
  prepareArgv,
  repackArgv,
  subtitleArgv,
  subtitlesArgv,
  type TrickGpu,
  type TrickTone,
  trickGpu,
  trickplayArgv,
  trickTicks,
  Unsupported,
} from "./argv.ts";
import type { Task } from "./cpu-worker.ts";
import { FullDecode, hasOpenGop } from "./h264.ts";
import { draftHevc, type Key, type KeyIndex, openReader } from "./keyindex.ts";
import { keyAt, mkvFrame, mkvHead, pickKeys, readSample, track } from "./keyread.ts";
import {
  dense,
  indexMs,
  keyframesArgv,
  keyframesWindowArgv,
  MID_WINDOW_FROM_MS,
  parseKeyframes,
  parseProbe,
  probeArgv,
  trustIndex,
  windowDurationMs,
} from "./probe.ts";
import { runSelftest } from "./selftest.ts";
import { subtitlesFromIndex } from "./subindex.ts";
import { runTool, startTool, type Tool } from "./tool.ts";

/** What the worker knows about itself, fixed at start. */
export type Env = {
  backend: Backend;
  ffmpeg: string;
  ffprobe: string;
  /** Render node for VAAPI and QSV. */
  device?: string;
  /** `CATODI_MEDIA_MAP`: server path prefix → this worker's path prefix. */
  mediaMap?: [string, string][];
  /** The server's address, in front of a source's `url`. */
  server?: string;
  /** Scratch space for the self-test. */
  scratch: string;
  /** `ffmpeg -version`, first line, for the self-test result. */
  ffmpegVersion?: string;
  graceMs?: number;
  /** The container's CPU quota (`cpuQuota`): ffmpeg's thread cap. */
  threads?: number;
};

/** One attempt as the supervisor runs it: where to write, how to hand outputs over, and its steering state. */
export type Attempt = {
  job: ClaimedJob;
  signal: AbortSignal;
  /** Where the tool writes (the shared cache folder on the server's host, a local folder otherwise). */
  dir: string;
  /** Hands a finished output in `dir` to the server; throws when the attempt lost the job. */
  publish(name: string): Promise<void>;
  /** Registers the running tool, so throttle, preemption and capture reach it. */
  attach(tool: Tool): void;
  /** A pending `restartAt`, taken once. */
  takeRestart(): number | undefined;
  /** Live: the highest segment written, sent with every heartbeat. */
  lastSegment?: number;
  /** Prepare: seconds written of the source's, sent with every heartbeat. */
  progress?: { done: number; total: number };
  /** What the kind wants in the attempt's one `attempt finished` log line (trickplay's path, bytes read, …). */
  facts?: Record<string, unknown>;
  /**
   * Waits for the worker's one heavy whole-file read slot (trickplay's fallback), held until the attempt ends.
   * Resolves early when the attempt is stopped. Without a supervisor (tests) there is no wait. `wait` false: only
   * marks the attempt heavy (a subtitles read: it frees its slot of the kind and takes no light slot, no waiting).
   */
  heavyRead?: (wait?: boolean) => Promise<void>;
};

export type Outcome =
  | { ok: true; result?: unknown; capture?: Capture }
  | { ok: false; code: string; message: string; retryable: boolean; capture?: Capture }
  /** Stopped by cancel, a lost lease or the worker stopping; the supervisor decides what to send. */
  | { ok: false; aborted: true; capture?: Capture };

const lastLine = (s: string) => s.trimEnd().split("\n").at(-1) ?? "";

/**
 * Why ffmpeg failed, in one line for the job's error. A SIGKILL the worker did not send is the kernel's out-of-memory
 * killer (a container's memory limit), and stderr then ends in a progress line that says nothing (W9b.1).
 */
export const whyFailed = (c: Pick<Capture, "exitCode" | "signal" | "stderrTail">) =>
  c.signal === "SIGKILL"
    ? "ffmpeg was killed (SIGKILL): out of memory? Check the worker container's memory limit."
    : lastLine(c.stderrTail) || `ffmpeg exited with ${c.exitCode ?? c.signal}`;

/** The server's path on this worker's mount (`CATODI_MEDIA_MAP`), or the signed URL when the file is not there. */
export function inputOf(env: Pick<Env, "mediaMap" | "server">, source: { path: string; url?: string }): string {
  let path = source.path;
  for (const [from, to] of env.mediaMap ?? []) {
    if (path === from || path.startsWith(`${from.replace(/\/+$/, "")}/`)) {
      path = to.replace(/\/+$/, "") + path.slice(from.replace(/\/+$/, "").length);
      break;
    }
  }
  return source.url && !existsSync(path) ? `${env.server ?? ""}${source.url}` : path;
}

/** `/a=/b,/c=/d` → pairs; empty or malformed parts are skipped. */
export const parseMediaMap = (s: string | undefined): [string, string][] =>
  (s ?? "")
    .split(",")
    .map((p) => p.split("="))
    .filter((p): p is [string, string] => p.length === 2 && !!p[0] && !!p[1]);

export async function runJob(env: Env, att: Attempt): Promise<Outcome> {
  const spec = att.job.spec;
  switch (spec.kind) {
    case "probe": {
      const r = await runTool(probeArgv(env.ffprobe, inputOf(env, spec.source)), {
        signal: att.signal,
        graceMs: env.graceMs,
      });
      const { stdout, ...capture } = r;
      if (att.signal.aborted) return { ok: false, aborted: true, capture };
      if (r.exitCode !== 0)
        return {
          ok: false,
          // Mostly a media folder that is not mounted in the worker's container; read again when a worker registers.
          code: /(No such file or directory|404 Not Found)\s*$/.test(r.stderrTail)
            ? "probe.file-not-found"
            : "probe.unreadable",
          message: lastLine(r.stderrTail) || `ffprobe exited with ${r.exitCode ?? r.signal}`,
          retryable: r.exitCode === null,
          capture,
        };
      return { ok: true, result: parseProbe(JSON.parse(stdout)), capture };
    }
    case "keyframes":
      return att.job.kind === "keyframes-scan" ? keyframesScan(env, att, spec) : keyframes(env, att, spec);
    case "live":
      return transcode(env, att, spec);
    case "prepare":
      return prepare(env, att, spec);
    case "subtitles":
      return subtitles(env, att, spec);
    case "trickplay":
      return trickplay(env, att, spec);
    case "frame":
      return frame(env, att, spec);
    case "repack":
      return repack(env, att, spec);
    case "fingerprint":
      return fingerprintJob(env, att, spec);
    case "selftest": {
      const result = await runSelftest(env, spec.cases, att.signal);
      if (att.signal.aborted) return { ok: false, aborted: true };
      return { ok: true, result };
    }
  }
}

const unreadable = (r: Capture): Outcome => ({
  ok: false,
  code: "keyframes.unreadable",
  message: lastLine(r.stderrTail) || `ffprobe exited with ${r.exitCode ?? r.signal}`,
  retryable: r.exitCode === null,
  capture: r,
});

/**
 * The `keyframes` job (D19): from the container's index when it is complete (MKV Cues, MP4 sample tables), checked
 * against a scan of the first seconds; else `needsScan`, and the server queues `keyframes-scan`.
 */
async function keyframes(env: Env, att: Attempt, spec: KeyframesSpec): Promise<Outcome> {
  const input = inputOf(env, spec.source);
  const w = await runTool(keyframesWindowArgv(env.ffprobe, input), { signal: att.signal, graceMs: env.graceMs });
  const { stdout: head, ...wcap } = w;
  if (att.signal.aborted) return { ok: false, aborted: true, capture: wcap };
  if (w.exitCode !== 0) return unreadable(wcap);
  const startS = Number.parseFloat(head.trim().split("\n").at(-1)?.split(",")[0] ?? "") || 0;
  // The index over the signed URL: a minute at most, then the packet scan takes over.
  const ix = await offThread<{ times: number[] | null; bytes: number; complete: boolean } | null>(
    { op: "index", input, timeoutMs: INDEX_TIMEOUT_MS },
    { signal: att.signal, timeoutMs: INDEX_TIMEOUT_MS + 5000 },
  ).catch(() => null);
  if (att.signal.aborted) return { ok: false, aborted: true, capture: wcap };
  const fromIndex = ix?.times ? indexMs(ix.times, startS) : null;
  const durationMs = windowDurationMs(head);
  att.facts = { source: "scan", bytes: ix?.bytes ?? 0 };
  const scan = { ok: true as const, result: { timesMs: [], needsScan: true } };
  if (!fromIndex || durationMs === null) return scan;
  const windows = [parseKeyframes(head)];
  if (durationMs >= MID_WINDOW_FROM_MS) {
    // A second look, in the middle: the first seconds alone can match an index that goes wrong later.
    const argv = keyframesWindowArgv(env.ffprobe, input, startS + durationMs / 2000);
    const m = await runTool(argv, { signal: att.signal, graceMs: env.graceMs });
    if (att.signal.aborted) return { ok: false, aborted: true, capture: wcap };
    if (m.exitCode !== 0) return scan;
    windows.push(parseKeyframes(m.stdout));
  }
  if (!trustIndex(fromIndex, windows, durationMs, ix?.complete)) return scan;
  att.facts.source = "index";
  att.facts.keyframes = fromIndex.length;
  return { ok: true, result: { timesMs: fromIndex } };
}

const INDEX_TIMEOUT_MS = 60_000;

/** The `keyframes-scan` job: every packet of the whole file (no decoding), for files without a usable index. */
async function keyframesScan(env: Env, att: Attempt, spec: KeyframesSpec): Promise<Outcome> {
  const input = inputOf(env, spec.source);
  const r = await runTool(keyframesArgv(env.ffprobe, input), { signal: att.signal, graceMs: env.graceMs });
  const { stdout, ...capture } = r;
  if (att.signal.aborted) return { ok: false, aborted: true, capture };
  if (r.exitCode !== 0) return unreadable(capture);
  // A 4 h film's packet list is about 24 MB of CSV: parsed off the main thread.
  try {
    const timesMs = await offThread<number[]>({ op: "keyframes", csv: stdout }, { signal: att.signal });
    att.facts = { keyframes: timesMs.length, csvBytes: stdout.length };
    return { ok: true, result: { timesMs } };
  } catch (e) {
    if (att.signal.aborted) return { ok: false, aborted: true, capture };
    throw e;
  }
}

/**
 * `draftHevc` for a job that copies HEVC; rejects when the file's head cannot be read within `withinMs`, all its reads
 * together (a stuck mount cannot be aborted, so the wait is raced too).
 */
export async function copiesDraftHevc(
  spec: Pick<TranscodeSpec, "video" | "sourceVideo">,
  input: string,
  signal: AbortSignal,
  withinMs: number,
): Promise<boolean> {
  if (!("copy" in spec.video) || spec.sourceVideo?.codec !== "hevc") return false;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(withinMs)]);
  const read = openReader(input, limit).then((r) => draftHevc(r).finally(() => r.close()));
  return Promise.race([
    read,
    new Promise<never>((_, reject) => limit.addEventListener("abort", () => reject(limit.reason), { once: true })),
  ]);
}

/** Someone waits for the picture: a head not read by then counts as no draft, and the stream starts without the rewrite. */
const LIVE_HEAD_MS = 5000;
/** Nobody waits for a prepared file, and a wrong guess would be kept: time for a NAS to spin up, then another try. */
const PREPARE_HEAD_MS = 60_000;

const OUT = /^(init\.mp4|seg_(\d{5,})\.(m4s|ts))$/;

async function transcode(env: Env, att: Attempt, spec: TranscodeSpec): Promise<Outcome> {
  const input = inputOf(env, spec.source);
  const io = {
    ffmpeg: env.ffmpeg,
    input,
    outDir: att.dir,
    device: env.device,
    threads: env.threads,
    draftHevc: await copiesDraftHevc(spec, input, att.signal, LIVE_HEAD_MS).catch(() => false),
    // A text sidecar burned in reads like an extracted one: a legacy code page as a UTF-8 copy (not an output name).
    ...(spec.burnIn?.source
      ? {
          sub: spec.burnIn.image
            ? inputOf(env, spec.burnIn.source)
            : await sideFile(inputOf(env, spec.burnIn.source), join(att.dir, "side_burn"), att.signal),
        }
      : {}),
    ...(spec.burnIn?.source && spec.burnIn.image
      ? { subStartS: await startOf(env.ffprobe, inputOf(env, spec.burnIn.source), att.signal) }
      : {}),
  };
  const sent = new Set<string>();
  const have = new Set<number>();
  let start = spec.startSegment;
  let backend = env.backend;
  let handed = false;
  // Hands over every finished output not sent yet (temp_file: a name appears only once the file is complete).
  const scan = async () => {
    for (const name of readdirSync(att.dir).sort()) {
      const m = OUT.exec(name);
      if (!m || sent.has(name)) continue;
      // ffmpeg creates init.mp4 empty and fills it with the first segment: sent then, or a remote worker's stays empty.
      if (statSync(join(att.dir, name)).size === 0) continue;
      await att.publish(name);
      handed = true;
      sent.add(name);
      if (m[2]) have.add(Number(m[2]));
    }
    // The highest segment written without a gap from the run's start: after a backward restart the folder still holds
    // the old run's later ones, and reporting those throttles ffmpeg before it writes the one the player waits on
    // (APP-65). Once the run reaches them they count (they are whole segments of the same timeline).
    let next = (att.lastSegment ?? start - 1) + 1;
    while (have.has(next)) att.lastSegment = next++;
  };
  for (;;) {
    let argv: string[];
    try {
      argv = buildArgv(backend, { ...spec, startSegment: start }, io);
    } catch (e) {
      if (e instanceof Unsupported) return { ok: false, code: e.code, message: e.message, retryable: false };
      throw e;
    }
    const tool = startTool(argv, { signal: att.signal, graceMs: env.graceMs });
    att.attach(tool);
    try {
      while (!(await Promise.race([tool.done.then(() => true), Bun.sleep(500).then(() => false)]))) await scan();
      // An ffmpeg that broke closes its half-written segment under its final name: not for the player.
      const ended = await tool.done;
      const cut = ended.exitCode ? lastOpened(ended.stderrTail) : undefined;
      if (cut) {
        rmSync(join(att.dir, cut.name), { force: true });
        sent.delete(cut.name);
        have.delete(cut.n);
      }
      await scan();
    } catch (e) {
      await tool.stop();
      throw e;
    }
    const r = await tool.done;
    const { stdout: _, ...capture } = r;
    const n = att.takeRestart();
    if (n !== undefined && !att.signal.aborted) {
      // A far seek: same folder, written segments stay, ffmpeg starts again at segment n.
      start = n;
      sent.clear();
      have.clear();
      att.lastSegment = undefined;
      continue;
    }
    if (att.signal.aborted) return { ok: false, aborted: true, capture };
    if (r.exitCode !== 0) {
      const cut = lastOpened(r.stderrTail);
      // The GPU made nothing at all: once more on the CPU. Never after a hand-over, the player holds the GPU's init.mp4.
      if (backend !== "cpu" && !handed && !r.signal && cpuTakes(spec, io)) {
        backend = "cpu";
        att.facts = { ...att.facts, encodeOn: "cpu", gpuFailed: whyFailed(r).slice(0, 300) };
        continue;
      }
      if (r.signal || !cut || cut.n <= start)
        return {
          ok: false,
          code: "transcode.ffmpeg-failed",
          message: whyFailed(r),
          retryable: false,
          capture,
        };
      // It worked and then broke: macOS takes the encoder away from an ffmpeg paused for minutes (-17691, 27 Dec
      // 2026). The same folder goes on from the segment the error cut short; a run that adds none fails above.
      att.facts = { ...att.facts, brokeAt: cut.n, error: whyFailed(r).slice(0, 300) };
      start = cut.n;
      att.lastSegment = start - 1;
      continue;
    }
    return { ok: true, capture };
  }
}

/** Whether the CPU can encode this in real time (no 4K) and at all (no Dolby Vision 5). */
function cpuTakes(spec: TranscodeSpec, io: Parameters<typeof buildArgv>[2]): boolean {
  if (!("codec" in spec.video) || spec.video.height > CPU_MAX_HEIGHT) return false;
  try {
    return buildArgv("cpu", spec, io).length > 0;
  } catch {
    return false;
  }
}

/** The segment ffmpeg wrote last. When it ends with an error, that one is cut short. */
export function lastOpened(stderr: string): { name: string; n: number } | undefined {
  const m = [...stderr.matchAll(/(seg_(\d+)\.(?:m4s|ts))\.tmp' for writing/g)].at(-1);
  return m?.[1] ? { name: m[1], n: Number(m[2]) } : undefined;
}

/** The newest `time=hh:mm:ss.cc` ffmpeg printed on stderr, in seconds; null before the first. */
export function writtenS(stderr: string): number | null {
  const all = [...stderr.matchAll(/time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g)];
  const m = all.at(-1);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

async function prepare(env: Env, att: Attempt, spec: PrepareSpec): Promise<Outcome> {
  const input = inputOf(env, spec.source);
  let draft: boolean;
  try {
    draft = await copiesDraftHevc(spec, input, att.signal, PREPARE_HEAD_MS);
  } catch (e) {
    if (att.signal.aborted) return { ok: false, aborted: true };
    return { ok: false, code: "transcode.source-unreadable", message: String(e).slice(0, 2000), retryable: true };
  }
  let argv: string[];
  try {
    argv = prepareArgv(env.backend, spec, {
      ffmpeg: env.ffmpeg,
      input,
      outDir: att.dir,
      device: env.device,
      threads: env.threads,
      draftHevc: draft,
    });
  } catch (e) {
    if (e instanceof Unsupported) return { ok: false, code: e.code, message: e.message, retryable: false };
    throw e;
  }
  const total = await durationS(env, input);
  const tool = startTool(argv, { signal: att.signal, graceMs: env.graceMs });
  att.attach(tool);
  const progress = setInterval(() => {
    const done = writtenS(tool.capture().stderrTail);
    if (done !== null && total > 0) att.progress = { done: Math.min(done, total), total };
  }, 1000);
  const { stdout: _, ...capture } = await tool.done.finally(() => clearInterval(progress));
  if (att.signal.aborted) return { ok: false, aborted: true, capture };
  if (capture.exitCode !== 0)
    return {
      ok: false,
      code: "transcode.ffmpeg-failed",
      message: whyFailed(capture),
      // VideoToolbox lost the encoder while the file waited for live work (`lastOpened`'s case): from the start again.
      retryable: /Error encoding frame: -(17691|12912)\b/.test(capture.stderrTail),
      capture,
    };
  await att.publish("prepared.mp4");
  return { ok: true, capture };
}

/** Cues in a WebVTT file: one `-->` timing line each. */
export const countCues = (vtt: string) => vtt.split("\n").filter((l) => l.includes("-->")).length;

/**
 * Text subtitles to WebVTT (PLAY-4): the embedded tracks the Matroska index covers are read block by block where it
 * points (seconds, a few MB); the rest in one whole-file read for all of them, which marks the attempt heavy so it
 * keeps no other file's subtitles waiting (supervisor `perKind`). A run that fails runs again per track, so a bad
 * track fails alone.
 */
async function subtitles(env: Env, att: Attempt, spec: SubtitlesSpec): Promise<Outcome> {
  const io = { ffmpeg: env.ffmpeg, input: inputOf(env, spec.source), outDir: att.dir };
  const result: SubtitlesResult = { tracks: [], failed: [] };
  let capture: Capture | undefined;
  const indexed = spec.tracks.length ? await fromIndex(env, att, io.input, spec.tracks) : new Map<number, string>();
  if (att.signal.aborted) return { ok: false, aborted: true };
  const done = new Set<number>();
  const publish = async (track: number) => {
    const output = `sub_${track}.vtt`;
    // Read first: a remote worker's file is gone once published.
    const cues = countCues(readFileSync(join(att.dir, output), "utf8"));
    await att.publish(output);
    result.tracks.push({ track, output, cues });
    done.add(track);
  };
  const slow = spec.tracks.filter((t) => !indexed.has(t));
  att.facts = { indexed: indexed.size, read: slow.length };
  if (slow.length) await att.heavyRead?.(false);
  if (slow.length > 1) {
    const tool = startTool(subtitlesArgv(slow, io), { signal: att.signal, graceMs: env.graceMs });
    att.attach(tool);
    const { stdout: _, ...c } = await tool.done;
    if (att.signal.aborted) return { ok: false, aborted: true, capture: c };
    if (c.exitCode === 0) for (const t of slow) await publish(t);
  }
  const runs = [
    ...[...indexed].map(([track, mkv]) => ({ track, argv: subtitleArgv(0, { ...io, input: mkv }, track, true) })),
    ...slow.filter((t) => !done.has(t)).map((track) => ({ track, argv: subtitleArgv(track, io) })),
    // A sidecar (PLAY-14) is a file of its own: its only track, written under its place among the version's tracks.
    ...(await Promise.all(
      spec.sidecars.map(async ({ track, source }) => {
        const input = await sideFile(inputOf(env, source), join(att.dir, `side_${track}`), att.signal);
        return { track, argv: subtitleArgv(0, { ...io, input }, track) };
      }),
    )),
  ];
  for (const { track, argv } of runs) {
    const tool = startTool(argv, { signal: att.signal, graceMs: env.graceMs });
    att.attach(tool);
    const { stdout: _, ...c } = await tool.done;
    if (att.signal.aborted) return { ok: false, aborted: true, capture: c };
    if (c.exitCode !== 0) {
      capture = c;
      result.failed.push({ track, code: "subtitles.unreadable" });
      continue;
    }
    await publish(track);
  }
  result.tracks.sort((a, b) => a.track - b.track);
  return { ok: true, result, ...(capture ? { capture } : {}) };
}

/**
 * The tracks the Matroska index covers, each as a small file of its own in the attempt folder (subindex.ts); none
 * when the file is no Matroska, has no usable index, or cannot be read that way (the whole-file read takes over).
 */
async function fromIndex(env: Env, att: Attempt, input: string, tracks: number[]) {
  const files = new Map<number, string>();
  const r = await openReader(input, att.signal).catch(() => null);
  if (!r) return files;
  try {
    const startS = await startOf(env.ffprobe, input, att.signal);
    for (const [track, mkv] of await subtitlesFromIndex(r, tracks, startS)) {
      const path = join(att.dir, `index_${track}.mkv`);
      writeFileSync(path, mkv);
      files.set(track, path);
    }
  } catch {
    files.clear();
  } finally {
    await r.close();
  }
  return files;
}

/**
 * A file's first timestamp in seconds (ffprobe `format=start_time`); 0 when unknown. Async: a sidecar on a slow NAS
 * or behind the URL fallback must not hold the heartbeats of every other attempt.
 */
async function startOf(ffprobe: string, path: string, signal: AbortSignal): Promise<number> {
  const r = await runTool([ffprobe, "-v", "error", "-show_entries", "format=start_time", "-of", "csv=p=0", path], {
    signal,
  });
  const s = Number.parseFloat(r.stdout);
  return Number.isFinite(s) ? s : 0;
}

/**
 * A sidecar that is not UTF-8 is read as Windows-1252, what most older European `.srt` files are written in (ffmpeg
 * drops their cues: "Invalid UTF-8 in decoded subtitles text"), and handed to ffmpeg as a UTF-8 copy at `copy` plus
 * its extension (ffmpeg's own `-sub_charenc` crashed the static build). UTF-8 (with or without a BOM), a URL, or a
 * file it cannot read: the path as it is. So is UTF-16 with a BOM (ffmpeg's text reader converts it) and a file over
 * `SIDE_MAX` bytes (no real subtitle is that big; it is not read whole, ffmpeg fails that track alone).
 * ponytail: other legacy code pages (Cyrillic, Greek) read as 1252; sniff them if a household has them.
 */
export const SIDE_MAX = 32 * 1024 * 1024;

/** A text sidecar ready for ffmpeg (`utf8Copy`); one behind a URL is fetched first. Not reachable: the URL as it is. */
async function sideFile(input: string, copy: string, signal: AbortSignal): Promise<string> {
  if (!/^https?:\/\//.test(input)) return utf8Copy(input, copy);
  const local = `${copy}_got${extname(input)}`;
  try {
    const res = await fetch(input, { signal: AbortSignal.any([signal, AbortSignal.timeout(INDEX_TIMEOUT_MS)]) });
    if (!res.ok || Number(res.headers.get("content-length")) > SIDE_MAX) {
      await res.body?.cancel();
      return input;
    }
    await Bun.write(local, res);
    return utf8Copy(local, copy);
  } catch {
    return input;
  }
}

export function utf8Copy(path: string, copy: string): string {
  let bytes: Buffer;
  try {
    if (statSync(path).size > SIDE_MAX) return path;
    bytes = readFileSync(path);
  } catch {
    return path;
  }
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return path;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return path;
  } catch {}
  const out = `${copy}${extname(path)}`;
  writeFileSync(out, new TextDecoder("windows-1252").decode(bytes));
  return out;
}

/** Where the finished file is looked at: shares of its length. */
const LOOKS = [0.05, 0.25, 0.5, 0.75, 0.95];

/**
 * One film of a disc image as an MKV, checked before it counts: as long as the playlist, every track there, and
 * pictures at several spots (a seek and a decode each). A file that fails is deleted at once: it is as large as the
 * disc.
 */
async function repack(env: Env, att: Attempt, spec: RepackSpec): Promise<Outcome> {
  const input = inputOf(env, spec.source);
  const opts = { signal: att.signal, graceMs: env.graceMs };
  const out = join(att.dir, REPACKED);
  const failed = (code: string, message: string, capture?: Capture): Outcome => {
    rmSync(out, { force: true });
    return att.signal.aborted ? { ok: false, aborted: true } : { ok: false, code, message, retryable: false, capture };
  };
  if (!existsSync(input)) return failed("disc.not-mounted", "the disc image is not in this worker's media folder");

  // The streams by their number on the disc: ffmpeg's own order is another one, and TrueHD sound is two streams with
  // one number (its AC-3 core comes along).
  const { stdout, ...probe } = await runTool(
    [
      ...[env.ffprobe, "-v", "error", ...discInput(input, spec.playlist)],
      ...["-show_entries", "stream=index,id", "-of", "json"],
    ],
    opts,
  );
  if (probe.exitCode !== 0) return failed("disc.failed", whyFailed(probe), probe);
  const found: { index: number; id?: string }[] = JSON.parse(stdout).streams ?? [];
  const tracks = spec.tracks.flatMap((t) => {
    const here = found.filter((s) => Number(s.id) === t.pid).map((s) => ({ ...t, index: s.index }));
    return here.length ? here : [{ ...t, index: -1 }];
  });
  const lost = tracks.filter((t) => t.index < 0);
  if (lost.length) return failed("disc.incomplete", `not found on the disc: ${lost.map((t) => t.pid).join(", ")}`);

  const tool = startTool(
    repackArgv(spec.playlist, tracks, out, { ffmpeg: env.ffmpeg, input, threads: env.threads }),
    opts,
  );
  att.attach(tool);
  const progress = setInterval(() => {
    const done = writtenS(tool.capture().stderrTail);
    if (done !== null) att.progress = { done: Math.min(done, spec.durationS), total: spec.durationS };
  }, 1000);
  const { stdout: _, ...capture } = await tool.done.finally(() => clearInterval(progress));
  if (att.signal.aborted || capture.exitCode !== 0) return failed("disc.failed", whyFailed(capture), capture);

  const [{ durationS: runs }, kinds] = await Promise.all([
    formatOf(env, out),
    runTool([env.ffprobe, "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", out], opts),
  ]);
  // Clips join at a picture, not at the playlist's exact time: a few seconds over a film are no loss.
  if (Math.abs(runs - spec.durationS) > Math.max(5, spec.durationS * 0.002))
    return failed("disc.incomplete", `${runs} s written of ${spec.durationS} s`, capture);
  const wrote = kinds.stdout.trim().split(/\s+/).join();
  if (wrote !== tracks.map((t) => t.kind).join()) return failed("disc.incomplete", `tracks written: ${wrote}`, capture);
  for (const share of LOOKS) {
    const at = runs * share;
    const { stdout: _, ...look } = await runTool(lookArgv(out, at, env), opts);
    if (look.exitCode !== 0 || !/frame=\s*[1-9]/.test(look.stderrTail))
      return failed("disc.incomplete", `no picture at ${Math.round(at)} s: ${whyFailed(look)}`, look);
  }
  if (att.signal.aborted) return failed("", "");
  att.facts = { seconds: Math.round(runs), tracks: tracks.length };
  await att.publish(REPACKED);
  return { ok: true, capture };
}

async function frame(env: Env, att: Attempt, spec: FrameSpec): Promise<Outcome> {
  const tool = startTool(
    frameArgv(spec, { ffmpeg: env.ffmpeg, input: inputOf(env, spec.source), outDir: att.dir, threads: env.threads }),
    { signal: att.signal, graceMs: env.graceMs },
  );
  att.attach(tool);
  const { stdout: _, ...capture } = await tool.done;
  if (att.signal.aborted) return { ok: false, aborted: true, capture };
  // A seek past the end writes nothing and exits 0: no frame is a failure too.
  if (capture.exitCode !== 0 || !existsSync(join(att.dir, "frame.jpg")))
    return { ok: false, code: "frame.failed", message: lastLine(capture.stderrTail), retryable: false, capture };
  await att.publish("frame.jpg");
  return { ok: true, result: null, capture };
}

async function trickplay(env: Env, att: Attempt, spec: TrickplaySpec): Promise<Outcome> {
  const input = inputOf(env, spec.source);
  const facts = await videoFacts(env, input);
  const seconds = facts.seconds;
  // Two threads each: the keyframe read decodes a few hundred pictures; the tuner (tune.ts) sizes how many run.
  const io = { ffmpeg: env.ffmpeg, input, outDir: att.dir, threads: Math.min(env.threads ?? 2, 2), device: env.device };
  // Only the keyframes the sheets show, through the container index; else (or when that fails) the whole file.
  const ticks = trickTicks(seconds, spec.intervalS);
  att.facts = { path: "keyread", ticks };
  // Decoded (and scaled) on the GPU when its decoder takes the source; a run that fails there is run again once on
  // the CPU, and the rest of the attempt stays on the CPU (`decodeOn`, `gpuFailed` in the attempt's log line).
  let gpu = trickGpu(env.backend, facts.codec, facts.pixFmt, facts.dv);
  if (env.backend !== "cpu") att.facts.decodeOn = gpu ? "gpu" : "cpu";
  const onGpuFailure = (c: Capture | null) => {
    if (!gpu || !c || c.exitCode === 0 || att.signal.aborted) return false;
    gpu = undefined;
    att.facts = {
      ...att.facts,
      decodeOn: "cpu",
      gpuFailed: lastLine(c.stderrTail).slice(0, 200) || `exit ${c.exitCode ?? c.signal}`,
    };
    clearSprites(att.dir);
    return true;
  };
  let every = false;
  let wait = false;
  const fast = await keyread(env, att, spec, io, facts, gpu)
    .then(async (c) => {
      if (!onGpuFailure(c)) return c;
      // The failed run's reads count too: the tuner rates trickplay by bytes per second of the whole attempt.
      const spent = Number(att.facts?.bytes ?? 0);
      att.facts = { ...att.facts, bytes: 0 };
      return keyread(env, att, spec, io, facts, undefined).finally(() => {
        att.facts = { ...att.facts, bytes: Number(att.facts?.bytes ?? 0) + spent };
      });
    })
    .catch((e) => {
      // Cues with gaps and no keyframe list yet: the keyframes scan reads the whole file anyway, so wait for its list.
      if (e instanceof NeedsKeyframes) {
        wait = true;
        att.facts = { ...att.facts, path: "wait", fallback: "gap" };
        return null;
      }
      // An open-GOP keyframe h264.ts cannot rewrite: the whole file, every frame decoded.
      if (e instanceof FullDecode) {
        every = true;
        att.facts = { ...att.facts, fallback: "open-gop", decode: "every", error: e.message };
        return null;
      }
      // keyread's own errors are fixed texts; a URL in a fetch error would carry the signed source. A range request
      // that timed out is the machine or the NAS falling behind (the tuner halves trickplay); the rest is the file.
      att.facts = {
        ...att.facts,
        fallback: e instanceof Error && e.name === "TimeoutError" ? "read-timeout" : "read-failed",
        error: String(e)
          .replace(/\w+:\/\/\S+/g, "<url>")
          .slice(0, 200),
      };
      return null;
    });
  if (att.signal.aborted) return { ok: false, aborted: true, ...(fast ? { capture: fast } : {}) };
  if (wait)
    return {
      ok: false,
      code: "trickplay.needs-keyframes",
      message: "the Cues have gaps; queued again with the keyframes scan's list",
      retryable: false,
    };
  let capture: Capture;
  if (fast?.exitCode === 0) capture = fast;
  else {
    // The whole file is read: its size is the bytes read.
    att.facts = { fallback: "ffmpeg-failed", ...att.facts, path: "full", bytes: facts.sizeBytes };
    // The whole file (10 s to minutes, up to 10 GB): one at a time per worker, beside the light keyframe reads.
    await att.heavyRead?.();
    if (att.signal.aborted) return { ok: false, aborted: true };
    clearSprites(att.dir);
    if (!every && facts.codec === "h264" && (await openGop(env, input, att.signal))) {
      every = true;
      att.facts = { ...att.facts, decode: "every" };
    }
    const full = async () => {
      const tool = startTool(trickplayArgv(spec, io, seconds, facts.tone, every, gpu), {
        signal: att.signal,
        graceMs: env.graceMs,
      });
      att.attach(tool);
      const { stdout: _, ...c } = await tool.done;
      return c;
    };
    capture = await full();
    if (onGpuFailure(capture)) {
      att.facts = { ...att.facts, bytes: Number(att.facts?.bytes ?? 0) + facts.sizeBytes };
      capture = await full();
    }
    if (att.signal.aborted) return { ok: false, aborted: true, capture };
    if (capture.exitCode !== 0)
      return { ok: false, code: "trickplay.failed", message: lastLine(capture.stderrTail), retryable: false, capture };
  }
  const sprites = readdirSync(att.dir)
    .filter((n) => /^sprite_\d{5}\.jpg$/.test(n))
    .sort();
  // Measured first: a remote worker's files are gone once published.
  const sheetFacts = await runTool([
    env.ffprobe,
    ...["-v", "error", "-show_entries", "format=duration:stream=width,height", "-of", "json"],
    join(att.dir, sprites[0] ?? "none.jpg"),
  ]);
  const sheet = sprites.length ? (JSON.parse(sheetFacts.stdout).streams?.[0] ?? {}) : {};
  for (const s of sprites) await att.publish(s);
  const result: TrickplayResult = {
    intervalMs: spec.intervalS * 1000,
    width: spec.width,
    height: Math.max(1, Math.round((sheet.height ?? spec.rows) / spec.rows)),
    cols: spec.cols,
    rows: spec.rows,
    frames: Math.min(trickTicks(seconds, spec.intervalS), sprites.length * spec.cols * spec.rows),
    sprites: sprites.length,
  };
  return { ok: true, result, capture };
}

const clearSprites = (dir: string) => {
  for (const n of readdirSync(dir)) if (/^sprite_\d{5}\.jpg$/.test(n)) rmSync(join(dir, n));
};

/** What trickplay needs to know of the source: duration and start (s), and the tone map its first video needs. */
export async function videoFacts(env: Pick<Env, "ffprobe">, input: string) {
  const r = await runTool([
    env.ffprobe,
    ...[
      "-v",
      "error",
      "-select_streams",
      "V:0",
      "-show_entries",
      "format=duration,start_time,size:stream=codec_name,color_transfer,pix_fmt:stream_side_data=side_data_type",
    ],
    ...["-of", "json", input],
  ]);
  let j: {
    format?: { duration?: string; start_time?: string; size?: string };
    streams?: {
      codec_name?: string;
      color_transfer?: string;
      pix_fmt?: string;
      side_data_list?: { side_data_type?: string }[];
    }[];
  } = {};
  try {
    j = JSON.parse(r.stdout);
  } catch {}
  const num = (s?: string) => (Number.isFinite(Number.parseFloat(s ?? "")) ? Number.parseFloat(s ?? "") : 0);
  const trc = j.streams?.[0]?.color_transfer;
  const tone: TrickTone = trc === "smpte2084" ? "pq" : trc === "arib-std-b67" ? "hlg" : "none";
  return {
    seconds: num(j.format?.duration),
    startS: num(j.format?.start_time),
    sizeBytes: num(j.format?.size),
    tone,
    codec: j.streams?.[0]?.codec_name,
    pixFmt: j.streams?.[0]?.pix_fmt,
    dv: !!j.streams?.[0]?.side_data_list?.some((d) => d.side_data_type?.startsWith("DOVI")),
  };
}

/**
 * Whether an H.264 file has open GOPs, from its first three keyframes (stream-copied as Annex B; the demuxer reads
 * the first two GOPs): the whole-file read then decodes every frame, as `-skip_frame nokey` would drop or reorder
 * those keyframes. A failed look counts as closed (the old way).
 */
export async function openGop(env: Pick<Env, "ffmpeg">, input: string, signal?: AbortSignal) {
  const p = Bun.spawn(
    [
      env.ffmpeg,
      ...["-nostdin", "-hide_banner", "-v", "error", "-i", input, "-map", "0:V:0", "-c", "copy"],
      ...["-bsf:v", "noise=drop=not(key)", "-frames:v", "3", "-f", "h264", "pipe:1"],
    ],
    { stdin: "ignore", stdout: "pipe", stderr: "ignore", signal },
  );
  const bytes = new Uint8Array(await new Response(p.stdout).arrayBuffer());
  return (await p.exited) === 0 && hasOpenGop(bytes);
}

/**
 * The sheets from the keyframes alone (keyread.ts): the index off the main thread, then one range per keyframe the
 * sheets show, fed to ffmpeg as Matroska while it decodes. Null when the file has no usable index (none, a codec or
 * block layout keyread does not take); throws when reading fails midway. Either way the caller reads the whole file
 * instead. Throws `NeedsKeyframes` for Cues with a gap and no keyframe list: the job then waits for the scan.
 */
async function keyread(
  env: Env,
  att: Attempt,
  spec: TrickplaySpec,
  io: Io,
  facts: Awaited<ReturnType<typeof videoFacts>>,
  gpu: TrickGpu | undefined,
): Promise<Capture | null> {
  /** Why the whole file is read instead, for the attempt's log line. */
  const no = (fallback: string) => {
    att.facts = { ...att.facts, fallback };
    return null;
  };
  const ticks = trickTicks(facts.seconds, spec.intervalS);
  if (!ticks) return no("no-duration");
  const ix = await offThread<(KeyIndex & { bytes: number }) | null>(
    { op: "keyindex", input: io.input, timeoutMs: INDEX_TIMEOUT_MS },
    { signal: att.signal, timeoutMs: INDEX_TIMEOUT_MS + 5000 },
  ).catch(() => null);
  if (!ix) return no("no-index");
  att.facts = { ...att.facts, bytes: ix.bytes };
  if (ix.encoded) return no("compressed-track");
  const t = track(ix);
  if (!t) return no("codec");
  if (att.signal.aborted) return null;
  let ms = ix.keys.map((k) => (k.t - facts.startS) * 1000);
  // A gap over `MAX_GAP_MS`: MP4 sample tables list every sync sample, so it is a long GOP and the index is right.
  // Matroska Cues may list only some keyframes: the packet scan's list (the server's) says which are real, and the
  // ones without a cue are found by walking Cluster headers; without that list the job waits for the scan.
  let keys: Key[] | null = ix.keys;
  if (!dense(ms, Math.round(facts.seconds * 1000))) {
    att.facts = { ...att.facts, gap: true };
    if (ix.container === "mkv") {
      if (!spec.keyframesMs?.length) {
        if (spec.fullRead) return no("gap");
        throw new NeedsKeyframes();
      }
      ms = spec.keyframesMs;
      keys = null;
      att.facts = { ...att.facts, keys: "scan" };
    }
  }
  const picks = pickKeys(ms, ticks, spec.intervalS * 1000);
  const reader = await openReader(io.input, att.signal);
  // Replaced or still being written since it was indexed: the keys point at other bytes.
  if (reader.size !== ix.size) {
    await reader.close();
    return no("changed");
  }
  const tool = startTool(keyreadArgv(spec, io, facts.seconds, facts.tone, gpu), {
    signal: att.signal,
    graceMs: env.graceMs,
  });
  att.attach(tool);
  try {
    // A full pipe makes write return a promise; awaited, a broken pipe (ffmpeg gone) lands in the catch below.
    await tool.stdin.write(mkvHead(t, ix.width, ix.height));
    let from = -1;
    for (const i of picks) {
      const k = keys ? keys[i] : await keyAt(reader, ix, facts.startS + (ms[i] ?? 0) / 1000, from);
      if (!k || att.signal.aborted) break;
      from = k.at;
      await tool.stdin.write(mkvFrame(t, ms[i] ?? 0, await readSample(reader, ix, k)));
      // Backpressure: the next keyframe is fetched once ffmpeg took this one (one keyframe in memory at a time).
      await tool.stdin.flush();
    }
    await tool.stdin.end();
  } catch (e) {
    // A GPU decoder that gave up ends ffmpeg, and the next write fails on the closed pipe: its exit is the answer
    // (the caller runs it again on the CPU). A read that failed leaves ffmpeg running: stopped, the error thrown.
    const pipe = (e as { code?: string } | null)?.code === "EPIPE";
    const ended = gpu && pipe ? await Promise.race([tool.done, Bun.sleep(200).then(() => null)]) : null;
    if (ended && ended.exitCode !== 0) {
      const { stdout: _, ...c } = ended;
      return c;
    }
    await tool.stop();
    throw e;
  } finally {
    att.facts = { ...att.facts, bytes: ix.bytes + reader.bytes, keyframes: picks.length };
    await reader.close();
  }
  const { stdout: _, ...capture } = await tool.done;
  if (!att.signal.aborted && capture.exitCode === 0 && !existsSync(join(att.dir, "sprite_00000.jpg")))
    throw new Error("no sheet");
  return capture;
}

/** Matroska Cues with a gap and no keyframe list in the spec. */
class NeedsKeyframes extends Error {}

/** ffmpeg decoding `seconds` of audio track `track` from `fromS` to mono s16le PCM at the fingerprint rate. */
export function pcmArgv(ffmpeg: string, input: string, track: number, fromS: number, seconds: number, out: string) {
  return [
    ffmpeg,
    ...["-nostdin", "-hide_banner", "-v", "error", "-y"],
    ...(fromS > 0 ? ["-ss", fromS.toFixed(3)] : []),
    ...["-i", input, "-map", `0:a:${track}`, "-t", String(seconds), "-vn", "-sn", "-dn"],
    ...["-ac", "1", "-ar", String(RATE), "-f", "s16le", out],
  ];
}

/**
 * A CPU-heavy step in a fresh Bun Worker (cpu-worker.ts), never on the main thread: the main thread only waits, so
 * heartbeats and claims keep their pace (0666c1d hashed on it and a live job lost its lease). Rejects when the Worker
 * dies, throws or hangs past `timeoutMs`, and when `signal` aborts (the Worker is terminated either way).
 */
export function offThread<T>(
  task: Task,
  o: { signal?: AbortSignal; timeoutMs?: number; script?: string } = {},
): Promise<T> {
  // A plain relative path: Bun resolves it next to this file, and in the compiled binary to its second entry point.
  const w = new Worker(o.script ?? new URL("./cpu-worker.ts", import.meta.url).href);
  const timeoutMs = o.timeoutMs ?? OFF_THREAD_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = () => {};
  return new Promise<T>((resolve, reject) => {
    w.onmessage = (e: MessageEvent<T>) => resolve(e.data);
    w.onerror = (e) => reject(new Error(e.message));
    // A Worker that dies without an answer (exit, out of memory) or hangs must not hold the attempt forever.
    w.addEventListener("close", () => reject(new Error(`${task.op} stopped without an answer`)));
    timer = setTimeout(() => reject(new Error(`${task.op} took over ${timeoutMs} ms`)), timeoutMs);
    onAbort = () => reject(new Error(`${task.op} aborted`));
    if (o.signal?.aborted) return onAbort();
    o.signal?.addEventListener("abort", onAbort, { once: true });
    w.postMessage(task);
  }).finally(() => {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", onAbort);
    w.terminate();
  });
}
/** Hashing takes about 1.5 s of CPU per episode; two minutes leaves room for a busy box. */
const OFF_THREAD_TIMEOUT_MS = 120_000;

async function fingerprintJob(env: Env, att: Attempt, spec: FingerprintSpec): Promise<Outcome> {
  const input = inputOf(env, spec.source);
  const f = await formatOf(env, input);
  const durationMs = Math.round(f.durationS * 1000);
  const w = fingerprintWindows(f.durationS, spec.headS, spec.tailS);
  const tailFromS = w.tailFromS;
  // The bytes the two windows read, from the file's mean bitrate: the tuner's rate (tune.ts `BY_BYTES`).
  const bytes = f.durationS > 0 ? Math.round((f.size * Math.min(f.durationS, w.headS + w.tailS)) / f.durationS) : 0;
  att.facts = { headS: w.headS, tailS: w.tailS, tailFromS, durationMs, ...(bytes > 0 ? { bytes } : {}) };
  const parts: number[][] = [];
  for (const [name, from, len] of [
    ["head.pcm", 0, w.headS],
    ["tail.pcm", tailFromS, w.tailS],
  ] as const) {
    if (len <= 0) {
      parts.push([]);
      continue;
    }
    const out = join(att.dir, name);
    const tool = startTool(pcmArgv(env.ffmpeg, input, spec.track, from, len, out), {
      signal: att.signal,
      graceMs: env.graceMs,
    });
    att.attach(tool);
    const { stdout: _, ...capture } = await tool.done;
    if (att.signal.aborted) return { ok: false, aborted: true, capture };
    if (capture.exitCode !== 0 || !existsSync(out))
      return {
        ok: false,
        code: "fingerprint.unreadable",
        message: whyFailed(capture),
        retryable: false,
        capture,
      };
    const bytes = readFileSync(out);
    const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length >> 1);
    try {
      parts.push(await offThread<number[]>({ op: "fingerprint", pcm }, { signal: att.signal }));
    } catch (e) {
      if (att.signal.aborted) return { ok: false, aborted: true, capture };
      throw e;
    }
    rmSync(out, { force: true });
  }
  const result: FingerprintResult = {
    head: parts[0] ?? [],
    tail: parts[1] ?? [],
    tailStartMs: Math.round(tailFromS * 1000),
    durationMs,
  };
  return { ok: true, result };
}

/** The container's duration in seconds and size in bytes (0 when unknown). */
export async function formatOf(env: Pick<Env, "ffprobe">, input: string) {
  const r = await runTool([env.ffprobe, "-v", "error", "-show_entries", "format=duration,size", "-of", "json", input]);
  let f: { duration?: string; size?: string } = {};
  try {
    f = JSON.parse(r.stdout).format ?? {};
  } catch {}
  const n = (x?: string) => {
    const v = Number.parseFloat(x ?? "");
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  return { durationS: n(f.duration), size: n(f.size) };
}

/** The container's duration in seconds (0 when unknown). */
export const durationS = async (env: Pick<Env, "ffprobe">, input: string) => (await formatOf(env, input)).durationS;
