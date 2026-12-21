import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { pieces } from "./index.ts";
import { resetDb } from "./reset.ts";

const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const dir = mkdtempSync(join(tmpdir(), "catodi-dev-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("dev starts only the pieces this checkout has", () => {
  expect(pieces(dir)).toEqual([]);
  mkdirSync(join(dir, "servers/catodi"), { recursive: true });
  writeFileSync(join(dir, "servers/catodi/package.json"), JSON.stringify({ scripts: { dev: "bun --watch x.ts" } }));
  mkdirSync(join(dir, "workers/transcode"), { recursive: true });
  writeFileSync(join(dir, "workers/transcode/package.json"), JSON.stringify({ scripts: {} }));
  mkdirSync(join(dir, "tools/fake-arr"), { recursive: true });
  writeFileSync(join(dir, "tools/fake-arr/serve.ts"), "");
  expect(pieces(dir).map((p) => p.name)).toEqual(["server", "radarr", "sonarr"]);
  mkdirSync(join(dir, "servers/requests"), { recursive: true });
  writeFileSync(join(dir, "servers/requests/main.ts"), "");
  expect(pieces(dir).map((p) => p.name)).toEqual(["server", "radarr", "sonarr", "requests"]);
});

test("db:reset empties the current schema and leaves others alone", async () => {
  const name = `dev_reset_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const admin = postgres(URL, { max: 1, onnotice: () => {} });
  try {
    await admin.unsafe(`CREATE SCHEMA "${name}"; CREATE TABLE "${name}".t (x int); INSERT INTO "${name}".t VALUES (1)`);
    const url = `${URL}?options=${encodeURIComponent(`-c search_path=${name}`)}`;
    expect(await resetDb(url)).toBe(name);
    const tables = await admin`select 1 from information_schema.tables where table_schema = ${name}`;
    expect(tables).toHaveLength(0);
  } finally {
    await admin.unsafe(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
    await admin.end();
  }
});
