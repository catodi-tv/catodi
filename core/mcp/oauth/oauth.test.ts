// OAuth 2.1 for remote MCP clients (auth spec §19) against its own Postgres schema with an injected clock; access,
// audit and identity are fakes. The whole dance: discovery, DCR, authorize, consent, code, /mcp, refresh, reuse.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { type Access, type AccessRow, allowedScopes } from "@catodi/access";
import type { ActivityEntry } from "@catodi/audit";
import { oauth as wire } from "@catodi/contract";
import { person } from "@catodi/identity";
import { newId } from "@catodi/ids";
import { createLogger, defineError, kernelErrors, type McpTool, Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createTokenbox } from "@catodi/tokenbox";
import { OpenAPIHono } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "../schema.ts";
import { mcpHandler } from "../server.ts";
import { createMcpStore } from "../tokens.ts";
import { type Address, FetchRefused, fetchClientDocument, isPublicAddress } from "./fetch.ts";
import { createOAuth, MAX_CONSENTS, MAX_UNUSED_CLIENTS, sameRedirect } from "./oauth.ts";
import { mountOAuthRoutes } from "./routes.ts";

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w5_4_oauth_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(URL_, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const t = await openDb(URL_, { person, ...schema }, { searchPath: name, max: 4 });
afterAll(async () => {
  await t.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});
let clock = Date.parse("2026-11-24T10:00:00Z");
const now = () => clock;
const BASE = "https://catodi.example.org";
let publicUrl = BASE;

const viewer: AccessRow = {
  role: "viewer",
  flags: { request: false, autoApprove: false, download: true, manageCollections: false },
  libraries: null,
  disabled: false,
};
const grants = new Map<string, AccessRow>();
const access: Pick<Access, "get" | "allowedScopes"> = { get: async (id) => grants.get(id) ?? viewer, allowedScopes };
const recorded: ActivityEntry[] = [];
const audit = { record: async (_tx: unknown, e: ActivityEntry) => void recorded.push(e) };
const store = createMcpStore({ db: t, access, audit, tokenbox: createTokenbox(randomBytes(32)), now });
const docs = new Map<string, unknown>();
const oauth = createOAuth({
  db: t,
  audit,
  tokens: store,
  publicUrl: () => publicUrl,
  log: createLogger("error", () => {}),
  now,
  fetchDocument: async (id) => {
    const d = docs.get(id);
    if (!d) throw new FetchRefused("unreachable");
    return d as never;
  },
});

const addPerson = async (role: AccessRow["role"], totp = false) => {
  const id = newId("us", clock);
  await t.db.insert(person).values({ id, name: `${role}-${id.slice(-4)}`, language: "en", createdAt: new Date(clock) });
  grants.set(id, { ...viewer, role });
  if (totp) withTotp.add(id);
  return id;
};
const withTotp = new Set<string>();
const anna = await addPerson("admin", true);
const vic = await addPerson("viewer");
const eve = await addPerson("viewer");

beforeEach(() => {
  recorded.length = 0;
  publicUrl = BASE;
  grants.set(vic, { ...viewer });
});

const app = new OpenAPIHono({
  defaultHook: (r) => {
    if (!r.success) throw new Problem(kernelErrors.invalidInput);
  },
});
app.onError((err) => problemResponse(err));
const secondFactorError = defineError({ code: "auth.second-factor-required", status: 403, title: "No." });
mountOAuthRoutes(app, {
  oauth,
  identity: {
    product: { name: "Catodi", appScheme: "catodi", port: 7787 } as never,
    // Each request its own address unless a test names one, so the throttle counts only where a test means it.
    clientAddress: (req) => req.headers.get("x-test-ip") ?? crypto.randomUUID(),
    requireMe: async (req) => {
      const id = req.headers.get("x-test-user");
      if (!id) throw new Problem(kernelErrors.notFound);
      const a = grants.get(id) ?? viewer;
      return { person: { id, name: id }, ...a, profile: null, totp: { on: withTotp.has(id) } } as never;
    },
    stepUp: async () => {},
    secondFactor: async (me, scopes, code) => {
      if (scopes.some((s) => s.startsWith("admin.w") || s === "admin.secrets"))
        if (!withTotp.has(me.person.id) || code !== "123456") throw new Problem(secondFactorError);
    },
  },
  access,
});
const tools = new Map<string, McpTool>([
  ["whoami", { name: "whoami", description: "Who.", scope: "read", run: async (_i, ctx) => ({ person: ctx.person }) }],
]);
const mcp = mcpHandler({
  app: "video",
  tools,
  tokens: store,
  approvals: store.approvals,
  publicUrl: () => publicUrl,
  log: createLogger("error", () => {}),
  server: { name: "catodi", version: "0" },
});

const json = (path: string, body: unknown, user?: string) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) },
    body: JSON.stringify(body),
  });
