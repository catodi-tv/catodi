// The TV's own address, for the quiet sweep of its /24 (packages/account find-server, D22, D28). Neither webOS nor
// Tizen gives web apps a DNS-SD API, so the sweep asks GET /api/v1/hello on each address. ES2019 on purpose.

declare const webapis: { network: { getIp(): string } } | undefined;
declare const PalmServiceBridge:
  | (new () => { onservicecallback: (msg: string) => void; call(uri: string, params: string): void })
  | undefined;

/**
 * The TV's own IPv4 from the platform, or undefined. Tizen: webapis.network.getIp() (needs webapis.js and the
 * network.public privilege). webOS: the connection manager's getStatus over the Luna bridge.
 * ponytail: both paths are from the vendor docs and untested on a device (pending on the C1 and a Tizen TV).
 */
export function ownIp(): Promise<string | undefined> {
  try {
    if (typeof webapis !== "undefined" && webapis) return Promise.resolve(webapis.network.getIp() || undefined);
  } catch {
    return Promise.resolve(undefined);
  }
  if (typeof PalmServiceBridge === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), 2000);
    try {
      const bridge = new PalmServiceBridge();
      bridge.onservicecallback = (msg) => {
        clearTimeout(timer);
        resolve(ipFromStatus(msg));
      };
      bridge.call("luna://com.palm.connectionmanager/getStatus", "{}");
    } catch {
      clearTimeout(timer);
      resolve(undefined);
    }
  });
}

/** The connected interface's address from a webOS getStatus reply (wired first). */
export function ipFromStatus(msg: string): string | undefined {
  try {
    const s = JSON.parse(msg) as Record<string, { state?: string; ipAddress?: string } | undefined>;
    for (const k of ["wired", "wifi"]) {
      const iface = s[k];
      if (iface && iface.state === "connected" && iface.ipAddress) return iface.ipAddress;
    }
  } catch {}
  return undefined;
}
