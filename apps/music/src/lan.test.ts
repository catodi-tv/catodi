// MUSIC-5: findSpeakers over SSDP replies. Two fake renderers answer on loopback; the replies say they came from a
// private address (as on a home network) and a fetch maps that address back to loopback. The emulated speaker lab
// (tools/fake-renderer lab.sh, CATODI_LAB=1) runs the same code over real multicast on a docker network.
import { afterAll, expect, test } from "bun:test";
import { startFakeRenderer } from "@catodi/fake-renderer";
import type { Fetch } from "@catodi/upnp";
import { findSpeakers, lan, RENDERER_TARGET, type SsdpSearch } from "./lan.ts";

const a = await startFakeRenderer({ profile: "sonos" });
const b = await startFakeRenderer({ profile: "generic" });
afterAll(async () => {
  await a.stop();
  await b.stop();
});
// Each fake is "at" its own private address; the fetch takes it back to 127.0.0.1.
const hosts = new Map([
  ["192.168.1.20", a],
  ["192.168.1.21", b],
]);
const lanUrl = (loc: string, ip: string) => loc.replace("127.0.0.1", ip);
// The reply keeps the address it was asked at, as on a real LAN (timedFetch refuses one that landed elsewhere).
const f: Fetch = (url, init) =>
  fetch(url.replace(/192\.168\.1\.2[01]/, "127.0.0.1"), init).then((r) =>
    Object.defineProperty(r, "url", { value: url }),
  );
/** A light bridge's description: a basic device, no AV services. */
const bridge = (url: string) =>
  Object.defineProperty(
    new Response(
      "<root><device><deviceType>urn:schemas-upnp-org:device:Basic:1</deviceType><friendlyName>Bridge</friendlyName><UDN>uuid:bridge-2</UDN></device></root>",
    ),
    "url",
    { value: url },
  );
const reply = (udn: string, location: string, st = RENDERER_TARGET) =>
  `HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: ${location}\r\nST: ${st}\r\nUSN: uuid:${udn}::${st}\r\n\r\n`;

test("every renderer that answers is described, kept for casting and reported; bad replies are skipped", async () => {
  const asked: { target: string; ms: number }[] = [];
  const search: SsdpSearch = async (target, ms) => {
    asked.push({ target, ms });
    const out = [...hosts].map(([ip, r]) => ({ from: ip, text: reply(r.rendererUdn, lanUrl(r.location, ip)) }));
    return [
      ...out,
      ...out, // replies come three times (three M-SEARCHes): one device each
      // Not a private sender; a reply pointing at another host; a byebye; a device that does not answer.
      { from: "8.8.8.8", text: reply("evil-1", "http://8.8.8.8/d.xml") },
      { from: "192.168.1.30", text: reply("liar-1", lanUrl(a.location, "192.168.1.20")) },
      { from: "192.168.1.21", text: `NOTIFY * HTTP/1.1\r\nNTS: ssdp:byebye\r\nUSN: uuid:${a.udn}\r\n\r\n` },
      { from: "192.168.1.40", text: reply("gone-1", "http://192.168.1.40:9/d.xml") },
      // A light bridge answers every search with its own type, and one that even claims the renderer type has no
      // AVTransport in its description: neither is a speaker.
      { from: "192.168.1.50", text: reply("bridge-1", "http://192.168.1.50/description.xml", "upnp:rootdevice") },
      { from: "192.168.1.51", text: reply("bridge-2", "http://192.168.1.51/description.xml") },
    ];
  };
  const reports: { id: string; friendlyName: string; reachable: boolean; profile?: string }[] = [];
  const found = await findSpeakers({
    search,
    fetch: (url, init) => {
      if (url.includes("192.168.1.40")) return Promise.reject(new Error("unreachable"));
      if (url.includes("192.168.1.50")) {
        asked.push({ target: "described bridge-1", ms: 0 });
        return Promise.reject(new Error("not a renderer"));
      }
      if (url.includes("192.168.1.51")) return Promise.resolve(bridge(url));
      return f(url, init);
    },
    report: async (id, body) => void reports.push({ id, ...body, profile: body.capabilities?.profile }),
    ms: 1000,
  });
  expect(asked).toEqual([{ target: "urn:schemas-upnp-org:device:MediaRenderer:1", ms: 1000 }]);
  // The Sonos fake's renderer is embedded with a UDN of its own (`…_MR`), as on a real Sonos: it is found by that one.
  const ids = [a.rendererUdn, b.rendererUdn].map((u) => u.toLowerCase()).sort();
  expect(a.rendererUdn).toEndWith("_MR");
  expect(found.map((l) => l.description.udn).sort()).toEqual(ids);
  expect(reports.map((r) => r.id).sort()).toEqual(ids);
  expect(reports.every((r) => r.reachable && r.friendlyName.length > 0 && r.profile)).toBe(true);
  // Kept for casting: the control URLs stay on the device's own address.
  const kept = lan.get(a.rendererUdn.toLowerCase());
  expect(kept?.description.location).toContain("192.168.1.20");
  expect(kept?.profile.capabilities.gapless).toBe(true);
  expect(kept?.description.services.some((s) => s.serviceType.includes("AVTransport"))).toBe(true);
  expect(
    lan.get("evil-1") ?? lan.get("liar-1") ?? lan.get("gone-1") ?? lan.get("bridge-1") ?? lan.get("bridge-2"),
  ).toBeUndefined();
});

