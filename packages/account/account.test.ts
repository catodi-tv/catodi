import { expect, test } from "bun:test";
import { createCatodiClient } from "@catodi/client";
import {
  ApiError,
  allowedScopes,
  asksForCode,
  attempt,
  call,
  createAccount,
  errorKey,
  expiryChoices,
  expiryFor,
  factorOf,
  handedLink,
  needsSecond,
  oidcNotice,
  oidcSection,
  oidcStep,
  parseLink,
  passing,
  retryOnce,
  showCode,
  submitPassword,
  timed,
  tvCode,
} from "./index.ts";

test("agent scopes follow the role; risky ones cap the expiry at 90 days", () => {
  expect(allowedScopes({ role: "viewer", flags: { request: false } })).toEqual(["read", "watch"]);
  expect(allowedScopes({ role: "manager", flags: { request: true } })).toEqual([
    "read",
    "watch",
    "requests",
    "requests.manage",
  ]);
  expect(allowedScopes({ role: "admin", flags: { request: true } })).toContain("admin.secrets");
  expect(expiryChoices(["read"])).toEqual([30, 90, 365]);
  expect(expiryChoices(["read", "admin.write"])).toEqual([30, 90]);
  expect(expiryFor(["admin.secrets"], 365)).toBe(90);
  expect(expiryFor(["read"], 365)).toBe(365);
});

test("the second field is an authenticator code or a recovery code", () => {
  expect(factorOf("123 456")).toEqual({ totpCode: "123456" });
  expect(factorOf(" ABCD-efgh ")).toEqual({ recoveryCode: "abcd-efgh" });
  expect(needsSecond(new ApiError("auth.totp-required", 401))).toBe(true);
  expect(needsSecond(new Error("x"))).toBe(false);
});

test("a step-up asks for the code once, other refusals pass through", async () => {
  const asks = new ApiError("auth.step-up-required", 403);
  expect(asksForCode(asks, false)).toBe(true);
  expect(asksForCode(new ApiError("auth.second-factor-required", 403), false)).toBe(false);
  expect(asksForCode(new ApiError("auth.second-factor-required", 403), true)).toBe(true);
  expect(await attempt(async () => {}, false)).toBe("done");
  expect(
    await attempt(async () => {
      throw asks;
    }, false),
  ).toBe("totp");
  // The link step-up (auth spec §17) may ask for a new sign-in; "oidc" is left to oidcStep.
  const again = new ApiError("auth.step-up-required", 403, { need: "sign-in" });
  expect(await attempt(async () => Promise.reject(again), false)).toBe("sign-in");
  const viaProvider = new ApiError("auth.step-up-required", 403, { need: "oidc" });
  await expect(attempt(async () => Promise.reject(viaProvider), false)).rejects.toBe(viaProvider);
  const boom = new ApiError("network", 0);
  await expect(
    attempt(async () => {
      throw boom;
    }, true),
  ).rejects.toBe(boom);
  expect(errorKey(new ApiError("no.such.code.yet", 400))).toBe("errorGeneric");
  expect(errorKey(new Error("offline"))).toBe("network");
  const refusal = (code: string) => new ApiError("playback.unreadable", 422, { code });
  expect(errorKey(refusal("probe.file-not-found"))).toBe("probe.file-not-found");
  expect(errorKey(refusal("probe.unreadable"))).toBe("playback.unreadable");
});

test("links: invite, recovery, setup and TV codes", () => {
  expect(parseLink("https://tv.home/join#t=abc")).toEqual({ kind: "invite", origin: "https://tv.home", token: "abc" });
  expect(parseLink("http://h/link?code=1234-5678")).toEqual({ kind: "tv", origin: "http://h", code: "12345678" });
  expect(parseLink("http://h/join")).toBeNull();
  expect(parseLink("catodi://x")).toBeNull();
  expect(tvCode("1234")).toBeNull();
  expect(showCode("12345678")).toBe("1234 5678");
});

test("links: a deep link's server link is http or https only", () => {
  expect(handedLink(" http://127.0.0.1:18097 ")).toBe("http://127.0.0.1:18097");
  expect(handedLink("https://tv.home/join#t=abc")).toBe("https://tv.home/join#t=abc");
  expect(handedLink("tv.home")).toBeNull();
  expect(handedLink("tv.home:7787")).toBeNull();
  expect(handedLink("javascript:alert(1)")).toBeNull();
  expect(handedLink("catodi://connect")).toBeNull();
  expect(handedLink("file:///etc/passwd")).toBeNull();
  expect(handedLink("https://user:pw@tv.home")).toBeNull();
  expect(handedLink("http://")).toBeNull();
});

