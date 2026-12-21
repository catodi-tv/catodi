// `bun run db:reset -- --yes`: empties the Catodi database (DATABASE_URL, by default the dev Postgres) by dropping
// and recreating its schema with every table and row in it. The next server start builds the schema again.
// The emergency option for a change migrations cannot carry (D25): export, reset, import.
import postgres from "postgres";
import { DEV_DATABASE_URL } from "./index.ts";

export async function resetDb(url: string): Promise<string> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const [row] = await sql<{ schema: string | null }[]>`select current_schema() as schema`;
    const schema = row?.schema;
    if (!schema) throw new Error("the database has no current schema to reset");
    const q = `"${schema.replaceAll('"', '""')}"`;
    await sql.begin(async (tx) => {
      await tx.unsafe(`DROP SCHEMA ${q} CASCADE`);
      await tx.unsafe(`CREATE SCHEMA ${q}`);
    });
    return schema;
  } finally {
    await sql.end();
  }
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL || DEV_DATABASE_URL;
  const where = url.replace(/\/\/[^@]*@/, "//");
  if (!process.argv.includes("--yes")) {
    console.error(`This deletes every Catodi table and row in ${where}. Run again with --yes to do it.`);
    process.exit(1);
  }
  console.log(`reset schema "${await resetDb(url)}" in ${where}`);
}
