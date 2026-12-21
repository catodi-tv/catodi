// The renderers this device can reach on its own network, with their addresses (the server never keeps those).
// MUSIC-5: on Android the app's own native module (`modules/catodi-ssdp`) sends a standard SSDP M-SEARCH for UPnP AV
// MediaRenderers (iPhone and iPad cast with AirPlay only, D33); the replies are parsed here (packages/upnp
// parseSsdp: private senders only, a device may only point at itself), each device is described and asked what it plays, and the server is told about it. A browser cannot
// reach the LAN and iOS has no module: there `search` is null and nothing changes (the speakers phones reported are shown, not selectable).
import { describe, type Fetch, findService, parseSsdp, profileFor, soap } from "@catodi/upnp";
import type { Lan } from "./cast.ts";
import type { Report } from "./speakers.ts";

/** Raw SSDP replies to one M-SEARCH for `target`, collected for `ms`. */
export type SsdpSearch = (target: string, ms: number) => Promise<{ from: string; text: string }[]>;

/** Standard UPnP AV only: no vendor search targets. */
export const RENDERER_TARGET = "urn:schemas-upnp-org:device:MediaRenderer:1";
/** A reply for a MediaRenderer, any version. Some devices (a light bridge, a router) answer every search with their own type. */
const isRenderer = (type: string) => /^urn:schemas-upnp-org:device:MediaRenderer:\d+$/i.test(type.trim());
const SEARCH_MS = 2500;

const found = new Map<string, Lan>();
export const lan = {
  set: (l: Lan) => void found.set(l.description.udn, l),
  get: (id: string) => found.get(id),
  all: () => [...found.values()],
  forget: (id: string) => void found.delete(id),
};

/**
 * Searches the network, keeps every renderer that answers and describes itself in `lan`, and reports it to the
 * server (`PUT /api/v1/music/renderers/{udn}`), so the speaker shows for the household and is selectable here.
 * A device that does not answer its description is skipped; one bad device never stops the others.
 */
export async function findSpeakers(deps: {
  search: SsdpSearch | null;
  fetch: Fetch;
  report(id: string, body: Report): Promise<unknown>;
  ms?: number;
}): Promise<Lan[]> {
  if (!deps.search) return [];
  const packets = await deps.search(RENDERER_TARGET, deps.ms ?? SEARCH_MS).catch(() => []);
  const locations = new Map<string, string>();
  for (const p of packets) {
    const f = parseSsdp(p.from, p.text);
    if (f && !f.byebye && f.location && isRenderer(f.target)) locations.set(f.udn, f.location);
  }
  const out = await Promise.all(
    [...locations].map(async ([udn, location]) => {
      try {
        // The device the reply named, root or embedded (a speaker's renderer is often embedded, with its own UDN).
        const description = await describe(location, { fetch: deps.fetch, udn });
        if (!isRenderer(description.deviceType) || !findService(description, "AVTransport")) return null;
        const cm = findService(description, "ConnectionManager");
        const sink = cm
          ? String(
              (await soap(deps.fetch, cm, "GetProtocolInfo", {}).catch(() => ({}) as Record<string, string>)).Sink ??
                "",
            )
          : "";
        const l: Lan = { description, profile: profileFor(description, sink), fetch: deps.fetch };
        lan.set(l);
        await deps.report(udn, {
          friendlyName: description.friendlyName.slice(0, 80) || udn,
          model: description.modelName?.slice(0, 80) ?? null,
          reachable: true,
          reason: null,
          capabilities: l.profile.capabilities,
        });
        return l;
      } catch {
        return null;
      }
    }),
  );
  return out.filter((l): l is Lan => l !== null);
}
