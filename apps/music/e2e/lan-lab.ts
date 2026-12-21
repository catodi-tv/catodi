// MUSIC-5 in the emulated speaker lab (tools/fake-renderer/lab.sh find-app): the app's own findSpeakers over a real
// multicast M-SEARCH on the lab's docker network, the same packets the Android module (modules/catodi-ssdp) hands
// over. Prints what it found and what it would report to the server, as JSON. Never leaves the lab network.
import { createSocket } from "node:dgram";
import { findSpeakers, type SsdpSearch } from "../src/lan.ts";

const search: SsdpSearch = (target, ms) =>
  new Promise((resolve) => {
    const sock = createSocket({ type: "udp4" });
    const got: { from: string; text: string }[] = [];
    sock.on("message", (m, r) => got.push({ from: r.address, text: m.toString("utf8") }));
    sock.bind(0, () => {
      const q = `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${target}\r\n\r\n`;
      for (const at of [0, 300, 600]) setTimeout(() => sock.send(q, 1900, "239.255.255.250"), at);
      setTimeout(() => {
        sock.close();
        resolve(got);
      }, ms);
    });
  });

const reported: { id: string; name: string; profile: string | null }[] = [];
const found = await findSpeakers({
  search,
  fetch: (url, init) => fetch(url, init),
  report: async (id, body) =>
    void reported.push({ id, name: body.friendlyName, profile: body.capabilities?.profile ?? null }),
  ms: 2000,
});
console.log(JSON.stringify({ found: found.map((l) => l.description.udn), reported }, null, 2));
