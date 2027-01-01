// music.queue on a real Postgres schema with an injected clock: two devices converge, a resend is applied once, a
// refused op leaves the queue, position from the active device only, take-over needs presence and settles the
// position, remote commands, listens (once, never in the future, hidden tracks dropped), the sweep, one person's
// queue never reaching another, nor one profile's another's (a kids profile has its own queue).
import { afterAll, expect, test } from "bun:test";
import { person } from "@catodi/identity";
import { createLogger, Problem } from "@catodi/kernel";
import { createEvents, event, forProfile } from "@catodi/kernel/events";
import { testDb } from "@catodi/testdb";
import { asc, eq, sql } from "drizzle-orm";
import { ME_PROFILE, me, profileRow } from "../stream/testing.ts";
import { PEOPLE_TABLES as profileTables } from "../taste/testkit.ts";
import { createQueue, PRESENCE_TTL_MS } from "./queue.ts";
import { musicPlay, musicQueue } from "./schema.ts";

const db = await testDb({ ...profileTables, event, musicQueue, musicPlay });
afterAll(() => db.drop());
let clock = Date.parse("2026-11-24T20:00:00Z");
const events = createEvents({ db, log: createLogger("error", () => {}), now: () => clock });
const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
const BOB = "us_01kav9ft00b9d5mpjtb9d5mpjb";
for (const id of [ANN, BOB])
  await db.db.insert(person).values({ id, name: id.slice(-1), language: "de", createdAt: new Date(clock) } as never);
const KID = "pr_01kav9ft00b9d5mpjtb9d5mpkd";
const BOB_PROFILE = "pr_01kav9ft00b9d5mpjtb9d5mpbb";
await db.db
  .insert(profileTables.profile)
  .values([
    profileRow(ANN),
    { ...profileRow(ANN), id: KID, name: "Kid", kidsMaxAge: 6, createdAt: new Date(1) },
    { ...profileRow(BOB), id: BOB_PROFILE, name: "Bob" },
  ]);
const profiles = (personId: string) =>
  db.db
    .select({ id: profileTables.profile.id, name: profileTables.profile.name })
    .from(profileTables.profile)
    .where(eq(profileTables.profile.personId, personId))
    .orderBy(asc(profileTables.profile.createdAt));
const PHONE = "dv_01kav9ft00b9d5mpjtb9d5mpp1";
const LAPTOP = "dv_01kav9ft00b9d5mpjtb9d5mpp2";
const TABLET = "dv_01kav9ft00b9d5mpjtb9d5mpp3";
const live = new Set([PHONE, LAPTOP, TABLET, "dv_01kav9ft00b9d5mpjtb9d5mpjb"]);
const q = createQueue({
  db,
  events,
  profiles,
  devices: async (pid) =>
    [...live]
      .filter((id) => (pid === ANN ? id !== "dv_01kav9ft00b9d5mpjtb9d5mpjb" : id === "dv_01kav9ft00b9d5mpjtb9d5mpjb"))
      .map((id) => ({
        id,
        name: `device ${id.slice(-2)}`,
        platform: "android" as const,
        createdAt: "2026-12-01T10:00:00.000Z",
      })),
  tracks: async (ids) => ids.filter((t) => t !== "tr_hiddenhiddenhidd").map((id) => ({ id })),
  now: () => clock,
});
const phone = me(ANN, { deviceId: PHONE });
const laptop = me(ANN, { deviceId: LAPTOP });
const bob = me(BOB);
// Ann's kids profile on the household tablet: the same person, its own queue.
const kid = { ...me(ANN, { deviceId: TABLET }), profile: { id: KID, kidsMaxAge: 6 } } as typeof phone;
const item = (n: string, origin: "user" | "context" = "context") => ({
  id: `item-000${n}`,
  trackId: `tr_${n.repeat(16)}`,
  origin,
  index: 0,
});
// What a device that has nothing yet gets.
const snapshot = async (who = phone, from = q) => {
  const s = await from.snapshot(who);
  if (!s.queue) throw new Error("no queue");
  return { ...s, queue: s.queue };
};
const order = async (who = phone) => (await snapshot(who)).queue.items.map((i) => i.id.slice(-1)).join("");
const rows = async (type: string) =>
  (await db.db.select().from(event).where(sql`${event.type} = ${type}`)).map((e) => ({ ...e }));
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e instanceof Problem ? e.def.code : String(e)),
  );

