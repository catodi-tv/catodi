import { expect, test } from "bun:test";
import type { Me } from "@catodi/identity";
import { COMMAND_TTL_MS, createRemote, ONLINE_MS, PER_MINUTE, type RemoteDeps, WAIT_MS } from "./remote.ts";

const me = (person: string, device: string, kids: number | null = null) =>
  ({ person: { id: person }, deviceId: device, profile: { id: `pr_${device}`, kidsMaxAge: kids } }) as unknown as Me;

const phone = me("us_a", "dv_phone");
const tv = me("us_a", "dv_tv");
const kidsTv = me("us_a", "dv_kids", 6);
const otherTv = me("us_b", "dv_other");
const sessions = new Map([phone, tv, kidsTv, otherTv].map((m) => [m.deviceId, m]));

function setup(over: Partial<RemoteDeps> = {}) {
  let clock = 1_000_000;
  const audit: unknown[] = [];
  const r = createRemote({
    now: () => clock,
    meOf: async (id) => sessions.get(id) ?? null,
    device: async (m) => ({ name: m.deviceId === "dv_phone" ? "Pixel" : "LG TV", platform: "webos" }),
    // The kids profile may not see the grown-up item.
    visible: async (m, it) => !(m.profile?.kidsMaxAge != null && it === "it_adult"),
    record: async (e) => void audit.push(e),
    ...over,
  });
  return { r, audit, tick: (ms: number) => (clock += ms) };
}
const caller = async (r: ReturnType<typeof createRemote>, m: Me) => r.phone(m);
const play = (itemId: string) => ({ action: "play" as const, itemId });

test("a TV that waits is listed for its own account only, never for another or for itself", async () => {
  const { r, tick } = setup();
  await r.wait(tv, 0, AbortSignal.abort());
  expect(r.list(phone).map((x) => x.id)).toEqual(["dv_tv"]);
  expect(r.list(tv)).toEqual([]);
  expect(r.list(me("us_b", "dv_x"))).toEqual([]);
  tick(ONLINE_MS);
  expect(r.list(phone)).toEqual([]);
});

test("commands only go to a TV of the caller's account; another account's TV reads as not found", async () => {
  const { r } = setup();
  await r.wait(otherTv, 0, AbortSignal.abort());
  await expect(r.send(await caller(r, phone), "dv_other", { action: "pause" })).rejects.toThrow("remote.tv-not-found");
  await expect(r.send(await caller(r, phone), "dv_nope", { action: "pause" })).rejects.toThrow("remote.tv-not-found");
});

test("a TV whose session ended since its last wait is refused and dropped", async () => {
  const gone = new Set<string>();
  const { r } = setup({ meOf: async (id) => (gone.has(id) ? null : (sessions.get(id) ?? null)) });
  await r.wait(tv, 0, AbortSignal.abort());
  gone.add("dv_tv");
  await expect(r.send(await caller(r, phone), "dv_tv", { action: "stop" })).rejects.toThrow("remote.tv-not-found");
  expect(r.list(phone)).toEqual([]);
});

test("play checks the item against the TV's active profile and writes the activity entry", async () => {
  const { r, audit } = setup();
  await r.wait(kidsTv, 0, AbortSignal.abort());
  await expect(r.send(await caller(r, phone), "dv_kids", play("it_adult"))).rejects.toThrow("remote.not-allowed");
  expect(audit).toEqual([]);
  await r.send(await caller(r, phone), "dv_kids", play("it_cartoon"));
  expect(audit).toMatchObject([{ actor: "us_a", subject: "dv_kids", params: { item: "it_cartoon" } }]);
});

test("a held wait returns as soon as a command arrives, with the sender's name", async () => {
  const { r } = setup();
  const waiting = r.wait(tv, 0);
  await Bun.sleep(0);
  await r.send(await caller(r, phone), "dv_tv", play("it_film"));
  const got = await waiting;
  expect(got).toEqual({ since: 1, commands: [{ seq: 1, from: "Pixel", command: play("it_film") }] });
  // Collected (since 1): the next wait has nothing for it.
  expect((await r.wait(tv, 1, AbortSignal.abort())).commands).toEqual([]);
});

test("a command sent between waits is kept for the next one; an expired one is dropped", async () => {
  const { r, tick } = setup();
  await r.wait(tv, 0, AbortSignal.abort());
  await r.send(await caller(r, phone), "dv_tv", { action: "pause" });
  expect((await r.wait(tv, 0, AbortSignal.abort())).commands.map((c) => c.seq)).toEqual([1]);
  await r.send(await caller(r, phone), "dv_tv", { action: "seek", byMs: 10_000 });
  tick(COMMAND_TTL_MS);
  expect((await r.wait(tv, 1, AbortSignal.abort())).commands).toEqual([]);
});

