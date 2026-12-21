import { expect, test } from "bun:test";
import {
  addressUrls,
  COMMON_SUBNETS,
  discover,
  discoverAgain,
  firstFound,
  hello,
  privatePrefix,
  probe,
  SWEEP_PORTS,
  shortAddress,
  subnets,
  sweep,
} from "./find-server.ts";
import { readField } from "./links.ts";

/** A fake LAN: the given base URLs answer with that body, everything else never answers (silent host). */
function lan(servers: Record<string, unknown>, calls: string[] = []) {
  return (url: string, init?: { signal?: AbortSignal }) => {
    calls.push(url);
    const base = url.replace("/api/v1/hello", "");
    if (base in servers) return Promise.resolve(Response.json(servers[base]));
    return new Promise<Response>((_, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new Error("abort"))),
    );
  };
}
const video = (name: string, id: string) => ({ name, id, product: "catodi" });
const music = (name: string, id: string) => ({ name, id, product: "catodi-music" });

test("a typed address needs no scheme or port: https, then http, then http on the product's ports", () => {
  // Catodi also tries 17787, D22's alternative port (staging), after 7787.
  expect(addressUrls("192.168.1.20", "catodi")).toEqual([
    "https://192.168.1.20",
    "http://192.168.1.20",
    "http://192.168.1.20:7787",
    "http://192.168.1.20:17787",
  ]);
  expect(addressUrls(" Media.Example.org/ ", "catodi-music")).toEqual([
    "https://Media.Example.org",
    "http://Media.Example.org",
    "http://Media.Example.org:8097",
  ]);
  // host:port: both schemes on that port only.
  expect(addressUrls("192.168.1.140:17787", "catodi")).toEqual([
    "https://192.168.1.140:17787",
    "http://192.168.1.140:17787",
  ]);
  // An explicit scheme is kept, then tried on the product's ports.
  expect(addressUrls("http://cat.local", "catodi-music")).toEqual(["http://cat.local", "http://cat.local:8097"]);
  expect(addressUrls("HTTPS://cat.example.org/", "catodi")).toEqual([
    "https://cat.example.org",
    "https://cat.example.org:7787",
    "https://cat.example.org:17787",
  ]);
  expect(addressUrls("http://cat.local:9000/catodi", "catodi")).toEqual([
    "http://cat.local:9000/catodi",
    "http://cat.local:9000",
  ]);
  // A path is tried first, then without it; a query or fragment never counts.
  expect(addressUrls("media.example.org/catodi?x=1", "catodi-music")).toEqual([
    "https://media.example.org/catodi",
    "http://media.example.org/catodi",
    "http://media.example.org:8097/catodi",
    "https://media.example.org",
    "http://media.example.org",
    "http://media.example.org:8097",
  ]);
  for (const bad of ["", "   ", "https://", "two words", "user@host", "http://a:b@host", "exa mple.org"])
    expect(addressUrls(bad, "catodi")).toEqual([]);
  expect(shortAddress("http://cat.local:7787")).toBe("cat.local:7787");
});

test("the one field takes invite links with or without a scheme, and plain addresses", () => {
  const invite = readField("https://cat.example.org/join#t=abc", "catodi");
  expect(invite).toEqual({
    urls: ["https://cat.example.org"],
    link: { kind: "invite", origin: "https://cat.example.org", token: "abc" },
  });
  // A schemeless link off the LAN: https only, so its token never travels in the clear.
  const bare = readField("cat.example.org/recover#t=xyz", "catodi");
  expect(bare?.urls).toEqual(["https://cat.example.org"]);
  expect(bare?.link?.kind).toBe("recover");
  expect(readField("cat.example.org:8443/join#t=x", "catodi")?.urls).toEqual(["https://cat.example.org:8443"]);
  // On a private IPv4 or localhost, home servers speak plain http: every candidate.
  expect(readField("192.168.1.5:8097/setup#code=42", "catodi-music")?.urls).toEqual([
    "https://192.168.1.5:8097",
    "http://192.168.1.5:8097",
  ]);
  expect(readField("10.0.0.4/join#t=abc", "catodi-music")?.urls).toEqual([
    "https://10.0.0.4",
    "http://10.0.0.4",
    "http://10.0.0.4:8097",
  ]);
  expect(readField("localhost:7787/join#t=abc", "catodi")?.urls).toEqual([
    "https://localhost:7787",
    "http://localhost:7787",
  ]);
  // A plain address (no link) keeps every candidate.
  expect(readField("192.168.1.5", "catodi-music")).toEqual({
    urls: ["https://192.168.1.5", "http://192.168.1.5", "http://192.168.1.5:8097"],
    link: null,
  });
  expect(readField("not an address", "catodi")).toBeNull();
});

