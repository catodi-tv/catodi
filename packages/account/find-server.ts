// Finding the server (principle 1, D28), one implementation for the phone apps, the web build and tv-web: the address
// a person types, made into the base URLs to try, and the quiet network sweep whose finds show as one option next to
// the address field. A server counts only when its `GET /api/v1/hello` names this product: Catodi never offers a
// Catodi Music server and the other way round. ES2019 and no imports, so tv-web bundles it for Chromium 79 (it
// imports this file alone: `@catodi/account/find-server`).

export type Product = "catodi" | "catodi-music";
export type Found = { url: string; name: string; id: string };
export type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

/**
 * Where a server of each product listens, best first: the household compose's port, and for Catodi 17787, the
 * documented choice when 7787 is taken (D22). A typed host without a port tries them in this order; the sweep asks
 * the next port only when the first found none.
 */
export const SWEEP_PORTS: Record<Product, number[]> = { catodi: [7787, 17787], "catodi-music": [8097] };
/** Swept when the device will not tell its own address (a TV without the platform call). */
export const COMMON_SUBNETS = ["192.168.1", "192.168.0", "192.168.178", "10.0.0"];

/**
 * A typed server address as the base URLs to try, best first. People type it like a website: no scheme or port
 * needed. Without a scheme: https, then http, then http on the product's ports (`SWEEP_PORTS`: 7787 and 17787 for
 * Catodi, D22; with a typed port: https, then http on it). An explicit scheme is kept: as typed, then on the product's
 * ports when none was typed. A path is tried first (a server behind a reverse proxy at /catodi), then without it; a
 * query, a fragment and a user or password do not count. [] when it cannot be an address.
 */
