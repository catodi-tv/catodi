// Fetching from the internet for podcasts (`PODCAST_FETCH` below; security-reviewed).
// Feed URLs come from people, so every request is checked where it connects: the host is resolved by our own
// `lookup`, every address it gave is checked, and the socket connects to exactly the address that passed (no second
// resolution a rebinding DNS could answer differently). IP literals never reach `lookup`, so they are checked first.
// Redirects are followed by hand, each hop checked the same way. No cookies, no credentials, size and time limits.
import { lookup as dnsLookup } from "node:dns/promises";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
/** Fetch rules for feeds, enclosures and covers: http(s) only, every redirect hop checked, size and time limits. */
export const PODCAST_FETCH = {
  // Podcast hosts chain trackers (an NPR episode: swap.fm → byspotify → podtrac → simplecast → its CDN, 4 hops).
  maxRedirects: 10,
  feedMaxBytes: 5 * 1024 * 1024,
  feedTimeoutMs: 15_000,
  enclosureMaxBytes: 4 * 1024 * 1024 * 1024,
  enclosureTimeoutMs: 30 * 60_000,
  coverMaxBytes: 2 * 1024 * 1024,
} as const;

const refused = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], // unspecified, "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
] as const)
  refused.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 96], // unspecified, loopback and v4-compatible (::7f00:1 is [::127.0.0.1])
  ["::ffff:0:0:0", 96], // SIIT
  ["64:ff9b:1::", 48], // local-use NAT64
  ["2001::", 32], // Teredo
  ["fc00::", 7], // unique local (also fd00:ec2::254, a metadata address)
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  refused.addSubnet(net, bits, "ipv6");

/** The IPv4 address an IPv6 one carries: v4-mapped, v4-compatible, NAT64 (64:ff9b::/96) and 6to4 (2002::/16). */
function embeddedV4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const dotted = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (dotted) return dotted[1] as string;
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  const sixToFour = /^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4}):/.exec(lower);
  const m = hex ?? sixToFour;
  if (!m) return null;
  const a = Number.parseInt(m[1] as string, 16);
  const b = Number.parseInt(m[2] as string, 16);
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}

/** True for loopback, private, link-local, CGNAT, multicast, unspecified and reserved addresses, v4 and v6. */
export function isRefusedAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return refused.check(ip, "ipv4");
  if (kind !== 6) return true;
  const v4 = embeddedV4(ip);
  return (v4 !== null && refused.check(v4, "ipv4")) || refused.check(ip, "ipv6");
}

export type FetchErrorCode = "private_address" | "unreachable" | "too_large" | "timeout" | "http_error" | "bad_url";
export class FetchError extends Error {
  constructor(readonly code: FetchErrorCode) {
    super(code);
  }
}

export type GuardedFetchOptions = {
  /** Every address a host name stands for; tests pass a fake that never touches DNS. */
  resolve?: (host: string) => Promise<string[]>;
  /**
   * Test hook: the address the socket really connects to, after the check passed for `ip`. Tests map a public
   * test address (203.0.113.x) to the local fake feed server; production leaves it out.
   */
  dial?: (ip: string) => string;
};

export type Fetched = { status: number; headers: IncomingMessage["headers"]; body: Buffer };
type Limits = {
  maxBytes: number;
  timeoutMs: number;
  /** Conditional GET (feeds). */
  etag?: string | null;
  lastModified?: string | null;
  signal?: AbortSignal;
};

const resolveAll = async (host: string) => (await dnsLookup(host, { all: true })).map((a) => a.address);
const USER_AGENT = "CatodiMusic (self-hosted podcast client)";

