// `bun run migration [name]`: generates the next SQL migration of each server from the Drizzle schema (drizzle-kit,
// drizzle.config.ts). Builders run it on their own branch; the merge regenerates the later one on a number clash (D25).
// `bun run migration --check`: fails when the Drizzle schema differs from the migrations (part of `bun run check`).
// drizzle-kit cannot see raw `sql` statements in a schema (the text search configurations) or express a rename or a
// destructive change: add that SQL by hand to the generated file, between `--> statement-breakpoint` lines.
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
export const SERVERS = ["catodi", "music"] as const;
const kit = join(ROOT, "node_modules/.bin/drizzle-kit");
export const sqlFiles = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sql")) : []);

export function generate(server: string, out: string, name?: string) {
  const r = Bun.spawnSync([kit, "generate", ...(name ? ["--name", name] : [])], {
    cwd: ROOT,
    env: { ...process.env, SERVER: server, MIGRATIONS_OUT: relative(ROOT, out) }, // drizzle-kit wants it relative to the cwd
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const text = `${r.stdout}${r.stderr}`;
  // drizzle-kit exits 0 even when it fails, so success is what it says.
  return {
    ok: r.exitCode === 0 && /No schema changes|Your SQL migration file/.test(text),
    text,
    changed: !/No schema changes/.test(text),
  };
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const name = process.argv.slice(2).find((a) => !a.startsWith("-"));
  let failed = false;
  for (const server of SERVERS) {
    const dir = join(ROOT, "servers", server, "migrations");
    if (!check) {
      const r = generate(server, dir, name);
      console.log(`${server}: ${r.ok ? (r.changed ? "migration written" : "migrations up to date") : r.text}`);
      failed ||= !r.ok;
      continue;
    }
    const tmp = mkdtempSync(join(tmpdir(), "catodi-migration-"));
    try {
      cpSync(dir, tmp, { recursive: true });
      const r = generate(server, tmp);
      const stale = !r.ok || r.changed;
      if (stale)
        console.error(
          `${server}: the Drizzle schema differs from servers/${server}/migrations; run bun run migration\n${r.ok ? "" : r.text}`,
        );
      failed ||= stale;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  process.exit(failed ? 1 : 0);
}
