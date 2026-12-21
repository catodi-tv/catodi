import { expect, test } from "bun:test";
import { type Delivered, listen, steered } from "./remote.ts";

test("listen passes each command on, sends the answer's since next and retries after a failure", async () => {
  const sinces: number[] = [];
  const got: Delivered[] = [];
  let stale = 0;
  const answers: (() => Promise<{ since: number; commands: Delivered[]; stale?: true }>)[] = [
    () => Promise.resolve({ since: 2, commands: [{ seq: 2, from: "Pixel", command: { action: "pause" } }] }),
    () => Promise.reject(new Error("away")),
    () => Promise.resolve({ since: 2, commands: [], stale: true }),
  ];
  let stop = () => {};
  const done = new Promise<void>((resolve) => {
    stop = listen(
      (since) => {
        sinces.push(since ?? -1);
        const a = answers.shift();
        if (!a) {
          resolve();
          return new Promise(() => {});
        }
        return a();
      },
      (c) => got.push(c),
      1,
      () => stale++,
    );
  });
  await done;
  expect(stale).toBe(1);
  stop();
  // The first wait leaves since out (-1 here).
  expect(sinces).toEqual([-1, 2, 2, 2]);
  expect(got.map((c) => c.command.action)).toEqual(["pause"]);
  expect(steered.on).toBe(true);
});

test("stop aborts the wait in flight", () => {
  let signal: AbortSignal | undefined;
  const stop = listen(
    (_, s) => {
      signal = s;
      return new Promise(() => {});
    },
    () => {},
  );
  expect(signal?.aborted).toBe(false);
  stop();
  expect(signal?.aborted).toBe(true);
});

test("a 401 stops the loop for good and signs out; other failures keep retrying", async () => {
  let waits = 0;
  const signedOut = new Promise<void>((resolve) => {
    listen(
      () => {
        waits++;
        return Promise.reject(Object.assign(new Error("x"), { status: waits === 1 ? 503 : 401 }));
      },
      () => {},
      1,
      undefined,
      resolve,
    );
  });
  await signedOut;
  await new Promise((r) => setTimeout(r, 10));
  expect(waits).toBe(2);
});
