import { afterEach, expect, describe as group, jest, test } from "bun:test";
import { type FakeOptions, type FakeRenderer, startEventSink, startFakeRenderer } from "@catodi/fake-renderer";
import { cleanName, ownDevices, parseDescription } from "../discovery";
import { lastChangeTransport } from "../events";
import {
  createRenderer,
  type DeviceDescription,
  type DeviceProfile,
  describe,
  diagnose,
  didl,
  type Fetch,
  parseSsdp,
  type Quirks,
  type RendererState,
  type StreamRelay,
  type Timers,
  type TrackMeta,
  UpnpError,
} from "../index";
import { getVolume, setVolume } from "../rendering";
import { formatTime, parseTime, soap, tag, xmlEscape, xmlUnescape } from "../soap";

const f: Fetch = (url, init) => fetch(url, init);

// Test profiles (W5.4 owns the real ones): the quirks spikes/cast measured, with short timings.
const base: Quirks = {
  stopBeforeLoad: false,
  firstPlayTimeoutMs: 3000,
  stuckTransitioningMs: 0,
  portChangesAtBoot: false,
  refusesHttps: false,
  alacInMp4: false,
  dlnaFlags: null,
};
const caps = { mimeTypes: ["audio/flac"], maxSampleRate: 48000, gapless: true, needsRelay: false, volume: true };
const GENERIC: DeviceProfile = { id: "generic", quirks: base, capabilities: { ...caps, profile: "generic" } };
const SONOS: DeviceProfile = {
  id: "sonos",
  quirks: { ...base, alacInMp4: true },
  capabilities: { ...caps, profile: "sonos" },
};
const LG: DeviceProfile = {
  id: "lg-webos",
  quirks: {
    ...base,
    stopBeforeLoad: true,
    firstPlayTimeoutMs: 4000,
    stuckTransitioningMs: 400,
    portChangesAtBoot: true,
    refusesHttps: true,
  },
  capabilities: { ...caps, profile: "lg-webos", gapless: false, needsRelay: true },
};

const track = (n: number, o: Partial<TrackMeta> = {}): TrackMeta => ({
  itemId: `queue-item-${n}`,
  url: `https://catodi.example/s/token${n}/track${n}.flac`,
  mimeType: "audio/flac",
  title: `Tone ${n} <&> "test"`,
  artist: "Ada Vale",
  album: "Fixtures",
  artUrl: `https://catodi.example/c/cover${n}.jpg`,
  durationMs: null,
  trackNumber: n,
  ...o,
});

const fakes: FakeRenderer[] = [];
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
  for (const r of fakes.splice(0)) await r.stop();
});
async function setup(
  profile: DeviceProfile,
  o: FakeOptions,
  extra: { relay?: StreamRelay; events?: boolean; timers?: Timers } = {},
) {
  const fake = await startFakeRenderer(o);
  fakes.push(fake);
  let events: ReturnType<typeof startEventSink> | undefined;
  if (extra.events) {
    events = startEventSink();
    stops.push(events.stop);
  }
  const d = await describe(fake.location, { fetch: f });
  const r = createRenderer(d, {
    fetch: f,
    profile,
    relay: extra.relay,
    events: events?.sink,
    pollMs: 100,
    timers: extra.timers,
  });
  return { fake, r, d, events };
}
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await Bun.sleep(20);
  }
};
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof UpnpError ? e.code : String(e);
  }
  return "resolved";
};

group("xml and time", () => {
  test("escape round trip and tags", () => {
    const s = `a<b>&"c'`;
    expect(xmlUnescape(xmlEscape(s))).toBe(s);
    expect(xmlUnescape("&#233;&#x41;")).toBe("éA");
    expect(xmlUnescape("a&#99999999;b&#x110000;")).toBe("a&#99999999;b&#x110000;");
    expect(tag("<u:X><Foo>1 &amp; 2</Foo><Bar/></u:X>", "Foo")).toBe("1 & 2");
    expect(tag("<u:X><Bar/></u:X>", "Bar")).toBe("");
    expect(tag("<a/>", "Missing")).toBeNull();
  });
  test("times", () => {
    expect(parseTime("0:03:12")).toBe(192_000);
    expect(parseTime("01:00:00.5")).toBe(3_600_500);
    expect(parseTime("NOT_IMPLEMENTED")).toBeNull();
    expect(formatTime(3_725_900)).toBe("1:02:05");
  });
});

