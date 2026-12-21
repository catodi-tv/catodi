// NAS file systems (mergerfs, NFS) report 64-bit unsigned inodes: over Postgres bigint and over a JS number. Staging
// failed every first scan on one (24 Nov 2026); media_file.inode keeps the exact decimal string.
import { afterAll, expect, test } from "bun:test";
import { openDb } from "@catodi/kernel/db";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "./schema.ts";

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `files_inode_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(URL_, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const db = await openDb(URL_, { ...schema }, { searchPath: name, max: 2 });
afterAll(async () => {
  await db.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

test("an inode beyond 2^63 is stored and read back exactly", async () => {
  const inode = "11958953029543078000"; // the one staging's NAS reported
  await db.db.insert(schema.library).values({ id: "lb_1", name: "tv-nas/de", language: "de", createdAt: new Date(0) });
  await db.db.insert(schema.mediaFile).values({
    id: "mf_1",
    libraryId: "lb_1",
    path: "/media/tv-nas/de/a.mkv",
    size: 9790972045,
    mtime: new Date(0),
    dev: 57,
    inode,
    fpQuick: "00",
    addedAt: new Date(0),
    seenAt: new Date(0),
  });
  const [row] = await db.db.select().from(schema.mediaFile).where(eq(schema.mediaFile.id, "mf_1"));
  expect(row?.inode).toBe(inode);
  expect(BigInt(inode) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
});
