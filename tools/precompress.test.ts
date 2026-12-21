import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { precompress } from "./precompress.ts";

const dist = mkdtempSync(join(tmpdir(), "precompress-"));
afterAll(() => rmSync(dist, { recursive: true, force: true }));

test("big text files get .br and .gz that round-trip; small, media and incompressible files get none", () => {
  mkdirSync(join(dist, "_expo/static/js"), { recursive: true });
  const js = "export const a = 'hello world';\n".repeat(200);
  writeFileSync(join(dist, "_expo/static/js/entry.js"), js);
  writeFileSync(join(dist, "index.html"), "<p>tiny</p>");
  writeFileSync(join(dist, "icon.png"), "x".repeat(5000));
  const noise = crypto.getRandomValues(new Uint8Array(4096));
  writeFileSync(join(dist, "noise.wasm"), noise);
  writeFileSync(join(dist, "index.html.br"), "stale");
  precompress(dist);
  const entry = join(dist, "_expo/static/js/entry.js");
  expect(brotliDecompressSync(readFileSync(`${entry}.br`)).toString()).toBe(js);
  expect(gunzipSync(readFileSync(`${entry}.gz`)).toString()).toBe(js);
  for (const f of ["index.html.br", "index.html.gz", "icon.png.gz", "noise.wasm.br", "noise.wasm.gz"])
    expect(existsSync(join(dist, f)), f).toBe(false);
  // A second run (a re-export) replaces the variants instead of compressing them again.
  precompress(dist);
  expect(existsSync(`${entry}.br.gz`)).toBe(false);
});
