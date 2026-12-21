// `bun run check`: typecheck, lint and tests of the root and every workspace, plus the notices check.
// A failing quick step stops the run; failing package steps do not (planSteps, runSteps).
// `bun run check:changed`: the same, limited to what differs from the merge-base with main (committed, staged,
// unstaged and untracked files): the touched workspaces, the workspaces that depend on them, and lint of the
// touched files. A change to a root config file checks everything.
// Each workspace may define the scripts "typecheck" and "test"; a missing script is skipped.
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join, relative, resolve } from "node:path";
import { workspaceDirs } from "./notices.ts";

export type Workspace = { dir: string; name: string; deps: string[]; scripts: Record<string, string> };

/** Root files whose change can break any workspace. */
const ROOT_CONFIG = new Set(["package.json", "bun.lock", "tsconfig.base.json", "tsconfig.json", "biome.json"]);

/** Workspaces to check for the changed files: touched ones plus their dependents; all for a root config change. */
export function pickWorkspaces(changed: string[], all: Workspace[]): Workspace[] {
  if (changed.some((f) => ROOT_CONFIG.has(f))) return all;
  const picked = new Set(all.filter((w) => changed.some((f) => f.startsWith(`${w.dir}/`))).map((w) => w.name));
  for (let grew = true; grew; ) {
    grew = false;
    for (const w of all) {
      if (!picked.has(w.name) && w.deps.some((d) => picked.has(d))) {
        picked.add(w.name);
        grew = true;
      }
    }
  }
  return all.filter((w) => picked.has(w.name));
}

/** Files biome should look at: existing and lintable. */
export const lintable = (files: string[], root: string) =>
  files.filter((f) => /\.(ts|tsx|js|jsx|mjs|json|css)$/.test(f) && existsSync(join(root, f)));

function loadWorkspaces(root: string): Workspace[] {
  return workspaceDirs(root).map((abs) => {
    const pkg = JSON.parse(readFileSync(join(abs, "package.json"), "utf8"));
    const deps = { ...pkg.dependencies, ...pkg.devDependencies } as Record<string, string>;
    return {
      dir: relative(root, abs),
      name: pkg.name,
      deps: Object.keys(deps).filter((d) => deps[d]?.startsWith("workspace:")),
      scripts: pkg.scripts ?? {},
    };
  });
}

const git = (root: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", ...args], { cwd: root });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().split("\n").filter(Boolean);
};

function changedFiles(root: string): string[] {
  const [base] = git(root, "merge-base", "HEAD", "main");
  if (!base) throw new Error("no merge-base with main");
  const files = [...git(root, "diff", "--name-only", base), ...git(root, "ls-files", "--others", "--exclude-standard")];
  return [...new Set(files)].sort();
}

/**
 * PATH with the static ffmpeg 7.0.2 first (`.local/tools` in the checkout, or two up from a worktree in
 * `.worktrees/<branch>`), when it is there: the fixtures and the transcode tests expect that build. Else unchanged.
 */
export function toolsPath(
  root: string,
  path = process.env.PATH ?? "",
  exists: (file: string) => boolean = existsSync,
): string {
  const tools = [resolve(root, ".local/tools"), resolve(root, "../../.local/tools")].find((d) =>
    exists(join(d, "ffmpeg")),
  );
  return tools ? [tools, path].filter(Boolean).join(delimiter) : path;
}

/**
 * Set by the local check (and tools/load-check.sh), never by CI (owner, 28 Nov 2026): tests that inject real
 * slowness run only here, as `test.skipIf(!process.env.CATODI_LOCAL_CHECK)("… [local]", …)`. CI's workflows run the
 * workspaces through deploy/ci.sh, without it. check.test.ts keeps the convention.
 */
export const LOCAL_CHECK_ENV = { CATODI_LOCAL_CHECK: "1" };

const bin = (name: string) => join(resolve(import.meta.dir, ".."), "node_modules/.bin", name);

export type Step = { label: string; cmd: string[]; cwd: string; quick: boolean };

/**
 * The steps in run order: the quick repo-wide ones first (a failure there stops the run), then root tests and the
 * workspaces' typecheck and test scripts (all run, so one run shows every failure). Both modes run every quick step;
 * changed mode only narrows lint to the touched files and the workspaces to the touched ones and their dependents.
 */
export function planSteps(
  root: string,
  changedOnly: boolean,
  changed: string[],
  workspaces: Workspace[],
  rootTests: string[],
): Step[] {
  const quick = (label: string, cmd: string[]): Step => ({ label, cmd, cwd: root, quick: true });
  const steps = [quick("root typecheck", [bin("tsc"), "--noEmit", "-p", "."])];
  if (!changedOnly) steps.push(quick("lint", [bin("biome"), "check", "."]));
  else {
    const files = lintable(changed, root);
    if (files.length) steps.push(quick("lint", [bin("biome"), "check", "--no-errors-on-unmatched", ...files]));
  }
  steps.push(quick("notices", ["bun", "tools/notices.ts", "--check"]));
  steps.push(quick("patches", ["bun", "tools/patch-check.ts"]));
  steps.push(quick("migrations", ["bun", "tools/migration/index.ts", "--check"]));
  if (rootTests.length)
    steps.push({ label: "root tests", cmd: ["bun", "test", ...rootTests], cwd: root, quick: false });
  for (const w of workspaces) {
    for (const script of ["typecheck", "test"]) {
      if (w.scripts[script])
        steps.push({ label: `${w.name} ${script}`, cmd: ["bun", "run", script], cwd: join(root, w.dir), quick: false });
    }
  }
  return steps;
}

/** Runs the steps, printing each failure as it happens; stops at a failed quick step. Returns the failed labels. */
export function runSteps(steps: Step[], run: (step: Step) => boolean): string[] {
  const failed: string[] = [];
  for (const step of steps) {
    if (run(step)) continue;
    failed.push(step.label);
    console.error(`✗ ${step.label} failed${step.quick ? "; stopping before the package steps" : ""}`);
    if (step.quick) break;
  }
  return failed;
}

function main(root: string, changedOnly: boolean): number {
  const all = loadWorkspaces(root);
  const changed = changedOnly ? changedFiles(root) : [];
  const workspaces = changedOnly ? pickWorkspaces(changed, all) : all;
  const rootTests = [...new Bun.Glob("tools/*.test.ts").scanSync({ cwd: root })].sort().map((f) => `./${f}`);
  const steps = planSteps(root, changedOnly, changed, workspaces, rootTests);

  if (changedOnly)
    console.log(`Changed: ${changed.length} files; workspaces: ${workspaces.map((w) => w.name).join(", ") || "none"}`);
  const env = { ...process.env, PATH: toolsPath(root), ...LOCAL_CHECK_ENV };
  const failed = runSteps(steps, ({ label, cmd, cwd }) => {
    console.log(`\n▶ ${label}: ${cmd.join(" ")}`);
    return Bun.spawnSync(cmd, { cwd, env, stdout: "inherit", stderr: "inherit" }).exitCode === 0;
  });
  console.log(failed.length ? `\n✗ failed: ${failed.join(", ")}` : `\n✓ ${steps.length} steps passed`);
  return failed.length ? 1 : 0;
}

if (import.meta.main) process.exit(main(resolve(import.meta.dir, ".."), process.argv.includes("--changed")));
