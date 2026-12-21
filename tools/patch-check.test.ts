import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stalePatches, unbuiltIosPatches } from "./patch-check.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const patch = (line: string) =>
  `diff --git a/index.js b/index.js\n--- a/index.js\n+++ b/index.js\n@@ -1 +1,2 @@\n+${line}\n one\n`;

function repo(installed: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "patch-check-"));
  roots.push(root);
  mkdirSync(join(root, "patches"));
  writeFileSync(join(root, "patches/p.patch"), patch("// new"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "r", patchedDependencies: { "@s/pkg@1.0.0": "patches/p.patch" } }),
  );
  const pristine = join(root, "cache/@s/pkg@1.0.0@@@1");
  mkdirSync(pristine, { recursive: true });
  writeFileSync(join(pristine, "package.json"), "{}");
  writeFileSync(join(pristine, "index.js"), "one\n");
  for (const [dir, body] of Object.entries(installed)) {
    const d = join(root, "node_modules/.bun", dir, "node_modules/@s/pkg");
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "package.json"), "{}");
    writeFileSync(join(d, "index.js"), body);
  }
  return root;
}

test("a store copy patched with the current patch passes, an old, newer or unpatched one is stale", async () => {
  const root = repo({
    "@s+pkg@1.0.0+aaaa": "// new\none\n",
    "@s+pkg@1.0.0+bbbb": "// old\none\n",
    "@s+pkg@1.0.0+cccc": "// new\none\n// newer patch's extra hunk\n", // INFRA-32: reverse-applying passed this
    "@s+pkg@1.0.0": "one\n",
    "@s+pkg@1.0.10": "one\n",
  });
  expect((await stalePatches(root, join(root, "cache"))).sort()).toEqual([
    "node_modules/.bun/@s+pkg@1.0.0",
    "node_modules/.bun/@s+pkg@1.0.0+bbbb",
    "node_modules/.bun/@s+pkg@1.0.0+cccc",
  ]);
});

test("bun's tag file and Gradle's build output in the copy do not count", async () => {
  const root = repo({ "@s+pkg@1.0.0+aaaa": "// new\none\n" });
  const copy = join(root, "node_modules/.bun/@s+pkg@1.0.0+aaaa/node_modules/@s/pkg");
  writeFileSync(join(copy, ".bun-tag-123"), "");
  mkdirSync(join(root, "cache/@s/pkg@1.0.0@@@1/android"));
  mkdirSync(join(copy, "android/build"), { recursive: true });
  expect(await stalePatches(root, join(root, "cache"))).toEqual([]);
  writeFileSync(join(copy, "extra.js"), ""); // a file the patch does not add
  expect(await stalePatches(root, join(root, "cache"))).toEqual(["node_modules/.bun/@s+pkg@1.0.0+aaaa"]);
});

test("no node_modules: nothing to check", async () => {
  expect(await stalePatches(repo({}), "/nonexistent")).toEqual([]);
});

test("a patch to a module's ios/ sources needs buildFromSource in every app using it (Expo's precompiled module)", () => {
  const root = repo({});
  writeFileSync(join(root, "patches/p.patch"), patch("// new").replaceAll("index.js", "ios/Player.swift"));
  const app = (name: string, pkg: object) => {
    mkdirSync(join(root, "apps", name), { recursive: true });
    writeFileSync(join(root, "apps", name, "package.json"), JSON.stringify(pkg));
  };
  app("video", { dependencies: { "@s/pkg": "1.0.0" } });
  app("music", { dependencies: { "@s/pkg": "1.0.0" }, expo: { autolinking: { buildFromSource: ["@s/pkg"] } } });
  app("web", { dependencies: {} });
  expect(unbuiltIosPatches(root)).toEqual(["video: @s/pkg"]);
  writeFileSync(join(root, "patches/p.patch"), patch("// new")); // a JS-only patch needs nothing
  expect(unbuiltIosPatches(root)).toEqual([]);
});
