// `restore <file>` for both servers (spec "Restore"): the backup goes into a new database next to the current one, and
// the two swap names only once it is complete, so a restore that fails changes nothing.
import { existsSync } from "node:fs";
import postgres from "postgres";

const withDatabase = (url: string, name: string) => {
  const u = new URL(url);
  u.pathname = `/${encodeURIComponent(name)}`;
  return u.href;
};

export async function restoreCmd(
  args: string[],
  databaseUrl: string,
  /** `stop` and `start`: the commands the hints name. `importFile` reads a `.json` bundle. */
  server: { stop: string; start: string; importFile: (file: string, databaseUrl: string) => Promise<number> },
  out: (line: string) => void,
): Promise<number> {
  const [file] = args;
  if (!file || args.length > 1 || !/\.(json|dump)$/.test(file)) {
    out("usage: restore <catodi-….json | catodi-….dump>");
    return 1;
  }
  if (!existsSync(file)) {
    out(`Refused: there is no file ${file}.`);
    return 1;
  }
  const name = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  const next = `${name}_restoring`;
  const before = `${name}_before_restore`;
  const sql = postgres(withDatabase(databaseUrl, "postgres"), { max: 1, onnotice: () => {} });
  try {
    const [used] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = ${name}`;
    if (used?.n) {
      out(`Refused: the server is still running. Stop it first: ${server.stop}`);
      return 1;
    }
    await sql`DROP DATABASE IF EXISTS ${sql(next)}`;
    await sql`CREATE DATABASE ${sql(next)}`;
    let done = false;
    try {
      const url = withDatabase(databaseUrl, next);
      if (file.endsWith(".json")) done = (await server.importFile(file, url)) === 0;
      else {
        const r = await spawn([
          "pg_restore",
          "--no-owner",
          "--exit-on-error",
          "--single-transaction",
          `--dbname=${url}`,
          file,
        ]);
        done = r.code === 0;
        if (!done) out(`pg_restore failed: ${r.err.trim().slice(-500)}`);
      }
    } finally {
      if (!done) await sql`DROP DATABASE IF EXISTS ${sql(next)}`;
    }
    if (!done) {
      out("Nothing was changed.");
      return 1;
    }
    await sql`DROP DATABASE IF EXISTS ${sql(before)}`;
    await sql.begin(async (tx) => {
      await tx`ALTER DATABASE ${tx(name)} RENAME TO ${tx(before)}`;
      await tx`ALTER DATABASE ${tx(next)} RENAME TO ${tx(name)}`;
    });
    out(`Restored ${file}. What it replaced is kept as the database "${before}" until the next restore.`);
    out(`Start the server: ${server.start}`);
    return 0;
  } finally {
    await sql.end();
  }
}

async function spawn(argv: string[]) {
  const p = Bun.spawn(argv, { stdout: "ignore", stderr: "pipe" });
  const err = await new Response(p.stderr).text();
  return { code: await p.exited, err };
}