test("the first typed candidate that answers wins, not the fastest", async () => {
  const fake = async (url: string) => {
    if (url.startsWith("https://")) throw new Error("refused");
    if (url.includes(":7787")) await new Promise((r) => setTimeout(r, 20));
    return Response.json(video(url.includes(":7787") ? "slow" : "fast", "sv_1"));
  };
  const urls = addressUrls("192.168.1.20", "catodi");
  expect((await firstFound(urls, "catodi", fake, 500))?.url).toBe("http://192.168.1.20");
  expect(await firstFound(["https://x"], "catodi", fake, 500)).toBeNull();
  // The same server seen from the Music app is no answer.
  expect(await firstFound(urls, "catodi-music", fake, 500)).toBeNull();
});

test("firstFound answers once the best candidate does, without waiting for the worse ones", async () => {
  const calls: string[] = [];
  const urls = addressUrls("media.example.org", "catodi");
  const fetchFn = lan({ "https://media.example.org": video("home", "H") }, calls);
  const t0 = Date.now();
  expect((await firstFound(urls, "catodi", fetchFn, 5000))?.url).toBe("https://media.example.org");
  expect(Date.now() - t0).toBeLessThan(1000);
  expect(calls).toHaveLength(4);
  // A better-ranked candidate still pending is waited for: the worse one that answered first does not win.
  const slowBest = (async (url: string) => {
    if (url.startsWith("https://")) await new Promise((r) => setTimeout(r, 30));
    return Response.json(video(url.startsWith("https://") ? "best" : "worse", "H"));
  }) as never;
  expect((await firstFound(urls, "catodi", slowBest, 500))?.name).toBe("best");
});

test("only private IPv4 addresses give a prefix", () => {
  expect(privatePrefix("192.168.1.37")).toBe("192.168.1");
  expect(privatePrefix("10.4.5.6")).toBe("10.4.5");
  expect(privatePrefix("172.20.0.9")).toBe("172.20.0");
  expect(privatePrefix("172.32.0.9")).toBeUndefined();
  expect(privatePrefix("8.8.8.8")).toBeUndefined();
  expect(privatePrefix("192.168.1.300")).toBeUndefined();
  expect(privatePrefix("fe80::1")).toBeUndefined();
});

test("the sweep covers the device's /24 without itself, or the common subnets", () => {
  const own = sweep("192.168.1", 7787, "192.168.1.37");
  expect(own).toHaveLength(253);
  expect(own[0]).toBe("http://192.168.1.1:7787");
  expect(own).not.toContain("http://192.168.1.37:7787");
  expect(sweep("10.0.0", 8097)).toHaveLength(254);
  expect(subnets("192.168.1.37")).toEqual(["192.168.1"]);
  expect(subnets(undefined)).toEqual(COMMON_SUBNETS);
  expect(subnets("8.8.8.8")).toEqual(COMMON_SUBNETS);
});

