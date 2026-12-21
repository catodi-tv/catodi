import { expect, test } from "bun:test";
import { enqueue, fileStore, flush, MAX_AGE_MS, MAX_TRIES, type Outbox, retryDelayMs, settled } from "./outbox.ts";

const NOW = 1_000_000_000_000;
const heart = (box: Outbox<string>, id: string, at: number, v = "on") => enqueue(box, `heart|${id}`, "s|ann", v, at);

test("a newer write to the same key replaces the older one", () => {
  let box = heart({}, "tr_a", 10, "on");
  box = heart(box, "tr_a", 20, "off");
  expect(Object.values(box).map((e) => e.value)).toEqual(["off"]);
});

test("answers: sent and refused leave, signed-out and failing servers stay", () => {
  for (const s of [200, 204, 404, 409, 410, 422]) expect(settled(s)).toBe(true);
  for (const s of [401, 408, 429, 500, 502, 503]) expect(settled(s)).toBe(false);
});

test("sent oldest first; an unreachable server stops the run and costs no try", async () => {
  let box = heart({}, "tr_b", NOW - 20);
  box = heart(box, "tr_a", NOW - 30);
  box = enqueue(box, "heart|tr_x", "s|bob", "on", NOW - 40);
  const order: string[] = [];
  const left = await flush(
    box,
    "s|ann",
    async (key) => {
      order.push(key);
      return 200;
    },
    NOW,
  );
  expect(order).toEqual(["heart|tr_a", "heart|tr_b"]);
  expect(Object.keys(left)).toEqual(["heart|tr_x"]);

  const down = await flush(box, "s|ann", async () => Promise.reject(new Error("network")), NOW);
  expect(down).toEqual(box);
});

test("a failing server is tried again later with a growing wait, then given up on", async () => {
  let box = heart({}, "tr_a", NOW - 1000);
  box = await flush(box, "s|ann", async () => 503, NOW);
  const e = box["heart|tr_a"];
  expect(e?.tries).toBe(1);
  expect(e?.retryAt).toBe(NOW + 30_000);
  // Not due yet: not sent.
  let calls = 0;
  box = await flush(
    box,
    "s|ann",
    async () => {
      calls++;
      return 503;
    },
    NOW + 1000,
  );
  expect(calls).toBe(0);
  // Due: sent, fails again, waits longer.
  box = await flush(box, "s|ann", async () => 503, NOW + 30_000);
  expect(box["heart|tr_a"]?.retryAt).toBe(NOW + 30_000 + retryDelayMs(2));
  expect(retryDelayMs(20)).toBe(3600_000);
  for (let i = 0; i < MAX_TRIES; i++) box = await flush(box, "s|ann", async () => 500, NOW + 1e9 * (i + 1));
  expect(box).toEqual({});
});

test("signed out (401) loses nothing; an entry older than a month is dropped unsent", async () => {
  let box = heart({}, "tr_a", NOW - 10);
  box = heart(box, "tr_b", NOW - MAX_AGE_MS - 1);
  const left = await flush(box, "s|ann", async () => 401, NOW);
  expect(Object.keys(left)).toEqual(["heart|tr_a"]);
  expect(left["heart|tr_a"]?.tries).toBe(0);
});

// A fake documents folder. `kill` set: the next write stops halfway through its text, or (`"move"`) the move stops
// after deleting the target and before the rename, as expo-file-system's move does it, and throws like a dead app.
function folder() {
  const disk = new Map<string, string>();
  const log: string[] = [];
  let kill: "write" | "move" | null = null;
  type F = {
    name: string;
    readonly exists: boolean;
    textSync(): string;
    writeSync(t: string): void;
    moveSync(to: F, o: { overwrite: true }): void;
  };
  const fileOf = (name: string): F => ({
    name,
    get exists() {
      return disk.has(name);
    },
    textSync: () => disk.get(name) ?? "",
    writeSync(t) {
      log.push(`write ${name}`);
      if (kill === "write") {
        disk.set(name, t.slice(0, t.length / 2));
        throw new Error("killed");
      }
      disk.set(name, t);
    },
    moveSync(to) {
      log.push(`move ${name} ${to.name}`);
      disk.delete(to.name);
      if (kill === "move") throw new Error("killed");
      disk.set(to.name, disk.get(name) ?? "");
      disk.delete(name);
    },
  });
  return { disk, log, store: fileStore(fileOf), kill: (k: typeof kill) => (kill = k) };
}

test("fileStore writes the temp file, then moves it over the real one", () => {
  const f = folder();
  f.store.set("box", '{"a":1}');
  expect(f.log).toEqual(["write box.json.tmp", "move box.json.tmp box.json"]);
  expect([...f.disk.keys()]).toEqual(["box.json"]);
  expect(f.store.get("box")).toBe('{"a":1}');
});

test("fileStore: a kill mid-write keeps the previous box, a kill mid-move keeps the new one", () => {
  const f = folder();
  f.store.set("box", '{"a":1}');
  f.kill("write");
  expect(() => f.store.set("box", '{"a":1,"b":2}')).toThrow();
  expect(f.store.get("box")).toBe('{"a":1}');
  f.kill("move");
  expect(() => f.store.set("box", '{"a":1,"b":2}')).toThrow();
  expect(f.disk.has("box.json")).toBe(false);
  expect(f.store.get("box")).toBe('{"a":1,"b":2}');
  f.kill(null);
  f.store.set("box", '{"c":3}');
  expect(f.store.get("box")).toBe('{"c":3}');
});

test("fileStore: a torn real file falls back to the temp one; plain values still read", () => {
  const f = folder();
  f.disk.set("box.json", '{"a":');
  f.disk.set("box.json.tmp", '{"a":1}');
  expect(f.store.get("box")).toBe('{"a":1}');
  f.store.set("volume", "0.5,1");
  expect(f.store.get("volume")).toBe("0.5,1");
  expect(f.store.get("none")).toBeNull();
});