test("an empty queue to start with", async () => {
  const s = await snapshot(phone);
  expect([s.queue.version, s.queue.items, s.playback.activeDeviceId, s.devices]).toEqual([0, [], null, []]);
});

test("two devices editing converge on the server's order, numbered, and every device is told", async () => {
  const r1 = await q.op(phone, {
    protocol: 1,
    opId: "op-0000001",
    op: { type: "replace", items: ["a", "b", "c"].map((n) => item(n)), currentId: "item-000a", context: null },
  });
  const r2 = await q.op(laptop, {
    protocol: 1,
    opId: "op-0000002",
    op: { type: "insert", items: [item("x", "user")], afterId: null },
  });
  expect([r1.version, r2.version]).toEqual([1, 2]);
  expect(await order(phone)).toBe("axbc");
  expect(await order(laptop)).toBe("axbc");
  const changed = await rows("music-queue.changed");
  expect(changed.map((e) => [e.audience, (e.data as { version: number }).version])).toEqual([
    [ANN, 1],
    [ANN, 2],
  ]);
});

test("an op sent twice (its answer got lost) is applied once, and keeps its version", async () => {
  const op = { protocol: 1, opId: "op-0000003", op: { type: "remove" as const, ids: ["item-000c"] } };
  const a = await q.op(phone, op);
  const b = await q.op(phone, op);
  expect([a.version, b.version, b.applied]).toEqual([3, 3, true]);
  expect(await order()).toBe("axb");
});

test("a device that has this version gets everything but the queue", async () => {
  const { version } = (await snapshot()).queue;
  const s = await q.snapshot(phone, version);
  expect([s.queue, s.profileId]).toEqual([null, ME_PROFILE]);
  expect((await q.snapshot(phone, version - 1)).queue?.version).toBe(version);
});

test("an op the server refuses leaves the queue; another protocol is refused", async () => {
  const r = await q.op(phone, { protocol: 1, opId: "op-0000004", op: { type: "setCurrent", id: "item-nope" } });
  expect([r.applied, r.version]).toEqual([false, 3]);
  expect(await code(q.op(phone, { protocol: 2, opId: "op-0000005", op: { type: "setModes" } }))).toBe(
    "music.queue-protocol",
  );
});

test("one person's queue and devices never reach another", async () => {
  const s = await snapshot(bob);
  expect([s.queue.items.length, s.devices]).toEqual([0, []]);
  expect((await rows("music-queue.changed")).every((e) => e.audience === ANN)).toBe(true);
});

test("presence: devices that called recently, named by their session; a fresh one is told", async () => {
  await q.presence(phone);
  expect((await q.snapshot(laptop)).devices.map((d) => d.id).sort()).toEqual([LAPTOP, PHONE].sort());
  // Ann's devices were here already (their ops); Bob's phone is new, and only Bob's devices hear of it.
  await q.presence(bob);
  await q.presence(bob);
  expect((await rows("music-devices.changed")).map((e) => e.audience)).toEqual([BOB]);
});

test("take-over: only a present device; it resumes at the known position, settled for the time gone", async () => {
  expect((await q.takeOver(phone, "dv_01kav9ft00b9d5mpjtb9d5mpzz")).activeDeviceId).toBeNull();
  expect((await q.takeOver(phone)).activeDeviceId).toBe(PHONE);
  expect(await code(q.position(laptop, { itemId: "item-000a", positionMs: 5, playing: true }))).toBe(
    "music.not-active-device",
  );
  await q.position(phone, { itemId: "item-000a", positionMs: 10_000, playing: true });
  clock += 4000;
  const p = await q.takeOver(laptop);
  expect([p.activeDeviceId, p.positionMs, p.playing]).toEqual([LAPTOP, 14_000, true]);
  // Without a report for long, a take-over counts at most 15 s on top.
  clock += 60_000;
  await q.presence(phone);
  expect((await q.takeOver(phone)).positionMs).toBe(29_000);
  // Admins' now playing: the present active device with its track, the position settled to now.
  clock += 2000;
  expect(await q.active()).toEqual([
    {
      personId: ANN,
      profile: { id: ME_PROFILE, name: "Profile" },
      deviceId: PHONE,
      trackId: "tr_aaaaaaaaaaaaaaaa",
      positionMs: 31_000,
      playing: true,
      at: new Date(clock - 2000).toISOString(),
    },
  ]);
});

