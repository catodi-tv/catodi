// A database for one test file: its own Postgres schema with the given tables, so test files run in parallel without
// seeing each other's rows. The tables come from the same DDL the server applies at start (core/kernel/db), which is
// the template every test schema is built from.
//   const t = await testDb({ person, session });   afterAll(() => t.drop());
// Uses TEST_DATABASE_URL, by default the shared test Postgres (AGENTS.md §7).
// ponytail: builds each schema from the DDL instead of copying a template schema; copy one when seed rows or a big
// schema make that slow.
import { type Db, openDb } from "@catodi/kernel/db";
import postgres from "postgres";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";

export type TestDb = Db & { schema: string; drop: () => Promise<void> };

export async function testDb(schema: Record<string, unknown>, url = TEST_DATABASE_URL): Promise<TestDb> {
  const name = `test_${process.pid}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const run = async (statement: string) => {
    const admin = postgres(url, { max: 1, onnotice: () => {} });
    try {
      await admin.unsafe(statement);
    } finally {
      await admin.end();
    }
  };
  await run(`CREATE SCHEMA "${name}"`);
  const db = await openDb(url, schema, { searchPath: name, max: 4 });
  return {
    ...db,
    schema: name,
    drop: async () => {
      await db.close(); // first: a background query still running would deadlock with the drop
      await run(`DROP SCHEMA "${name}" CASCADE`);
    },
  };
}