const form = (path: string, body: Record<string, string>) =>
  app.request(path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
const get = (path: string, user?: string) => app.request(path, { headers: user ? { "x-test-user": user } : {} });

const REDIRECT = "https://client.example.com/callback";
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");

async function register(redirect = REDIRECT) {
  const res = await json("/oauth/register", { client_name: "Fake client", redirect_uris: [redirect] });
  expect(res.status).toBe(201);
  return wire.Registered.parse(await res.json()).client_id;
}

/** Authorize, then the consent's `cs` from the 303 to the app page. */
async function authorize(clientId: string, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-1",
    ...extra,
  });
  return app.request(`/oauth/authorize?${q}`);
}
const csOf = (res: Response) => {
  expect(res.status).toBe(303);
  const loc = res.headers.get("location") ?? "";
  expect(loc.startsWith(`${BASE}/oauth/consent#cs=`)).toBe(true);
  return loc.split("#cs=")[1] as string;
};
const codeOf = (redirectUrl: string) => {
  const u = new URL(redirectUrl);
  expect(u.searchParams.get("state")).toBe("st-1");
  expect(u.searchParams.get("iss")).toBe(BASE);
  return u.searchParams.get("code") as string;
};
async function consentAndCode(
  clientId: string,
  user: string,
  scope = "read watch",
  body: Record<string, unknown> = {},
) {
  const cs = csOf(await authorize(clientId, { scope }));
  expect((await get(`/api/v1/oauth/consents/${cs}`, user)).status).toBe(200);
  const res = await json(
    `/api/v1/oauth/consents/${cs}/approve`,
    { scopes: scope.split(" "), name: "Claude", ...body },
    user,
  );
  expect(res.status).toBe(200);
  return codeOf(((await res.json()) as { redirectUrl: string }).redirectUrl);
}
const exchange = (clientId: string, code: string, v = verifier) =>
  form("/oauth/token", {
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    client_id: clientId,
    code_verifier: v,
  });
const refresh = (clientId: string, rt: string, scope?: string) =>
  form("/oauth/token", {
    grant_type: "refresh_token",
    refresh_token: rt,
    client_id: clientId,
    ...(scope ? { scope } : {}),
  });
const callTool = (token: string) =>
  mcp(
    new Request(`${BASE}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", arguments: {} } }),
    }),
  );

test("discovery: both documents parse as the contract's shapes; 404 without a public URL", async () => {
  for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const r = wire.ProtectedResource.parse(await (await get(p)).json());
    expect(r.resource).toBe(`${BASE}/mcp`);
    expect(r.authorization_servers).toEqual([BASE]);
  }
  const as = wire.AuthorizationServer.parse(await (await get("/.well-known/oauth-authorization-server")).json());
  expect(as.token_endpoint).toBe(`${BASE}/oauth/token`);
  publicUrl = "";
  for (const p of ["/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource/mcp"])
    expect((await get(p)).status).toBe(404);
  expect((await form("/oauth/token", {})).status).toBe(404);
});

test("/mcp without a token points at the resource metadata", async () => {
  const res = await mcp(new Request(`${BASE}/mcp`, { method: "POST", body: "{}" }));
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toContain(
    `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
  );
  const bad = await callTool("ctk_a_nope");
  expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
});