group("parseSsdp", () => {
  const reply = (loc: string, extra = "") =>
    `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nLOCATION: ${loc}\r\nSERVER: Linux UPnP/1.0 Sonos/80.1\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\nUSN: uuid:RINCON_000E58FA4E0001400::urn:schemas-upnp-org:device:MediaRenderer:1\r\n${extra}\r\n`;
  test("a reply from the device itself", () => {
    expect(parseSsdp("192.168.1.70", reply("http://192.168.1.70:1400/xml/device_description.xml"))).toEqual({
      udn: "rincon_000e58fa4e0001400",
      location: "http://192.168.1.70:1400/xml/device_description.xml",
      server: "Linux UPnP/1.0 Sonos/80.1",
      target: "urn:schemas-upnp-org:device:MediaRenderer:1",
      from: "192.168.1.70",
      byebye: false,
    });
  });
  test("refuses rogue and unusable packets", () => {
    expect(parseSsdp("192.168.1.70", reply("http://192.168.1.99:1400/x.xml"))).toBeNull();
    expect(parseSsdp("8.8.8.8", reply("http://8.8.8.8:1400/x.xml"))).toBeNull();
    expect(parseSsdp("192.168.1.70", reply("https://192.168.1.70/x.xml"))).toBeNull();
    expect(parseSsdp("192.168.1.70", reply("http://192.168.1.70/x.xml", "X: ".padEnd(5000, "a")))).toBeNull();
    expect(parseSsdp("192.168.1.70", "M-SEARCH * HTTP/1.1\r\nST: ssdp:all\r\nUSN: uuid:abc\r\n\r\n")).toBeNull();
    expect(parseSsdp("192.168.1.70", "HTTP/1.1 200 OK\r\nLOCATION: http://192.168.1.70/\r\n\r\n")).toBeNull();
  });
  test("byebye without LOCATION", () => {
    const p = parseSsdp(
      "10.0.0.5",
      "NOTIFY * HTTP/1.1\r\nNT: upnp:rootdevice\r\nNTS: ssdp:byebye\r\nUSN: uuid:ABC-1::upnp:rootdevice\r\n\r\n",
    );
    expect(p?.byebye).toBe(true);
    expect(p?.udn).toBe("abc-1");
  });
});

