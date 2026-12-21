// SSDP replies and device descriptions. Every packet and description is untrusted: sizes are capped, a device may
// only point at itself, and parseSsdp accepts only private IPv4 senders (the native module enforces the same).
// describe() trusts its `location`: pass one from an accepted packet (or a known device). A byebye carries no
// LOCATION, so anyone on the LAN can send one for any UDN: callers drop a device on byebye only when `from` is the
// address they know for it.
import type { Describe, DeviceDescription, ParseSsdp, ServiceInfo, SsdpFound } from "../index";
import { UpnpError } from "../index";
import { blocks, tag, timedFetch } from "../soap";

/** 10/8, 172.16/12, 192.168/16, 169.254/16 (the module's rule). */
export function isPrivateIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

const hostOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === "http:" ? u.hostname : null;
  } catch {
    return null;
  }
};

export const parseSsdp: ParseSsdp = (from, text) => {
  if (text.length > 4096 || !isPrivateIpv4(from)) return null;
  const [first, ...lines] = text.split(/\r?\n/);
  if (!/^(HTTP\/1\.[01] 200|NOTIFY \* HTTP\/1\.[01])/i.test(first?.trim() ?? "")) return null;
  const h: Record<string, string> = {};
  for (const l of lines) {
    const i = l.indexOf(":");
    if (i > 0) h[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
  }
  const udn = /^uuid:([^:]+)/i.exec(h.usn ?? "")?.[1]?.toLowerCase();
  if (!udn) return null;
  const byebye = (h.nts ?? "").toLowerCase() === "ssdp:byebye";
  // A byebye carries no LOCATION; everything else must point at its own sender.
  const location = h.location ?? "";
  if (!byebye && hostOf(location) !== from) return null;
  return { udn, location, server: h.server ?? "", target: h.st ?? h.nt ?? "", from, byebye } satisfies SsdpFound;
};

const MAX_DESCRIPTION = 256 * 1024;

export const describe: Describe = async (location, { fetch, signal, udn }) => {
  const host = hostOf(location);
  if (!host) throw new UpnpError("bad_reply", "description URL is not http");
  const res = await timedFetch(fetch, location, { method: "GET" }, 3000, signal, MAX_DESCRIPTION);
  if (res.status !== 200) throw new UpnpError(`http_${res.status}`, "description not readable");
  return parseDescription(res.text, location, udn);
};

/**
 * Every `<device>` of a description with only its own XML (its fields and services, its embedded devices cut out),
 * innermost first: the root device is the last. Empty when the nesting is broken.
 */
export function ownDevices(xml: string): string[] {
  type Open = { kind: string; start: number; cuts: [number, number][] };
  const open: Open[] = [];
  const out: string[] = [];
  for (const m of xml.matchAll(/<(\/?)(?:[\w-]+:)?(device|deviceList)[\s>]/g)) {
    if (m[1] !== "/") {
      open.push({ kind: m[2] as string, start: m.index, cuts: [] });
      continue;
    }
    const top = open.pop();
    if (!top || top.kind !== m[2]) return [];
    const end = xml.indexOf(">", m.index) + 1;
    if (top.kind === "deviceList") {
      open.at(-1)?.cuts.push([top.start, end]);
      continue;
    }
    let own = "";
    let from = top.start;
    for (const [a, b] of top.cuts) {
      own += xml.slice(from, a);
      from = b;
    }
    out.push(own + xml.slice(from, end));
  }
  return open.length ? [] : out;
}

const udnOf = (device: string) => /uuid:([^<\s]+)/i.exec(tag(device, "UDN") ?? "")?.[1]?.toLowerCase();

/**
 * A friendlyName without the " - " parts the standard fields already say: the device's address, a piece of a UDN,
 * and trailing parts that start with the modelName ("Move - Move Media Renderer - <UDN>" reads "Move"). The first
 * part always stays, so a name that is only its model keeps it.
 */
export function cleanName(name: string, known: { host: string | null; udns: string[]; modelName: string | null }) {
  const low = (s: string) => s.trim().toLowerCase();
  const parts = name
    .split(" - ")
    .map((p) => p.trim())
    .filter(Boolean);
  const said = (p: string) => low(p) === known.host || (p.length >= 8 && known.udns.some((u) => u.includes(low(p))));
  const kept = parts.filter((p, i) => i === 0 || !said(p));
  if (kept.length > 1 && said(kept[0] as string)) kept.shift();
  const model = known.modelName ? low(known.modelName) : null;
  while (model && kept.length > 1 && low(kept.at(-1) as string).startsWith(model)) kept.pop();
  return kept.join(" - ");
}

/**
 * Parses a description read from `location`; URLs that leave the device's host are dropped. With `udn`, the device
 * of that UDN, root or embedded (a speaker's MediaRenderer is often an embedded device with a UDN of its own, and its
 * search reply names that UDN), with only its own services; without, the root device with every service.
 */
export function parseDescription(xml: string, location: string, udn?: string): DeviceDescription {
  const host = hostOf(location);
  const base = tag(xml, "URLBase") || location;
  const resolve = (u: string | null): string | null => {
    if (!u) return null;
    try {
      const abs = new URL(u, base).href;
      return hostOf(abs) === host ? abs : null;
    } catch {
      return null;
    }
  };
  const all = ownDevices(xml);
  const root = all.at(-1);
  const rootUdn = root && udnOf(root);
  if (!root || !rootUdn) throw new UpnpError("bad_reply", "no UDN");
  const own = udn === undefined ? root : all.find((d) => udnOf(d) === udn.toLowerCase());
  if (!own) throw new UpnpError("other_device", "the description has no device with that UDN");
  const id = udnOf(own) as string;

  let iconUrl: string | null = null;
  let best = -1;
  // An embedded device seldom has icons of its own: the root's stand in.
  for (const icon of blocks(own, "icon").length ? blocks(own, "icon") : blocks(root, "icon")) {
    const mime = (tag(icon, "mimetype") ?? "").toLowerCase();
    const size = Number(tag(icon, "width") ?? 0);
    const url = resolve(tag(icon, "url"));
    if (url && /png|jpe?g/.test(mime) && size > best) [iconUrl, best] = [url, size];
  }

  const services: ServiceInfo[] = [];
  const whole = xml.slice(Math.max(0, xml.search(/<(?:[\w-]+:)?device[\s>]/)));
  for (const s of blocks(udn === undefined ? whole : own, "service")) {
    const controlUrl = resolve(tag(s, "controlURL"));
    const eventSubUrl = resolve(tag(s, "eventSubURL"));
    const scpdUrl = resolve(tag(s, "SCPDURL"));
    const serviceType = tag(s, "serviceType");
    if (!serviceType || !controlUrl) continue;
    services.push({
      serviceType,
      serviceId: tag(s, "serviceId") ?? "",
      controlUrl,
      eventSubUrl: eventSubUrl ?? "",
      scpdUrl: scpdUrl ?? "",
    });
  }
  const modelName = tag(own, "modelName") || tag(root, "modelName") || null;
  const name = cleanName(tag(own, "friendlyName") ?? "", { host, udns: [id, rootUdn], modelName });
  return {
    udn: id,
    friendlyName: name.slice(0, 80) || id,
    manufacturer: tag(own, "manufacturer") ?? tag(root, "manufacturer") ?? "",
    modelName,
    deviceType: tag(own, "deviceType") ?? "",
    location,
    iconUrl,
    services,
  };
}

/** The first service whose type contains `:service:<name>:` (any version). */
export function findService(d: DeviceDescription, name: string): ServiceInfo | null {
  return d.services.find((s) => s.serviceType.includes(`:service:${name}:`)) ?? null;
}