export function addressUrls(typed: string, product: Product): string[] {
  const s = typed.trim();
  if (!s || /\s/.test(s)) return [];
  const m = /^(https?):\/\/(.*)$/i.exec(s);
  const rest = ((m ? (m[2] as string) : s).split(/[?#]/)[0] as string).replace(/\/+$/, "");
  const host = rest.split("/")[0] as string;
  if (!host || host.indexOf("@") >= 0) return [];
  try {
    new URL(`http://${host}`);
  } catch {
    return [];
  }
  const path = rest.slice(host.length);
  const hasPort = /:\d+$/.test(host);
  const scheme = m ? (m[1] as string).toLowerCase() : "";
  const onPorts = (sch: string) => (hasPort ? [] : SWEEP_PORTS[product].map((p) => `${sch}://${host}:${p}`));
  const bases = m
    ? [`${scheme}://${host}`].concat(onPorts(scheme))
    : [`https://${host}`, `http://${host}`].concat(onPorts("http"));
  // With a path: the path first (a reverse proxy at /catodi), then the bare hosts (a page of the server pasted).
  return path ? bases.map((b) => b + path).concat(bases) : bases;
}

/** One base URL: its hello if it is a server of this product, else null. Never throws. `signal` cancels it early. */
export async function hello(
  base: string,
  product: Product,
  fetchFn: Fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Found | null> {
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  if (signal) {
    if (signal.aborted) return null;
    signal.addEventListener("abort", stop);
  }
  const timer = setTimeout(stop, timeoutMs);
  try {
    const res = await fetchFn(`${base}/api/v1/hello`, { signal: ctl.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as { name?: unknown; id?: unknown; product?: unknown };
    if (body.product !== product || typeof body.name !== "string" || typeof body.id !== "string" || !body.id)
      return null;
    return { url: base, name: body.name, id: body.id };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", stop);
  }
}

/**
 * The first of `urls` (in their order, not the fastest) whose hello answers, asked all at once; null when none does.
 * It answers as soon as every better-ranked URL has settled, without waiting for the worse ones, and cancels those.
 */
export async function firstFound(
  urls: string[],
  product: Product,
  fetchFn: Fetch,
  timeoutMs: number,
): Promise<Found | null> {
  const ctl = new AbortController();
  const asks = urls.map((u) => hello(u, product, fetchFn, timeoutMs, ctl.signal));
  for (const ask of asks) {
    const f = await ask;
    if (f) {
      ctl.abort();
      return f;
    }
  }
  return null;
}

/** RFC 1918 IPv4 only: the sweep never leaves the home network. */
export function privatePrefix(ip: string): string | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return undefined;
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return undefined;
  const ok = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  return ok ? `${a}.${b}.${c}` : undefined;
}

/** The /24 prefixes to sweep: the device's own when it is private, else the common subnets. */
export const subnets = (ownIp: string | undefined): string[] => {
  const prefix = ownIp ? privatePrefix(ownIp) : undefined;
  return prefix ? [prefix] : COMMON_SUBNETS;
};

/** Base URLs to ask on one port of one /24 prefix ("192.168.1"), without the device itself. */
export function sweep(prefix: string, port: number, ownIp?: string): string[] {
  const urls: string[] = [];
  for (let host = 1; host < 255; host++) {
    const ip = `${prefix}.${host}`;
    if (ip !== ownIp) urls.push(`http://${ip}:${port}`);
  }
  return urls;
}

export type ProbeOpts = {
  product: Product;
  fetch?: Fetch;
  timeoutMs?: number;
  concurrency?: number;
  onFound?: (f: Found) => void;
  /** false once nobody waits for the answer (the person left the screen): no new request goes out. */
  alive?: () => boolean;
  /** Aborted when the person leaves the screen: the requests in flight stop too. */
  signal?: AbortSignal;
};

/** Someone still waits for the answer: neither `alive` turned false nor `signal` aborted. */
const live = (o: ProbeOpts) => (o.signal ? !o.signal.aborted : true) && (o.alive ? o.alive() : true);

/**
 * Asks the base URLs with a bounded number of requests in flight and returns every server found, one per server ID
 * (the first URL wins). With 32 in flight and 1.5 s per silent address, a /24 takes at most about 12 s.
 */
export async function probe(urls: string[], opts: ProbeOpts): Promise<Found[]> {
  const fetchFn = opts.fetch || (fetch as Fetch);
  const timeoutMs = opts.timeoutMs || 1500;
  const found: Found[] = [];
  let next = 0;
  const alive = () => live(opts);
  const worker = async () => {
    while (next < urls.length && alive()) {
      const url = urls[next++] as string;
      const f = await hello(url, opts.product, fetchFn, timeoutMs, opts.signal);
      if (f && alive() && !found.some((x) => x.id === f.id)) {
        found.push(f);
        if (opts.onFound) opts.onFound(f);
      }
    }
  };
  const n = Math.min(opts.concurrency || 32, urls.length);
  await Promise.all(Array.from({ length: n }, worker));
  return found;
}

/**
 * The whole quiet search: the page's own origin (when a server serves the page over http), then the sweep of the
 * device's /24 (or each common subnet in turn), one port after the other. Stops at the first step that finds a server.
 * `ownIp` unknown or not a private IPv4 (0.0.0.0, carrier-grade NAT, IPv6, public): the common subnets only when
 * `guess` is set (a TV), else nothing (a phone off Wi-Fi).
 */
export async function discover(
  opts: ProbeOpts & { origin?: string; ownIp?: string; guess?: boolean },
): Promise<Found[]> {
  if (opts.origin && /^https?:/.test(opts.origin)) {
    const hit = await probe([opts.origin], opts);
    if (hit.length) return hit;
  }
  if (!(opts.ownIp && privatePrefix(opts.ownIp)) && !opts.guess) return [];
  // Subnet by subnet, every port of one before the next: a guessing TV finds a server on its own LAN's second port
  // before the silent subnets come up (a browser keeps their dead connects open long after the abort, TV-N6).
  for (const prefix of subnets(opts.ownIp))
    for (const port of SWEEP_PORTS[opts.product]) {
      if (!live(opts)) return [];
      const hit = await probe(sweep(prefix, port, opts.ownIp), opts);
      if (hit.length) return hit;
    }
  return [];
}

/** Pause between two sweeps that found nothing, and how many sweeps at most. */
export const SWEEP_AGAIN = { ms: 5000, rounds: 12 };

/**
 * `discover` again after a sweep that found nothing, while someone waits: iOS and tvOS ask for local network access on
 * the first LAN request, and every request fails until the person answers, so the first sweep finds nothing even when
 * they allow it. Also finds a server that comes up, or a phone that joins the Wi-Fi, while the screen is open.
 * ponytail: a fixed pause; at most about a minute plus the sweeps themselves.
 */
export async function discoverAgain(
  opts: Parameters<typeof discover>[0],
  wait: () => Promise<void> = () => new Promise((r) => setTimeout(r, SWEEP_AGAIN.ms)),
  rounds = SWEEP_AGAIN.rounds,
): Promise<Found[]> {
  for (let i = 1; ; i++) {
    const hit = await discover(opts);
    if (hit.length || i >= rounds || !live(opts)) return hit;
    await wait();
    if (!live(opts)) return [];
  }
}

/** "http://192.168.1.20:7787" → "192.168.1.20:7787", the way the screens name a server. */
export const shortAddress = (url: string) => url.replace(/^https?:\/\//, "");
