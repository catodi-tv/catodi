// Fails when a patched dependency in node_modules does not hold exactly its current patch from patches/.
// Bun re-patches on `bun install`, but a patch-only change leaves bun.lock as it is, so a checkout whose install
// predates the change (and every worktree reflinked from it, tools/wt-link.sh) keeps the old files silently.
// The check applies the patch to a pristine copy of the package and compares it with every store copy
// (node_modules/.bun/<name>@<version>[+peers]) file by file: reverse-applying alone let a copy holding a newer patch
// with extra hunks pass (INFRA-32). The pristine copy comes from bun's cache, else from the registry tarball
// (checked against bun.lock's integrity) kept in node_modules/.cache/pristine. `--fix` removes the stale copies and
// runs `bun install`.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const bunCache = () =>
  process.env.BUN_INSTALL_CACHE_DIR ?? Bun.spawnSync(["bun", "pm", "cache"]).stdout.toString().trim();

/** Unpatched package files: bun's cache entry, else our own copy of the registry tarball. */
async function pristine(root: string, name: string, version: string, cache: string): Promise<string> {
  const hit = join(cache, `${name}@${version}@@@1`);
  if (existsSync(join(hit, "package.json"))) return hit;
  const own = join(root, "node_modules/.cache/pristine", `${name}@${version}`);
  if (existsSync(own)) return own;
  const lock = readFileSync(join(root, "bun.lock"), "utf8");
  const row = lock.split("\n").find((l) => l.includes(`["${name}@${version}", "", `));
  const sri = row?.match(/"(sha512-[^"]+)"\]/)?.[1];
  if (!sri) throw new Error(`no sha512 for ${name}@${version} in bun.lock`);
  const url = `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const tgz = new Uint8Array(await res.arrayBuffer());
  if (`sha512-${createHash("sha512").update(tgz).digest("base64")}` !== sri)
    throw new Error(`${url}: integrity mismatch`);
  mkdirSync(dirname(own), { recursive: true });
  const tmp = mkdtempSync(`${own}.tmp-`); // same filesystem as own, for the rename
  try {
    await Bun.write(join(tmp, "p.tgz"), tgz);
    mkdirSync(join(tmp, "p"));
    const tar = Bun.spawnSync(["tar", "-xzf", join(tmp, "p.tgz"), "-C", join(tmp, "p"), "--strip-components=1"]);
    if (tar.exitCode !== 0) throw new Error(`${url}: ${tar.stderr}`);
    renameSync(join(tmp, "p"), own);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return own;
}

/** Store dirs (relative to root) of patched packages whose files differ from pristine + current patch. */
export async function stalePatches(root: string, cache = bunCache()): Promise<string[]> {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const patched: Record<string, string> = pkg.patchedDependencies ?? {};
  const store = join(root, "node_modules/.bun");
  if (!existsSync(store)) return [];
  const stale: string[] = [];
  for (const [spec, patch] of Object.entries(patched)) {
    const at = spec.lastIndexOf("@");
    const name = spec.slice(0, at);
    const version = spec.slice(at + 1);
    const prefix = `${name.replace("/", "+")}@${version}`;
    const dirs = readdirSync(store).filter((d) => d === prefix || d.startsWith(`${prefix}+`));
    if (!dirs.length) continue;
    const want = mkdtempSync(join(tmpdir(), "patched-"));
    try {
      cpSync(await pristine(root, name, version, cache), want, { recursive: true });
      const apply = Bun.spawnSync(["git", "apply", join(root, patch)], {
        cwd: want,
        // Keep git from treating an enclosing checkout as the repo (paths would then be relative to its top).
        env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(want) },
        stderr: "pipe",
      });
      if (apply.exitCode !== 0) throw new Error(`${patch} does not apply to ${name}@${version}: ${apply.stderr}`);
      for (const dir of dirs) {
        const copy = join(store, dir, "node_modules", name);
        const diff = Bun.spawnSync(["diff", "-rq", "--exclude=.bun-tag-*", want, copy]).stdout.toString();
        // Gradle leaves its build output in the copy's android/ folder after an APK build.
        const build = ["build", ".cxx", ".gradle"].map((d) => `Only in ${copy}/android: ${d}`);
        if (diff.split("\n").some((l) => l && !build.includes(l))) stale.push(join("node_modules/.bun", dir));
      }
    } finally {
      rmSync(want, { recursive: true, force: true });
    }
  }
  return stale;
}

/**
 * Apps that would ship a patch's iOS change without it: Expo links its precompiled xcframework for a module unless the
 * app's package.json lists it under expo.autolinking.buildFromSource, so a patch to the module's ios/ sources never
 * gets compiled (expo-video's error codes were missing from every iOS playback report, Mayday 6 Dec). "<app>: <name>".
 */
export function unbuiltIosPatches(root: string): string[] {
  const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));
  const patched: Record<string, string> = read(join(root, "package.json")).patchedDependencies ?? {};
  const ios = Object.entries(patched)
    .filter(([, patch]) => /^diff --git a\/ios\//m.test(readFileSync(join(root, patch), "utf8")))
    .map(([spec]) => spec.slice(0, spec.lastIndexOf("@")));
  const apps = existsSync(join(root, "apps")) ? readdirSync(join(root, "apps")) : [];
  return apps.flatMap((app) => {
    const f = join(root, "apps", app, "package.json");
    if (!existsSync(f)) return [];
    const pkg = read(f);
    const built: string[] = pkg.expo?.autolinking?.buildFromSource ?? [];
    return ios.filter((n) => pkg.dependencies?.[n] && !built.includes(n)).map((n) => `${app}: ${n}`);
  });
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const unbuilt = unbuiltIosPatches(root);
  if (unbuilt.length) {
    console.error(`✗ iOS patches Expo would replace with its precompiled module:\n  ${unbuilt.join("\n  ")}`);
    console.error(`  fix: list the module in the app's package.json expo.autolinking.buildFromSource`);
    process.exit(1);
  }
  const stale = await stalePatches(root);
  if (stale.length && process.argv.includes("--fix")) {
    for (const d of stale) rmSync(join(root, d), { recursive: true, force: true });
    const install = Bun.spawnSync(["bun", "install", "--frozen-lockfile"], {
      cwd: root,
      stdout: "inherit",
      stderr: "inherit",
    });
    const left = install.exitCode === 0 ? await stalePatches(root) : stale;
    if (left.length) {
      console.error(`✗ still stale after bun install: ${left.join(", ")}`);
      process.exit(1);
    }
  } else if (stale.length) {
    console.error(`✗ patched dependencies older than patches/:\n  ${stale.join("\n  ")}`);
    console.error(`  fix: bun tools/patch-check.ts --fix (removes them, then bun install)`);
    process.exit(1);
  }
}
