// Packages dist/web as two webOS .ipks (LG's advice, "App Resolution"): dist/ for Ultra HD models (1920x1080) and
// dist/fullhd/ for Full HD models, whose apps get a 1280x720 window (`fitScreen` in @catodi/ui-tv). Same id and
// version; only appinfo.json's resolution differs. Stages dist/webos (the build, appinfo.json, icons), then runs LG's
// ares-package. Install it once with `npm i -g @webos-tools/cli` (the webOS CLI, from LG's public docs); the CI
// image (W0.11) carries it. Install on a TV in Developer Mode: `ares-install -d <device> dist/tv.catodi.app_*.ipk`.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = import.meta.dir;
const stage = join(dir, "dist/webos");
const info = JSON.parse(readFileSync(join(dir, "webos/appinfo.json"), "utf8"));

if (!Bun.which("ares-package")) {
  console.error("ares-package not found: npm i -g @webos-tools/cli, then run this again.");
  process.exit(1);
}
// Ultra HD last: its stage stays in dist/webos.
for (const [resolution, out] of [
  ["1280x720", "dist/fullhd"],
  ["1920x1080", "dist"],
] as const) {
  rmSync(stage, { recursive: true, force: true });
  cpSync(join(dir, "dist/web"), stage, { recursive: true });
  cpSync(join(dir, "webos"), stage, { recursive: true });
  writeFileSync(join(stage, "appinfo.json"), `${JSON.stringify({ ...info, resolution }, null, 2)}\n`);
  const r = Bun.spawnSync(["ares-package", stage, "-o", join(dir, out), "--no-minify"], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (r.exitCode !== 0) process.exit(r.exitCode ?? 1);
}
