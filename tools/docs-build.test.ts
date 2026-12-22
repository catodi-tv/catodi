import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// docs.catodi.tv is built from the branch `release`; people must never take the docs of main for it.
test("only the docs of a release come without the not-released note", () => {
  const dir = mkdtempSync(join(tmpdir(), "docs-build-"));
  try {
    cpSync(join(import.meta.dir, "../sites/docs.catodi.tv"), dir, { recursive: true, dereference: true });
    const noted = (branch: string) => {
      const { exitCode } = Bun.spawnSync(["sh", "build.sh"], {
        cwd: dir,
        env: { ...process.env, CF_PAGES_BRANCH: branch },
      });
      expect(exitCode).toBe(0);
      const pages = readdirSync(join(dir, "dist"), { recursive: true }).filter((f) =>
        /\.(html|md)$|llms\.txt$/.test(`${f}`),
      );
      expect(pages.length).toBeGreaterThan(20);
      return pages.map((f) => readFileSync(join(dir, "dist", `${f}`), "utf8").includes("not released yet"));
    };
    expect(new Set(noted("release"))).toEqual(new Set([false]));
    expect(new Set(noted("main"))).toEqual(new Set([true]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
