// SSDP for the fake renderer (standard UPnP discovery, UDP): answers M-SEARCH for what a MediaRenderer is and says
// hello and goodbye with NOTIFY. Joined to the multicast group (239.255.255.250:1900) inside the emulated speaker
// lab; in a test it listens on a plain port instead and the search goes there directly. Not a real device's stack.
import { createSocket } from "node:dgram";

export const SSDP_GROUP = "239.255.255.250";
export const SSDP_PORT = 1900;
export const RENDERER_TYPE = "urn:schemas-upnp-org:device:MediaRenderer:1";

export type SsdpOptions = {
  /** UDP port to listen on (default 1900; 0 = any free one, for tests). */
  port?: number;
  /** Join the multicast group and announce there (the lab). Without it only direct searches are answered. */
  multicast?: boolean;
  /** Interface address to bind (default all). */
  bind?: string;
  /** Where NOTIFY goes (default the multicast group on 1900). */
  notifyTo?: { host: string; port: number };
};

const SERVER = "Linux/5.0 UPnP/1.0 CatodiFakeRenderer/1";

/**
 * The ST/NT values this device answers to, with the USN each goes with. The renderer's own UDN names it: a speaker whose
 * MediaRenderer is an embedded device (Sonos: `RINCON_…_MR`) answers the renderer search with that one, as real ones do.
 */
const targets = (udn: string, renderer = udn) => [
  { st: "upnp:rootdevice", usn: `uuid:${udn}::upnp:rootdevice` },
  { st: `uuid:${udn}`, usn: `uuid:${udn}` },
  ...(renderer === udn ? [] : [{ st: `uuid:${renderer}`, usn: `uuid:${renderer}` }]),
  { st: RENDERER_TYPE, usn: `uuid:${renderer}::${RENDERER_TYPE}` },
];

export async function startSsdp(
  dev: { udn: string; rendererUdn?: string; location: () => string },
  o: SsdpOptions = {},
): Promise<{ port: number; stop(): Promise<void> }> {
  const sock = createSocket({ type: "udp4", reuseAddr: true });
  const notifyTo = o.notifyTo ?? { host: SSDP_GROUP, port: SSDP_PORT };
  const mine = targets(dev.udn, dev.rendererUdn);

  sock.on("message", (msg, from) => {
    const text = msg.toString("utf8");
    if (text.length > 2048 || !/^M-SEARCH \* HTTP\/1\.1/i.test(text)) return;
    const st = /^st:\s*(.+)$/im.exec(text)?.[1]?.trim();
    if (!st) return;
    const hits = st === "ssdp:all" ? mine : mine.filter((t) => t.st === st);
    for (const h of hits) {
      const reply = [
        "HTTP/1.1 200 OK",
        "CACHE-CONTROL: max-age=1800",
        "EXT:",
        `LOCATION: ${dev.location()}`,
        `SERVER: ${SERVER}`,
        `ST: ${h.st}`,
        `USN: ${h.usn}`,
        "",
        "",
      ].join("\r\n");
      sock.send(reply, from.port, from.address);
    }
  });
  await new Promise<void>((resolve, reject) => {
    sock.once("error", reject);
    sock.bind(o.port ?? SSDP_PORT, o.bind, () => {
      if (o.multicast) {
        sock.addMembership(SSDP_GROUP);
        sock.setMulticastTTL(2);
      }
      resolve();
    });
  });

  const notify = (nts: "ssdp:alive" | "ssdp:byebye") =>
    Promise.all(
      mine.map(
        (t) =>
          new Promise<void>((done) => {
            const lines = [
              "NOTIFY * HTTP/1.1",
              `HOST: ${SSDP_GROUP}:${SSDP_PORT}`,
              ...(nts === "ssdp:alive" ? ["CACHE-CONTROL: max-age=1800", `LOCATION: ${dev.location()}`] : []),
              `NT: ${t.st}`,
              `NTS: ${nts}`,
              `SERVER: ${SERVER}`,
              `USN: ${t.usn}`,
              "",
              "",
            ];
            sock.send(lines.join("\r\n"), notifyTo.port, notifyTo.host, () => done());
          }),
      ),
    );
  if (o.multicast) await notify("ssdp:alive");
  return {
    port: sock.address().port,
    async stop() {
      if (o.multicast) await notify("ssdp:byebye");
      sock.close();
    },
  };
}