group("describe", () => {
  // A speaker as a real one is built: a root player, an embedded media server and an embedded renderer, each with a
  // UDN and a ConnectionManager of its own. Its search reply names the renderer's UDN (`…_MR`).
  const svc = (t: string, path: string) =>
    `<service><serviceType>urn:schemas-upnp-org:service:${t}:1</serviceType><serviceId>urn:upnp-org:serviceId:${t}</serviceId><controlURL>${path}/${t}/Control</controlURL><eventSubURL>${path}/${t}/Event</eventSubURL><SCPDURL>/xml/${t}1.xml</SCPDURL></service>`;
  const speaker =
    `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>urn:schemas-upnp-org:device:ZonePlayer:1</deviceType>` +
    `<friendlyName>Kitchen player</friendlyName><manufacturer>Acme</manufacturer><modelName>Box</modelName><UDN>uuid:SPK_1</UDN>` +
    `<iconList><icon><mimetype>image/png</mimetype><width>48</width><url>/img/i.png</url></icon></iconList>` +
    `<serviceList>${svc("DeviceProperties", "")}</serviceList><deviceList>` +
    `<device><deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType><friendlyName>Kitchen server</friendlyName><UDN>uuid:SPK_1_MS</UDN><serviceList>${svc("ContentDirectory", "/MediaServer")}${svc("ConnectionManager", "/MediaServer")}</serviceList></device>` +
    `<device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>Kitchen renderer</friendlyName><UDN>uuid:SPK_1_MR</UDN><serviceList>${svc("RenderingControl", "/MediaRenderer")}${svc("ConnectionManager", "/MediaRenderer")}${svc("AVTransport", "/MediaRenderer")}</serviceList></device>` +
    `</deviceList></device></root>`;
  const at = "http://192.168.1.70:1400/xml/device_description.xml";

  test("an embedded renderer by its UDN: its own fields and services, the root's icon and manufacturer", () => {
    const d = parseDescription(speaker, at, "spk_1_mr");
    expect(d.udn).toBe("spk_1_mr");
    expect(d.deviceType).toBe("urn:schemas-upnp-org:device:MediaRenderer:1");
    expect(d.friendlyName).toBe("Kitchen renderer");
    expect(d.manufacturer).toBe("Acme");
    expect(d.iconUrl).toBe("http://192.168.1.70:1400/img/i.png");
    expect(d.services.map((s) => s.serviceType.split(":")[3])).toEqual([
      "RenderingControl",
      "ConnectionManager",
      "AVTransport",
    ]);
    // The renderer's ConnectionManager, not the media server's (its sink is what the speaker plays).
    expect(d.services[1]?.controlUrl).toBe("http://192.168.1.70:1400/MediaRenderer/ConnectionManager/Control");
  });
  test("without a UDN the root device with every service, as before; an unknown UDN is refused", () => {
    const d = parseDescription(speaker, at);
    expect(d.udn).toBe("spk_1");
    expect(d.friendlyName).toBe("Kitchen player");
    expect(d.services).toHaveLength(6);
    expect(() => parseDescription(speaker, at, "someone-else")).toThrow();
  });
  test("a renderer's name drops the parts its address, UDN and modelName already say (MUSIC-30)", () => {
    // The shape a real speaker without a room name sends: root "<address> - <model> - <UDN>", embedded renderer
    // "<model> - <model> Media Renderer - <UDN>". Made-up values.
    const xml =
      `<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>urn:schemas-upnp-org:device:ZonePlayer:1</deviceType>` +
      `<friendlyName>192.168.1.70 - Acme Move - ACME_0011223344</friendlyName><manufacturer>Acme</manufacturer><modelName>Acme Move</modelName><UDN>uuid:ACME_001122334401400</UDN>` +
      `<deviceList><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>` +
      `<friendlyName>Acme Move - Acme Move Media Renderer - ACME_0011223344</friendlyName><UDN>uuid:ACME_001122334401400_MR</UDN>` +
      `<serviceList>${svc("AVTransport", "/MediaRenderer")}</serviceList></device></deviceList></device></root>`;
    expect(parseDescription(xml, at, "acme_001122334401400_mr").friendlyName).toBe("Acme Move");
    expect(parseDescription(xml, at).friendlyName).toBe("Acme Move");
    // Names people chose stay whole.
    const known = { host: "192.168.1.70", udns: ["acme_1_mr"], modelName: "Box" };
    expect(cleanName("Kitchen renderer", known)).toBe("Kitchen renderer");
    expect(cleanName("Box - Kitchen", known)).toBe("Box - Kitchen");
    expect(cleanName("Kitchen - Box Media Renderer", known)).toBe("Kitchen");
    expect(cleanName("Box", known)).toBe("Box");
    expect(cleanName("", known)).toBe("");
  });
  test("ownDevices cuts the embedded devices out of each device, root last; broken nesting gives none", () => {
    const own = ownDevices(speaker);
    expect(own).toHaveLength(3);
    expect(own[2]).toContain("uuid:SPK_1<");
    expect(own[2]).not.toContain("SPK_1_MR");
    expect(own[1]).toContain("SPK_1_MR");
    expect(ownDevices("<root><device><deviceList><device></deviceList></device></root>")).toEqual([]);
  });
  test("Sonos: services of the embedded MediaRenderer, root UDN, largest icon", async () => {
    const fake = await startFakeRenderer({ profile: "sonos" });
    fakes.push(fake);
    const d = await describe(fake.location, { fetch: f });
    expect(d.udn).toBe("rincon_000e58fa4e0001400");
    expect(d.modelName).toBe("Sonos Move");
    expect(d.iconUrl).toEndWith("/img/icon-120.png");
    const av = d.services.find((s) => s.serviceType.includes("AVTransport"));
    expect(av?.controlUrl).toBe(new URL("/MediaRenderer/AVTransport/Control", fake.location).href);
  });
  test("Check again on a speaker remembered by its embedded renderer's UDN (…_MR): ok, not off", async () => {
    const fake = await startFakeRenderer({ profile: "sonos", slowStartMs: 0, stopMs: 0 });
    fakes.push(fake);
    expect(fake.rendererUdn).not.toBe(fake.udn);
    const h = await diagnose(
      { id: fake.rendererUdn.toLowerCase(), location: fake.location, wakeMac: null },
      {
        fetch: f,
        onWifi: true,
      },
    );
    expect(h).toMatchObject({ state: "ok", code: null });
  });
  test("LG: a new port after a reboot; the new description is the address", async () => {
    const fake = await startFakeRenderer({ profile: "lg" });
    fakes.push(fake);
    const before = await describe(fake.location, { fetch: f });
    const oldLocation = fake.location;
    await fake.reboot();
    expect(fake.location).not.toBe(oldLocation);
    expect(await code(describe(oldLocation, { fetch: f }))).toBe("unreachable");
    const after = await describe(fake.location, { fetch: f });
    expect(after.udn).toBe(before.udn);
    expect(after.services[0]?.controlUrl).toStartWith(new URL(fake.location).origin);
  });
  test("drops service URLs that point at another host", async () => {
    const xml =
      "<root><device><UDN>uuid:x-1</UDN><friendlyName>X</friendlyName><serviceList><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>http://10.9.9.9/c</controlURL></service></serviceList></device></root>";
    const fakeFetch: Fetch = async () => ({ status: 200, headers: { get: () => null }, text: async () => xml });
    const d = await describe("http://192.168.1.5:49152/desc.xml", { fetch: fakeFetch });
    expect(d.services).toEqual([]);
  });
});

