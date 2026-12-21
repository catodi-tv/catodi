// Client addresses and in-memory throttles (auth spec §12). Counters live in memory and a restart resets them; a
// throttle only slows guesses, it never locks an account.
import { BlockList, isIP, isIPv6 } from "node:net";
import { Problem } from "@catodi/kernel";
import { identityErrors } from "./defs.ts";

export const MINUTE = 60_000;

/** The TCP peer of each request, noted by the server's fetch handler (servers/catodi/main.ts). */
const peers = new WeakMap<Request, string>();
export const notePeer = (req: Request, ip: string | undefined) => void (ip && peers.set(req, ip));

/** `::ffff:1.2.3.4` → `1.2.3.4`; a zone (`%eth0`) dropped. */
const plain = (ip: string) => ip.replace(/%.*$/, "").replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1");

/** Whether `ip` is one of the addresses or CIDR ranges in `list`. Anything unparsable fails closed (false). */
export function inList(ip: string, list: readonly string[]): boolean {
  const addr = plain(ip);
  if (!isIP(addr)) return false;
  const bl = new BlockList();
  try {
    for (const entry of list) {
      const [a = "", bits] = entry.split("/");
      const host = plain(a);
      const t = isIPv6(host) ? "ipv6" : "ipv4";
      if (bits === undefined) bl.addAddress(host, t);
      else bl.addSubnet(host, Number(bits), t);
    }
    return bl.check(addr, isIPv6(addr) ? "ipv6" : "ipv4");
  } catch {
    return false;
  }
}

/** Loopback, private and link-local ranges: a Host that is one of these can only name a server in this network. */
const LOCAL_RANGES = [
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "::1/128",
  "fc00::/7",
  "fe80::/10",
];

/** Whether a Host names this network, not the internet: a local IP literal, a single label (`nas`), or a
 * `.local`/`.lan`/`.home.arpa` name. A public or foreign Host must never carry the setup code (anyone can send one). */
export function localHost(host: string): boolean {
  const h = host
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (isIP(h)) return inList(h, LOCAL_RANGES);
  return /^[a-z0-9-]+$/.test(h) || /\.(local|lan|home\.arpa)$/.test(h);
}

/** The TCP peer of the request ("" when unknown). Headers never change it. */
export const peerOf = (req: Request) => plain(peers.get(req) ?? "");

/** The client: the TCP peer, or the last X-Forwarded-For entry when the peer is a trusted proxy. */
export function clientAddress(req: Request, trusted: readonly string[]): string {
  const peer = peerOf(req);
  if (!peer || !inList(peer, trusted)) return peer;
  const last = plain(req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ?? "");
  return isIP(last) ? last : peer;
}

/**
 * The origin the browser used, as a trusted proxy reports it: the first X-Forwarded-Proto (http or https) and the first
 * X-Forwarded-Host (else the Host the proxy passed on). Null when the TCP peer is not a trusted proxy, or a header is not
 * a plain scheme or host[:port]: headers from anyone else never widen what counts as our own page.
 */
export function forwardedOrigin(req: Request, trusted: readonly string[]): string | null {
  const peer = peerOf(req);
  if (!peer || !inList(peer, trusted)) return null;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host"))?.split(",")[0]?.trim().toLowerCase();
  if ((proto !== "http" && proto !== "https") || !host) return null;
  if (!/^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/.test(host)) return null;
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return null;
  }
}

/**
 * Whether a cookie set for this request must be `Secure`: the request came over https (direct, or a trusted proxy
 * says so in X-Forwarded-Proto), or it names the host of an https public address (a proxy not listed as trusted must
 * not downgrade the real site). A household on plain `http://<lan ip>:<port>` gets a cookie it can keep.
 */
export function secureRequest(req: Request, trusted: readonly string[], publicUrl: string): boolean {
  const url = new URL(req.url);
  if (url.protocol === "https:") return true;
  const peer = peerOf(req);
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto === "https" && peer && inList(peer, trusted)) return true;
  if (!publicUrl.startsWith("https:")) return false;
  try {
    return new URL(publicUrl).hostname === url.hostname;
  } catch {
    return true;
  }
}

/** What a throttle counts: an IPv4 address, or the /64 of an IPv6 one. */
export function throttleKey(ip: string): string {
  const a = plain(ip);
  if (!isIPv6(a)) return a;
  const [head = "", tail] = a.split("::");
  const h = head ? head.split(":") : [];
  const t = tail === undefined ? [] : tail ? tail.split(":") : [];
  const full = [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  return `${full
    .slice(0, 4)
    .map((x) => Number.parseInt(x, 16).toString(16))
    .join(":")}::/64`;
}

const throttled = (ms: number) =>
  new Problem(identityErrors.throttled, { retryAfterS: Math.max(1, Math.ceil(ms / 1000)) });

/** Drops stale entries once a map is large, so a flood of keys cannot grow memory without bound. */
function sweep<V>(map: Map<string, V>, stale: (v: V) => boolean) {
  if (map.size > 10_000) for (const [k, v] of map) if (stale(v)) map.delete(k);
}

/**
 * At most `limit` hits per key in a fixed window; throws 429 auth.throttled with params.retryAfterS beyond it. A hit
 * may `cost` more than one (a refused `/s/` token).
 */
export function limiter(limit: number, windowMs: number, now: () => number) {
  // shortcut: counts live in this process, lost on restart; move them to the db for several processes.
  const hits = new Map<string, { n: number; until: number }>();
  const hit = (key: string, cost = 1) => {
    const t = now();
    sweep(hits, (h) => h.until <= t);
    let h = hits.get(key);
    if (!h || h.until <= t) {
      h = { n: 0, until: t + windowMs };
      hits.set(key, h);
    }
    h.n += cost;
    if (h.n > limit) throw throttled(h.until - t);
  };
  /** Throws as a hit would once the key has used its limit, without counting (gate a door that counts failures). */
  hit.full = (key: string) => {
    const h = hits.get(key);
    const t = now();
    if (h && h.until > t && h.n >= limit) throw throttled(h.until - t);
  };
  return hit;
}

/**
 * Wrong passwords for one name (known or not): after 5, one attempt a minute until 15 minutes pass without a wrong
 * one. ponytail: five wrongs each under 15 minutes apart count, even when they span more than 15 minutes in all;
 * stricter than a sliding window, never looser.
 */
export function nameThrottle(now: () => number) {
  // shortcut: counts live in this process, lost on restart; move them to the db for several processes.
  const names = new Map<string, { n: number; last: number }>();
  const QUIET = 15 * MINUTE;
  return {
    check(name: string) {
      const s = names.get(name);
      const t = now();
      if (s && s.n >= 5 && t - s.last < MINUTE) throw throttled(s.last + MINUTE - t);
    },
    fail(name: string) {
      const t = now();
      sweep(names, (s) => t - s.last > QUIET);
      const s = names.get(name);
      names.set(name, { n: s && t - s.last <= QUIET ? s.n + 1 : 1, last: t });
    },
    clear: (name: string) => void names.delete(name),
    /** check, then count a miss before the caller's slow await, so a parallel burst cannot all pass; a right answer clears. */
    take(name: string) {
      this.check(name);
      this.fail(name);
    },
  };
}