test("the flows send the routes both apps rely on", async () => {
  const seen: { method: string; path: string; body: unknown }[] = [];
  const fake = (async (req: Request) => {
    seen.push({ method: req.method, path: new URL(req.url).pathname, body: await req.json().catch(() => null) });
    return Response.json({ token: "t", items: [] });
  }) as unknown as typeof fetch;
  const account = createAccount(() => createCatodiClient({ baseUrl: "http://x", fetch: fake }));
  await account.agents.create({ name: " Bot ", scopes: ["read", "admin.write"], days: 365, totpCode: "123456" });
  await account.agents.revoke("ag_1");
  await account.devices.revokeOf("us_1", "dv_2");
  await account.totp.off("123456");
  await account.signIn.recovery(" Anna ");
  await account.oidc.disconnect("654321");
  await account.signIn.deleteAccount("112233");
  expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
    "POST /api/v1/agent-tokens",
    "DELETE /api/v1/agent-tokens/ag_1",
    "DELETE /api/v1/users/us_1/devices/dv_2",
    "DELETE /api/v1/me/totp",
    "POST /api/v1/auth/recovery",
    "DELETE /api/v1/me/oidc",
    "DELETE /api/v1/me",
  ]);
  expect(seen[6]?.body).toEqual({ totpCode: "112233" });
  expect(seen[5]?.body).toEqual({ totpCode: "654321" });
  expect(seen[0]?.body).toEqual({
    name: "Bot",
    scopes: ["read", "admin.write"],
    expiresInDays: 90,
    totpCode: "123456",
  });
  expect(seen[4]?.body).toEqual({ name: "Anna" });
});

test("Settings → Security's OIDC part: hidden while off, the account by e-mail, link (another) on the web only", () => {
  const on = { oidc: { name: "Authentik" } };
  const off = { oidc: null };
  const linked = { oidc: { linked: true, email: "x@gmail.com", notice: false } };
  const not = { oidc: { linked: false, email: null, notice: false } };
  expect(oidcSection(off, not, true)).toBeNull();
  expect(oidcSection(null, null, true)).toBeNull();
  expect(oidcSection(on, not, true)).toEqual({ name: "Authentik", linked: false, email: null, connect: true });
  // Native apps and the TV never offer it.
  expect(oidcSection(on, not, false)).toEqual({ name: "Authentik", linked: false, email: null, connect: false });
  expect(oidcSection(on, linked, true)).toEqual({
    name: "Authentik",
    linked: true,
    email: "x@gmail.com",
    connect: true,
  });
  expect(oidcSection(on, linked, false)?.connect).toBe(false);
  // Turned off after linking: still shown, so the person can unlink it.
  expect(oidcSection(off, linked, false)).toEqual({ name: "OIDC", linked: true, email: "x@gmail.com", connect: false });
});

test("the new-link notice shows until dismissed, by e-mail when known", () => {
  const on = { oidc: { name: "Google" } };
  expect(oidcNotice(on, { oidc: { linked: true, email: "x@gmail.com", notice: false } })).toBeNull();
  expect(oidcNotice(on, { oidc: { linked: true, email: "x@gmail.com", notice: true } })).toEqual({
    key: "securityOidcNotice",
    name: "Google",
    email: "x@gmail.com",
  });
  expect(oidcNotice(null, { oidc: { linked: true, email: null, notice: true } })?.key).toBe("securityOidcNoticeAnon");
  expect(oidcNotice(on, null)).toBeNull();
});

