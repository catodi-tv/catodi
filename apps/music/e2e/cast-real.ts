// Casting against a REAL speaker on the LAN (.local/AGENTS.local.md "Real Sonos"): the app's own cast session (src/cast.ts)
// drives it through packages/upnp, and the speaker fetches signed cast URLs from staging as the Test account
// (cast-real-run.ts signs in from .local/music-test.env, or MUSIC_ENV, and signs out after), so the real transport timings exercise the cast state. Runs in a host-network container:
//
//   docker run --rm --network host -v <repo>:<repo> -w <worktree> oven/bun:1.4.5 \
//     bun apps/music/e2e/cast-real.ts <state|discover|run> [--speaker 192.168.1.70] [--volume 1] [--only a,b]
//
// `state` and `discover` only read. `run` first reads the speaker and refuses when it plays or is paused with
// something that is not ours (never interrupts someone), sets the volume (default 1, at most 3), runs the scenarios,
// then stops the speaker and restores its volume. Standard UPnP AV only.
import { createSocket } from "node:dgram";
import { type DeviceDescription, describe, type Fetch, profileFor, soap } from "@catodi/upnp";

const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? d) : d;
};
export const f: Fetch = (url, init) => fetch(url, init);

export async function speakerAt(ip: string) {
  // The MediaRenderer is an embedded device (its UDN ends in _MR), as the SSDP search for MediaRenderer names it.
  const location = `http://${ip}:1400/xml/device_description.xml`;
  const root = await describe(location, { fetch: f });
  const description = await describe(location, { fetch: f, udn: `${root.udn}_mr` }).catch(() => root);
  const cm = description.services.find((s) => s.serviceType.includes("ConnectionManager"));
  const sink = cm ? String((await soap(f, cm, "GetProtocolInfo", {})).Sink ?? "") : "";
  return { description, profile: profileFor(description, sink), fetch: f };
}

const svc = (d: DeviceDescription, kind: string) => {
  const s = d.services.find((x) => x.serviceType.includes(kind));
  if (!s) throw new Error(`no ${kind}`);
  return s;
};
export async function readRaw(d: DeviceDescription) {
  const av = svc(d, "AVTransport");
  const [info, pos, media, vol] = await Promise.all([
    soap(f, av, "GetTransportInfo", { InstanceID: 0 }),
    soap(f, av, "GetPositionInfo", { InstanceID: 0 }),
    soap(f, av, "GetMediaInfo", { InstanceID: 0 }),
    soap(f, svc(d, "RenderingControl"), "GetVolume", { InstanceID: 0, Channel: "Master" }),
  ]);
  return {
    state: String(info.CurrentTransportState),
    uri: String(pos.TrackURI ?? ""),
    rel: String(pos.RelTime ?? ""),
    next: String(media.NextURI ?? ""),
    volume: Number(vol.CurrentVolume),
  };
}

async function discover() {
  const sock = createSocket({ type: "udp4" });
  const got = new Map<string, string>();
  sock.on("message", (m, r) => {
    const loc = /^location:\s*(.+)$/im.exec(m.toString())?.[1]?.trim();
    if (loc) got.set(r.address, loc);
  });
  await new Promise<void>((r) => sock.bind(0, () => r()));
  const q = `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n`;
  for (const at of [0, 400, 800]) setTimeout(() => sock.send(q, 1900, "239.255.255.250"), at);
  await Bun.sleep(2500);
  sock.close();
  for (const [ip, loc] of got) {
    const d = await describe(loc, { fetch: f }).catch(() => null);
    console.log(ip, d?.friendlyName, d?.manufacturer, d?.modelName);
  }
}

if (import.meta.main) {
  const cmd = process.argv[2];
  const ip = arg("speaker", "192.168.1.70");
  if (cmd === "discover") await discover();
  else if (cmd === "state") {
    const s = await speakerAt(ip);
    console.log(s.description.friendlyName, s.profile.id, await readRaw(s.description));
  } else if (cmd === "run") {
    const { runAll } = await import("./cast-real-run.ts");
    const only = arg("only", "");
    await runAll(ip, Math.min(3, Number(arg("volume", "1"))), only ? only.split(",") : null);
    // A failed scenario may leave a session's watch polling: the run ends here.
    process.exit(0);
  } else console.log("state | discover | run");
}
