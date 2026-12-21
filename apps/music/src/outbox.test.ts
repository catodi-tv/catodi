// The outbox against a fake server: a heart made offline waits and goes out once the server answers again.
import { expect, test } from "bun:test";
import { capped, createOutbox, MAX_ENTRIES, type Store } from "./outbox-core.ts";

let down = true;
const sent: string[] = [];
const batches: { items: { kind: string; opId: string; at: string; ref: unknown; change: unknown }[] }[] = [];
const box = createOutbox(
  async (path, body, method) => {
    if (down) throw Object.assign(new Error("network"), { status: 0 });
    if (path.endsWith("/gone")) throw Object.assign(new Error("not found"), { status: 404 });
    sent.push(`${method ? `${method} ` : ""}${path}:${JSON.stringify(body)}`);
    return body;
  },
  async (batch) => {
    if (down) throw Object.assign(new Error("network"), { status: 0 });
    batches.push(batch as (typeof batches)[number]);
    return { results: [] };
  },
);
const heart = (id: string, favourite: boolean) => ({ path: `/api/v1/me/taste/track/${id}`, body: { favourite } });
const tasteHeart = (id: string, favourite: boolean) => ({
  ...heart(id, favourite),
  taste: { kind: "track" as const, id },
});

test("a heart made offline waits, the newest write wins, and it goes out when the server is back", async () => {
  const scope = "https://c|us_ann";
  expect((await box.putLater(scope, "taste|track|tr_a|favourite", heart("tr_a", true))).state).toBe("queued");
  await box.putLater(scope, "taste|track|tr_a|favourite", heart("tr_a", false));
  await box.putLater("https://c|us_bob", "taste|track|tr_b|favourite", heart("tr_b", true));
  expect(box.waiting(scope)).toBe(1);
  await box.flush(scope);
  expect(sent).toEqual([]);
  expect(box.waiting(scope)).toBe(1);
  down = false;
  await box.flush(scope);
  expect(sent).toEqual(['/api/v1/me/taste/track/tr_a:{"favourite":false}']);
  expect(box.waiting(scope)).toBe(0);
  expect(box.waiting("https://c|us_bob")).toBe(1);
  // Online again: straight through, nothing waits; a refusal is not kept.
  expect(await box.putLater(scope, "taste|track|tr_c|favourite", heart("tr_c", true))).toMatchObject({ state: "sent" });
  expect((await box.putLater(scope, "k", { path: "/x/gone", body: {} })).state).toBe("refused");
  expect(box.waiting(scope)).toBe(0);
});

test("a taste change made offline goes out through the sync outbox with the time it was made", async () => {
  down = true;
  const scope = "https://c|us_cid";
  const before = Date.now();
  // Hermes (the native apps) has no global crypto: an offline heart threw there and was lost (found on the emulator).
  const webCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
  try {
    await box.putLater(scope, "taste|track|tr_d|favourite", tasteHeart("tr_d", true));
  } finally {
    if (webCrypto) Object.defineProperty(globalThis, "crypto", webCrypto);
  }
  down = false;
  await box.flush(scope);
  expect(box.waiting(scope)).toBe(0);
  const [item] = batches[0]?.items ?? [];
  expect(item).toMatchObject({ kind: "taste", ref: { kind: "track", id: "tr_d" }, change: { favourite: true } });
  expect(item?.opId).toMatch(/^[A-Za-z0-9_-]{8,40}$/);
  expect(Date.parse(item?.at ?? "")).toBeGreaterThanOrEqual(before);
  expect(sent.some((s) => s.includes("tr_d"))).toBe(false);
});

test("a box written by one run is read by the next (the app closed offline), and a broken one starts empty", async () => {
  const disk = new Map<string, string>();
  const store: Store = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, v) };
  const offline = async () => {
    throw Object.assign(new Error("network"), { status: 0 });
  };
  const scope = "https://c|us_dee";
  const first = createOutbox(offline, offline, store);
  await first.putLater(scope, "play|pl_1", { path: "/api/v1/music/plays/pl_1", body: { trackId: "tr_1" } });
  await first.putLater(scope, "taste|track|tr_1|favourite", tasteHeart("tr_1", true));
  // A fresh instance over the same store: the app started again.
  const got: string[] = [];
  const second = createOutbox(
    async (path) => void got.push(path),
    async (batch) => void got.push(`sync:${JSON.stringify(batch)}`),
    store,
  );
  expect(second.waiting(scope)).toBe(2);
  await second.flush(scope);
  expect(got).toHaveLength(2);
  expect(got).toContain("/api/v1/music/plays/pl_1");
  expect(got.some((g) => g.startsWith("sync:") && g.includes('"id":"tr_1"'))).toBe(true);
  expect(second.waiting(scope)).toBe(0);
  expect(createOutbox(offline, offline, store).waiting(scope)).toBe(0);
  // A half-written or foreign file: nothing waits, nothing throws, and the next write replaces it.
  for (const junk of ['{"play|x', "[1,2]", "null"]) {
    disk.set("catodi-music.outbox", junk);
    const third = createOutbox(offline, offline, store);
    expect(third.waiting(scope)).toBe(0);
    await third.putLater(scope, "play|pl_2", { path: "/api/v1/music/plays/pl_2", body: {} });
    expect(createOutbox(offline, offline, store).waiting(scope)).toBe(1);
  }
  const unreadable: Store = {
    getItem: () => {
      throw new Error("EIO");
    },
    setItem: () => {
      throw new Error("EIO");
    },
  };
  expect(createOutbox(offline, offline, unreadable).waiting(scope)).toBe(0);
});

