// Runs ffmpeg or ffprobe as a child process: keeps the end of stderr for the capture (architecture §12, playback
// reports), pauses and resumes it (SIGSTOP/SIGCONT: throttle and preemption) and stops it the polite way: `q` on
// stdin (ffmpeg finishes the file), then SIGTERM, then SIGKILL.
import { type Capture, STDERR_BYTES, STDERR_LINES } from "@catodi/transcode";

export type ToolRun = Capture & { stdout: string };

/** The last `STDERR_LINES` lines of `text`, at most `STDERR_BYTES` characters. */
export function tail(text: string): string {
  const lines = text.split("\n");
  const kept = lines.slice(-STDERR_LINES - (lines.at(-1) === "" ? 1 : 0)).join("\n");
  return kept.length > STDERR_BYTES ? kept.slice(-STDERR_BYTES) : kept;
}

export type Tool = {
  /** SIGSTOP; a no-op when already paused, stopping or ended. */
  pause(): void;
  /** SIGCONT; a no-op when running or ended. */
  resume(): void;
  readonly paused: boolean;
  /** `q`, then SIGTERM, then SIGKILL, each after the grace time. Resumes a paused tool first. */
  stop(): Promise<void>;
  /** SIGKILL at once: ffmpeg never closes the segment it is writing, so with temp_file a cut-short one keeps its `.tmp`. */
  kill(): void;
  /** The capture so far (`exitCode: null` while it runs). */
  capture(): Capture;
  /** The tool's stdin, for input fed through `pipe:0` (trickplay's keyframes). */
  readonly stdin: import("bun").FileSink;
  done: Promise<ToolRun>;
};

/**
 * A film read from the server (`/s/…`): a dropped connection is opened again where it stopped. A paused ffmpeg reads
 * nothing, so the server closes its idle connection; without this the stream ends there.
 */
const RECONNECT = [
  ...["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_on_network_error", "1"],
  ...["-reconnect_on_http_error", "5xx", "-reconnect_delay_max", "30"],
];
const isUrl = (s: string | undefined) => /^https?:\/\//.test(s ?? "");
export const overHttp = (argv: string[]) =>
  argv.flatMap((a, i) =>
    (a === "-i" && isUrl(argv[i + 1])) || (isUrl(a) && argv[i - 1] !== "-i") ? [...RECONNECT, a] : [a],
  );

export function startTool(args: string[], opts: { signal?: AbortSignal; graceMs?: number } = {}): Tool {
  const argv = overHttp(args);
  const t0 = performance.now();
  const grace = opts.graceMs ?? 5000;
  const p = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  let err = "";
  let paused = false;
  let ended = false;
  let stopping = false;
  const decoder = new TextDecoder();
  const reading = (async () => {
    for await (const chunk of p.stderr) {
      err += decoder.decode(chunk, { stream: true });
      // ponytail: a string ring trimmed at twice the cap; a real ring buffer only if ffmpeg's chatter ever costs CPU.
      if (err.length > 2 * STDERR_BYTES) err = err.slice(-STDERR_BYTES);
    }
  })();
  const stdout = new Response(p.stdout).text();
  const exitedWithin = (ms: number) => Promise.race([p.exited.then(() => true), Bun.sleep(ms).then(() => false)]);
  const capture = (): Capture => ({
    argv,
    exitCode: ended && !p.signalCode ? p.exitCode : null,
    signal: ended && p.signalCode ? String(p.signalCode) : null,
    stderrTail: tail(err),
    durationMs: Math.round(performance.now() - t0),
  });
  const tool: Tool = {
    pause() {
      // A stopping tool stays running: paused, it never reads q and SIGTERM waits, so only SIGKILL ends it two graces
      // later (a throttled live job cancelled while a rebalance re-applied its throttle, W14.10).
      if (ended || paused || stopping) return;
      p.kill("SIGSTOP");
      paused = true;
    },
    resume() {
      if (ended || !paused) return;
      p.kill("SIGCONT");
      paused = false;
    },
    get paused() {
      return paused;
    },
    async stop() {
      if (ended) return;
      stopping = true;
      tool.resume();
      try {
        p.stdin.write("q\n");
        await p.stdin.end();
      } catch {}
      if (await exitedWithin(grace)) return;
      p.kill("SIGTERM");
      if (await exitedWithin(grace)) return;
      p.kill("SIGKILL");
    },
    kill() {
      if (ended) return;
      stopping = true;
      // SIGKILL ends a stopped process too; no SIGCONT, so a paused ffmpeg writes nothing more.
      paused = false;
      p.kill("SIGKILL");
    },
    capture,
    stdin: p.stdin,
    done: (async () => {
      await p.exited;
      ended = true;
      await reading;
      return { ...capture(), stdout: await stdout };
    })(),
  };
  if (opts.signal?.aborted) void tool.stop();
  else opts.signal?.addEventListener("abort", () => void tool.stop(), { once: true });
  return tool;
}

export const runTool = (argv: string[], opts: { signal?: AbortSignal; graceMs?: number } = {}): Promise<ToolRun> =>
  startTool(argv, opts).done;
