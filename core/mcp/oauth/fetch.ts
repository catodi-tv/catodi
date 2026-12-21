// Fetching a client ID metadata document (auth spec §19) without letting a stranger's client_id reach into the
// household's network: https on 443 only, no redirects, 5 s, 64 KB, and every address the host resolves to must be
// public. The connection goes to the address that was checked (no second lookup, so no DNS rebinding).
import { lookup } from "node:dns/promises";
import https from "node:https";
import { isIP } from "node:net";
import { oauth } from "@catodi/contract";
import type { z } from "zod";

export type Address = { address: string; family: number };
export type Resolve = (host: string) => Promise<Address[]>;
/** One GET to `url`, connected to `to`; the body as text, at most `max` bytes. */
export type Get = (url: URL, to: Address, max: number) => Promise<{ status: number; body: string }>;
export type ClientDocument = z.infer<typeof oauth.ClientIdDocument>;

const TIMEOUT_MS = 5000;
const MAX_BYTES = 64 * 1024;

const v4 = (a: string) => a.split(".").reduce((n, o) => n * 256 + Number(o), 0);
/** Not public: this network, private, CGNAT, loopback, link-local, IETF, documentation, 6to4 relay, benchmarking, multicast, reserved, broadcast. */
const V4_BLOCKED = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3], // multicast, reserved and broadcast up to 255.255.255.255
] as const;

function publicV4(a: string): boolean {
  const n = v4(a);
  return !V4_BLOCKED.some(([net, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4(net) / 2 ** (32 - bits)));
}

/** Eight 16-bit groups; a dotted quad at the end counts as two. */
function groups6(a: string): number[] {
  let s = a.split("%")[0] ?? "";
  const quad = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (quad?.[1]) {
    const n = v4(quad[1]);
    s = `${s.slice(0, -quad[1].length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head = "", tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const fill = tail === undefined ? [] : Array(8 - h.length - t.length).fill("0");
  return [...h, ...fill, ...t].map((g) => Number.parseInt(g, 16));
}

/**
 * IPv6: only global unicast (2000::/3), and not documentation (2001:db8::/32), the IETF block with Teredo
 * (2001::/23) or 6to4 (2002::/16), which carry an IPv4 address inside. Every mapped, compatible or NAT64 form falls
 * outside 2000::/3, so it is refused too.
 */
function public6(a: string): boolean {
  const [g0 = 0, g1 = 0] = groups6(a);
  if (g0 < 0x2000 || g0 > 0x3fff) return false;
  if (g0 === 0x2001 && (g1 === 0x0db8 || g1 < 0x200)) return false;
  return g0 !== 0x2002;
}

/** True only for an address on the public internet. */
export function isPublicAddress(a: string): boolean {
  const kind = isIP(a);
  if (kind === 4) return publicV4(a);
  if (kind === 6) return public6(a);
  return false;
}

/** The default transport: node:https with the checked address as the only lookup answer. */
export const httpsGet: Get = (url, to, max) =>
  new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: { accept: "application/json" },
        timeout: TIMEOUT_MS,
        lookup: ((_h: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          opts?.all ? cb(null, [to]) : cb(null, to.address, to.family)) as never,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > max) req.destroy(new Error("too large"));
          else chunks.push(c);
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });

export const dnsResolve: Resolve = async (host) => lookup(host, { all: true, verbatim: true });

/** Why a client ID cannot be fetched, for the log and the HTML error page; never shown as a client's words. */
export class FetchRefused extends Error {}

/** A client ID that is an https URL with a path names a metadata document. */
export function isDocumentId(clientId: string): boolean {
  if (!URL.canParse(clientId)) return false;
  const u = new URL(clientId);
  return u.protocol === "https:" && u.pathname.length > 1;
}

/** Fetches and checks the document at `clientId`; throws FetchRefused for every refusal. */
export async function fetchClientDocument(
  clientId: string,
  deps: { resolve?: Resolve; get?: Get } = {},
): Promise<ClientDocument> {
  const resolve = deps.resolve ?? dnsResolve;
  const get = deps.get ?? httpsGet;
  if (!isDocumentId(clientId)) throw new FetchRefused("not an https URL with a path");
  const url = new URL(clientId);
  if (url.port && url.port !== "443") throw new FetchRefused("only port 443");
  if (url.username || url.password) throw new FetchRefused("no credentials in the URL");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const found = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host).catch(() => []);
  if (!found.length) throw new FetchRefused("the host does not resolve");
  if (!found.every((a) => isPublicAddress(a.address))) throw new FetchRefused("the host is not on the public internet");
  const res = await get(url, found[0] as Address, MAX_BYTES).catch((e: Error) => {
    throw new FetchRefused(`fetch failed: ${e.message}`);
  });
  if (res.status !== 200) throw new FetchRefused(`status ${res.status}`);
  let json: unknown;
  try {
    json = JSON.parse(res.body);
  } catch {
    throw new FetchRefused("not JSON");
  }
  const doc = oauth.ClientIdDocument.safeParse(json);
  if (!doc.success) throw new FetchRefused("not a client ID metadata document");
  if (doc.data.client_id !== clientId) throw new FetchRefused("the document names another client_id");
  return doc.data;
}