group("soap limits", () => {
  test("a description that redirects elsewhere is refused, followed or not", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(null, { status: 302, headers: { location: "http://203.0.113.9/d.xml" } }),
    });
    try {
      expect(await code(describe(`http://127.0.0.1:${server.port}/d.xml`, { fetch: f }))).toBe("bad_reply");
      // A fetch that ignores redirect: "manual" (React Native) lands elsewhere: its `url` gives it away.
      const xml = "<root><device><UDN>uuid:x-1</UDN></device></root>";
      const follows: Fetch = async () =>
        ({
          status: 200,
          url: "http://203.0.113.9/d.xml",
          headers: { get: () => null },
          text: async () => xml,
        }) as never;
      expect(await code(describe("http://192.168.1.5:49152/desc.xml", { fetch: follows }))).toBe("bad_reply");
    } finally {
      await server.stop(true);
    }
  });
  test("a body that never ends times out", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("<s:Envelope>")) })),
    });
    try {
      const t0 = Date.now();
      const svc = { controlUrl: `http://127.0.0.1:${server.port}/c`, serviceType: "urn:x" };
      expect(await code(soap(f, svc, "Play", {}, { timeoutMs: 300 }))).toBe("timeout");
      expect(Date.now() - t0).toBeLessThan(1500);
    } finally {
      await server.stop(true);
    }
  });
  test("a streamed body without Content-Length is cut off at the cap", async () => {
    const chunk = new Uint8Array(64 * 1024).fill(65);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(new ReadableStream({ pull: (c) => c.enqueue(chunk) })),
    });
    try {
      expect(await code(describe(`http://127.0.0.1:${server.port}/d.xml`, { fetch: f }))).toBe("bad_reply");
    } finally {
      await server.stop(true);
    }
  });
});

group("didl", () => {
  test("escapes, carries art, duration and flags", () => {
    const x = didl(track(1, { durationMs: 192_400 }), { dlnaFlags: "DLNA.ORG_OP=01" });
    expect(x).toContain('<item id="queue-item-1"');
    expect(x).toContain("<dc:title>Tone 1 &lt;&amp;&gt; &quot;test&quot;</dc:title>");
    expect(x).toContain('protocolInfo="http-get:*:audio/flac:DLNA.ORG_OP=01" duration="0:03:12.000"');
    expect(x).toContain("<upnp:albumArtURI");
    expect(x).toContain("<upnp:originalTrackNumber>1</upnp:originalTrackNumber>");
    expect(didl(track(2, { artUrl: null, artist: null }))).not.toContain("albumArtURI");
  });
});

