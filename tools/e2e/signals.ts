// Ctrl-C (SIGINT) or SIGTERM in the middle of an e2e run still cleans up: the throwaway server's Postgres schema
// (apps/app/e2e/serve.ts, app_e2e_*) on the shared test database, the worker, the browsers and the temp folders.
// Without a handler Bun dies at once and skips every `finally`, so the schema stayed behind (INFRA-24).

// apps/app/e2e/serve.ts registers its own stop here, so every caller of start() is covered (INFRA-29); a flow that
// registers a wider cleanup too (tv-budget: browsers, the TV page) has it run first, then the server's.
const registered: (() => Promise<void>)[] = [];

/**
 * `cleanup` wrapped to run at most once, and run on the first SIGINT or SIGTERM, which then exits 130 or 143. Every
 * registered cleanup runs on that signal, the newest first, before the exit. A second signal while they run kills at
 * once (the handlers are `once`). Call the result from `finally` as well. A flow that is done and only waits for
 * Ctrl-C (tv-budget's KEEP) sets `process.exitCode` first: the signal then exits with that, not 130.
 */
export function cleanupOnSignal(cleanup: () => unknown): () => Promise<void> {
  let running: Promise<void> | undefined;
  const run = () => {
    running ??= Promise.resolve()
      .then(cleanup)
      .then(
        () => undefined,
        (e) => console.error(`cleanup: ${(e as Error).message}`),
      );
    return running;
  };
  if (!registered.length)
    for (const [signal, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const)
      process.once(signal, async () => {
        for (const r of registered.toReversed()) await r();
        process.exit(typeof process.exitCode === "number" ? process.exitCode : code);
      });
  registered.push(run);
  return run;
}
