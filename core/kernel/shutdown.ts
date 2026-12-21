import type { Logger } from "./log.ts";

/** What short requests in flight get to finish in; streams, SSE and long polls are cut after it. */
const DRAIN_MS = 500;
/** The whole stop: Docker kills after 10 s, and what still runs then is picked up again as after a crash. */
const STOP_MS = 2000;

/**
 * Both servers' clean stop on SIGTERM and SIGINT, then exit 0. As PID 1 in the container Bun ignores both without a
 * handler, so every `docker compose stop` took 10 s and ended in a kill.
 */
export function stopOnSignal(
  server: { stop(force?: boolean): Promise<void> },
  close: () => Promise<void>,
  log: Logger,
) {
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    const started = performance.now();
    log("info", "stopping", { signal });
    setTimeout(() => {
      log("warn", "stopped before everything had ended", { afterMs: STOP_MS });
      process.exit(0);
    }, STOP_MS);
    try {
      await Promise.race([server.stop(), Bun.sleep(DRAIN_MS)]);
      await Promise.race([server.stop(true), Bun.sleep(DRAIN_MS)]);
      await close();
      log("info", "stopped", { ms: Math.round(performance.now() - started) });
    } catch (err) {
      log("error", "stop failed", { err });
    }
    process.exit(0);
  };
  for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => void stop(s));
}
