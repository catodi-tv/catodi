import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The household compose files (published on docs.catodi.tv) and the sites are public: they name the public registry,
// never the private Gitea (D32). deploy/staging and deploy/demo are private and may.
const root = join(import.meta.dir, "..");
const PRIVATE = "gitea.example.com";

test("public compose files and sites never name the private Gitea", () => {
  const listed = Bun.spawnSync(["git", "ls-files", "sites"], { cwd: root }).stdout.toString().split("\n");
  const files = ["deploy/compose.yaml", "deploy/compose.music.yaml", ...listed.filter(Boolean)];
  const hits = files.filter((f) => readFileSync(join(root, f), "latin1").includes(PRIVATE));
  expect(hits).toEqual([]);
});
