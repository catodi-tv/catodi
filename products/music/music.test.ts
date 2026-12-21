import { expect, test } from "bun:test";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { MUSIC_MODULES } from "./index.ts";

test("every module folder is registered once, as music.<folder>, with its own schema file", () => {
  const folders = readdirSync(import.meta.dir).filter(
    (f) => f !== "node_modules" && statSync(join(import.meta.dir, f)).isDirectory(),
  );
  const ids = MUSIC_MODULES.map((m) => m.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.toSorted()).toEqual(folders.map((f) => `music.${f}`).toSorted());
  for (const f of folders) expect(statSync(join(import.meta.dir, f, "schema.ts")).isFile()).toBe(true);
});
