import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rangeResponse } from "./range.ts";

const tmp = mkdtempSync(join(tmpdir(), "catodi-range-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const film = join(tmp, "film.mp4");
writeFileSync(
  film,
  Uint8Array.from({ length: 100 }, (_, i) => i),
);

for (const stream of [false, true]) {
  const get = (range?: string, path = film) => rangeResponse(path, range, "video/mp4", stream);
  const name = stream ? "streamed" : "by Bun.file";

  test(`${name}: a-b, a-, -n, past the end, invalid, and no range`, async () => {
    const a = await get("bytes=10-19");
    expect([a.status, a.headers.get("content-range")]).toEqual([206, "bytes 10-19/100"]);
    expect([...(await a.bytes())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    for (const tail of ["bytes=95-", "bytes=-5"]) {
      const t = await get(tail);
      expect(t.headers.get("content-range")).toBe("bytes 95-99/100");
      expect([...(await t.bytes())]).toEqual([95, 96, 97, 98, 99]);
    }
    expect((await get("bytes=90-500")).headers.get("content-length")).toBe("10");
    const past = await get("bytes=100-");
    expect([past.status, past.headers.get("content-range")]).toEqual([416, "bytes */100"]);
    for (const r of [undefined, "bytes=5-2", "bytes=0-1,5-6"]) {
      const whole = await get(r);
      expect([whole.status, whole.headers.get("accept-ranges")]).toEqual([200, "bytes"]);
      expect((await whole.bytes()).byteLength).toBe(100);
    }
  });

  test(`${name}: an empty file is an empty answer, a missing one 404`, async () => {
    const empty = join(tmp, "empty.mp4");
    writeFileSync(empty, "");
    const e = await get(undefined, empty);
    expect([e.status, e.headers.get("content-length"), (await e.bytes()).byteLength]).toEqual([200, "0", 0]);
    expect((await get(undefined, join(tmp, "gone.mp4"))).status).toBe(404);
  });
}

test("a player's answer keeps its length on the wire, GET and HEAD", async () => {
  const s = Bun.serve({ port: 0, fetch: (r) => rangeResponse(film, r.headers.get("range"), "video/mp4") });
  try {
    for (const method of ["GET", "HEAD"])
      expect((await fetch(s.url, { method })).headers.get("content-length")).toBe("100");
    const part = await fetch(s.url, { headers: { range: "bytes=0-9" } });
    expect([part.status, part.headers.get("content-length")]).toEqual([206, "10"]);
  } finally {
    s.stop(true);
  }
});

test.skipIf(process.platform !== "linux")("a streamed answer that is dropped closes its file", async () => {
  const big = join(tmp, "big.mp4");
  writeFileSync(big, new Uint8Array(8 << 20));
  const open = () => readdirSync("/proc/self/fd").length;
  const before = open();
  for (let i = 0; i < 20; i++) {
    const reader = (await rangeResponse(big, "bytes=0-", "video/mp4", true)).body?.getReader();
    expect((await reader?.read())?.value?.byteLength).toBeGreaterThan(0);
    await reader?.cancel();
  }
  await rangeResponse(big, "bytes=0-", "video/mp4", true); // never read (HEAD): opens nothing
  expect(open()).toBeLessThan(before + 5);
});