test("remote control goes to the active device, with the command", async () => {
  await q.command(laptop, { command: "seek", positionMs: 42 });
  const [e] = await rows("music-command.sent");
  expect([e?.subject, e?.audience, e?.data]).toEqual([
    PHONE,
    ANN,
    { command: { command: "seek", positionMs: 42 }, fromDeviceId: LAPTOP, profile: ME_PROFILE, firstProfile: true },
  ]);
  await q.command(laptop, { command: "next" });
  const skip = (await rows("music-command.sent")).find(
    (r) => (r.data as { command: { command: string } }).command.command === "next",
  );
  expect(skip?.subject).toBe(PHONE);
});

test("listens: once per id, never in the future, a hidden track dropped", async () => {
  const play = { trackId: "tr_aaaaaaaaaaaaaaaa", playedMs: 30_000, completed: true, context: null };
  const future = new Date(clock + 3600_000).toISOString();
  expect(await q.play(phone, "play-00001", { ...play, startedAt: future })).toBe("applied");
  expect(await q.play(phone, "play-00001", { ...play, startedAt: future })).toBe("duplicate");
  expect(await q.play(phone, "play-00002", { ...play, trackId: "tr_hiddenhiddenhidd", startedAt: future })).toBe(
    "rejected",
  );
  const kept = await db.db.select().from(musicPlay);
  expect(kept.map((p) => [p.id, p.startedAt.getTime(), p.deviceId, p.profileId])).toEqual([
    ["play-00001", clock, PHONE, ME_PROFILE],
  ]);
  // A session without a profile keeps none (it counts for the first profile); every listen gets a growing seq.
  const bare = { ...phone, profile: null } as typeof phone;
  expect(await q.play(bare, "play-00003", { ...play, startedAt: future })).toBe("applied");
  const both = await db.db.select().from(musicPlay).orderBy(musicPlay.seq);
  expect(both.map((p) => [p.id, p.profileId])).toEqual([
    ["play-00001", ME_PROFILE],
    ["play-00003", null],
  ]);
  expect((both[1]?.seq ?? 0) > (both[0]?.seq ?? 0)).toBe(true);
});

test("the sweep: a device gone quiet while playing is paused there; a revoked one is active no more", async () => {
  await q.position(phone, { itemId: "item-000a", positionMs: 1000, playing: true });
  clock += PRESENCE_TTL_MS + 1000;
  await q.presence(laptop);
  await q.sweep();
  let s = await q.snapshot(laptop);
  expect([s.playback.activeDeviceId, s.playback.playing, s.playback.positionMs]).toEqual([PHONE, false, 16_000]);
  expect(s.devices.map((d) => d.id)).toEqual([LAPTOP]);
  await q.takeOver(laptop);
  live.delete(LAPTOP);
  await q.sweep();
  s = await snapshot(phone);
  expect([s.playback.activeDeviceId, s.devices]).toEqual([null, []]);
});

test("the sweep leaves a device alone that took over while it looked", async () => {
  live.add(LAPTOP);
  await q.presence(phone);
  await q.takeOver(phone);
  await q.position(phone, { itemId: "item-000a", positionMs: 1000, playing: true });
  // One that has heard of no device, so it means to pause the phone; the laptop takes over before it does.
  const sweeper = createQueue({
    db,
    events,
    profiles: async (id) => {
      await q.presence(laptop);
      await q.takeOver(laptop);
      return profiles(id);
    },
    devices: async () => [PHONE, LAPTOP].map((id) => ({ id, name: id, platform: null, createdAt: "" }) as never),
    tracks: async () => [],
    now: () => clock,
  });
  await sweeper.sweep();
  const s = await q.snapshot(laptop);
  expect([s.playback.activeDeviceId, s.playback.playing]).toEqual([LAPTOP, true]);
  live.delete(LAPTOP);
  await q.sweep();
});

