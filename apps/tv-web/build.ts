// Builds tv-web into dist/web and gates it: ES2019 syntax and features only (the C1 runs Chromium 79), and at most
// 120 KB of gzipped JS before first paint (architecture §13); hls.js is copied beside it, loaded only on demand. Bun does not lower syntax, so the code is written in
// ES2019 and es-check proves it. A classic IIFE script, because module scripts do not load from file:// on the TV.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { languages, strings } from "@catodi/i18n";
import { c79Problems, chromium79Css } from "./css79.ts";

export const BUDGET_GZ = 120 * 1024;
const dir = import.meta.dir;
const out = join(dir, "dist/web");

rmSync(out, { recursive: true, force: true });
// Only English is bundled: each other language's module becomes an empty object the TV fills from `lang-<l>.js`
// (src/lang.ts) when it needs that language, so about 190 KB of strings leave the first-paint JS.
const LAZY = languages.filter((l) => l !== "en");
const lazyLangs: Bun.BunPlugin = {
  name: "lazy-langs",
  setup(b) {
    b.onLoad({ filter: new RegExp(`/packages/i18n/(${LAZY.join("|")})\\.ts$`) }, (a) => {
      const l = (/(\w+)\.ts$/.exec(a.path) as RegExpExecArray)[1];
      return {
        loader: "js",
        contents: `var o = {}; (window.catodiStrings = window.catodiStrings || {}).${l} = o; export const ${l} = o;`,
      };
    });
  },
};
// Bun's CSS bundler inlines every url() as base64 (about 245 KB of fonts in main.css, parsed before first paint);
// marked external, the fonts stay files beside main.css and load only when text needs them.
const fonts: Bun.BunPlugin = {
  name: "font-files",
  setup(b) {
    b.onResolve({ filter: /\.ttf$/ }, (a) => {
      copyFileSync(join(dirname(a.importer), a.path), join(out, basename(a.path)));
      return { path: basename(a.path), external: true };
    });
  },
};
mkdirSync(out, { recursive: true });
const result = await Bun.build({
  entrypoints: [join(dir, "src/main.tsx")],
  outdir: out,
  target: "browser",
  format: "iife",
  minify: true,
  naming: "[name].[ext]",
  plugins: [lazyLangs, fonts],
  // CATODI_BUILD: the commit the image build passes (servers/catodi/Dockerfile), named in every playback report.
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.CATODI_BUILD": JSON.stringify(process.env.CATODI_BUILD ?? "dev"),
  },
});
if (!result.success) {
  for (const l of result.logs) console.error(l);
  process.exit(1);
}
// Bun's CSS minifier folds top/right/bottom/left into `inset`, which Chromium 79 ignores (it came in 87), so a
// fixed box lost its place on the C1. Expand it back, then refuse CSS the C1 cannot read.
const cssPath = join(out, "main.css");
writeFileSync(cssPath, chromium79Css(readFileSync(cssPath, "utf8")));
const tooNew = c79Problems(readFileSync(cssPath, "utf8"));
if (tooNew.length) {
  console.error(`✗ tv-web: CSS newer than Chromium 79: ${tooNew.join("; ")}`);
  process.exit(1);
}
copyFileSync(join(dir, "src/index.html"), join(out, "index.html"));
for (const l of LAZY)
  writeFileSync(
    join(out, `lang-${l}.js`),
    `Object.assign(window.catodiStrings.${l}, ${JSON.stringify(strings[l])});\n`,
  );
// hls.js (Apache-2.0) for TVs and browsers without native HLS: its own UMD file, loaded by the player only when the
// probe fails (src/play.ts loadScript), so it is outside the first-paint budget. The light build: one muxed
// variant, no alternate audio, subtitles or DRM, which is all a Catodi session hands out.
const HLS = join(dir, "node_modules/hls.js/dist/hls.light.min.js");
copyFileSync(HLS, join(out, "hls.js"));

const esCheck = Bun.spawnSync(
  [
    join(dir, "node_modules/.bin/es-check"),
    "es2019",
    join(out, "main.js"),
    ...LAZY.map((l) => join(out, `lang-${l}.js`)),
    "--checkFeatures",
  ],
  { stdout: "inherit", stderr: "inherit" },
);
if (esCheck.exitCode !== 0) {
  console.error("✗ tv-web: the bundle uses syntax or features newer than ES2019");
  process.exit(1);
}

// Syntax only for hls.js: its one post-2019 feature is a `typeof globalThis` guard in the UMD wrapper.
const hlsCheck = Bun.spawnSync([join(dir, "node_modules/.bin/es-check"), "es2019", join(out, "hls.js")], {
  stdout: "inherit",
  stderr: "inherit",
});
if (hlsCheck.exitCode !== 0) {
  console.error("✗ tv-web: hls.js uses syntax newer than ES2019");
  process.exit(1);
}

const js = result.outputs.filter((o) => o.path.endsWith(".js"));
const gz = js.reduce((n, o) => n + Bun.gzipSync(readFileSync(o.path)).length, 0);
const hlsGz = Bun.gzipSync(readFileSync(join(out, "hls.js"))).length;
console.log(
  `tv-web: ${(gz / 1024).toFixed(1)} KB gzipped JS (budget ${BUDGET_GZ / 1024} KB); hls.js ${(hlsGz / 1024).toFixed(1)} KB, lazy`,
);
if (gz > BUDGET_GZ) {
  console.error("✗ tv-web: over the size budget");
  process.exit(1);
}