test("a viewer registers, consents to read watch admin.write and gets read watch, calls a tool, refreshes; reuse revokes", async () => {
  const clientId = await register();
  expect(clientId).toMatch(/^oc_/);
  const cs = csOf(await authorize(clientId, { scope: "read watch admin.write", resource: `${BASE}/mcp` }));
  const seen = (await (await get(`/api/v1/oauth/consents/${cs}`, vic)).json()) as Record<string, unknown>;
  expect(seen).toMatchObject({
    client: { clientId, name: "Fake client", verifiedHost: null, redirectHost: "client.example.com" },
    scopes: [
      { scope: "read", ticked: true },
      { scope: "watch", ticked: true },
    ],
    secondFactor: "none",
  });
  // Bound to vic now: anyone else finds nothing.
  expect((await get(`/api/v1/oauth/consents/${cs}`, eve)).status).toBe(404);
  const ok = await json(
    `/api/v1/oauth/consents/${cs}/approve`,
    { scopes: ["read", "watch", "admin.write"], name: "Claude" },
    vic,
  );
  const code = codeOf(((await ok.json()) as { redirectUrl: string }).redirectUrl);

  const res = await exchange(clientId, code);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const tok = wire.TokenResponse.parse(await res.json());
  expect(tok.scope).toBe("read watch");
  const called = (await (await callTool(tok.access_token)).json()) as { result: { content: { text: string }[] } };
  expect(JSON.parse(called.result.content[0]?.text ?? "")).toEqual({ person: vic });

  // The listing names the client.
  const [row] = (await store.list(vic)).filter((r) => r.clientId === clientId);
  expect(row?.name).toBe("Claude");
  expect((await store.clients([row as never])).get(clientId)?.name).toBe("Fake client");

  clock += 2 * 3600_000; // the access token died after an hour; the refresh token still works
  expect((await callTool(tok.access_token)).status).toBe(401);
  const next = wire.TokenResponse.parse(await (await refresh(clientId, tok.refresh_token)).json());
  expect((await callTool(next.access_token)).status).toBe(200);

  // Widening on refresh is refused and changes nothing.
  const wide = await refresh(clientId, next.refresh_token, "read watch requests");
  expect(((await wide.json()) as { error: string }).error).toBe("invalid_grant");
  // Reusing the old refresh token deletes the grant: the new pair stops too.
  recorded.length = 0;
  const reuse = await refresh(clientId, tok.refresh_token);
  expect(reuse.status).toBe(400);
  expect(((await reuse.json()) as { error: string }).error).toBe("invalid_grant");
  expect(recorded.map((r) => [r.kind.kind, r.params])).toEqual([["agent-token.revoked", { why: "refresh-reuse" }]]);
  expect((await callTool(next.access_token)).status).toBe(401);
  expect(((await (await refresh(clientId, next.refresh_token)).json()) as { error: string }).error).toBe(
    "invalid_grant",
  );
});

test("a wrong verifier, a second code use, an expired code and another client get invalid_grant", async () => {
  const clientId = await register();
  const err = async (r: Response) => ((await r.json()) as { error: string }).error;
  const a = await consentAndCode(clientId, vic);
  expect(await err(await exchange(clientId, a, randomBytes(32).toString("base64url")))).toBe("invalid_grant");
  expect(await err(await exchange(clientId, a))).toBe("invalid_grant"); // spent by the wrong try

  const b = await consentAndCode(clientId, vic);
  const tok = wire.TokenResponse.parse(await (await exchange(clientId, b)).json());
  expect(await err(await exchange(clientId, b))).toBe("invalid_grant");
  expect((await callTool(tok.access_token)).status).toBe(401); // the second use revoked the grant

  const c = await consentAndCode(clientId, vic);
  clock += 61_000;
  expect(await err(await exchange(clientId, c))).toBe("invalid_grant");

  const other = await register();
  const d = await consentAndCode(clientId, vic);
  expect(await err(await exchange(other, d))).toBe("invalid_grant");
});

