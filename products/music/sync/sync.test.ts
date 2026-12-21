// music.sync on a real Postgres schema: offline plays land once after a resend, hidden tracks are rejected for good,
// taste changes go through music.taste's rule exactly once, and a batch with taste waits while that rule is missing.
import { afterAll, expect, test } from "bun:test";
import { person } from "@catodi/identity";
import { createLogger, Problem } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { testDb } from "@catodi/testdb";
import { createQueue } from "../queue/queue.ts";
import { musicPlay, musicQueue } from "../queue/schema.ts";
import { ME_PROFILE, me, profileRow } from "../stream/testing.ts";
import { PEOPLE_TABLES as profileTables } from "../taste/testkit.ts";
import { musicSyncReceipt } from "./schema.ts";
import { createSync } from "./sync.ts";

const db = await testDb({ ...profileTables, event, musicQueue, musicPlay, musicSyncReceipt });
afterAll(() => db.drop());
const clock = Date.parse("2026-11-24T20:00:00Z");
const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
await db.db.insert(person).values({ id: ANN, name: "Anna", language: "de", createdAt: new Date(clock) });
await db.db.insert(profileTables.profile).values(profileRow(ANN));
const queue = createQueue({
  db,
  events: createEvents({ db, log: createLogger("error", () => {}) }),
  profiles: async () => [{ id: ME_PROFILE, name: "Anna" }],
  devices: async () => [],
  tracks: async (ids) => ids.filter((t) => t !== "tr_hiddenhiddenhidd").map((id) => ({ id })),
  now: () => clock,
});
const sync = createSync({ db, play: (m, id, p) => queue.play(m, id, p), now: () => clock });
const anna = me(ANN);
const at = new Date(clock - 3600_000).toISOString();
const play = (n: number, trackId = "tr_aaaaaaaaaaaaaaaa") => ({
  kind: "play" as const,
  opId: `op-play-${n}`,
  at,
  id: `play-0000${n}`,
  play: { trackId, startedAt: at, playedMs: 30_000, completed: true, context: null },
});
const taste = (n: number) => ({
  kind: "taste" as const,
  opId: `op-taste-${n}`,
  at: new Date(clock + 3600_000).toISOString(),
  ref: { kind: "track" as const, id: "tr_aaaaaaaaaaaaaaaa" },
  change: { favourite: true },
});

test("plays made offline appear once, in order, after a resend; a hidden track is rejected for good", async () => {
  const batch = { items: [play(1), play(2), play(3, "tr_hiddenhiddenhidd")] };
  expect((await sync.apply(anna, batch)).results.map((r) => r.status)).toEqual(["applied", "applied", "rejected"]);
  expect((await sync.apply(anna, batch)).results.map((r) => r.status)).toEqual(["duplicate", "duplicate", "rejected"]);
  expect((await db.db.select().from(musicPlay)).map((p) => [p.id, p.startedAt.toISOString()])).toEqual([
    ["play-00001", at],
    ["play-00002", at],
  ]);
});

test("taste waits (503, nothing applied) until music.taste hands in its rule", async () => {
  const err = await sync.apply(anna, { items: [play(4), taste(1)] }).catch((e) => e);
  expect(err instanceof Problem && err.def.code).toBe("music.sync-unavailable");
  expect((await db.db.select().from(musicPlay)).length).toBe(2);
});

test("a taste change is applied exactly once, in the receipt's transaction, never in the future", async () => {
  const seen: string[] = [];
  sync.useTaste(async (who, item) => async () => {
    seen.push(`${who.person.id} ${item.ref.id} ${item.at}`);
    return item.opId.endsWith("2") ? { status: "stale", code: null } : { status: "applied", code: null };
  });
  const first = await sync.apply(anna, { items: [taste(1), taste(2)] });
  expect(first.results.map((r) => r.status)).toEqual(["applied", "stale"]);
  expect((await sync.apply(anna, { items: [taste(1)] })).results[0]?.status).toBe("duplicate");
  expect(seen).toEqual([
    `${ANN} tr_aaaaaaaaaaaaaaaa ${new Date(clock).toISOString()}`,
    `${ANN} tr_aaaaaaaaaaaaaaaa ${new Date(clock).toISOString()}`,
  ]);
  // A rule that throws leaves no receipt: the item is tried again next time.
  sync.useTaste(async () => async () => {
    throw new Error("boom");
  });
  await expect(sync.apply(anna, { items: [taste(3)] })).rejects.toThrow("boom");
  expect((await db.db.select().from(musicSyncReceipt)).map((r) => r.opId).sort()).toEqual(["op-taste-1", "op-taste-2"]);
});

test("more taste batches at once than the pool has connections: all finish, the rule reading through the pool", async () => {
  sync.useTaste(async () => {
    await db.db.select().from(musicPlay);
    return async () => ({ status: "applied", code: null });
  });
  const all = await Promise.all(Array.from({ length: 12 }, (_, n) => sync.apply(anna, { items: [taste(10 + n)] })));
  expect(all.map((r) => r.results[0]?.status)).toEqual(Array(12).fill("applied"));
});