group("renderer: generic", () => {
  test("load, play, pause, seek and read name our item", async () => {
    const { fake, r } = await setup(GENERIC, { profile: "generic" });
    await r.load(track(1), { play: true, positionMs: 30_000 });
    let s = await r.read();
    expect(s.transport).toBe("playing");
    expect(s.itemId).toBe("queue-item-1");
    expect(s.positionMs).toBeGreaterThanOrEqual(30_000);
    expect(s.durationMs).toBe(180_000);
    await r.pause();
    expect((await r.read()).transport).toBe("paused");
    await r.seek(60_000);
    s = await r.read();
    expect(s.positionMs).toBe(60_000);
    expect(fake.calls.find((c) => c.action === "SetAVTransportURI")?.args.CurrentURIMetaData).toContain("Tone 1");
  });
  test("gapless: SetNext plays the next track with no stop in between", async () => {
    const { fake, r } = await setup(GENERIC, { profile: "generic" });
    await r.load(track(1, { durationMs: 1000 }), { play: true });
    await r.setNext(track(2, { durationMs: 60_000 }));
    await until(() => fake.history.includes(`start ${track(2).url}`));
    // From the moment track 1 played until track 2 started, the transport never left PLAYING.
    const h = fake.history.slice(fake.history.indexOf("PLAYING"));
    expect(h.slice(0, h.indexOf(`start ${track(2).url}`))).toEqual(["PLAYING"]);
    const s = await r.read();
    expect([s.itemId, s.transport]).toEqual(["queue-item-2", "playing"]);
    await r.setNext(null);
    expect(fake.state().next).toBeNull();
  });
  test("something else playing shows as a foreign title", async () => {
    const { fake, r } = await setup(GENERIC, { profile: "generic" });
    fake.playForeign("Evening News");
    expect(await r.read()).toMatchObject({ itemId: null, foreignTitle: "Evening News", transport: "playing" });
  });
  test("RenderingControl volume", async () => {
    const { fake, d } = await setup(GENERIC, { profile: "generic" });
    const rc = d.services.find((s) => s.serviceType.includes("RenderingControl"));
    if (!rc) throw new Error("no RenderingControl");
    await setVolume(f, rc, 140);
    expect(await getVolume(f, rc)).toBe(100);
    expect(fake.state().volume).toBe(100);
  });
  test("an unknown action is a upnp_401 fault", async () => {
    const { d } = await setup(GENERIC, { profile: "generic" });
    const av = d.services.find((s) => s.serviceType.includes("AVTransport"));
    if (!av) throw new Error("no AVTransport");
    expect(await code(soap(f, av, "AddURIToQueue", { InstanceID: 0 }))).toBe("upnp_401");
  });
});

group("renderer: live state", () => {
  test("events: a pause on the speaker shows within 2 s", async () => {
    const { fake, r, events } = await setup(GENERIC, { profile: "generic" }, { events: true });
    await r.load(track(1), { play: true });
    const seen: RendererState[] = [];
    const stop = r.watch(
      (s) => seen.push(s),
      (e) => {
        throw e;
      },
    );
    stops.push(stop);
    await until(() => seen.length > 0 && (events?.received.length ?? 0) > 0);
    const t0 = Date.now();
    fake.press("pause");
    await until(() => seen.at(-1)?.transport === "paused", 2000);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(lastChangeTransport(events?.received.at(-1)?.body ?? "")).toBe("PAUSED_PLAYBACK");
  });
  test("without events it polls", async () => {
    const { fake, r } = await setup(GENERIC, { profile: "generic" });
    await r.load(track(1), { play: true });
    const seen: RendererState[] = [];
    stops.push(
      r.watch(
        (s) => seen.push(s),
        () => {},
      ),
    );
    fake.press("pause");
    await until(() => seen.at(-1)?.transport === "paused", 1000);
  });
  test("events that never arrive: the backup read notices and it polls", async () => {
    const { fake, d } = await setup(GENERIC, { profile: "generic" });
    // The device accepts this CALLBACK, but its NOTIFYs go nowhere.
    const sink = { callbackUrl: "http://127.0.0.1:1/upnp/x", listen: () => () => {} };
    const r = createRenderer(d, { fetch: f, profile: GENERIC, events: sink, pollMs: 100 });
    await r.load(track(1), { play: true });
    const seen: RendererState[] = [];
    stops.push(
      r.watch(
        (s) => seen.push(s),
        () => {},
      ),
    );
    await until(() => seen.length > 0);
    fake.press("pause");
    await until(() => seen.at(-1)?.transport === "paused", 1500);
    // Now polling at pollMs.
    fake.press("play");
    await until(() => seen.at(-1)?.transport === "playing", 500);
  });
  test("a refused subscription falls back to polling", async () => {
    const { fake, d } = await setup(GENERIC, { profile: "generic" });
    const sink = { callbackUrl: "http://127.0.0.1:1/upnp/x", listen: () => () => {} };
    const broken = { ...d, services: d.services.map((s) => ({ ...s, eventSubUrl: `${s.eventSubUrl}.missing` })) };
    const r = createRenderer(broken, { fetch: f, profile: GENERIC, events: sink, pollMs: 100 });
    await r.load(track(1), { play: true });
    const seen: RendererState[] = [];
    stops.push(
      r.watch(
        (s) => seen.push(s),
        () => {},
      ),
    );
    fake.press("pause");
    await until(() => seen.at(-1)?.transport === "paused", 1500);
  });
});

