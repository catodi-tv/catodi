import { expect, test } from "bun:test";
import { streamFault } from "./stream-fault.ts";

const answer = (status: number) => async () => ({ status, body: null });

test("MUS-12: an unreachable stream or a server fault is the network's, not the file's", async () => {
  expect(
    await streamFault("http://x/s/a/t/1", async () => {
      throw new TypeError("Failed to fetch");
    }),
  ).toBe("network");
  expect(await streamFault("http://x/s/a/t/1", answer(502))).toBe("network");
  expect(await streamFault("http://x/s/a/t/1", answer(503))).toBe("network");
  expect(await streamFault("http://x/s/a/t/1", answer(429))).toBe("network");
});

test("MUS-12: a stream that answers is the file's fault (it played, or the server refused it)", async () => {
  expect(await streamFault("http://x/s/a/t/1", answer(206))).toBe("file");
  expect(await streamFault("http://x/s/a/t/1", answer(200))).toBe("file");
  expect(await streamFault("http://x/s/a/t/1", answer(404))).toBe("file");
});

test("MUS-12: a stream that never answers counts as out of reach once the probe gives up", async () => {
  const hang = (_: string, init: RequestInit) =>
    new Promise<never>((_, fail) => init.signal?.addEventListener("abort", () => fail(new Error("aborted"))));
  expect(await streamFault("http://x/s/a/t/1", hang, 5)).toBe("network");
});

test("MUS-12: the probe asks for one byte only and lets go of the body", async () => {
  let range = "";
  let cancelled = false;
  await streamFault("http://x/s/a/t/1", async (_, init) => {
    range = (init.headers as Record<string, string>).Range ?? "";
    return {
      status: 206,
      body: {
        cancel: async () => {
          cancelled = true;
        },
      },
    };
  });
  expect(range).toBe("bytes=0-0");
  expect(cancelled).toBe(true);
});
