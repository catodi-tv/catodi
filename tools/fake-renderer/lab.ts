// The emulated speaker lab, the part that runs on the lab's network (lab.sh starts it in a throwaway container):
//   bun lab.ts serve --profile sonos --name Kitchen   one fake renderer, announced by SSDP (what lab.sh runs in each)
//   bun lab.ts discover                               search the network, print every renderer found as JSON
//   bun lab.ts drive                                  discover, then load and play a track on each, print states
// Standard UPnP AV only: discovery is M-SEARCH, control is packages/upnp. Never touches a real speaker: nothing here
// leaves the lab's docker network.
import { createSocket } from "node:dgram";
import { networkInterfaces } from "node:os";
import {
  createRenderer,
  type DeviceDescription,
  describe,
  type Fetch,
  findService,
  parseSsdp,
  profileFor,
  soap,
} from "@catodi/upnp";
import { type FakeProfile, startFakeRenderer } from "./index.ts";
import { RENDERER_TYPE, SSDP_GROUP, SSDP_PORT, startSsdp } from "./ssdp.ts";

export type Found = { udn: string; location: string; from: string };

/** Sends one M-SEARCH and collects answers for `waitMs`; the standard way, parsed by packages/upnp. */
export function search(
  o: { to?: { host: string; port: number }; waitMs?: number; target?: string } = {},
): Promise<Found[]> {
  const to = o.to ?? { host: SSDP_GROUP, port: SSDP_PORT };
  const sock = createSocket({ type: "udp4", reuseAddr: true });
  const found = new Map<string, Found>();
  sock.on("message", (msg, from) => {
    const f = parseSsdp(from.address, msg.toString("utf8"));
    if (f && !f.byebye && f.location) found.set(f.udn, { udn: f.udn, location: f.location, from: f.from });
  });
  return new Promise((resolve) => {
    sock.bind(0, () => {
      const q = [
        "M-SEARCH * HTTP/1.1",
        `HOST: ${SSDP_GROUP}:${SSDP_PORT}`,
        'MAN: "ssdp:discover"',
        "MX: 1",
        `ST: ${o.target ?? RENDERER_TYPE}`,
        "",
        "",
      ].join("\r\n");
      sock.send(q, to.port, to.host);
      setTimeout(() => {
        sock.close();
        resolve([...found.values()]);
      }, o.waitMs ?? 1500);
    });
  });
}

const plain: Fetch = (url, init) => fetch(url, init);

/** The device's description and what it says it plays (ConnectionManager), as the app reads a speaker. */
export async function open(f: Found) {
  const description: DeviceDescription = await describe(f.location, { fetch: plain, udn: f.udn });
  const cm = findService(description, "ConnectionManager");
  const sink = cm ? String((await soap(plain, cm, "GetProtocolInfo", {})).Sink ?? "") : "";
  return { description, profile: profileFor(description, sink) };
}

const addressOf = () =>
  Object.values(networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address;

if (import.meta.main) {
  const [cmd = "discover"] = process.argv.slice(2);
  const arg = (name: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  if (cmd === "serve") {
    const advertise = addressOf() ?? "127.0.0.1";
    const fake = await startFakeRenderer({
      profile: (arg("profile") as FakeProfile | undefined) ?? "generic",
      hostname: "0.0.0.0",
      advertise,
      port: 4150,
      trackMs: 60_000,
    });
    await startSsdp(
      { udn: fake.udn, rendererUdn: fake.rendererUdn, location: () => fake.location },
      { multicast: true },
    );
    console.log(`${arg("name") ?? "speaker"} (${fake.profile}) at ${fake.location}`);
  } else if (cmd === "discover") {
    const all = await search();
    console.log(
      JSON.stringify(
        await Promise.all(all.map(async (f) => ({ ...f, name: (await open(f)).description.friendlyName }))),
        null,
        2,
      ),
    );
  } else if (cmd === "drive") {
    const out = [];
    for (const f of await search()) {
      const { description, profile } = await open(f);
      const r = createRenderer(description, { fetch: plain, profile });
      await r.load(
        {
          itemId: "lab-1",
          url: "http://lab.invalid/tone.flac",
          mimeType: "audio/flac",
          title: "Lab tone",
          artist: "Lab",
          album: "Lab",
          artUrl: null,
          durationMs: 30_000,
          trackNumber: 1,
        },
        { play: true },
      );
      const state = await r.read();
      await r.stop();
      out.push({
        udn: f.udn,
        name: description.friendlyName,
        profile: profile.id,
        transport: state.transport,
        itemId: state.itemId,
      });
    }
    console.log(JSON.stringify(out, null, 2));
  }
}
