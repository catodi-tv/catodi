import { expect, test } from "bun:test";
import { Problem } from "@catodi/kernel";
import {
  clientAddress,
  inList,
  limiter,
  MINUTE,
  nameThrottle,
  notePeer,
  secureRequest,
  throttleKey,
} from "./throttle.ts";

const retry = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof Problem && e.def.code === "auth.throttled") return e.params.retryAfterS;
    throw e;
  }
  return null;
};

test("throttle keys: IPv4 as is, IPv4-mapped as IPv4, IPv6 by its /64", () => {
  expect(throttleKey("192.0.2.7")).toBe("192.0.2.7");
  expect(throttleKey("::ffff:192.0.2.7")).toBe("192.0.2.7");
  expect(throttleKey("2001:db8:1:2:aaaa::1")).toBe("2001:db8:1:2::/64");
  expect(throttleKey("2001:db8:1:2:bbbb:cccc:dddd:eeee")).toBe("2001:db8:1:2::/64");
  expect(throttleKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
  expect(throttleKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
});

test("addresses and CIDR ranges match, IPv4-mapped peers included", () => {
  const list = ["10.0.0.0/8", "192.0.2.1", "fd00::/8"];
  expect(inList("10.1.2.3", list)).toBe(true);
  expect(inList("::ffff:192.0.2.1", list)).toBe(true);
  expect(inList("192.0.2.2", list)).toBe(false);
  expect(inList("fd12::5", list)).toBe(true);
  expect(inList("2001:db8::1", list)).toBe(false);
  expect(inList("not an ip", list)).toBe(false);
  expect(inList("10.0.0.1", [])).toBe(false);
  expect(inList("", list)).toBe(false);
  // A mapped entry matches its IPv4 peer; a broken entry fails closed instead of throwing.
  expect(inList("192.0.2.9", ["::ffff:192.0.2.9"])).toBe(true);
  expect(inList("10.0.0.1", ["10.0.0.0/abc"])).toBe(false);
});

test("X-Forwarded-For counts only when the TCP peer is a trusted proxy, and then only its last entry", () => {
  const req = (peer: string) => {
    const r = new Request("http://x/", { headers: { "x-forwarded-for": "6.6.6.6, 198.51.100.9" } });
    notePeer(r, peer);
    return r;
  };
  expect(clientAddress(req("203.0.113.5"), ["10.0.0.2"])).toBe("203.0.113.5");
  expect(clientAddress(req("10.0.0.2"), ["10.0.0.2"])).toBe("198.51.100.9");
  expect(clientAddress(new Request("http://x/"), ["10.0.0.2"])).toBe("");
  // A trusted proxy forwarding garbage leaves the peer as the client.
  const junk = new Request("http://x/", { headers: { "x-forwarded-for": "not-an-ip" } });
  notePeer(junk, "10.0.0.2");
  expect(clientAddress(junk, ["10.0.0.2"])).toBe("10.0.0.2");
});

test("a cookie is Secure over https, forwarded https from a trusted proxy, or on the https public host", () => {
  const req = (url: string, peer: string, proto?: string) => {
    const r = new Request(url, { headers: proto ? { "x-forwarded-proto": proto } : {} });
    notePeer(r, peer);
    return r;
  };
  const proxy = ["10.0.0.2"];
  // Plain LAN http: not Secure, whatever the public address says about another host.
  expect(secureRequest(req("http://192.168.1.5:17787/", "192.168.1.20"), proxy, "")).toBe(false);
  expect(secureRequest(req("http://192.168.1.5:17787/", "192.168.1.20"), proxy, "https://media.example.org")).toBe(
    false,
  );
  // Direct https.
  expect(secureRequest(req("https://192.168.1.5/", "192.168.1.20"), proxy, "")).toBe(true);
  // Forwarded https counts only from a trusted proxy; its first value wins.
  expect(secureRequest(req("http://catodi:7787/", "10.0.0.2", "https"), proxy, "")).toBe(true);
  expect(secureRequest(req("http://catodi:7787/", "10.0.0.2", "HTTPS, http"), proxy, "")).toBe(true);
  expect(secureRequest(req("http://catodi:7787/", "10.0.0.2", "http"), proxy, "")).toBe(false);
  expect(secureRequest(req("http://catodi:7787/", "203.0.113.5", "https"), proxy, "")).toBe(false);
  // The https public host stays Secure even through a proxy nobody listed as trusted.
  expect(secureRequest(req("http://media.example.org/", "10.9.9.9"), [], "https://media.example.org")).toBe(true);
  expect(secureRequest(req("http://media.example.org/", "10.9.9.9"), [], "http://media.example.org")).toBe(false);
});

test("a limiter allows `limit` hits per window, then 429 with the seconds left", () => {
  let now = 0;
  const hit = limiter(3, MINUTE, () => now);
  for (let i = 0; i < 3; i++) expect(retry(() => hit("a"))).toBeNull();
  now = 20_000;
  expect(retry(() => hit("a"))).toBe(40);
  expect(retry(() => hit("b"))).toBeNull();
  now = MINUTE;
  expect(retry(() => hit("a"))).toBeNull();
});

test("a name gets one attempt a minute after 5 wrong ones, until 15 quiet minutes; never a lock", () => {
  let now = 0;
  const t = nameThrottle(() => now);
  for (let i = 0; i < 5; i++) {
    expect(retry(() => t.check("anna"))).toBeNull();
    t.fail("anna");
  }
  expect(retry(() => t.check("anna"))).toBe(60);
  expect(retry(() => t.check("ben"))).toBeNull();
  now += MINUTE;
  expect(retry(() => t.check("anna"))).toBeNull();
  t.fail("anna");
  now += 30_000;
  expect(retry(() => t.check("anna"))).toBe(30);
  now += 15 * MINUTE + 1;
  t.fail("anna");
  expect(retry(() => t.check("anna"))).toBeNull();
  t.clear("anna");
});