test("a listen queued while a flush runs is kept, and the box is capped with the oldest listens going first", async () => {
  const disk = new Map<string, string>();
  const store: Store = { getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => void disk.set(k, v) };
  const scope = "https://c|us_eve";
  let online = false;
  let release = () => {};
  const net = async (path: string) => {
    if (!online) throw Object.assign(new Error("network"), { status: 0 });
    if (path.endsWith("pl_a")) await new Promise<void>((r) => (release = r));
  };
  const b = createOutbox(net, async () => ({}), store);
  await b.putLater(scope, "play|pl_a", { path: "/api/v1/music/plays/pl_a", body: {} });
  online = true;
  const flushing = b.flush(scope); // pl_a is on its way and hangs until release()
  online = false;
  await b.putLater(scope, "play|pl_b", { path: "/api/v1/music/plays/pl_b", body: {} });
  release();
  await flushing;
  expect(Object.keys(JSON.parse(disk.get("catodi-music.outbox") ?? "{}"))).toEqual([`play|pl_b|@${scope}`]);

  const entry = (at: number) => ({ scope, value: { path: "/x", body: {} }, at, tries: 0, retryAt: 0 });
  const many: Parameters<typeof capped>[0] = { "taste|track|tr_old|favourite": entry(0) };
  for (let i = 1; i <= MAX_ENTRIES + 1; i++) many[`play|p${i}`] = entry(i);
  const left = capped(many);
  expect(Object.keys(left).length).toBe(MAX_ENTRIES);
  expect(left["taste|track|tr_old|favourite"]).toBeDefined();
  expect(left["play|p1"]).toBeUndefined();
  expect(left["play|p2"]).toBeUndefined();
  expect(left["play|p3"]).toBeDefined();
});

test("per profile: a kids profile's offline changes go out only from its own sessions, never the grown-up's", async () => {
  down = true;
  sent.length = 0;
  const grown = "https://c|us_eve|first";
  const kid = "https://c|us_eve|pr_kid";
  // The same heart from both profiles is two entries: neither replaces the other.
  await box.putLater(grown, "taste|track|tr_e|favourite", heart("tr_e", true));
  await box.putLater(kid, "taste|track|tr_e|favourite", heart("tr_e", false));
  await box.putLater(kid, "play|pl_kid1", { path: "/api/v1/music/plays/pl_kid1", body: {} });
  expect([box.waiting(grown), box.waiting(kid)]).toEqual([1, 2]);
  down = false;
  // The grown-up's session sends only its own; the kid's wait for a kids session.
  await box.flush(grown);
  expect(sent).toEqual(['/api/v1/me/taste/track/tr_e:{"favourite":true}']);
  expect([box.waiting(grown), box.waiting(kid)]).toEqual([0, 2]);
  await box.flush(kid);
  expect(sent.slice(1).sort()).toEqual([
    '/api/v1/me/taste/track/tr_e:{"favourite":false}',
    "/api/v1/music/plays/pl_kid1:{}",
  ]);
  expect(box.waiting(kid)).toBe(0);
});

test("a diagnostics report made offline waits and goes out as a POST (principle 3)", async () => {
  down = true;
  sent.length = 0;
  const scope = "https://c|us_dia";
  const report = { path: "/api/v1/diagnostics", method: "POST" as const, body: { kind: "warning" } };
  expect((await box.putLater(scope, "diag|1", report)).state).toBe("queued");
  down = false;
  await box.flush(scope);
  expect(sent).toEqual(['POST /api/v1/diagnostics:{"kind":"warning"}']);
  expect(box.waiting(scope)).toBe(0);
});