test("an unknown client or a redirect that does not match gets the HTML page, never a redirect", async () => {
  const clientId = await register();
  const unknown = await authorize("oc_00000000000000000000000000");
  expect(unknown.status).toBe(400);
  expect(unknown.headers.get("content-type")).toContain("text/html");
  expect(unknown.headers.get("location")).toBeNull();
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "https://evil.example.net/cb",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "s",
  });
  const bad = await app.request(`/oauth/authorize?${q}`);
  expect(bad.status).toBe(400);
  expect(await bad.text()).toContain("did not register");
  // Other problems go back to the client with an error.
  const plain = await authorize(clientId, { code_challenge_method: "plain" });
  expect(new URL(plain.headers.get("location") ?? "").searchParams.get("error")).toBe("invalid_request");
  const res = await authorize(clientId, { resource: "https://elsewhere.example/mcp" });
  expect(new URL(res.headers.get("location") ?? "").searchParams.get("error")).toBe("invalid_request");
});

test("deny answers access_denied; admin scopes need the TOTP code", async () => {
  const clientId = await register();
  const cs = csOf(await authorize(clientId));
  const denied = (await (await json(`/api/v1/oauth/consents/${cs}/deny`, {}, vic)).json()) as { redirectUrl: string };
  expect(new URL(denied.redirectUrl).searchParams.get("error")).toBe("access_denied");
  expect((await get(`/api/v1/oauth/consents/${cs}`, vic)).status).toBe(404);

  const cs2 = csOf(await authorize(clientId, { scope: "admin.read admin.write" }));
  const seen = (await (await get(`/api/v1/oauth/consents/${cs2}`, anna)).json()) as Record<string, unknown>;
  expect(seen).toMatchObject({
    scopes: [
      { scope: "admin.read", ticked: true },
      { scope: "admin.write", ticked: false },
    ],
    secondFactor: "totp",
  });
  const body = { scopes: ["admin.read", "admin.write"], name: "Claude" };
  expect((await json(`/api/v1/oauth/consents/${cs2}/approve`, body, anna)).status).toBe(403);
  const ok = await json(`/api/v1/oauth/consents/${cs2}/approve`, { ...body, totpCode: "123456" }, anna);
  const tok = wire.TokenResponse.parse(
    await (await exchange(clientId, codeOf(((await ok.json()) as { redirectUrl: string }).redirectUrl))).json(),
  );
  expect(tok.scope).toBe("admin.read admin.write");
});

test("a demotion revokes the grant at the next refresh; /oauth/revoke ends a grant", async () => {
  const clientId = await register();
  grants.set(vic, { ...viewer, role: "manager" });
  const tok = wire.TokenResponse.parse(
    await (await exchange(clientId, await consentAndCode(clientId, vic, "read requests.manage"))).json(),
  );
  grants.set(vic, { ...viewer });
  expect(((await (await refresh(clientId, tok.refresh_token)).json()) as { error: string }).error).toBe(
    "invalid_grant",
  );

  const t2 = wire.TokenResponse.parse(await (await exchange(clientId, await consentAndCode(clientId, vic))).json());
  expect((await form("/oauth/revoke", { token: t2.refresh_token })).status).toBe(200);
  expect((await callTool(t2.access_token)).status).toBe(401);
  expect((await form("/oauth/revoke", { token: "whatever" })).status).toBe(200);
});

test("registration: public clients only, https or loopback redirects", async () => {
  const err = async (body: unknown) =>
    ((await (await json("/oauth/register", body)).json()) as { error: string }).error;
  expect(await err({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "client_secret_basic" })).toBe(
    "invalid_client_metadata",
  );
  expect(await err({ redirect_uris: ["http://example.com/cb"] })).toBe("invalid_redirect_uri");
  expect(await err({ redirect_uris: [] })).toBe("invalid_redirect_uri");
  expect((await json("/oauth/register", { redirect_uris: ["http://127.0.0.1:3000/cb"] })).status).toBe(201);
});