test("no search (web) finds nothing and reports nothing; a failing search is no error", async () => {
  const report = async () => {
    throw new Error("must not report");
  };
  expect(await findSpeakers({ search: null, fetch: f, report })).toEqual([]);
  const broken: SsdpSearch = async () => {
    throw new Error("no_wifi");
  };
  expect(await findSpeakers({ search: broken, fetch: f, report })).toEqual([]);
});

/** A Philips Hue bridge's description as it serves it (a Basic device, one placeholder service, no AV services). */
const HUE = `<?xml version="1.0" encoding="UTF-8" ?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
<specVersion><major>1</major><minor>0</minor></specVersion>
<URLBase>http://192.168.1.60:80/</URLBase>
<device>
<deviceType>urn:schemas-upnp-org:device:Basic:1</deviceType>
<friendlyName>Philips hue (192.168.1.60)</friendlyName>
<manufacturer>Signify</manufacturer>
<manufacturerURL>http://www.philips-hue.com</manufacturerURL>
<modelDescription>Philips hue Personal Wireless Lighting</modelDescription>
<modelName>Philips hue bridge 2015</modelName>
<modelNumber>BSB002</modelNumber>
<modelURL>http://www.philips-hue.com</modelURL>
<serialNumber>001788fffe000001</serialNumber>
<UDN>uuid:2f402f80-da50-11e1-9b23-001788000001</UDN>
<presentationURL>index.html</presentationURL>
<iconList><icon><mimetype>image/png</mimetype><height>48</height><width>48</width><depth>24</depth><url>hue_logo_0.png</url></icon></iconList>
</device>
</root>`;
const HUE_UDN = "2f402f80-da50-11e1-9b23-001788000001";

test("a Hue bridge is no speaker, even when its reply claims the renderer type; nor is a renderer without AVTransport", async () => {
  const hueAt = "http://192.168.1.60:80/description.xml";
  const noAv = "http://192.168.1.61/d.xml";
  const search: SsdpSearch = async () => [
    // Its own types, and (some firmware echoes the searched ST) the renderer type.
    { from: "192.168.1.60", text: reply(HUE_UDN, hueAt, "upnp:rootdevice") },
    { from: "192.168.1.60", text: reply(HUE_UDN, hueAt, "urn:schemas-upnp-org:device:basic:1") },
    { from: "192.168.1.60", text: reply(HUE_UDN, hueAt) },
    { from: "192.168.1.61", text: reply("noav-1", noAv) },
  ];
  const described: string[] = [];
  const reports: string[] = [];
  const found = await findSpeakers({
    search,
    fetch: (url) => {
      described.push(url);
      const body =
        url === hueAt
          ? HUE
          : "<root><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>No AV</friendlyName><UDN>uuid:noav-1</UDN><serviceList><service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><serviceId>rc</serviceId><controlURL>/rc</controlURL></service></serviceList></device></root>";
      return Promise.resolve(Object.defineProperty(new Response(body), "url", { value: url }));
    },
    report: async (id) => void reports.push(id),
  });
  // Only the reply that claimed the renderer type was described; its description gave it away.
  expect(described.sort()).toEqual([hueAt, noAv]);
  expect(found).toEqual([]);
  expect(reports).toEqual([]);
  expect(lan.get(HUE_UDN) ?? lan.get("noav-1")).toBeUndefined();
});
