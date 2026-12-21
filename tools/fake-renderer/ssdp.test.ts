// The fake renderer's SSDP, over loopback unicast (the multicast group is the lab's, lab.test.ts): it answers a
// search for a MediaRenderer, for everything and for its own UDN, stays quiet for other types, and what it names
// can be described and driven with packages/upnp.
import { afterAll, expect, test } from "bun:test";
import { createSocket } from "node:dgram";
import { createRenderer, describe as describeDevice, type Fetch, profileFor } from "@catodi/upnp";
import { startFakeRenderer } from "./index.ts";
import { RENDERER_TYPE, startSsdp } from "./ssdp.ts";

const fake = await startFakeRenderer({ profile: "sonos", trackMs: 3000 });
const ssdp = await startSsdp({ udn: fake.udn, location: () => fake.location }, { port: 0, bind: "127.0.0.1" });
afterAll(async () => {
  await ssdp.stop();
  await fake.stop();
});

/** One M-SEARCH straight to the responder; the answers that arrive within `ms`. */
function ask(st: string, ms = 300): Promise<string[]> {
  const sock = createSocket("udp4");
  const got: string[] = [];
  sock.on("message", (m) => got.push(m.toString()));
  return new Promise((resolve) => {
    sock.bind(0, "127.0.0.1", () => {
      sock.send(
        `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${st}\r\n\r\n`,
        ssdp.port,
        "127.0.0.1",
      );
      setTimeout(() => {
        sock.close();
        resolve(got);
      }, ms);
    });
  });
}
const header = (reply: string, name: string) => new RegExp(`^${name}:\\s*(.+)$`, "im").exec(reply)?.[1]?.trim();

test("a search for MediaRenderer is answered with where its description is", async () => {
  const [reply, ...more] = await ask(RENDERER_TYPE);
  expect(more).toHaveLength(0);
  expect(reply).toStartWith("HTTP/1.1 200 OK");
  expect(header(reply as string, "LOCATION")).toBe(fake.location);
  expect(header(reply as string, "ST")).toBe(RENDERER_TYPE);
  expect(header(reply as string, "USN")).toBe(`uuid:${fake.udn}::${RENDERER_TYPE}`);
});

test("ssdp:all and the device's own UDN answer; another type and junk get nothing", async () => {
  expect((await ask("ssdp:all")).length).toBe(3);
  expect(await ask(`uuid:${fake.udn}`)).toHaveLength(1);
  expect(await ask("urn:schemas-upnp-org:device:MediaServer:1")).toHaveLength(0);
});

test("what it announces is a renderer that packages/upnp describes and drives", async () => {
  const f: Fetch = (url, init) => fetch(url, init);
  const [reply] = await ask(RENDERER_TYPE);
  const description = await describeDevice(header(reply as string, "LOCATION") as string, { fetch: f });
  expect(description.udn.toLowerCase()).toBe(fake.udn.toLowerCase());
  const r = createRenderer(description, { fetch: f, profile: profileFor(description, "") });
  await r.load(
    {
      itemId: "a",
      url: "http://x.invalid/a.flac",
      mimeType: "audio/flac",
      title: "A",
      artist: null,
      album: null,
      artUrl: null,
      durationMs: 3000,
      trackNumber: 1,
    },
    { play: true },
  );
  expect((await r.read()).transport).toBe("playing");
  await r.stop();
});