test("W5.6: per address, register 10 an hour and authorize, token, revoke 60 a minute (auth spec §12)", async () => {
  const asPeer = (ip: string, path: string, body?: unknown) =>
    app.request(path, {
      method: body ? "POST" : "GET",
      headers: { "content-type": "application/json", "x-test-ip": ip },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const reg = { client_name: "Flood", redirect_uris: [REDIRECT] };
  for (let i = 0; i < 10; i++) expect((await asPeer("203.0.113.7", "/oauth/register", reg)).status).toBe(201);
  const over = await asPeer("203.0.113.7", "/oauth/register", reg);
  expect(over.status).toBe(429);
  expect(((await over.json()) as { code: string }).code).toBe("auth.throttled");
  expect((await asPeer("203.0.113.8", "/oauth/register", reg)).status).toBe(201);
  for (let i = 0; i < 60; i++) expect((await asPeer("203.0.113.9", "/oauth/authorize?client_id=x")).status).toBe(400);
  expect((await asPeer("203.0.113.9", "/oauth/authorize?client_id=x")).status).toBe(429);
  expect((await asPeer("203.0.113.9", "/oauth/revoke", { token: "x" })).status).toBe(429);
  expect((await asPeer("203.0.113.10", "/oauth/revoke", { token: "x" })).status).toBe(200);
});

test("W5.6: at most 1000 registered clients that never completed a grant", async () => {
  const at = new Date(clock);
  const unused = Array.from({ length: MAX_UNUSED_CLIENTS }, (_, i) => ({
    clientId: `oc_flood_${i}`,
    name: "Flood",
    redirectUris: [REDIRECT],
    kind: "registered" as const,
    createdAt: at,
    lastGrantAt: null,
  }));
  await t.db.delete(schema.oauthClient).where(sql`${schema.oauthClient.lastGrantAt} is null`);
  await t.db.insert(schema.oauthClient).values(unused);
  const res = await json("/oauth/register", { client_name: "One more", redirect_uris: [REDIRECT] });
  expect([res.status, ((await res.json()) as { code: string }).code]).toEqual([429, "auth.throttled"]);
  await t.db.delete(schema.oauthClient).where(sql`${schema.oauthClient.clientId} like 'oc_flood_%'`);
  expect((await json("/oauth/register", { client_name: "Now", redirect_uris: [REDIRECT] })).status).toBe(201);
});

test("W5.6: waiting consents are capped; the oldest goes first", async () => {
  const id = await register();
  const first = csOf(await authorize(id));
  const q = { response_type: "code", client_id: id, redirect_uri: REDIRECT, code_challenge: challenge };
  for (let i = 0; i < MAX_CONSENTS; i++) await oauth.authorize({ ...q, code_challenge_method: "S256", state: "s" });
  expect((await get(`/api/v1/oauth/consents/${first}`, vic)).status).toBe(404);
});

test("loopback redirects may change the port; nothing else may change", () => {
  expect(sameRedirect("http://127.0.0.1:1234/cb", "http://127.0.0.1:5555/cb")).toBe(true);
  expect(sameRedirect("http://localhost/cb", "http://localhost:80/cb2")).toBe(false);
  expect(sameRedirect("https://a.example/cb", "https://a.example:444/cb")).toBe(false);
  expect(sameRedirect("https://a.example/cb", "https://a.example/cb?x=1")).toBe(false);
});

test("a metadata-document client is fetched, named verified, cached for a day", async () => {
  const id = "https://claude.example.ai/oauth/client.json";
  let fetched = 0;
  docs.set(id, { client_id: id, client_name: "Claude", redirect_uris: [REDIRECT] });
  const c1 = await oauth.client(id);
  expect(c1?.name).toBe("Claude");
  const getDocs = docs.get.bind(docs);
  docs.get = (k) => {
    fetched++;
    return getDocs(k);
  };
  await oauth.client(id);
  expect(fetched).toBe(0);
  clock += 25 * 3600_000;
  docs.delete(id); // a failed refresh keeps the cached copy for another day
  expect((await oauth.client(id))?.name).toBe("Claude");
  clock += 24 * 3600_000;
  expect(await oauth.client(id)).toBeUndefined();
  docs.get = getDocs;
  docs.set(id, { client_id: id, client_name: "Claude", redirect_uris: [REDIRECT] });
  const cs = csOf(await authorize(id));
  const seen = (await (await get(`/api/v1/oauth/consents/${cs}`, vic)).json()) as { client: { verifiedHost: string } };
  expect(seen.client.verifiedHost).toBe("claude.example.ai");
});

test("prune drops clients nobody uses, registered or by document; one with a grant stays", async () => {
  const unused = await register();
  const doc = "https://unused.example.ai/client.json";
  const used = "https://used.example.ai/client.json";
  for (const id of [doc, used]) {
    docs.set(id, { client_id: id, client_name: "Agent", redirect_uris: [REDIRECT] });
    await oauth.client(id);
  }
  await exchange(used, await consentAndCode(used, vic));
  clock += 25 * 3600_000;
  await oauth.prune();
  const rows = (await t.db.select({ id: schema.oauthClient.clientId }).from(schema.oauthClient)).map((r) => r.id);
  expect([unused, doc, used].map((id) => rows.includes(id))).toEqual([false, false, true]);
});

// --- The metadata-document fetcher ---

const resolveTo =
  (...addrs: string[]) =>
  async (): Promise<Address[]> =>
    addrs.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
const okGet = (doc: unknown) => async () => ({ status: 200, body: JSON.stringify(doc) });
const DOC = "https://app.example.com/client.json";

test("public addresses only, IPv4 and IPv6, mapped forms included", () => {
  for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2a00:1450::1"]) expect(isPublicAddress(a)).toBe(true);
  for (const a of [
    "127.0.0.1",
    "10.1.2.3",
    "172.20.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
    "fe80::1",
    "fd00::1",
    "ff02::1",
    "2001:db8::1",
    "2002:a00:1::1",
    "2001:0:1::1",
    "not-an-ip",
  ])
    expect([a, isPublicAddress(a)]).toEqual([a, false]);
});

test("the fetcher refuses private, loopback and mapped hosts, other ports, and documents naming another client_id", async () => {
  const doc = { client_id: DOC, client_name: "App", redirect_uris: [REDIRECT] };
  const refused = (id: string, resolve: () => Promise<Address[]>, get = okGet(doc)) =>
    expect(fetchClientDocument(id, { resolve, get })).rejects.toBeInstanceOf(FetchRefused);
  await refused(DOC, resolveTo("127.0.0.1"));
  await refused(DOC, resolveTo("8.8.8.8", "192.168.1.10")); // every address must be public
  await refused(DOC, resolveTo("::ffff:10.0.0.1"));
  await refused(DOC, resolveTo());
  await refused("https://app.example.com:8443/client.json", resolveTo("8.8.8.8"));
  await refused("http://app.example.com/client.json", resolveTo("8.8.8.8"));
  await refused("https://127.0.0.1/client.json", resolveTo("8.8.8.8"));
  await refused(DOC, resolveTo("8.8.8.8"), okGet({ ...doc, client_id: "https://other.example.com/c.json" }));
  await refused(DOC, resolveTo("8.8.8.8"), async () => ({ status: 302, body: "" }));
  let to: Address | undefined;
  const got = await fetchClientDocument(DOC, {
    resolve: resolveTo("8.8.8.8"),
    get: async (_u, a) => {
      to = a;
      return { status: 200, body: JSON.stringify(doc) };
    },
  });
  expect(got.client_name).toBe("App");
  expect(to?.address).toBe("8.8.8.8"); // the connection goes to the checked address
});
