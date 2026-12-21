// Writes THIRD-PARTY-NOTICES.md from the installed production dependencies of every workspace.
// `--check` fails instead of writing when the file is stale (a dependency was added without `bun run notices`).
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

type Pkg = {
  name: string;
  version: string;
  license?: string | { type: string };
  repository?: string | { url: string };
  workspaces?: string[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  os?: string[];
  cpu?: string[];
};

const readPkg = (dir: string): Pkg => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

export function workspaceDirs(root: string): string[] {
  const dirs: string[] = [];
  for (const pattern of readPkg(root).workspaces ?? []) {
    for (const rel of new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root, onlyFiles: true })) {
      if (!rel.includes("node_modules")) dirs.push(join(root, dirname(rel)));
    }
  }
  return dirs.sort();
}

// Not npm packages: the native binaries the container images ship. Each image carries their licences and where their source is.
const IMAGE_BINARIES = `## Binaries in the container images

- \`catodi-worker\`: ffmpeg n8.1.3-27-g8dca1586f4 (FFmpeg-Builds autobuild-2026-10-31-12-59, linux64-gpl-shared-8.1),
  GPL-3.0, with the libraries linked into it. Licence and where the source is in \`/opt/ffmpeg\` (\`LICENSE.txt\`,
  \`SOURCE.txt\`); its Corresponding Source, stored next to the image by \`deploy/ffmpeg-source.sh\` (GPLv3 §6(d)):
  https://github.com/catodi-tv/catodi/releases/download/ffmpeg-source-n8.1.3-27-g8dca1586f4-linux64-gpl-shared-8.1/
- \`catodi-music\`: FFmpeg 8.1.3 (LGPL-2.1-or-later) and Chromaprint 1.6.0's fpcalc (MIT, parts LGPL-2.1), built from
  the upstream release tarballs. Licences, sources and build commands in \`/usr/local/share/licenses\`.
`;

/** The notices file as it should be for the dependencies installed under `root`. */
/** `images: false` leaves out the image binaries section (a repo that ships none of those images). */
export function renderNotices(root: string, images = true): { body: string; count: number } {
  // Node's lookup: node_modules of this folder, then of each parent up to the repo root. Real paths, so the
  // dependencies of a package in Bun's isolated store (node_modules/.bun/<pkg>/node_modules/) are found next to it.
  const realRoot = realpathSync(root);
  const locate = (name: string, from: string): string | undefined => {
    for (let dir = from; dir.startsWith(realRoot); dir = dirname(dir)) {
      const candidate = basename(dir) === "node_modules" ? join(dir, name) : join(dir, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
      if (dir === realRoot) break;
    }
  };

  const found = new Map<string, { pkg: Pkg; dir: string }>();
  const walk = (deps: Record<string, string> | undefined, from: string, optional = false) => {
    for (const [name, range] of Object.entries(deps ?? {})) {
      if (range.startsWith("workspace:")) continue;
      const dir = locate(name, from);
      if (!dir) {
        if (optional) continue; // optional deps for other platforms are not installed
        throw new Error(`${name} is a dependency but not installed; run bun install`);
      }
      const pkg = readPkg(dir);
      // Platform builds (lightningcss-linux-x64-gnu, …) differ per machine; their parent package is listed.
      if (optional && (pkg.os || pkg.cpu)) continue;
      const key = `${pkg.name}@${pkg.version}`;
      if (found.has(key)) continue;
      found.set(key, { pkg, dir });
      walk(pkg.dependencies, dir);
      walk(pkg.optionalDependencies, dir, true);
    }
  };
  for (const dir of [realRoot, ...workspaceDirs(realRoot)]) {
    const pkg = readPkg(dir);
    walk(pkg.dependencies, dir);
    walk(pkg.optionalDependencies, dir, true);
  }

  const licenseOf = (p: Pkg) => (typeof p.license === "object" ? p.license.type : (p.license ?? "UNKNOWN"));
  const repoOf = (p: Pkg) => (typeof p.repository === "object" ? p.repository.url : p.repository);
  // Deterministic pick: directory order differs between filesystems (the CI runner vs a dev box), so sort, and
  // prefer a LICENSE file over COPYING over NOTICE.
  const LICENSE_FILES = [/^licen[cs]e/i, /^copying/i, /^notice/i];
  const licenseText = (dir: string) => {
    const files = readdirSync(dir).sort();
    const file = LICENSE_FILES.map((re) => files.find((f) => re.test(f))).find(Boolean);
    return file ? readFileSync(join(dir, file), "utf8").trim() : undefined;
  };

  const sections = [...found.keys()].sort().map((key) => {
    const { pkg, dir } = found.get(key) as { pkg: Pkg; dir: string };
    const repo = repoOf(pkg);
    const text = licenseText(dir);
    return [
      `## ${key}`,
      "",
      `License: ${licenseOf(pkg)}${repo ? `  \nSource: ${repo}` : ""}`,
      ...(text ? ["", "```text", text, "```"] : []),
      "",
    ].join("\n");
  });

  const body = [
    "# Third-party notices",
    "",
    "Generated by `bun run notices` from the installed production dependencies. Do not edit by hand.",
    "",
    ...(images ? [IMAGE_BINARIES] : []),
    sections.length ? sections.join("\n") : "No third-party production dependencies yet.\n",
  ].join("\n");
  return { body, count: found.size };
}

/** Writes the file, or with `check` compares it; returns the exit code. */
export function notices(root: string, check: boolean): number {
  const out = join(root, "THIRD-PARTY-NOTICES.md");
  const { body, count } = renderNotices(root);
  if (!check) {
    writeFileSync(out, body);
    console.log(`Wrote THIRD-PARTY-NOTICES.md (${count} packages).`);
    return 0;
  }
  const current = existsSync(out) ? readFileSync(out, "utf8") : "";
  if (current === body) {
    console.log(`THIRD-PARTY-NOTICES.md is up to date (${count} packages).`);
    return 0;
  }
  const heads = (t: string) => new Set(t.split("\n").filter((l) => l.startsWith("## ")));
  const [was, now] = [heads(current), heads(body)];
  const diff = [...now].filter((h) => !was.has(h)).map((h) => `+ ${h.slice(3)}`);
  diff.push(...[...was].filter((h) => !now.has(h)).map((h) => `- ${h.slice(3)}`));
  console.error("THIRD-PARTY-NOTICES.md is stale: run `bun run notices` and commit the result.");
  console.error(diff.length ? diff.join("\n") : "Same packages; a licence text or source line differs.");
  return 1;
}

if (import.meta.main) process.exit(notices(resolve(import.meta.dir, ".."), process.argv.includes("--check")));