group("renderer: subscription renewal", () => {
  const d: DeviceDescription = {
    udn: "x-1",
    friendlyName: "X",
    manufacturer: "",
    modelName: null,
    deviceType: "",
    location: "http://192.168.1.5/d.xml",
    iconUrl: null,
    services: [
      {
        serviceType: "urn:schemas-upnp-org:service:AVTransport:1",
        serviceId: "",
        controlUrl: "http://192.168.1.5/c",
        eventSubUrl: "http://192.168.1.5/e",
        scpdUrl: "",
      },
    ],
  };
  const flush = async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve();
  };
  /** A scripted device: SUBSCRIBE answers by `mode`, SOAP reads answer PLAYING; `log` records what was sent. */
  function scripted() {
    const log: string[] = [];
    const st = { mode: "ok" as "ok" | "412" | "fail" | "hang", n: 0, release: () => {} };
    const reply = (status: number, h: Record<string, string> = {}, body = "") => ({
      status,
      headers: { get: (k: string) => h[k.toLowerCase()] ?? null },
      text: async () => body,
    });
    const fx: Fetch = async (_url, init) => {
      const h = init?.headers ?? {};
      if (init?.method === "UNSUBSCRIBE") {
        log.push(`unsubscribe ${h.SID}`);
        return reply(200);
      }
      if (init?.method === "SUBSCRIBE") {
        log.push(h.SID ? `renew ${h.SID}` : "subscribe");
        if (h.SID && st.mode === "hang") await new Promise<void>((r) => (st.release = r));
        else if (h.SID && st.mode !== "ok") return reply(412);
        if (!h.SID && st.mode === "fail") return reply(500);
        return reply(200, { sid: h.SID ?? `uuid:s${++st.n}`, timeout: "Second-60" });
      }
      const action = /#(\w+)"/.exec(h.SOAPACTION ?? "")?.[1] ?? "";
      log.push(action);
      const inner =
        action === "GetTransportInfo"
          ? "<CurrentTransportState>PLAYING</CurrentTransportState>"
          : "<TrackURI></TrackURI><RelTime>0:00:01</RelTime>";
      return reply(
        200,
        {},
        `<s:Envelope><s:Body><u:${action}Response>${inner}</u:${action}Response></s:Body></s:Envelope>`,
      );
    };
    let notify: ((sid: string, body: string) => void) | undefined;
    const events = {
      callbackUrl: "http://192.168.1.9/upnp/t",
      listen: (fn: (sid: string, body: string) => void) => {
        notify = fn;
        return () => (notify = undefined);
      },
    };
    return { log, st, fx, events, notify: (sid: string) => notify?.(sid, "") };
  }
  const reads = (log: string[]) => log.filter((l) => l === "GetTransportInfo").length;

  test("renews at half the timeout, re-subscribes after 412, polls when renewal fails", async () => {
    jest.useFakeTimers();
    try {
      const { log, st, fx, events, notify } = scripted();
      const r = createRenderer(d, { fetch: fx, profile: GENERIC, events });
      const stop = r.watch(
        () => {},
        () => {},
      );
      await flush();
      expect(log[0]).toBe("subscribe");
      jest.advanceTimersByTime(29_000);
      await flush();
      expect(log.filter((l) => l.startsWith("renew"))).toEqual([]);
      st.mode = "412";
      jest.advanceTimersByTime(1_000);
      await flush();
      expect(log.filter((l) => /^(renew|subscribe)/.test(l))).toEqual(["subscribe", "renew uuid:s1", "subscribe"]);
      // Events of the forgotten sid are ignored; the new one's are read.
      let n = reads(log);
      notify("uuid:s1");
      await flush();
      expect(reads(log)).toBe(n);
      notify("uuid:s2");
      await flush();
      expect(reads(log)).toBe(n + 1);
      // The next renewal fails outright: unsubscribe and poll.
      st.mode = "fail";
      jest.advanceTimersByTime(30_000);
      await flush();
      expect(log).toContain("unsubscribe uuid:s2");
      n = reads(log);
      jest.advanceTimersByTime(2_000);
      await flush();
      expect(reads(log)).toBe(n + 1);
      stop();
    } finally {
      jest.useRealTimers();
    }
  });
  test("a renewal in flight when the watch stops unsubscribes and reads nothing more", async () => {
    jest.useFakeTimers();
    try {
      const { log, st, fx, events } = scripted();
      const r = createRenderer(d, { fetch: fx, profile: GENERIC, events });
      const stop = r.watch(
        () => {},
        () => {},
      );
      await flush();
      st.mode = "hang";
      jest.advanceTimersByTime(30_000);
      await flush();
      expect(log.at(-1)).toBe("renew uuid:s1");
      stop();
      const n = reads(log);
      st.release();
      await flush();
      expect(log.filter((l) => l.startsWith("unsubscribe"))).toEqual(["unsubscribe uuid:s1", "unsubscribe uuid:s1"]);
      jest.advanceTimersByTime(60_000);
      await flush();
      expect(reads(log)).toBe(n);
    } finally {
      jest.useRealTimers();
    }
  });
});