test("oidcStep: the link's start; need oidc becomes the reauth path; need sign-in is the screen's, nobody signs out", async () => {
  const seen: string[] = [];
  let answer: (path: string) => Response = () => Response.json({ path: "/p" });
  const fake = (async (req: Request) => {
    const path = new URL(req.url).pathname;
    seen.push(`${req.method} ${path} ${await req.text()}`);
    return answer(path);
  }) as unknown as typeof fetch;
  const account = createAccount(() => createCatodiClient({ baseUrl: "http://x", fetch: fake }));
  expect(await oidcStep(account, "connect", { code: "123456", need: "totp" })).toEqual({ provider: "/p" });
  answer = (path) =>
    path.endsWith("/reauth")
      ? Response.json({ path: "/reauth-path" })
      : Response.json({ code: "auth.step-up-required", params: { need: "oidc" } }, { status: 403 });
  expect(await oidcStep(account, "unlink")).toEqual({ provider: "/reauth-path" });
  expect(seen.slice(1)).toEqual(["DELETE /api/v1/me/oidc {}", 'POST /api/v1/me/oidc/reauth {"next":"unlink"}']);
  // Need sign-in goes to the screen (the form over the page); called again after it, the same step, no code.
  seen.length = 0;
  answer = () => Response.json({ code: "auth.step-up-required", params: { need: "sign-in" } }, { status: 403 });
  await expect(oidcStep(account, "connect")).rejects.toMatchObject({ code: "auth.step-up-required" });
  answer = () => Response.json({ path: "/p" });
  expect(await oidcStep(account, "connect", { code: "", need: "sign-in" })).toEqual({ provider: "/p" });
  expect(seen.map((x) => x.split(" ")[1])).toEqual(["/api/v1/me/oidc/connect", "/api/v1/me/oidc/connect"]);
  answer = () => new Response(null, { status: 204 });
  expect(await oidcStep(account, "unlink", { code: "123456", need: "totp" })).toBe("done");
  expect(seen.at(-1)).toBe('DELETE /api/v1/me/oidc {"totpCode":"123456"}');
  expect(seen.some((x) => x.includes("sign-out"))).toBe(false);
});

test("submitPassword: a sign-in with the device, or again over a page without one; two-step asks for the second", async () => {
  const seen: string[] = [];
  let answer = () => Response.json({ me: { id: "x" } });
  const fake = (async (req: Request) => {
    seen.push(`${new URL(req.url).pathname} ${await req.text()}`);
    return answer();
  }) as unknown as typeof fetch;
  const account = createAccount(() => createCatodiClient({ baseUrl: "http://x", fetch: fake }));
  const device = { name: "B", platform: "web" as const, appVersion: "1" };
  expect(await submitPassword(account, { name: " anna ", password: "pw", second: null }, device)).toEqual({
    me: { id: "x" },
  } as never);
  answer = () => new Response(null, { status: 204 });
  expect(await submitPassword(account, { name: "anna", password: "pw", second: "123 456" }, "again")).toBe("confirmed");
  answer = () => Response.json({ code: "auth.totp-required" }, { status: 401 });
  expect(await submitPassword(account, { name: "anna", password: "pw", second: null }, "again")).toBe("second");
  answer = () => Response.json({ code: "auth.sign-in-failed" }, { status: 401 });
  await expect(submitPassword(account, { name: "anna", password: "no", second: null }, "again")).rejects.toMatchObject({
    code: "auth.sign-in-failed",
  });
  expect(seen.slice(0, 2)).toEqual([
    '/api/v1/auth/password {"name":"anna","password":"pw","device":{"name":"B","platform":"web","appVersion":"1"}}',
    '/api/v1/me/reconfirm {"name":"anna","password":"pw","totpCode":"123456"}',
  ]);
});

test("timed: a slow read fails as timeout (no retry), a slow write is never cut short", async () => {
  const slow = (r: Request) =>
    new Promise<Response>((done) => setTimeout(() => done(new Response(`{"m":"${r.method}"}`)), 30));
  const client = createCatodiClient({ baseUrl: "http://x", fetch: timed(5, slow) });
  const read = await call(client.GET("/api/v1/me")).catch((e) => e);
  expect(read).toBeInstanceOf(ApiError);
  expect((read as ApiError).code).toBe("timeout");
  expect(errorKey(read)).toBe("timeout");
  expect(retryOnce(0, read)).toBe(false);
  expect(retryOnce(0, new ApiError("network", 0))).toBe(true);
  const gateway = new ApiError("http", 503);
  const fails = [
    read,
    new ApiError("network", 0),
    gateway,
    new ApiError("title.not-found", 404),
    new ApiError("x", 500),
  ];
  expect([...fails, "x"].map(passing)).toEqual([true, true, true, false, false, false]);
  expect(await call(client.POST("/api/v1/auth/sign-out")).then(() => "done")).toBe("done");
  const fast = createCatodiClient({ baseUrl: "http://x", fetch: timed(50, slow) });
  expect(await call(fast.GET("/api/v1/me"))).toEqual({ m: "GET" } as never);
});