test("hello matches only a real server of this product", async () => {
  const f = lan({
    "http://a": video("box", "x1"),
    "http://m": music("tunes", "x2"),
    "http://b": { status: "ok" },
    "http://old": { name: "box", id: "x3" },
  });
  expect(await hello("http://a", "catodi", f, 50)).toEqual({ url: "http://a", name: "box", id: "x1" });
  expect(await hello("http://a", "catodi-music", f, 50)).toBeNull();
  expect(await hello("http://m", "catodi-music", f, 50)).toEqual({ url: "http://m", name: "tunes", id: "x2" });
  expect(await hello("http://m", "catodi", f, 50)).toBeNull();
  expect(await hello("http://b", "catodi", f, 50)).toBeNull();
  expect(await hello("http://old", "catodi", f, 50)).toBeNull();
  expect(await hello("http://silent", "catodi", f, 20)).toBeNull();
  const notFound = () => Promise.resolve(new Response("no", { status: 404 }));
  expect(await hello("http://err", "catodi", notFound, 50)).toBeNull();
  expect(await hello("http://bad", "catodi", () => Promise.resolve(new Response("<html>")), 50)).toBeNull();
});

test("probe finds every server of the product once, bounded in flight, past silent hosts", async () => {
  const urls = sweep("192.168.1", 7787, "192.168.1.37");
  const s1 = "http://192.168.1.10:7787";
  const s2 = "http://192.168.1.200:7787";
  const twin = "http://192.168.1.11:7787"; // same server on a second address
  const other = "http://192.168.1.70:7787"; // a Music server on the video port
  let inFlight = 0;
  let peak = 0;
  const base = lan({
    [s1]: video("one", "A"),
    [s2]: video("two", "B"),
    [twin]: video("one", "A"),
    [other]: music("m", "M"),
  });
  const fetchFn = async (url: string, init?: { signal?: AbortSignal }) => {
    peak = Math.max(peak, ++inFlight);
    try {
      return await base(url, init);
    } finally {
      inFlight--;
    }
  };
  const seen: string[] = [];
  const found = await probe(urls, {
    product: "catodi",
    fetch: fetchFn,
    timeoutMs: 5,
    concurrency: 16,
    onFound: (f) => seen.push(f.name),
  });
  expect(found.map((f) => f.url)).toEqual([s1, s2]);
  expect(seen).toEqual(["one", "two"]);
  expect(peak).toBeLessThanOrEqual(16);
});

test("discover asks the page's own origin first and stops there", async () => {
  const calls: string[] = [];
  const found = await discover({
    product: "catodi",
    origin: "http://10.0.0.5:7787",
    ownIp: "10.0.0.20",
    fetch: lan({ "http://10.0.0.5:7787": video("home", "H") }, calls),
    timeoutMs: 5,
  });
  expect(found).toEqual([{ url: "http://10.0.0.5:7787", name: "home", id: "H" }]);
  expect(calls).toEqual(["http://10.0.0.5:7787/api/v1/hello"]);
});

test("discover sweeps the product's ports in order, the next only when one found none", async () => {
  const calls: string[] = [];
  const other = SWEEP_PORTS.catodi[1] as number;
  const found = await discover({
    product: "catodi",
    origin: "file://",
    ownIp: "192.168.0.20",
    fetch: lan({ [`http://192.168.0.7:${other}`]: video("staging", "S") }, calls),
    timeoutMs: 2,
    concurrency: 64,
  });
  expect(found).toEqual([{ url: `http://192.168.0.7:${other}`, name: "staging", id: "S" }]);
  expect(calls.filter((c) => c.includes(":7787/"))).toHaveLength(253);
  expect(calls.filter((c) => c.includes(`:${other}/`))).toHaveLength(253);
});

test("a guessing TV sweeps every port of one subnet before the next (TV-N6: the LAN's second port came too late)", async () => {
  const calls: string[] = [];
  const at = `http://192.168.1.140:${SWEEP_PORTS.catodi[1]}`;
  const found = await discover({
    product: "catodi",
    guess: true,
    fetch: lan({ [at]: video("staging", "S") }, calls),
    timeoutMs: 2,
    concurrency: 64,
  });
  expect(found.map((f) => f.url)).toEqual([at]);
  expect(calls.every((c) => c.startsWith("http://192.168.1."))).toBe(true);
});

