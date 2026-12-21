import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { notices, renderNotices } from "./notices.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const json = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value));

function fakeRepo() {
  const root = mkdtempSync(join(tmpdir(), "notices-"));
  roots.push(root);
  json(join(root, "package.json"), { name: "r", version: "0.0.0", workspaces: ["packages/*"] });
  mkdirSync(join(root, "packages/a"), { recursive: true });
  json(join(root, "packages/a/package.json"), { name: "a", version: "0.0.0", dependencies: {} });
  return root;
}

function install(root: string, name: string, deps: Record<string, string> = {}) {
  const dir = join(root, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  json(join(dir, "package.json"), { name, version: "1.0.0", license: "MIT", dependencies: deps });
  writeFileSync(join(dir, "LICENSE"), `licence of ${name}`);
}

const addDep = (root: string, name: string) =>
  json(join(root, "packages/a/package.json"), { name: "a", version: "0.0.0", dependencies: { [name]: "1.0.0" } });

test("an empty tree has an up-to-date notices file after one write", () => {
  const root = fakeRepo();
  expect(notices(root, true)).toBe(1); // no file yet
  expect(notices(root, false)).toBe(0);
  expect(notices(root, true)).toBe(0);
});

test("adding a dependency without regenerating fails the check", () => {
  const root = fakeRepo();
  notices(root, false);
  install(root, "left-pad", { "tiny-dep": "1.0.0" });
  install(root, "tiny-dep");
  addDep(root, "left-pad");
  expect(notices(root, true)).toBe(1);
  notices(root, false);
  expect(notices(root, true)).toBe(0);
  const { body, count } = renderNotices(root);
  expect(count).toBe(2); // transitive dependency included
  expect(body).toContain("## left-pad@1.0.0");
  expect(body).toContain("licence of tiny-dep");
  expect(body).toContain("## Binaries in the container images");
  expect(renderNotices(root, false).body).not.toContain("## Binaries in the container images");
});

test("a dependency that is declared but not installed is an error", () => {
  const root = fakeRepo();
  addDep(root, "missing");
  expect(() => renderNotices(root)).toThrow("run bun install");
});
