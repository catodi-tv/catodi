// After `expo export -p web` and route-preload (each app's `postexport:web`, run last because route-preload rewrites
// index.html): writes `.br` and `.gz` next to every compressible file of the export, so servers/*/web.ts can send
// them without compressing per request (APP-53: entry + common JS ~2.2 MB raw, ~13 s of a cold load on Fast 3G).
// It lives in the app server, not the proxy: self-hosters run Catodi without ours. Files under 1 KB are skipped,
// and a variant is kept only when it is smaller.
//   bun tools/precompress.ts <dist>
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const COMPRESSIBLE = /\.(js|mjs|css|html|json|webmanifest|svg|map|wasm|txt|xml|ttf|otf)$/;
const MIN_BYTES = 1024;

/** The variants worth keeping for `data`: extension → bytes, only those smaller than the original. */
export function variants(data: Uint8Array): [".br" | ".gz", Uint8Array][] {
  if (data.length < MIN_BYTES) return [];
  const out: [".br" | ".gz", Uint8Array][] = [
    [
      ".br",
      brotliCompressSync(data, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: data.length },
      }),
    ],
    [".gz", gzipSync(data, { level: 9 })],
  ];
  return out.filter(([, v]) => v.length < data.length);
}

/** Precompresses every compressible file under `dir`; stale variants of a re-export are replaced or removed. */
export function precompress(dir: string): { files: number; raw: number; br: number; gz: number } {
  const sum = { files: 0, raw: 0, br: 0, gz: 0 };
  for (const rel of readdirSync(dir, { recursive: true }) as string[]) {
    const path = join(dir, rel);
    if (!COMPRESSIBLE.test(rel) || !statSync(path).isFile()) continue;
    for (const ext of [".br", ".gz"]) rmSync(path + ext, { force: true });
    const data = readFileSync(path);
    const kept = variants(data);
    if (kept.length) sum.files++;
    for (const [ext, v] of kept) {
      writeFileSync(path + ext, v);
      sum.raw += ext === ".br" ? data.length : 0;
      sum[ext === ".br" ? "br" : "gz"] += v.length;
    }
  }
  return sum;
}

if (import.meta.main) {
  const dist = process.argv[2];
  if (!dist) throw new Error("usage: bun tools/precompress.ts <dist>");
  const s = precompress(dist);
  const kb = (n: number) => `${Math.round(n / 1024)} KB`;
  console.log(`precompress: ${s.files} files, ${kb(s.raw)} → br ${kb(s.br)}, gz ${kb(s.gz)} (${dist})`);
}
