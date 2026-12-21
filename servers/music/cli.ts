// The host's way to move Catodi Music's household data (core/backup spec, products/music/admin/spec.md):
// - `bun cli.js export [file|-]`: the household bundle (people, profiles, settings, libraries, favourites, playlists,
//   play history); by default into the backup folder, `-` for stdout.
// - `bun cli.js import <file> [--dry-run]`: reads a bundle into a fresh database, or only prints the report.
// - `bun cli.js import --merge <file> [--dry-run] [--map /old=/new]…`: merges a user-state file from another server
//   into this one while it is in use (core/backup merge-spec.md).
// - `bun cli.js password-mode everyone`: password sign-in back on after `blocked` (auth spec §4).
// - `bun cli.js restore <file>`: puts a nightly `.dump` or a `.json` bundle back (core/backup spec "Restore").
// ponytail: a copy of servers/catodi/cli.ts's export and import bound to Music's modules (INFRA-5 in docs/handoff.md: one shared
// helper in core/backup taking the module list).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BACKUP_FOLDER,
  BundleError,
  exportBundle,
  importBundle,
  mergeCmd,
  readBundle,
  reportLines,
  restoreCmd as restore,
  stampOf,
  writeAtomic,
} from "@catodi/backup";
import { DATABASE_URL, registry } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { passwordModeCmd } from "@catodi/settings";
import { createTokenbox, loadKey } from "@catodi/tokenbox";
import { MODULES } from "./app.ts";

const USAGE =
  "usage: export [file|-] | import <bundle.json> [--dry-run] | import --merge <user-state.json> [--dry-run] [--map /old=/new]… | restore <file.json|file.dump> | password-mode everyone";

export async function exportCmd(args: string[], databaseUrl: string, out: (line: string) => void, now = Date.now) {
  const reg = registry(MODULES);
  const db = await openDb(databaseUrl, reg.schema, { max: 1, migrations: process.env.CATODI_MIGRATIONS || undefined });
  try {
    const secretSettings = reg.settings.filter((s) => s.secret).map((s) => s.key);
    const bundle = await exportBundle(db.sql, reg.schema, { secretSettings, now });
    const body = JSON.stringify(bundle);
    if (args[0] === "-") {
      out(body);
      return 0;
    }
    let file = args[0];
    if (!file) {
      const [row] = await db.sql<{ value: string }[]>`SELECT value FROM setting WHERE key = ${BACKUP_FOLDER.key}`;
      file = join(row?.value ?? (BACKUP_FOLDER.default as string), `${stampOf(now())}.json`);
    }
    writeAtomic(file, body);
    const n = Object.values(bundle.tables).reduce((a, r) => a + r.length, 0);
    out(`Wrote ${file}: ${bundle.tables.person?.length ?? 0} people, ${n} rows.`);
    return 0;
  } finally {
    await db.close();
  }
}

export async function importCmd(
  args: string[],
  databaseUrl: string,
  env: Record<string, string | undefined>,
  out: (line: string) => void,
) {
  if (args.includes("--merge")) return mergeCmd(args, databaseUrl, registry(MODULES).schema, out);
  const file = args.find((a) => !a.startsWith("--"));
  const dryRun = args.includes("--dry-run");
  if (!file || args.some((a) => a.startsWith("--") && a !== "--dry-run")) {
    out(USAGE);
    return 1;
  }
  const schema = registry(MODULES).schema;
  let bundle: ReturnType<typeof readBundle>;
  try {
    bundle = readBundle(JSON.parse(readFileSync(file, "utf8")), schema);
  } catch (e) {
    out(e instanceof SyntaxError ? `${file} is not JSON` : (e as Error).message);
    return 1;
  }
  const db = await openDb(databaseUrl, schema, { max: 1, migrations: process.env.CATODI_MIGRATIONS || undefined });
  try {
    const tokenbox = createTokenbox(loadKey(join(env.CATODI_DATA ?? "/data", "tokenbox.key")));
    for (const line of reportLines(await importBundle(db.sql, schema, bundle, { dryRun, tokenbox }))) out(line);
    if (!dryRun) out("Restart the server to load it: docker compose restart catodi-music");
    return 0;
  } catch (e) {
    if (!(e instanceof BundleError)) throw e;
    out(`Refused: ${e.message}`);
    return 1;
  } finally {
    await db.close();
  }
}

export const restoreCmd = (
  args: string[],
  databaseUrl: string,
  env: Record<string, string | undefined>,
  out: (line: string) => void,
) =>
  restore(
    args,
    databaseUrl,
    {
      stop: "docker compose -f compose.music.yaml stop catodi-music",
      start: "docker compose -f compose.music.yaml up -d catodi-music",
      // Its hint to restart a running server does not fit here.
      importFile: (file, url) => importCmd([file], url, env, (l) => l.startsWith("Restart ") || out(l)),
    },
    out,
  );

if (import.meta.main) {
  process.env.CATODI_MIGRATIONS ??= join(import.meta.dir, "migrations"); // tests leave it unset: tables from the schema
  const [cmd, ...rest] = process.argv.slice(2);
  // Music's own database by default (app.ts).
  const url =
    process.env.DATABASE_URL || (registry(MODULES).env.find((e) => e.name === DATABASE_URL.name)?.default ?? "");
  try {
    if (cmd === "export") process.exit(await exportCmd(rest, url, console.log));
    if (cmd === "import") process.exit(await importCmd(rest, url, process.env, console.log));
    if (cmd === "restore") process.exit(await restoreCmd(rest, url, process.env, console.log));
    if (cmd === "password-mode")
      process.exit(await passwordModeCmd(rest, url, registry(MODULES), "catodi-music", console.log));
    console.log(USAGE);
    process.exit(1);
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
