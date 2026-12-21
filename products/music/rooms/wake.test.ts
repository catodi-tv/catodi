// Wake-on-LAN: the magic packet really leaves as a UDP datagram (a listener plays the network card), and a speaker
// without a MAC or one nobody knows is refused.
import { afterAll, expect, test } from "bun:test";
import { createSocket } from "node:dgram";
import { person } from "@catodi/identity";
import { createLogger, Problem } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { createShare, shareKey } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { createStreams } from "../stream/stream.ts";
import { createRooms } from "./rooms.ts";
import { musicRenderer, musicRendererPref } from "./schema.ts";

const db = await testDb({ person, event, musicRenderer, musicRendererPref });
afterAll(async () => {
  rooms.stop();
  await db.drop();
  listener.close();
});
const listener = createSocket("udp4");
const got: Buffer[] = [];
listener.on("message", (m) => got.push(m));
await new Promise<void>((r) => listener.bind(0, "127.0.0.1", r));
const share = createShare(shareKey("/tmp"));
const log = createLogger("error", () => {});
const rooms = createRooms({
  db,
  events: createEvents({ db, log }),
  audit: { record: async () => {} },
  streams: createStreams({ share, log, address: () => "10.0.0.1" }),
  share,
  personExists: async () => true,
  publicUrl: () => "https://music.example.org/",
  owner: async () => {
    throw new Error("waking needs no owner");
  },
  wakeTo: { host: "127.0.0.1", port: listener.address().port },
});
const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
await db.db.insert(person).values({ id: ANN, name: "Anna", language: "de", createdAt: new Date() });
const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e) => (e instanceof Problem ? e.def.code : String(e)),
  );
const report = {
  friendlyName: "Garage",
  model: null,
  reachable: false,
  reason: "offline",
  capabilities: null,
} as const;

test("the packet is 6 x ff then the MAC 16 times, sent to the speaker's network", async () => {
  await rooms.report(ANN, "garage-1", report);
  await rooms.update(ANN, "garage-1", { wakeMac: "AA:BB:CC:00:11:22" });
  await rooms.wake("garage-1");
  await Bun.sleep(50);
  expect(got).toHaveLength(1);
  const p = got[0] as Buffer;
  expect(p).toHaveLength(102);
  expect([...p.subarray(0, 6)]).toEqual([255, 255, 255, 255, 255, 255]);
  expect(p.subarray(6, 12).toString("hex")).toBe("aabbcc001122");
  expect(p.subarray(96, 102).toString("hex")).toBe("aabbcc001122");
});

test("no MAC and no such speaker are refused", async () => {
  await rooms.report(ANN, "garage-2", { ...report, friendlyName: "Shed" });
  expect(await code(rooms.wake("garage-2"))).toBe("music.no-wake-mac");
  expect(await code(rooms.wake("nobody"))).toBe("music.renderer-not-found");
  expect(got).toHaveLength(1);
});