test("the queue survives a restart (memory holds only presence)", async () => {
  const again = createQueue({
    db,
    events,
    profiles,
    devices: async () => [],
    tracks: async () => [],
    now: () => clock,
  });
  expect((await snapshot(phone, again)).queue.version).toBe(3);
  expect(await order()).toBe("axb");
});

test("two profiles of one person: separate queues and now playing; a kids profile never reaches the grown-up's", async () => {
  await q.presence(phone);
  await q.takeOver(phone);
  const grown = await snapshot(phone);
  const before = await rows("music-queue.changed");
  // The kids profile starts empty: it never sees the grown-up's queue or playback.
  let s = await snapshot(kid);
  expect([s.profileId, s.queue.version, s.queue.items, s.playback.activeDeviceId]).toEqual([KID, 0, [], null]);
  await q.op(kid, {
    protocol: 1,
    opId: "op-kid00001",
    op: { type: "replace", items: [item("k")], currentId: "item-000k", context: null },
  });
  // Neither take over the grown-up's phone (not here for this profile) nor report for it.
  expect((await q.takeOver(kid, PHONE)).activeDeviceId).toBeNull();
  expect((await q.takeOver(kid)).activeDeviceId).toBe(TABLET);
  await q.position(kid, { itemId: "item-000k", positionMs: 500, playing: true });
  s = await snapshot(kid);
  expect([await order(kid), s.devices.map((d) => d.id), s.playback.itemId]).toEqual(["k", [TABLET], "item-000k"]);
  // The grown-up's queue, playback and devices are as they were.
  const after = await snapshot(phone);
  expect([after.profileId, after.queue, after.playback.activeDeviceId]).toEqual([ME_PROFILE, grown.queue, PHONE]);
  expect(after.devices.map((d) => d.id)).not.toContain(TABLET);
  // A session with no profile selected plays the first (grown-up) profile's queue.
  expect((await snapshot({ ...phone, profile: null } as typeof phone)).queue).toEqual(grown.queue);
  // Its events reach only the kids profile's sessions, not the grown-up's (selected, or none selected).
  const kidEvents = (await rows("music-queue.changed")).filter((e) => !before.some((b) => b.id === e.id));
  expect(kidEvents.length).toBe(1);
  for (const e of kidEvents) {
    expect(forProfile(e, { id: KID })).toBe(true);
    expect(forProfile(e, { id: ME_PROFILE })).toBe(false);
    expect(forProfile(e, null)).toBe(false);
  }
  expect(before.every((e) => forProfile(e, null) && !forProfile(e, { id: KID }))).toBe(true);
  // A shared link of the grown-up (profile, or null: the first) serves the grown-up's queue, the kid's link its own.
  expect((await q.shared(ANN, null, 3))?.current?.id).toBe(grown.queue.currentId ?? undefined);
  expect((await q.shared(ANN, ME_PROFILE, 3))?.current?.id).toBe(grown.queue.currentId ?? undefined);
  expect((await q.shared(ANN, KID, 3))?.current?.id).toBe("item-000k");
  expect(await q.shared(BOB, KID, 3)).toBeNull();
  // Admins' now playing names both profiles.
  await q.presence(phone);
  expect((await q.active()).map((a) => [a.profile.id, a.deviceId]).sort()).toEqual(
    [
      [ME_PROFILE, PHONE],
      [KID, TABLET],
    ].sort(),
  );
});

test("a person's queue goes with the person", async () => {
  await db.db.delete(person).where(sql`${person.id} = ${ANN}`);
  expect(await db.db.select().from(musicQueue)).toEqual([]);
  expect(await db.db.select().from(musicPlay)).toEqual([]);
});
