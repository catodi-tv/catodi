import { afterEach, expect, test } from "bun:test";
import { type FakeRenderer, startFakeRenderer } from "@catodi/fake-renderer";
import { diagnose, type Fetch, magicPacket } from "./index";

const f: Fetch = (url, init) => fetch(url, init);
const fakes: FakeRenderer[] = [];
const start = async () => {
  const r = await startFakeRenderer({ profile: "generic", slowStartMs: 0, stopMs: 0 });
  fakes.push(r);
  return r;
};
afterEach(async () => {
  await Promise.all(fakes.splice(0).map((r) => r.stop().catch(() => {})));
});
const dev = (r: FakeRenderer, wakeMac: string | null = null) => ({
  id: r.udn.toLowerCase(),
  location: r.location,
  wakeMac,
});
const sets = (r: FakeRenderer) => r.calls.filter((c) => c.action === "SetAVTransportURI");

test("a device that answers is ok, and nothing is sent to it without a test URL", async () => {
  const r = await start();
  const h = await diagnose(dev(r), { fetch: f, onWifi: true });
  expect(h).toMatchObject({ state: "ok", code: null, canWake: false });
  expect(sets(r)).toHaveLength(0);
});

test("switched off: off, or asleep with a wake MAC (and the wake button only on Wi-Fi)", async () => {
  const r = await start();
  const d = dev(r, "aa:bb:cc:dd:ee:ff");
  await r.stop();
  expect(await diagnose({ ...d, wakeMac: null }, { fetch: f, onWifi: true })).toMatchObject({
    state: "off",
    code: "unreachable",
    canWake: false,
  });
  expect(await diagnose(d, { fetch: f, onWifi: true })).toMatchObject({ state: "asleep", canWake: true });
  expect(await diagnose({ ...d, location: null }, { fetch: f, onWifi: true })).toMatchObject({
    state: "asleep",
    code: "no_address",
  });
});

test("control switched off in its settings: refusesControl, from the standard 403 or a faulting control", async () => {
  const r = await start();
  const forbid: Fetch = (url, init) =>
    init?.method === "POST" ? Promise.resolve(new Response("", { status: 403 })) : f(url, init);
  expect(await diagnose(dev(r), { fetch: forbid, onWifi: true })).toMatchObject({
    state: "refusesControl",
    code: "http_403",
  });
  const fault: Fetch = (url, init) =>
    init?.method === "POST"
      ? Promise.resolve(
          new Response(
            "<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>401</errorCode></UPnPError></detail></s:Fault></s:Body></s:Envelope>",
            {
              status: 500,
            },
          ),
        )
      : f(url, init);
  expect(await diagnose(dev(r), { fetch: fault, onWifi: true })).toMatchObject({
    state: "refusesControl",
    code: "upnp_401",
  });
});

const faultOn =
  (action: string, code: number): Fetch =>
  (url, init) =>
    init?.method === "POST" && String(init.headers?.SOAPACTION ?? "").includes(`#${action}`)
      ? Promise.resolve(
          new Response(
            `<s:Envelope><s:Body><s:Fault><detail><UPnPError><errorCode>${code}</errorCode></UPnPError></detail></s:Fault></s:Body></s:Envelope>`,
            { status: 500 },
          ),
        )
      : f(url, init);

test("description answers but control is silent or garbled: waking or busy, never refusesControl", async () => {
  const r = await start();
  const control =
    (reply: () => Promise<Response>): Fetch =>
    (url, init) =>
      init?.method === "POST" ? reply() : f(url, init);
  const d = dev(r, "aa:bb:cc:dd:ee:ff");
  expect(
    await diagnose(d, { fetch: control(() => Promise.reject(new TypeError("refused"))), onWifi: true }),
  ).toMatchObject({ state: "asleep", code: "unreachable" });
  expect(
    await diagnose(dev(r), { fetch: control(() => Promise.resolve(new Response("<x/>"))), onWifi: true }),
  ).toMatchObject({ state: "unknown", code: "bad_reply" });
});

test("a URL it cannot fetch (716): cannotReachServer, and the test is stopped again", async () => {
  const r = await start();
  const h = await diagnose(dev(r), {
    fetch: faultOn("SetAVTransportURI", 716),
    onWifi: true,
    testUrl: "https://music.example/s/test.flac",
  });
  expect(h).toMatchObject({ state: "cannotReachServer", code: "upnp_716" });
  expect(r.calls.at(-1)?.action).toBe("Stop");
});

test("a test URL it takes is ok; a device that plays is never sent one", async () => {
  const r = await start();
  expect(await diagnose(dev(r), { fetch: f, onWifi: true, testUrl: "http://192.168.1.5/t.flac" })).toMatchObject({
    state: "ok",
  });
  expect(sets(r)).toHaveLength(1);
  r.press("play");
  expect(r.state().transport).toBe("PLAYING");
  await diagnose(dev(r), { fetch: f, onWifi: true, testUrl: "http://192.168.1.5/t.flac" });
  expect(sets(r)).toHaveLength(1);
  expect(r.state().transport).toBe("PLAYING");
});

test("off the home Wi-Fi: otherNetwork without a single request; another device at the address: off", async () => {
  const r = await start();
  const none: Fetch = () => Promise.reject(new Error("must not be called"));
  expect(await diagnose(dev(r, "aa:bb:cc:dd:ee:ff"), { fetch: none, onWifi: false })).toMatchObject({
    state: "otherNetwork",
    canWake: false,
  });
  expect(await diagnose({ ...dev(r), id: "someone-else" }, { fetch: f, onWifi: true })).toMatchObject({
    state: "off",
    code: "other_device",
  });
});

test("magic packet: 6 x FF, then the MAC 16 times; 102 bytes", () => {
  const bytes = Uint8Array.from(atob(magicPacket("AA:bb:cc:dd:ee:01")), (c) => c.charCodeAt(0));
  expect(bytes.length).toBe(102);
  expect([...bytes.slice(0, 6)]).toEqual([255, 255, 255, 255, 255, 255]);
  for (let i = 0; i < 16; i++)
    expect([...bytes.slice(6 + i * 6, 12 + i * 6)]).toEqual([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 1]);
  expect(() => magicPacket("aa:bb:cc")).toThrow();
});
