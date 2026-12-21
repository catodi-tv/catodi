import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { LOCAL_CHECK_ENV, pickWorkspaces, planSteps, runSteps, type Step, toolsPath, type Workspace } from "./check.ts";

const ws = (dir: string, name: string, deps: string[] = []): Workspace => ({ dir, name, deps, scripts: {} });
const all = [
  ws("packages/ids", "@catodi/ids"),
  ws("packages/contract", "@catodi/contract", ["@catodi/ids"]),
  ws("packages/client", "@catodi/client", ["@catodi/contract"]),
  ws("packages/lang", "@catodi/lang"),
  ws("packages/id", "@catodi/id"),
];
const names = (changed: string[]) => pickWorkspaces(changed, all).map((w) => w.name);

test("only the touched workspace when nothing depends on it", () => {
  expect(names(["packages/lang/src/x.ts"])).toEqual(["@catodi/lang"]);
});

test("dependents are checked too, transitively", () => {
  expect(names(["packages/ids/index.ts"])).toEqual(["@catodi/ids", "@catodi/contract", "@catodi/client"]);
});

test("a folder name prefix does not count as touching", () => {
  expect(names(["packages/id/a.ts"])).toEqual(["@catodi/id"]);
});

test("docs touch no workspace", () => {
  expect(names(["docs/roadmap.md", "AGENTS.md"])).toEqual([]);
});

test("a root config change checks everything", () => {
  expect(names(["tsconfig.base.json"])).toHaveLength(all.length);
});

const step = (label: string, quick: boolean): Step => ({ label, cmd: [], cwd: "/", quick });
spyOn(console, "error").mockImplementation(() => {}); // runSteps prints each failure; keep the check log clean

test("a failing quick step stops the run before the package steps", () => {
  const ran: string[] = [];
  const steps = [
    step("root typecheck", true),
    step("lint", true),
    step("notices", true),
    step("@catodi/a test", false),
  ];
  const failed = runSteps(steps, (s) => {
    ran.push(s.label);
    return s.label !== "lint";
  });
  expect(failed).toEqual(["lint"]);
  expect(ran).toEqual(["root typecheck", "lint"]);
});

test("a failing package step does not stop the run: every package failure shows", () => {
  const ran: string[] = [];
  const steps = [step("lint", true), step("@catodi/a test", false), step("@catodi/b test", false)];
  const failed = runSteps(steps, (s) => {
    ran.push(s.label);
    return s.label === "lint";
  });
  expect(failed).toEqual(["@catodi/a test", "@catodi/b test"]);
  expect(ran).toEqual(["lint", "@catodi/a test", "@catodi/b test"]);
});

test("changed mode runs every quick step, migrations included, before the package steps", () => {
  const quick = ["root typecheck", "lint", "notices", "patches", "migrations"];
  const w = { ...ws("packages/lang", "@catodi/lang"), scripts: { test: "bun test" } };
  for (const changedOnly of [false, true]) {
    const steps = planSteps(
      resolve(import.meta.dir, ".."),
      changedOnly,
      ["tools/check.ts"],
      [w],
      ["./tools/x.test.ts"],
    );
    expect(steps.filter((s) => s.quick).map((s) => s.label)).toEqual(quick);
    expect(steps.slice(quick.length).map((s) => [s.label, s.quick])).toEqual([
      ["root tests", false],
      ["@catodi/lang test", false],
    ]);
  }
});

test("the .local/tools ffmpeg goes first on PATH, in the checkout or two up from a worktree", () => {
  const at = (dir: string) => (f: string) => f === `${dir}/ffmpeg`;
  expect(toolsPath("/j/catodi", "/usr/bin", at("/j/catodi/.local/tools"))).toBe("/j/catodi/.local/tools:/usr/bin");
  expect(toolsPath("/j/catodi/.worktrees/b", "/usr/bin", at("/j/catodi/.local/tools"))).toBe(
    "/j/catodi/.local/tools:/usr/bin",
  );
  expect(toolsPath("/j/catodi", "/usr/bin", () => false)).toBe("/usr/bin");
});

test("tests that inject real slowness run in the local check only: the marker is set here, never in CI", () => {
  const root = resolve(import.meta.dir, "..");
  const read = (f: string) => readFileSync(join(root, f), "utf8");
  expect(LOCAL_CHECK_ENV).toEqual({ CATODI_LOCAL_CHECK: "1" });
  expect(read("tools/check.ts")).toContain("...LOCAL_CHECK_ENV }");
  expect(read("tools/load-check.sh")).toContain("export CATODI_LOCAL_CHECK=1");
  const ci = ["deploy/ci.sh", ...new Bun.Glob(".github/workflows/*.yml").scanSync({ cwd: root })];
  for (const f of ci) expect([f, read(f).includes("CATODI_LOCAL_CHECK")]).toEqual([f, false]);
  // Every "[local]" test is skipped without the marker (alone or first in the condition): none of them leaks into CI,
  const skip = /skipIf\(!process\.env\.CATODI_LOCAL_CHECK(\)| \|\| )/g;
  for (const f of new Bun.Glob(
    "{core,packages,protocols,servers,workers,connectors,products,apps,tools}/**/*.test.{ts,tsx}",
  ).scanSync({ cwd: root })) {
    if (f.includes("node_modules")) continue;
    const text = read(f);
    const titled = text.match(/\(\s*"[^"]*\[local\]"/g)?.length ?? 0;
    const skipped = text.match(skip)?.length ?? 0;
    expect([f, titled <= skipped]).toEqual([f, true]);
  }
});
