import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutOff } from "./cutoff.ts";

const dir = mkdtempSync(join(tmpdir(), "cutoff-"));
afterAll(() => rmSync(dir, { recursive: true }));

/** EBML header (one 3-byte child), then a Segment whose 8-byte size field is `size`. */
const mkv = (size: number[], body: number) =>
  Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x83, 0x42, 0x86, 0x80, 0x18, 0x53, 0x80, 0x67, ...size]),
    Buffer.alloc(body),
  ]);
const check = (b: Buffer) => {
  const f = join(dir, "f.mkv");
  writeFileSync(f, b);
  return cutOff(f);
};

test("a Matroska file shorter than its Segment is cut off; whole, longer, unsized and other files are not", async () => {
  const thousand = [0x01, 0, 0, 0, 0, 0, 0x03, 0xe8];
  expect(await check(mkv(thousand, 999))).toBe(true);
  expect(await check(mkv(thousand, 1000))).toBe(false);
  expect(await check(mkv(thousand, 1001))).toBe(false);
  expect(await check(mkv([0x43, 0xe8], 999))).toBe(true); // the same size in two bytes
  expect(await check(mkv([0x01, 255, 255, 255, 255, 255, 255, 255], 10))).toBe(false);
  expect(await check(Buffer.from("....ftypisom, an MP4 named .mkv"))).toBe(false);
  expect(await check(Buffer.alloc(0))).toBe(false);
  expect(await check(mkv(thousand, 0).subarray(0, 14))).toBe(false); // ends inside the size: the probe fails on it
});

test("a file of the full size whose end was never written is cut off", async () => {
  const size = [0x01, 0, 0, 0, 0, 0x03, 0, 0]; // 196,608 bytes
  const b = mkv(size, 196_608);
  expect(await check(b)).toBe(true);
  b[b.length - 1] = 1;
  expect(await check(b)).toBe(false);
});