test("Music sweeps 8097 and never offers a video server", async () => {
  const calls: string[] = [];
  const found = await discover({
    product: "catodi-music",
    ownIp: "192.168.0.20",
    fetch: lan({ "http://192.168.0.7:8097": music("tunes", "T"), "http://192.168.0.8:8097": video("v", "V") }, calls),
    timeoutMs: 2,
    concurrency: 64,
  });
  expect(found.map((f) => f.name)).toEqual(["tunes"]);
  expect(calls.every((c) => c.includes(":8097/"))).toBe(true);
});

test("without its own private address a phone sweeps nothing; a TV guesses the common subnets", async () => {
  const calls: string[] = [];
  expect(await discover({ product: "catodi", fetch: lan({}, calls), timeoutMs: 1 })).toEqual([]);
  for (const ownIp of ["0.0.0.0", "100.70.1.2", "fe80::1", "8.8.8.8"])
    expect(await discover({ product: "catodi", ownIp, fetch: lan({}, calls), timeoutMs: 1 })).toEqual([]);
  expect(calls).toEqual([]);
  await discover({ product: "catodi-music", guess: true, fetch: lan({}, calls), timeoutMs: 1, concurrency: 256 });
  expect(calls).toHaveLength(254 * COMMON_SUBNETS.length);
});

test("a probe sends nothing more once nobody waits for it", async () => {
  const asked: string[] = [];
  let alive = true;
  const fetchFn = (async (url: string) => {
    asked.push(url);
    if (asked.length === 2) alive = false;
    return new Response("", { status: 404 });
  }) as never;
  await probe(["a", "b", "c", "d"], { product: "catodi", fetch: fetchFn, concurrency: 1, alive: () => alive });
  expect(asked).toEqual(["a/api/v1/hello", "b/api/v1/hello"]);
});

test("aborting the signal stops the requests in flight and reports nothing more", async () => {
  const ctl = new AbortController();
  const seen: string[] = [];
  const calls: string[] = [];
  const sweepDone = discover({
    product: "catodi",
    ownIp: "192.168.0.20",
    fetch: lan({}, calls),
    timeoutMs: 60_000,
    concurrency: 8,
    signal: ctl.signal,
    onFound: (f) => seen.push(f.name),
  });
  await new Promise((r) => setTimeout(r, 5));
  ctl.abort();
  expect(await sweepDone).toEqual([]);
  expect(calls).toHaveLength(8);
  expect(seen).toEqual([]);
});

test("a sweep that found nothing runs again (iOS: the local network prompt fails the first one)", async () => {
  let allowed = false;
  const servers = { "http://192.168.0.7:8097": music("tunes", "T") };
  const fetchFn = (url: string, init?: { signal?: AbortSignal }) =>
    allowed ? lan(servers)(url, init) : Promise.reject(new Error("local network prohibited"));
  const opts = {
    product: "catodi-music" as const,
    ownIp: "192.168.0.20",
    fetch: fetchFn,
    timeoutMs: 2,
    concurrency: 64,
  };
  let waits = 0;
  const found = await discoverAgain(opts, async () => {
    waits++;
    allowed = true; // the person answered the prompt
  });
  expect(found.map((f) => f.name)).toEqual(["tunes"]);
  expect(waits).toBe(1);
  // Never found: it stops after the rounds; nobody waiting: after the round in flight.
  waits = 0;
  allowed = false;
  expect(await discoverAgain(opts, async () => void waits++, 3)).toEqual([]);
  expect(waits).toBe(2);
  let alive = true;
  waits = 0;
  const gone = discoverAgain({ ...opts, alive: () => alive }, async () => {
    waits++;
    alive = false;
  });
  expect(await gone).toEqual([]);
  expect(waits).toBe(1);
});
