import { expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";

mock.module("react-native", () => ({ Platform: { OS: "ios", isTV: false, constants: {} } }));
const { ApiError, asksForCode, browserName, call, deviceInput, errorKey, factorOf } = await import("./api.ts");
const { fragment, parseLink, showCode, tvCode } = await import("./links.ts");
const { afterPath, where } = await import("./route.ts");
const { takeConsent, consentWaiting, consentDone } = await import("./consent.ts");
const { base64Url, codeFrom } = await import("@catodi/account-ui/native");
const { allowedScopes, risky } = await import("./scopes.ts");

test("parseLink reads invite, recovery, setup and TV links and nothing else", () => {
  expect(parseLink("https://tv.home/join#t=abc")).toEqual({ kind: "invite", origin: "https://tv.home", token: "abc" });
  expect(parseLink(" http://10.0.0.5:7787/recover#t=x ")).toEqual({
    kind: "recover",
    origin: "http://10.0.0.5:7787",
    token: "x",
  });
  expect(parseLink("http://h:7787/setup#code=ab12cd34")).toEqual({
    kind: "setup",
    origin: "http://h:7787",
    code: "ab12cd34",
  });
  expect(parseLink("http://h:7787/link?code=12345678")).toEqual({
    kind: "tv",
    origin: "http://h:7787",
    code: "12345678",
  });
  for (const bad of [
    "http://h/join",
    "http://h/link?code=123",
    "catodi://auth?code=1",
    "not a link",
    "http://h/other#t=1",
  ])
    expect(parseLink(bad)).toBeNull();
});

test("TV codes are 8 digits however they are typed", () => {
  expect(tvCode("1234 5678")).toBe("12345678");
  expect(tvCode("1234-5678")).toBe("12345678");
  expect(tvCode("1234567")).toBeNull();
  expect(tvCode("1234567a")).toBeNull();
  expect(showCode("12345678")).toBe("1234 5678");
});

test("fragments", () => {
  expect(fragment("#code=ab&x=1", "code")).toBe("ab");
  expect(fragment("", "t")).toBe("");
});

test("errors translate by code; unknown codes and network failures get their own keys", async () => {
  expect(errorKey(new ApiError("auth.throttled", 429))).toBe("auth.throttled");
  expect(errorKey(new ApiError("something.new", 400))).toBe("errorGeneric");
  expect(errorKey(new TypeError("offline"))).toBe("network");
  expect(errorKey(new ApiError("http", 502))).toBe("network");
  expect(errorKey(new ApiError("files.name-taken", 409))).toBe("files.name-taken");
  expect(errorKey(new ApiError("server.internal-error", 500))).toBe("server.internal-error");
  const res = (status: number, body: unknown) =>
    Promise.resolve({ response: new Response(null, { status }), error: body, data: undefined });
  await expect(call(res(401, { code: "auth.sign-in-failed" }))).rejects.toMatchObject({
    code: "auth.sign-in-failed",
    status: 401,
  });
  await expect(call(res(502, "bad gateway"))).rejects.toMatchObject({ code: "http" });
  await expect(call(Promise.reject(new TypeError("offline")))).rejects.toMatchObject({ code: "network" });
});

test("devices name themselves by platform and browser", () => {
  const chrome = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
  const iphone =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const edge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0";
  expect(browserName(chrome)).toBe("Chrome · Linux");
  expect(browserName(iphone)).toBe("Safari · iPhone");
  expect(browserName(edge)).toBe("Edge · Windows");
  expect(browserName("")).toBe("Browser");
  expect(deviceInput("web", false, chrome).platform).toBe("web");
  expect(deviceInput("android", true, "", "BRAVIA 4K")).toMatchObject({ name: "BRAVIA 4K", platform: "android-tv" });
  expect(deviceInput("android", false, "", "")).toMatchObject({ name: "Android", platform: "android" });
  expect(deviceInput("ios", false).platform).toBe("ios");
  expect(deviceInput("ios", true)).toMatchObject({ name: "Apple TV", platform: "tvos" });
});

test("where: connect, setup, sign-in, picker, then away from the sign-in pages", () => {
  const me = { person: { language: "de" } } as never;
  const methods = (setupNeeded: boolean) => ({ setupNeeded }) as never;
  const s = (over: object) => ({ status: "ready" as const, methods: methods(false), me: null, pick: false, ...over });
  expect(where(s({ status: "no-server" }), "/")).toBe("/connect");
  expect(where(s({ status: "no-server" }), "/connect")).toBeNull();
  expect(where(s({ status: "loading" }), "/admin")).toBeNull();
  expect(where(s({ methods: methods(true) }), "/sign-in")).toBe("/setup");
  expect(where(s({}), "/admin")).toBe("/sign-in");
  expect(where(s({}), "/join")).toBeNull();
  expect(where(s({ me, pick: true }), "/")).toBe("/profiles");
  expect(where(s({ me }), "/sign-in")).toBe("/");
  // A TV's QR opened signed out: after the sign-in, back to the approval with its code.
  expect(where(s({ me }), "/", false, false, "/approve-tv?code=12345678")).toBe("/approve-tv?code=12345678");
  expect(where(s({ me }), "/approve-tv", false, false, "/approve-tv?code=12345678")).toBeNull();
  expect(where(s({ me }), "/admin/devices")).toBeNull();
  expect(where(s({}), "/g/sh_x.y")).toBeNull();
  expect(where(s({ methods: methods(true) }), "/g/sh_x.y")).toBeNull();
  expect(where(s({ me, pick: true }), "/g/sh_x.y")).toBeNull();
  // Without the server, a device with downloads opens on them; one without keeps the "server down" cover.
  expect(where(s({ status: "offline" }), "/", true)).toBe("/downloads");
  expect(where(s({ status: "offline" }), "/downloads/dl_x", true)).toBeNull();
  expect(where(s({ status: "offline" }), "/")).toBeNull();
});

test("an OAuth consent survives a sign-in through / in the same tab, then is forgotten", () => {
  const kept = new Map<string, string>();
  globalThis.sessionStorage = {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  } as never;
  const cs = "a".repeat(43);
  const me = { person: { language: "en" } } as never;
  const s = (over: object) => ({ status: "ready" as const, methods: {} as never, me: null, pick: false, ...over });
  expect(where(s({}), "/oauth/consent")).toBeNull(); // the page signs in itself
  expect(takeConsent(`#cs=${cs}`)).toBe(cs);
  expect(takeConsent("")).toBe(cs);
  expect(takeConsent("#cs=short")).toBe(cs);
  expect(consentWaiting()).toBe(true);
  expect(where(s({ me }), "/", false, consentWaiting())).toBe("/oauth/consent");
  expect(where(s({ me, pick: true }), "/", false, consentWaiting())).toBe("/profiles");
  expect(where(s({ me }), "/oauth/consent", false, consentWaiting())).toBeNull();
  consentDone();
  expect(consentWaiting()).toBe(false);
  expect(where(s({ me }), "/", false, consentWaiting())).toBeNull();
});

test("PKCE: base64url of the SHA-256 matches RFC 7636 appendix B", () => {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const b64 = createHash("sha256").update(verifier).digest("base64");
  expect(base64Url(b64)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  expect(codeFrom("catodi://auth?code=a%2Bb&state=x")).toBe("a+b");
  expect(codeFrom("catodi://auth?error=denied")).toBeNull();
});

test("agent scopes follow the role and the request flag; admin writes are flagged risky", () => {
  expect(allowedScopes({ role: "viewer", flags: { request: false } })).toEqual(["read", "watch"]);
  expect(allowedScopes({ role: "manager", flags: { request: true } })).toEqual([
    "read",
    "watch",
    "requests",
    "requests.manage",
  ]);
  expect(allowedScopes({ role: "admin", flags: { request: false } })).toContain("admin.secrets");
  expect(["admin.read", "admin.write", "admin.secrets"].filter((s) => risky(s as never))).toEqual([
    "admin.write",
    "admin.secrets",
  ]);
});

test("a sign-in's second field: six digits are a TOTP code, the rest a recovery code", () => {
  expect(factorOf(" 123 456 ")).toEqual({ totpCode: "123456" });
  expect(factorOf(" ABCDE-12345 ")).toEqual({ recoveryCode: "abcde-12345" });
  expect(factorOf("12345")).toEqual({ recoveryCode: "12345" });
});

test("a code field appears for a step-up, and for the second factor only when TOTP is on", () => {
  expect(asksForCode(new ApiError("auth.step-up-required", 403), false)).toBe(true);
  expect(asksForCode(new ApiError("auth.second-factor-required", 403), true)).toBe(true);
  expect(asksForCode(new ApiError("auth.second-factor-required", 403), false)).toBe(false);
  expect(asksForCode(new ApiError("auth.throttled", 429), true)).toBe(false);
});

test("APP-7: the page opened signed out keeps its query on native, without the params its path already holds", () => {
  expect(afterPath("/approve-tv", { code: "ABCD-1234" })).toBe("/approve-tv?code=ABCD-1234");
  expect(afterPath("/approve/ap_1", { ap: "ap_1" })).toBe("/approve/ap_1");
  expect(afterPath("/join", { t: "a b", x: undefined })).toBe("/join?t=a+b");
  expect(afterPath("/title/ti_1", { ti: "ti_1", season: ["2"] })).toBe("/title/ti_1?season=2");
});
