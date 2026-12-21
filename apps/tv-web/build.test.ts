import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { strings } from "@catodi/i18n";

// The build is the gate (ES2019 + size budget), so `bun run check` runs it too, not only CI.
test("the bundle builds, passes es-check and fits the budget; hls.js stays a lazy file beside it", () => {
  const r = Bun.spawnSync(["bun", "build.ts"], { cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" });
  expect(r.stderr.toString() + r.stdout.toString()).toContain("gzipped JS");
  expect(r.exitCode).toBe(0);
  const out = join(import.meta.dir, "dist/web");
  expect(existsSync(join(out, "hls.js"))).toBe(true);
  expect(readFileSync(join(out, "hls.js"), "utf8")).toContain("hlsFragLoading");
  expect(readFileSync(join(out, "main.js"), "utf8")).not.toContain("hlsFragLoading");
}, 30_000);

// TV-5: a focusable that eases back after losing focus made Chromium 79 give everything painted after it its own layer
// (about 200 on the C1's Home, every key); only the focused element animates, painted above its row.
test("only the focused element animates, painted above its neighbours", () => {
  const css = readFileSync(join(import.meta.dir, "dist/web/main.css"), "utf8");
  expect(css).toContain("[data-focusable]:not(:focus),[data-focusable]:not(:focus) *{transition:none!important}");
  expect(css).toContain("[data-focusable]:focus{z-index:1}");
});

// W7.6: only English in main.js, the other languages as lang-<l>.js; the fonts as files, not base64 in main.css.
test("the other languages and the fonts are files beside the bundle, not inside it", () => {
  const out = join(import.meta.dir, "dist/web");
  const js = readFileSync(join(out, "main.js"), "utf8");
  expect(js).toContain(strings.en.serverChecking);
  for (const l of ["de", "it", "fr", "es"] as const) {
    expect(js).not.toContain(strings[l].serverChecking);
    const file = readFileSync(join(out, `lang-${l}.js`), "utf8");
    expect(file).toStartWith(`Object.assign(window.catodiStrings.${l}, {`);
    expect(file).toContain(JSON.stringify(strings[l].serverChecking));
  }
  const css = readFileSync(join(out, "main.css"), "utf8");
  expect(css).not.toContain("data:font");
  const fonts = [...css.matchAll(/url\(([^)"]+\.ttf)\)/g)].map((m) => m[1] as string);
  expect(fonts).toHaveLength(4);
  for (const f of fonts) expect(statSync(join(out, f)).size).toBeGreaterThan(10_000);
});

// LG's appinfo.json reference: icon 80x80, largeIcon 130x130, splashBackground 1920x1080 PNG (bgImage and bgColor
// only work on webOS TV 1.x and 2.x; the C1 runs webOS 6).
test("the webOS appinfo names images that exist at LG's sizes", () => {
  const dir = join(import.meta.dir, "webos");
  const info = JSON.parse(readFileSync(join(dir, "appinfo.json"), "utf8"));
  const size = (f: string) => {
    const b = readFileSync(join(dir, f));
    expect([...b.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]); // "PNG"
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  };
  expect(size(info.icon)).toEqual([80, 80]);
  expect(size(info.largeIcon)).toEqual([130, 130]);
  expect(size(info.splashBackground)).toEqual([1920, 1080]);
  expect(info.bgImage).toBeUndefined();
});

// "About this TV" shows package.json's version; the store and the TV's app list show appinfo.json's.
test("the webOS package has the version the app shows", () => {
  const version = (file: string) => JSON.parse(readFileSync(join(import.meta.dir, file), "utf8")).version;
  expect(version("webos/appinfo.json")).toBe(version("package.json"));
});
