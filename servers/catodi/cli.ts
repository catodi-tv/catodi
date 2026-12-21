// The host's ways in when nobody can reach the admin pages:
// - `bun cli.ts agent-token create <name> [scope,…] | revoke <ag_…|name> | list`: agent tokens (core/mcp spec).
//   Tokens belong to the first admin; scopes are capped by that admin's role like on the page. The token is printed
//   once; only its hash is stored.
// - `bun cli.ts password-mode everyone`: password sign-in back on after `blocked` (auth spec §4), written straight
//   into the database as `system`, with its activity row.
// - `bun cli.js export [file|-]`, `import <file> [--dry-run]`, `restore <file>`: the household bundle and the nightly
//   pg_dump (core/backup spec). Export writes into the backup folder by default; import and restore need a fresh
//   database.
// - `bun cli.js import --merge <file> [--dry-run] [--map /old=/new]…`: merges a user-state file from another server
//   into this one while it is in use (core/backup merge-spec.md).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createAccess } from "@catodi/access";
import { createAudit } from "@catodi/audit";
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
import { AGENT_SCOPES, type AgentScope, DATABASE_URL, registry } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createMcpStore } from "@catodi/mcp";
import { passwordModeCmd } from "@catodi/settings";
import { createTokenbox, loadKey } from "@catodi/tokenbox";
import { MODULES } from "./app.ts";

const CLI_DAYS = 365;

export async function agentToken(args: string[], databaseUrl: string, out: (line: string) => void): Promise<number> {
  const [cmd, name = "", scopes = "admin.read"] = args;
  if (!["create", "revoke", "list"].includes(cmd ?? "")) {
    out(`usage: agent-token create <name> [scopes, default admin.read; any of ${AGENT_SCOPES.join(",")}]`);
    out("       agent-token revoke <ag_…|name> | agent-token list");
    out("       password-mode everyone");
    out("       export [file|-] | import <bundle.json> [--dry-run] | restore <file.json|file.dump>");
    out("       import --merge <user-state.json> [--dry-run] [--map /old/folder=/new/folder]…");
    return 1;
  }
  const wanted = scopes.split(",");
  if (cmd === "create" && wanted.some((s) => !(AGENT_SCOPES as readonly string[]).includes(s)))
    throw new Error(`scopes must be some of: ${AGENT_SCOPES.join(", ")}`);
  const db = await openDb(databaseUrl, registry(MODULES).schema, {
    max: 1,
    migrations: process.env.CATODI_MIGRATIONS || undefined,
  });
  try {
    const audit = createAudit({ db });
    const access = createAccess({ db, audit });
    // The CLI never touches approvals, the only users of the tokenbox.
    const tokenbox = { seal: () => "", open: () => undefined };
    const store = createMcpStore({ db, access, audit, tokenbox });
    if (cmd === "create") {
      const [owner] = (await access.admins()).sort();
      if (!owner) throw new Error("there is no admin yet: finish setup first");
      const made = await store.create(
        owner,
        { name, scopes: wanted as AgentScope[], expiresInDays: CLI_DAYS },
        "system",
      );
      out(made.token);
      return 0;
    }
    const all = await store.list(null);
    if (cmd === "list") {
      for (const t of all) out(`${t.id}\t${t.name}\t${t.scopes.join(",")}\t${t.expiresAt.toISOString()}`);
      return 0;
    }
    const hits = all.filter((t) => t.id === name || t.name === name);
    for (const t of hits) await store.revoke(t.id, "system");
    out(hits.length ? `revoked ${hits.length}` : `no token named ${name}`);
    return hits.length ? 0 : 1;
  } finally {
    await db.close();
  }
}

const secretSettings = () =>
  registry(MODULES)
    .settings.filter((s) => s.secret)
    .map((s) => s.key);

/** `export [file|-]`: the household bundle; by default into the backup folder, `-` for stdout. */
export async function exportCmd(
  args: string[],
  databaseUrl: string,
  out: (line: string) => void,
  now = Date.now,
): Promise<number> {
  const schema = registry(MODULES).schema;
  const db = await openDb(databaseUrl, schema, { max: 1, migrations: process.env.CATODI_MIGRATIONS || undefined });
  try {
    const bundle = await exportBundle(db.sql, schema, { secretSettings: secretSettings(), now });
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

/** `import <file> [--dry-run]`: reads a bundle into a fresh database, or only reports what it would do. */
export async function importCmd(
  args: string[],
  databaseUrl: string,
  env: Record<string, string | undefined>,
  out: (line: string) => void,
): Promise<number> {
  if (args.includes("--merge")) return mergeCmd(args, databaseUrl, registry(MODULES).schema, out);
  const file = args.find((a) => !a.startsWith("--"));
  const dryRun = args.includes("--dry-run");
  if (!file || args.some((a) => a.startsWith("--") && a !== "--dry-run")) {
    out("usage: import <bundle.json> [--dry-run]");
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
    const report = await importBundle(db.sql, schema, bundle, { dryRun, tokenbox });
    for (const line of reportLines(report)) out(line);
    if (!dryRun) out("Restart the server to load it: docker compose restart catodi");
    return 0;
  } catch (e) {
    if (!(e instanceof BundleError)) throw e;
    out(`Refused: ${e.message}`);
    return 1;
  } finally {
    await db.close();
  }
}

/** `restore <file>`: puts a nightly `.dump` or a `.json` bundle back (core/backup spec "Restore"). */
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
      stop: "docker compose stop catodi",
      start: "docker compose up -d catodi",
      // Its hint to restart a running server does not fit here.
      importFile: (file, url) => importCmd([file], url, env, (l) => l.startsWith("Restart ") || out(l)),
    },
    out,
  );

if (import.meta.main) {
  process.env.CATODI_MIGRATIONS ??= join(import.meta.dir, "migrations"); // tests leave it unset: tables from the schema
  const [area, ...rest] = process.argv.slice(2);
  const url = process.env.DATABASE_URL || (DATABASE_URL.default ?? "");
  try {
    if (area === "password-mode")
      process.exit(await passwordModeCmd(rest, url, registry(MODULES), "catodi", console.log));
    if (area === "export") process.exit(await exportCmd(rest, url, console.log));
    if (area === "import") process.exit(await importCmd(rest, url, process.env, console.log));
    if (area === "restore") process.exit(await restoreCmd(rest, url, process.env, console.log));
    process.exit(await agentToken(area === "agent-token" ? rest : [], url, console.log));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