test("a wait with nothing to deliver answers empty after WAIT_MS", async () => {
  const { r } = setup();
  const real = globalThis.setTimeout;
  let ms = 0;
  globalThis.setTimeout = ((fn: () => void, d: number) => {
    ms = d;
    return real(fn, 0);
  }) as typeof setTimeout;
  try {
    expect(await r.wait(tv, 0)).toEqual({ since: 0, commands: [] });
  } finally {
    globalThis.setTimeout = real;
  }
  expect(ms).toBe(WAIT_MS);
});

test("a since ahead of the server (it restarted) starts over", async () => {
  const { r } = setup();
  await r.wait(tv, 0, AbortSignal.abort());
  await r.send(await caller(r, phone), "dv_tv", { action: "stop" });
  expect((await r.wait(tv, 42, AbortSignal.abort())).commands.map((c) => c.seq)).toEqual([1]);
});

test("a sender is throttled after PER_MINUTE commands a minute", async () => {
  const { r, tick } = setup();
  await r.wait(tv, 0, AbortSignal.abort());
  const c = await caller(r, phone);
  for (let i = 0; i < PER_MINUTE; i++) {
    await r.send(c, "dv_tv", { action: "pause" });
    if (i % 10 === 0) await r.wait(tv, 0, AbortSignal.abort()); // keeps the TV on
  }
  await expect(r.send(c, "dv_tv", { action: "pause" })).rejects.toThrow("remote.throttled");
  tick(30_000);
  await r.wait(tv, 0, AbortSignal.abort());
  tick(30_001);
  await r.wait(tv, 0, AbortSignal.abort());
  await r.send(c, "dv_tv", { action: "pause" });
});

test("the TV's reported state is what the phone lists", async () => {
  const { r } = setup();
  const state = { itemId: "it_film", positionMs: 61_000, durationMs: 5_400_000, paused: true };
  await r.report(tv, state);
  expect(r.list(phone)).toMatchObject([{ id: "dv_tv", name: "LG TV", state }]);
});

test("a wait without since answers at once with where the TV stands: a restarted listener replays nothing", async () => {
  const { r } = setup();
  await r.wait(tv, 0, AbortSignal.abort());
  await r.send(await caller(r, phone), "dv_tv", { action: "pause" });
  expect(await r.wait(tv, undefined)).toEqual({ since: 1, commands: [] });
  await r.send(await caller(r, phone), "dv_tv", { action: "stop" });
  expect((await r.wait(tv, 1, AbortSignal.abort())).commands.map((c) => c.seq)).toEqual([2]);
});

test("TVs that went off and senders quiet for a minute are forgotten", async () => {
  const { r, tick } = setup();
  await r.wait(tv, 0, AbortSignal.abort());
  await r.send(await caller(r, phone), "dv_tv", { action: "pause" });
  expect(r.sizes()).toEqual({ tvs: 1, senders: 1 });
  tick(Math.max(ONLINE_MS, 60_000));
  await r.wait(kidsTv, 0, AbortSignal.abort());
  expect(r.sizes()).toEqual({ tvs: 1, senders: 0 });
  expect(r.list(phone).map((x) => x.id)).toEqual(["dv_kids"]);
});

test("play progress elsewhere answers the person's other TVs' waits with stale, once; not the playing TV's", async () => {
  const { r } = setup();
  const held = r.wait(tv, 0);
  const own = r.wait(kidsTv, 0);
  const other = r.wait(otherTv, 0);
  await Bun.sleep(0);
  r.progressed("us_a", "dv_kids");
  expect(await held).toEqual({ since: 0, commands: [], stale: true });
  // The playing TV and another account's TV still wait.
  for (const p of [own, other]) expect(await Promise.race([p, Bun.sleep(5).then(() => "held")])).toBe("held");
  // A change between waits is kept for the next one, then cleared.
  r.progressed("us_a", "dv_phone");
  expect(await own).toEqual({ since: 0, commands: [], stale: true });
  expect(await r.wait(tv, 0)).toEqual({ since: 0, commands: [], stale: true });
  expect(await r.wait(tv, 0, AbortSignal.abort())).toEqual({ since: 0, commands: [] });
  r.progressed("us_b", undefined);
  expect((await other).stale).toBe(true);
});