export function createGuardedFetch(opts: GuardedFetchOptions = {}) {
  const resolve = opts.resolve ?? resolveAll;
  const dial = opts.dial ?? ((ip: string) => ip);

  /** Parses and checks a URL: http(s), no user or password, an IP literal must be allowed. */
  function check(raw: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new FetchError("bad_url");
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password)
      throw new FetchError("bad_url");
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && isRefusedAddress(host)) throw new FetchError("private_address");
    return url;
  }

  /** One request, no redirect followed; a 2xx body is read up to `maxBytes`, else `too_large`; no other is read. */
  function once(url: URL, lim: Limits, deadline: number, write?: (chunk: Buffer) => void): Promise<Fetched> {
    return new Promise((done, fail) => {
      const host = url.hostname.replace(/^\[|\]$/g, "");
      const literal = isIP(host) ? host : null;
      let refusedHost = false;
      const lookup = (
        _h: string,
        o: { all?: boolean } | number | undefined,
        cb: (err: Error | null, address: string | { address: string; family: number }[], family?: number) => void,
      ) => {
        resolve(host).then(
          (ips) => {
            // Every address must pass: a name with one private address among public ones is refused.
            if (ips.length === 0) return cb(new FetchError("unreachable"), "", 4);
            if (ips.some(isRefusedAddress)) {
              refusedHost = true;
              return cb(new FetchError("private_address"), "", 4);
            }
            const ip = dial(ips[0] as string);
            const family = isIP(ip);
            if (typeof o === "object" && o?.all) cb(null, [{ address: ip, family }]);
            else cb(null, ip, family);
          },
          () => cb(new FetchError("unreachable"), "", 4),
        );
      };
      const mod = url.protocol === "https:" ? https : http;
      const headers: Record<string, string> = { "user-agent": USER_AGENT, accept: "*/*" };
      if (lim.etag) headers["if-none-match"] = lim.etag;
      if (lim.lastModified) headers["if-modified-since"] = lim.lastModified;
      const req = mod.request(
        {
          protocol: url.protocol,
          hostname: literal ? dial(literal) : host,
          port: url.port || undefined,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: literal ? { ...headers, host: url.host } : headers,
          servername: literal ? undefined : host,
          ...(literal ? {} : { lookup }),
          agent: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          const declared = Number(res.headers["content-length"]);
          const isBody = (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300;
          res.on("error", () => fail(new FetchError("unreachable")));
          // A redirect or an error page: its status and headers are all anyone reads, however long its body.
          if (!isBody) {
            done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.alloc(0) });
            return req.destroy();
          }
          if (Number.isFinite(declared) && declared > lim.maxBytes) {
            req.destroy();
            return fail(new FetchError("too_large"));
          }
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > lim.maxBytes) {
              req.destroy();
              return fail(new FetchError("too_large"));
            }
            if (write) write(chunk);
            else chunks.push(chunk);
          });
          res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        },
      );
      const timer = setTimeout(
        () => {
          req.destroy();
          fail(new FetchError("timeout"));
        },
        Math.max(0, deadline - Date.now()),
      );
      const abort = () => {
        req.destroy();
        fail(new FetchError("timeout"));
      };
      lim.signal?.addEventListener("abort", abort, { once: true });
      req.on("close", () => {
        clearTimeout(timer);
        lim.signal?.removeEventListener("abort", abort);
      });
      req.on("error", (e) =>
        fail(e instanceof FetchError ? e : new FetchError(refusedHost ? "private_address" : "unreachable")),
      );
      req.end();
    });
  }

  /**
   * GET `raw`, following at most `PODCAST_FETCH.maxRedirects` redirects. `write`: stream the body there (an
   * enclosure) instead of keeping it in memory. A 304 is answered as it is; any other non-2xx is `http_error`.
   */
  return async function guardedFetch(raw: string, lim: Limits, write?: (chunk: Buffer) => void): Promise<Fetched> {
    const deadline = Date.now() + lim.timeoutMs;
    let url = check(raw);
    for (let hop = 0; ; hop++) {
      const res = await once(url, lim, deadline, write);
      const location = res.headers.location;
      if (res.status >= 300 && res.status < 400 && res.status !== 304 && location) {
        if (hop >= PODCAST_FETCH.maxRedirects) throw new FetchError("unreachable");
        url = check(new URL(location, url).toString());
        continue;
      }
      if (res.status === 304 || (res.status >= 200 && res.status < 300)) return res;
      throw new FetchError("http_error");
    }
  };
}

export type GuardedFetch = ReturnType<typeof createGuardedFetch>;