group("renderer: no brand queue (plan §3)", () => {
  test("no renderer has a queue of its own, a Sonos profile neither", async () => {
    for (const [p, profile] of [
      [GENERIC, "generic"],
      [SONOS, "sonos"],
    ] as const) {
      const { r } = await setup(p, { profile });
      expect("sonosQueue" in r).toBe(false);
    }
  });
});

group("renderer: LG quirks", () => {
  const relayCalls: { url: string; slot: string; deviceIp: string }[] = [];
  const relay: StreamRelay = {
    async wrap(url, o) {
      relayCalls.push({ url, slot: o.slot, deviceIp: o.deviceIp });
      return `http://127.0.0.1:9/r/${relayCalls.length}/${url.split("/").pop()}`;
    },
    async release() {},
  };
  test("gapless through the relay: the track the device moved on to becomes current", async () => {
    const calls: string[] = [];
    const urls = new Map<string, string>();
    const keyed: StreamRelay = {
      async wrap(url, o) {
        calls.push(`${o.slot} ${url.split("/").pop()}`);
        if (!urls.has(url)) urls.set(url, `http://127.0.0.1:9/r/${urls.size}.flac`);
        return urls.get(url) as string;
      },
      async release() {},
    };
    const profile: DeviceProfile = { ...GENERIC, quirks: { ...base, refusesHttps: true } };
    const { fake, r } = await setup(profile, { profile: "generic" }, { relay: keyed });
    await r.load(track(1, { durationMs: 1000 }), { play: true });
    await r.setNext(track(2, { durationMs: 60_000 }));
    await until(() => fake.history.includes(`start ${urls.get(track(2).url)}`));
    await r.setNext(track(3));
    expect(calls).toEqual(["current track1.flac", "next track2.flac", "current track2.flac", "next track3.flac"]);
    expect((await r.read()).itemId).toBe("queue-item-2");
  });
  test("HTTPS without a relay is refused with 716 by the device", async () => {
    const { fake, d } = await setup(LG, { profile: "lg", slowStartMs: 0, stopMs: 0 });
    const r = createRenderer(d, { fetch: f, profile: { ...LG, quirks: { ...LG.quirks, refusesHttps: false } } });
    expect(await code(r.load(track(1)))).toBe("upnp_716");
    expect(fake.calls.at(-1)?.action).toBe("SetAVTransportURI");
    const r2 = createRenderer(d, { fetch: f, profile: LG });
    expect(await code(r2.load(track(1)))).toBe("upnp_716");
  });
  test("relay, Stop-before-load, slow first Play", async () => {
    const { fake, r } = await setup(LG, { profile: "lg", slowStartMs: 600, stopMs: 300 }, { relay });
    const t0 = Date.now();
    await r.load(track(1), { play: true });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(550);
    expect(relayCalls.at(-1)).toMatchObject({ url: track(1).url, slot: "current", deviceIp: "127.0.0.1" });
    expect(await r.read()).toMatchObject({ transport: "playing", itemId: "queue-item-1" });
    // A second load while playing: the LG refuses SetAVTransportURI unless STOPPED, so it Stops and waits first.
    await r.load(track(2), { play: true });
    expect(await r.read()).toMatchObject({ transport: "playing", itemId: "queue-item-2" });
    const actions = fake.calls.map((c) => c.action).filter((a) => a !== "GetTransportInfo" && a !== "GetPositionInfo");
    expect(actions.slice(-3)).toEqual(["Stop", "SetAVTransportURI", "Play"]);
    // No gapless on this profile: setNext sends nothing.
    const n = fake.calls.length;
    await r.setNext(track(3));
    expect(fake.calls.length).toBe(n);
  });
  test("stuck LG_TRANSITIONING: Stop, load again and play", async () => {
    const { fake, r } = await setup(LG, { profile: "lg", slowStartMs: 100, stopMs: 100 }, { relay });
    fake.jam();
    await r.load(track(1), { play: true });
    expect(fake.history).toContain("LG_TRANSITIONING");
    expect((await r.read()).transport).toBe("playing");
  });
  test("injected timers drive the poll, the settle waits and the SOAP timeouts", async () => {
    // The Music app's timers on Android (src/cast-native.ts): the JS globals stall there with the screen off.
    const asked: number[] = [];
    const timers: Timers = {
      setTimeout: (fn, ms) => {
        asked.push(ms);
        return setTimeout(fn, ms);
      },
      clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    };
    const { fake, r } = await setup(LG, { profile: "lg", slowStartMs: 100, stopMs: 100 }, { relay, timers });
    fake.jam();
    await r.load(track(1), { play: true });
    const seen: RendererState[] = [];
    const stop = r.watch(
      (s) => seen.push(s),
      () => {},
    );
    await until(() => seen.length >= 2);
    stop();
    expect(asked).toContain(5000); // a SOAP timeout
    expect(asked).toContain(250); // STEP_MS while it settles
    expect(asked).toContain(100); // pollMs
  });
  test("701 while stuck: commands Stop and retry once", async () => {
    const { fake, r } = await setup(LG, { profile: "lg", slowStartMs: 0, stopMs: 0 }, { relay });
    await r.load(track(1));
    fake.jam();
    await soap(f, r.description.services.find((s) => s.serviceType.includes("AVTransport")) as never, "Play", {
      InstanceID: 0,
      Speed: 1,
    });
    expect(fake.state().transport).toBe("LG_TRANSITIONING");
    await r.play();
    expect(fake.state().transport).toBe("PLAYING");
  });
  test("701 on pause, seek or setNext never sends Stop; a 701 outside transitioning is rethrown", async () => {
    const lgGapless = { ...LG, capabilities: { ...LG.capabilities, gapless: true } };
    const { fake, r } = await setup(lgGapless, { profile: "lg", slowStartMs: 0, stopMs: 0 }, { relay });
    await r.load(track(1));
    const stops = () => fake.calls.filter((c) => c.action === "Stop").length;
    const n = stops();
    // STOPPED: Pause is refused with 701, and play()'s recovery does not Stop a device that is not transitioning.
    expect(await code(r.pause())).toBe("upnp_701");
    fake.jam();
    await soap(f, r.description.services.find((s) => s.serviceType.includes("AVTransport")) as never, "Play", {
      InstanceID: 0,
      Speed: 1,
    });
    expect(await code(r.setNext(track(2)))).toBe("upnp_701");
    expect(await code(r.seek(1000))).toBe("upnp_701");
    expect(await code(r.pause())).toBe("upnp_701");
    expect(stops()).toBe(n);
    expect(fake.state().transport).toBe("LG_TRANSITIONING");
  });
  test("first Play slower than the profile allows times out", async () => {
    const { r } = await setup(
      { ...LG, quirks: { ...LG.quirks, firstPlayTimeoutMs: 300, stuckTransitioningMs: 0 } },
      { profile: "lg", slowStartMs: 2000, stopMs: 0 },
      { relay },
    );
    expect(await code(r.load(track(1), { play: true }))).toBe("timeout");
  });
});
