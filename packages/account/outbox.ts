// The outbox of both apps (W14.8): things done while the server could not be reached (a play position, a heart, a
// dislike) wait here and go out later, oldest first. One entry per key: a newer write replaces the older one, so
// "heart, un-heart" sends one call. The apps keep the record in their device storage; this file is the rules.

export type Entry<T> = {
  /** Whose and where: the server and person (or any string) the entry belongs to; flush sends only its own. */
  scope: string;
  value: T;
  /** When it was made, by the clock the server will compare (the app corrects its offset). */
  at: number;
  /** Failed sends so far, and the earliest time to try again. */
  tries: number;
  retryAt: number;
};
export type Outbox<T> = Record<string, Entry<T>>;

/** Give up after this many failed sends or this long (the server kept failing, or the device sat in a drawer). */
export const MAX_TRIES = 8;
export const MAX_AGE_MS = 30 * 24 * 3600_000;
/** Wait before try n+1: 30 s, 1 min, 2 min, … at most 1 h (as the server's job queue does). */
export const retryDelayMs = (tries: number) => Math.min(30_000 * 2 ** Math.max(0, tries - 1), 3600_000);

/** Queues `value` under `key`; the newest write overwrites the key's entry and starts it fresh. */
export const enqueue = <T>(box: Outbox<T>, key: string, scope: string, value: T, at: number): Outbox<T> => ({
  ...box,
  [key]: { scope, value, at, tries: 0, retryAt: 0 },
});

/** What an answer means: sent (or never will be: the thing is gone or refused) leaves; the rest tries again. */
export const settled = (status: number) =>
  (status >= 200 && status < 300) || (status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status));

/**
 * Sends the entries of `scope` that are due, oldest first, with `send` (returns the HTTP status; throws when the
 * server cannot be reached). An unreachable server stops the run and counts for nothing; a 401 stops it too (signed
 * out: nothing is lost); a 5xx or 429 schedules that entry's next try with a backoff and goes on. Returns the box left.
 */
export async function flush<T>(
  box: Outbox<T>,
  scope: string,
  send: (key: string, value: T, at: number) => Promise<number>,
  now: number,
): Promise<Outbox<T>> {
  const left = { ...box };
  const due = Object.entries(box)
    .filter(([, e]) => e.scope === scope)
    .sort(([, a], [, b]) => a.at - b.at);
  for (const [key, e] of due) {
    if (now - e.at > MAX_AGE_MS) {
      delete left[key];
      continue;
    }
    if (e.retryAt > now) continue;
    let status: number;
    try {
      status = await send(key, e.value, e.at);
    } catch {
      break;
    }
    if (settled(status)) {
      delete left[key];
      continue;
    }
    if (status === 401) break;
    const tries = e.tries + 1;
    if (tries >= MAX_TRIES) delete left[key];
    else left[key] = { ...e, tries, retryAt: now + retryDelayMs(tries) };
  }
  return left;
}

/**
 * The box to keep after a `flush`: `now` is the box as it is by then, `sent` the one the flush began with and `left`
 * what it returned. What was queued meanwhile (a new entry, a newer write of a sent one) stays as it is.
 */
export function afterFlush<T>(now: Outbox<T>, sent: Outbox<T>, left: Outbox<T>): Outbox<T> {
  const kept: Outbox<T> = {};
  for (const [k, e] of Object.entries(now)) {
    const keep = sent[k]?.at === e.at ? left[k] : e;
    if (keep) kept[k] = keep;
  }
  return kept;
}

/** The part of expo-file-system's `File` that fileStore needs (a fake in the tests). */
export type FileLike<F> = {
  readonly exists: boolean;
  textSync(): string;
  writeSync(text: string): void;
  moveSync(to: F, o: { overwrite: true }): void;
};

/**
 * One file per key (`<key>.json`) that a kill mid-write cannot tear: each write goes to `<key>.json.tmp` and is then
 * moved over the real file. expo-file-system's move deletes the target before renaming, so a crash in between leaves
 * only the finished temp file; a crash while writing the temp file leaves the real one as it was. A read takes the
 * first of the two that parses as JSON (else the first that exists: not every key holds JSON).
 */
export function fileStore<F extends FileLike<F>>(fileOf: (name: string) => F) {
  return {
    get(key: string): string | null {
      const texts = [fileOf(`${key}.json`), fileOf(`${key}.json.tmp`)].filter((f) => f.exists).map((f) => f.textSync());
      const json = texts.find((t) => {
        try {
          JSON.parse(t);
          return true;
        } catch {
          return false;
        }
      });
      return json ?? texts[0] ?? null;
    },
    set(key: string, value: string) {
      const tmp = fileOf(`${key}.json.tmp`);
      tmp.writeSync(value);
      tmp.moveSync(fileOf(`${key}.json`), { overwrite: true });
    },
  };
}
