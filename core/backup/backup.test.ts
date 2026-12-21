// core/backup on small stand-in tables with the bundled tables' names (the full round trip on the real schema and
// the test library is servers/catodi/bundle.test.ts): secrets stay behind, parked rows, refusals, the nightly files.
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDb } from "@catodi/testdb";
import { boolean, jsonb, pgEnum, pgTable, primaryKey, smallint, text } from "drizzle-orm/pg-core";
import {
  BundleError,
  createBackup,
  exportBundle,
  importBundle,
  KEEP,
  prune,
  readBundle,
  reportLines,
  shapeOf,
  stampOf,
} from "./index.ts";
import { bundleParked, stateMerge } from "./schema.ts";

const person = pgTable("person", { id: text().primaryKey(), name: text().notNull(), email: text() });
const identity = pgTable("identity", {
  personId: text("person_id")
    .notNull()
    .references(() => person.id, { onDelete: "cascade" }),
  kind: text().notNull(),
  secret: text(),
});
const totp = pgTable("totp", { personId: text("person_id").primaryKey(), secret: text() });
const setting = pgTable("setting", { key: text().primaryKey(), value: jsonb().notNull() });
const idKey = pgTable("id_key", { kind: text().notNull(), key: text().notNull(), id: text().notNull() }, (t) => [
  primaryKey({ columns: [t.kind, t.key] }),
]);
const target = pgTable("request_target", {
  id: text().primaryKey(),
  name: text().notNull(),
  enabled: boolean().notNull(),
  secret: text(),
  hookSecret: text("hook_secret").notNull(),
});
const title = pgTable("title", { id: text().primaryKey() });
const source = pgEnum("collection_source", ["tmdb", "manual"]);
const collection = pgTable("collection", { id: text().primaryKey(), source: source().notNull() });
const entry = pgTable(
  "collection_entry",
  {
    collectionId: text("collection_id")
      .notNull()
      .references(() => collection.id, { onDelete: "cascade" }),
    titleId: text("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    order: smallint().notNull(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.titleId] })],
);
const schema = { person, identity, totp, setting, idKey, target, title, source, collection, entry, bundleParked };
const SECRET = ["mail.password"];
const sealer = { seal: (plain: string, to: string) => `sealed(${to}):${plain.length}` };

const a = await testDb(schema);
const b = await testDb(schema);
const dir = mkdtempSync(join(tmpdir(), "catodi-backup-"));
afterAll(async () => {
  await a.drop();
  await b.drop();
  rmSync(dir, { recursive: true, force: true });
});

await a.db.insert(person).values([
  { id: "us_1", name: "Max", email: "m@example.test" },
  { id: "us_2", name: "Großmutter Hildegard-Wilhelmine", email: null },
]);
await a.db.insert(identity).values({ personId: "us_1", kind: "password", secret: "$argon2id$hash" });
await a.db.insert(totp).values({ personId: "us_1", secret: "v1.sealed" });
await a.db.insert(setting).values([
  { key: "server.id", value: "sv_a" },
  { key: "server.name", value: "Wohnzimmer" },
  { key: "mail.password", value: "v1.sealed" },
]);
await a.db.insert(idKey).values({ kind: "ti", key: "tmdb:movie:1", id: "ti_old" });
await a.db.insert(target).values({ id: "tg_1", name: "Radarr", enabled: true, secret: "v1.key", hookSecret: "v1.h" });
await a.db.insert(title).values([{ id: "ti_old" }, { id: "ti_2" }]);
await a.db.insert(collection).values([
  { id: "co_mine", source: "manual" },
  { id: "co_tmdb", source: "tmdb" },
]);
await a.db.insert(entry).values([
  { collectionId: "co_mine", titleId: "ti_old", order: 0 },
  { collectionId: "co_mine", titleId: "ti_2", order: 1 },
  { collectionId: "co_tmdb", titleId: "ti_2", order: 0 },
]);

const bundle = await exportBundle(a.sql, schema, { secretSettings: SECRET, now: () => Date.UTC(2026, 10, 25) });

test("the bundle leaves secrets, titles and TMDB collections behind and says what stayed", () => {
  expect(Object.keys(bundle.tables)).toEqual([
    "person",
    "identity",
    "setting",
    "id_key",
    "request_target",
    "collection",
    "collection_entry",
  ]);
  expect(bundle.tables.setting?.map((r) => r.key)).toEqual(["server.id", "server.name"]);
  expect(bundle.tables.request_target).toEqual([{ id: "tg_1", name: "Radarr", enabled: true }]);
  expect(bundle.tables.collection).toEqual([{ id: "co_mine", source: "manual" }]);
  expect(bundle.tables.collection_entry).toHaveLength(2);
  expect(bundle.tables.identity?.[0]?.secret).toBe("$argon2id$hash"); // password hashes travel
  expect(bundle.left).toEqual({ totp: 1, targetSecrets: 1, secretSettings: ["mail.password"] });
  expect(bundle.exportedAt).toBe("2026-11-25T00:00:00.000Z");
  expect(JSON.stringify(bundle)).not.toContain("v1.");
});

test("a bundle of another shape or not a bundle at all is refused with what to do", () => {
  expect(() => readBundle({ hello: 1 }, schema)).toThrow(BundleError);
  expect(() => readBundle({ ...bundle, shape: "0000" }, schema)).toThrow(/another shape .*export it again/);
  expect(() => readBundle({ ...bundle, tables: { person: {} } }, schema)).toThrow(/not a list/);
  const { title: _t, ...fewer } = schema;
  expect(shapeOf(fewer)).toBe(shapeOf(schema)); // title is not bundled
  const wider = {
    ...schema,
    person: pgTable("person", { id: text().primaryKey(), name: text().notNull(), email: text(), nick: text() }),
  };
  expect(shapeOf(wider)).not.toBe(shapeOf(schema));
  expect(readBundle(JSON.parse(JSON.stringify(bundle)), schema).shape).toBe(bundle.shape);
});

test("a bundle written before the merge ledger existed imports as if the ledger had no rows", async () => {
  const withLedger = { ...schema, stateMerge };
  expect(shapeOf(withLedger)).toBe(bundle.shape);
  const c = await testDb(withLedger);
  try {
    const old = readBundle(JSON.parse(JSON.stringify(bundle)), withLedger);
    expect(old.tables.state_merge).toBeUndefined();
    const r = await importBundle(c.sql, withLedger, old, { dryRun: false, tokenbox: sealer });
    expect(r.blocked).toBeNull();
    expect(r.counts.state_merge).toBe(0);
    expect(await c.db.select().from(person)).toHaveLength(2);
    expect(await c.db.select().from(stateMerge)).toEqual([]);
  } finally {
    await c.drop();
  }
});

test("a dry run reports and writes nothing; a database with people refuses a real import", async () => {
  const r = await importBundle(a.sql, schema, bundle, { dryRun: true, tokenbox: sealer });
  expect(r.blocked).toMatch(/already has 2 people/);
  expect(r.people).toEqual([
    { name: "Max", email: "m@example.test", signIn: ["password"] },
    { name: "Großmutter Hildegard-Wilhelmine", email: null, signIn: [] },
  ]);
  expect(r.needInvite).toEqual(["Großmutter Hildegard-Wilhelmine"]);
  expect(r.parked).toBe(0);
  expect(reportLines(r).join("\n")).toContain("Refused:");
  await expect(importBundle(a.sql, schema, bundle, { dryRun: false, tokenbox: sealer })).rejects.toThrow(BundleError);

  const dry = await importBundle(b.sql, schema, bundle, { dryRun: true, tokenbox: sealer });
  expect(dry.blocked).toBeNull();
  expect(dry.parked).toBe(2); // no titles yet in the fresh database
  expect(dry.counts.person).toBe(2);
  expect(await b.db.select().from(person)).toEqual([]);
});

test("import into a fresh database: the bundle wins over the boot's settings, targets come back off", async () => {
  await b.db.insert(setting).values({ key: "server.id", value: "sv_fresh" });
  await b.db.insert(idKey).values({ kind: "ti", key: "tmdb:movie:1", id: "ti_new" }); // a scan ran first
  const r = await importBundle(b.sql, schema, bundle, { dryRun: false, tokenbox: sealer });
  expect(r.idConflicts).toBe(1);
  expect(reportLines(r).join("\n")).toContain("a scan ran first");
  expect((await b.db.select().from(person)).map((p) => p.name)).toEqual(["Max", "Großmutter Hildegard-Wilhelmine"]);
  expect((await b.db.select().from(setting)).map((s) => [s.key, s.value]).sort()).toEqual([
    ["server.id", "sv_a"],
    ["server.name", "Wohnzimmer"],
  ]);
  expect(await b.db.select().from(target)).toEqual([
    { id: "tg_1", name: "Radarr", enabled: false, secret: null, hookSecret: "sealed(request_target.hook:tg_1):43" },
  ]);
  expect(await b.db.select().from(totp)).toEqual([]);
  // Entries wait for their titles, then go in with the unpark job.
  expect(await b.db.select().from(entry)).toEqual([]);
  expect(await b.db.select().from(bundleParked)).toHaveLength(2);
  const backup = createBackup({ db: b, schema, secretSettings: SECRET, folder: () => dir, databaseUrl: "" });
  expect(await backup.unpark()).toBe(0);
  await b.db.insert(title).values({ id: "ti_old" });
  expect(await backup.unpark()).toBe(1);
  expect((await b.db.select().from(entry)).map((e) => e.titleId)).toEqual(["ti_old"]);
  expect((await b.db.select().from(bundleParked)).map((p) => (p.row as { title_id: string }).title_id)).toEqual([
    "ti_2",
  ]);
});

test("the nightly backup writes the bundle and the dump side by side and keeps the newest seven", async () => {
  let clock = Date.UTC(2026, 10, 1, 3, 15, 0);
  const dumps: string[] = [];
  const backup = createBackup({
    db: a,
    schema,
    secretSettings: SECRET,
    folder: () => join(dir, "nightly"),
    databaseUrl: "postgres://x/catodi",
    dump: async (url, file) => {
      dumps.push(url);
      writeFileSync(file, "PGDMP");
    },
    now: () => clock,
  });
  const first = (await backup.nightly()) as { bundle: string; dump: string };
  expect(first.bundle).toEndWith("catodi-20261101-031500.json");
  expect(first.dump).toEndWith("catodi-20261101-031500.dump");
  expect(dumps).toEqual(["postgres://x/catodi"]);
  for (let i = 1; i < KEEP + 3; i++) {
    clock += 24 * 3600_000;
    await backup.nightly();
  }
  const { files } = backup.list();
  expect(files).toHaveLength(2 * KEEP);
  expect(files[0]?.name).toBe(`${stampOf(clock)}.json`);
  expect(files.some((f) => f.name === "catodi-20261101-031500.json")).toBe(false);
  expect(readdirSync(join(dir, "nightly")).some((n) => n.endsWith(".part"))).toBe(false);
});

test("a failed dump keeps the bundle, leaves no half file, deletes nothing and does not retry", async () => {
  const folder = join(dir, "failing");
  const backup = createBackup({
    db: a,
    schema,
    secretSettings: SECRET,
    folder: () => folder,
    databaseUrl: "",
    dump: async (_url, file) => {
      writeFileSync(file, "half");
      throw new Error("pg_dump failed: connection refused");
    },
    now: () => Date.UTC(2026, 10, 2),
  });
  const err = (await backup.nightly().catch((e) => e)) as { code: string; retryable: boolean };
  expect(err).toMatchObject({ code: "backup.dump-failed", retryable: false });
  expect(readdirSync(folder)).toEqual(["catodi-20261102-000000.json"]);
});

test("prune counts only Catodi's own backup names and never deletes the newest", () => {
  const folder = join(dir, "prune");
  mkdirSync(folder);
  for (let d = 1; d <= KEEP + 2; d++)
    writeFileSync(join(folder, `catodi-202611${String(d).padStart(2, "0")}-031500.json`), "{}");
  writeFileSync(join(folder, "notes.json"), "mine");
  expect(prune(folder)).toEqual(["catodi-20261102-031500.json", "catodi-20261101-031500.json"]);
  expect(existsSync(join(folder, "notes.json"))).toBe(true);
  expect(existsSync(join(folder, `catodi-202611${String(KEEP + 2).padStart(2, "0")}-031500.json`))).toBe(true);
  expect(prune(join(dir, "missing"))).toEqual([]);
});

test("a weekly schedule skips until the newest backup is older than 6.5 days; backing up now never skips", async () => {
  let clock = Date.UTC(2026, 10, 1, 3, 15, 0);
  const backup = createBackup({
    db: a,
    schema,
    secretSettings: SECRET,
    folder: () => join(dir, "weekly"),
    every: () => "weekly",
    keep: () => 2,
    databaseUrl: "",
    dump: async (_url, file) => writeFileSync(file, "PGDMP"),
    now: () => clock,
  });
  expect(await backup.nightly()).toHaveProperty("bundle");
  clock += 24 * 3600_000;
  expect(await backup.nightly()).toEqual({ skipped: "not-due" });
  expect(await backup.nightly({ force: true })).toHaveProperty("bundle");
  clock += 7 * 24 * 3600_000;
  expect(await backup.nightly()).toHaveProperty("bundle");
  // keep: 2 of each kind stay, the newest first.
  const { files, every, keep } = backup.list();
  expect([every, keep, files.length]).toEqual(["weekly", 2, 4]);
  expect(files.map((f) => f.kind)).toEqual(["bundle", "dump", "bundle", "dump"]);
});

test("a weekly schedule tries again the next day after a failed dump", async () => {
  let clock = Date.UTC(2026, 10, 1, 3, 15, 0);
  let broken = true;
  const backup = createBackup({
    db: a,
    schema,
    secretSettings: SECRET,
    folder: () => join(dir, "weekly-failed"),
    every: () => "weekly",
    databaseUrl: "",
    dump: async (_url, file) => {
      if (broken) throw new Error("pg_dump failed: no space left");
      writeFileSync(file, "PGDMP");
    },
    now: () => clock,
  });
  await expect(backup.nightly()).rejects.toThrow("no space left");
  broken = false;
  clock += 24 * 3600_000;
  expect(await backup.nightly()).toHaveProperty("dump");
});

test("a row without a newer column gets its default; one without a default is refused by name", async () => {
  const play = pgTable("play_state", {
    personId: text("person_id").primaryKey(),
    hidden: boolean().notNull().default(false),
    note: text(),
  });
  const strict = pgTable("play_event", { id: text().primaryKey(), kind: text().notNull() });
  const s = { person, idKey, play, strict, bundleParked };
  const c = await testDb(s);
  try {
    const old = (tables: Record<string, Record<string, unknown>[]>) =>
      ({ format: "catodi-household", shape: shapeOf(s), exportedAt: "", left: bundle.left, tables }) as const;
    const ok = old({ person: [{ id: "us_1", name: "Max" }], play_state: [{ person_id: "us_1" }] });
    const dry = await importBundle(c.sql, s, ok, { dryRun: true, tokenbox: sealer });
    expect(dry.counts).toMatchObject({ person: 1, play_state: 1 });
    await importBundle(c.sql, s, ok, { dryRun: false, tokenbox: sealer });
    expect(await c.db.select().from(play)).toEqual([{ personId: "us_1", hidden: false, note: null }]);

    await c.sql`DELETE FROM person`;
    const bad = old({ person: [{ id: "us_2", name: "Anna" }], play_event: [{ id: "pe_1" }] });
    for (const dryRun of [true, false]) {
      const e = await importBundle(c.sql, s, bad, { dryRun, tokenbox: sealer }).catch((x) => x);
      expect(e).toBeInstanceOf(BundleError);
      expect(e.code).toBe("missing-column");
      expect(e.message).toContain("play_event.kind");
    }
    expect(await c.db.select().from(person)).toEqual([]); // nothing of the refused import stayed
  } finally {
    await c.drop();
  }
});
