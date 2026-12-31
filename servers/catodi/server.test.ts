import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_FLAGS, roleGrant } from "@catodi/access";
import { createCatodiClient } from "@catodi/client";
import { system } from "@catodi/contract";
import { person, session } from "@catodi/identity";
import { hashSecret, newId, newSecret } from "@catodi/ids";
import { createLogger, logRequest, registry } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { passwordModeCmd } from "@catodi/settings";
import postgres from "postgres";
import { buildApp, MIN_APP_VERSION, MODULES, VERSION, WORKER_PROTOCOL } from "./app.ts";
import { agentToken } from "./cli.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-server-"));
// Own Postgres schema for this file, on the shared test database.
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `server_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const admin = postgres(DB, { max: 1, onnotice: () => {} });
await admin.unsafe(`CREATE SCHEMA "${schema}"`);
const env = { CATODI_DATA: data, CATODI_CACHE: join(data, "cache"), DATABASE_URL: `${DB}?search_path=${schema}` };
const lines: string[] = [];
const { app, booted, close } = await buildApp({ env, log: createLogger("error", (l) => lines.push(l)) });
const closers = [close];
afterAll(async () => {
  for (const c of closers) await c();
  await admin.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await admin.end();
  rmSync(data, { recursive: true, force: true });
});
const client = createCatodiClient({ baseUrl: "http://catodi.local:7787", fetch: async (req) => app.fetch(req) });

test("the generated client reads health, version and hello", async () => {
  expect((await client.GET("/api/v1/health")).data).toEqual({ status: "ok" });
  const { data: v } = await client.GET("/api/v1/version");
  expect(v).toEqual({
    version: VERSION,
    minAppVersion: MIN_APP_VERSION,
    workerProtocol: WORKER_PROTOCOL,
    ...system.sourceLinks(process.env.CATODI_BUILD),
  });
  const { data: hello } = await client.GET("/api/v1/hello");
  expect(hello?.name).toBeString();
  expect(hello?.id).toMatch(/^sv_[0-9a-hjkmnp-tv-z]{26}$/);
  expect(hello?.product).toBe("catodi");
});

test("health, hello and version are open to every origin (tv-web runs from file://)", async () => {
  for (const path of ["/api/v1/health", "/api/v1/hello", "/api/v1/version"]) {
    const res = await app.request(path, { headers: { origin: "null" } });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  }
  expect(
    (await app.request("/api/v1/openapi.json", { headers: { origin: "null" } })).headers.get(
      "access-control-allow-origin",
    ),
  ).toBeNull();
});

test("the licences link of /api/v1/version opens without sign-in: our licence and every third party's", async () => {
  const { data: v } = await client.GET("/api/v1/version");
  const res = await app.request(v?.notices ?? "");
  expect(res.status).toBe(200);
  const text = await res.text();
  for (const f of ["LICENSE", "LICENSE-EXCEPTION.md", "THIRD-PARTY-NOTICES.md"]) expect(text).toContain(`==> ${f} <==`);
  expect(text).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
});

test("tv-web's sign-in routes answer other origins, also when refused, and never allow credentials", async () => {
  const pre = await app.request("/api/v1/profiles/pr_x/select", {
    method: "OPTIONS",
    headers: {
      origin: "null",
      "access-control-request-method": "POST",
      "access-control-request-headers": "authorization",
    },
  });
  expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  expect(pre.headers.get("access-control-allow-credentials")).toBeNull();
  const me = await app.request("/api/v1/me", { headers: { origin: "null" } });
  expect(me.status).toBe(401);
  expect(me.headers.get("access-control-allow-origin")).toBe("*");
  const approve = await app.request("/api/v1/device-codes/12345678/approve", {
    method: "OPTIONS",
    headers: { origin: "null", "access-control-request-method": "POST" },
  });
  expect(approve.headers.get("access-control-allow-origin")).toBeNull();
});

test("Play on TV: every remote route needs a session, and the TV's long poll answers other origins", async () => {
  for (const [method, path] of [
    ["GET", "/api/v1/remote/tvs"],
    ["GET", "/api/v1/remote/wait"],
    ["POST", "/api/v1/remote/commands"],
    ["PUT", "/api/v1/remote/state"],
  ] as const) {
    const body =
      method === "POST"
        ? { deviceId: "dv_01kav9ft00b9d5mpjtb9d5mpjt", command: { action: "pause" } }
        : method === "PUT"
          ? { itemId: null, positionMs: 0, durationMs: null, paused: true }
          : undefined;
    const res = await app.request(path, {
      method,
      headers: { origin: "null", ...(body ? { "content-type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
    });
    expect(res.status).toBe(401);
  }
  const pre = await app.request("/api/v1/remote/wait", {
    method: "OPTIONS",
    headers: {
      origin: "null",
      "access-control-request-method": "GET",
      "access-control-request-headers": "authorization",
    },
  });
  expect(pre.headers.get("access-control-allow-origin")).toBe("*");
});

test("tv-web's player routes and capability URLs answer other origins", async () => {
  const pre = await app.request("/api/v1/playback-sessions/ps_x", {
    method: "OPTIONS",
    headers: {
      origin: "null",
      "access-control-request-method": "PATCH",
      "access-control-request-headers": "authorization,content-type",
    },
  });
  expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  expect(pre.headers.get("access-control-allow-methods")).toContain("PATCH");
  const seg = await app.request("/s/nope/hls/jb_x/media.m3u8", { headers: { origin: "null" } });
  expect(seg.headers.get("access-control-allow-origin")).toBe("*");
});

test("every API path tv-web calls answers other origins (the packaged TV app runs from file://)", async () => {
  // The paths in tv-web's sources, each placeholder (`${...}`) a made-up id and the query (`?…`, `${query(…)}`) left off.
  const src = join(import.meta.dir, "../../apps/tv-web/src");
  const paths = new Set<string>();
  for (const f of readdirSync(src).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts")))
    for (const m of readFileSync(join(src, f), "utf8").matchAll(/[`"](\/api\/v1\/[^`"]*)[`"]/g))
      paths.add((m[1] as string).replace(/(\$\{query\(|[?]).*$/, "").replace(/\$\{[^}]*\}/g, "x_1"));
  expect(paths.size).toBeGreaterThan(10);
  const closed: string[] = [];
  for (const path of paths) {
    const pre = await app.request(path, {
      method: "OPTIONS",
      headers: {
        origin: "null",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });
    if (pre.headers.get("access-control-allow-origin") !== "*") closed.push(path);
    // Kept for Chromium's 2 h cap, so a TV preflights each URL once, not on every call (TV-6).
    else if (pre.headers.get("access-control-max-age") !== "7200") closed.push(`${path} (max-age)`);
  }
  expect(closed).toEqual([]);
});

test("tv-web's continue watching and resume points answer other origins", async () => {
  for (const path of ["/api/v1/me/next-up?limit=50", "/api/v1/me/play-states/it_x"]) {
    const pre = await app.request(path, {
      method: "OPTIONS",
      headers: {
        origin: "null",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  }
});

test("tv-web's screens answer other origins and expose the ETag", async () => {
  const pre = await app.request("/api/v1/screens/home", {
    method: "OPTIONS",
    headers: {
      origin: "null",
      "access-control-request-method": "GET",
      "access-control-request-headers": "authorization,if-none-match",
    },
  });
  expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  expect(pre.headers.get("access-control-allow-headers")).toContain("if-none-match");
  const home = await app.request("/api/v1/screens/home", { headers: { origin: "null" } });
  expect(home.headers.get("access-control-allow-origin")).toBe("*");
  expect(home.headers.get("access-control-expose-headers")).toBe("ETag");
  // A revalidation answered with 304 must keep the CORS headers too, or the file:// TV sees a network error.
  const { db } = booted.handles.get("core.db") as Db;
  const at = new Date();
  const us = newId("us");
  await db.insert(person).values({ id: us, name: "Screens", language: "en", createdAt: at });
  const token = newSecret("s");
  await db.insert(session).values({
    id: newId("dv"),
    tokenHash: hashSecret(token),
    personId: us,
    deviceName: "TV",
    platform: "other",
    appVersion: "0",
    createdAt: at,
    lastSeenAt: at,
  });
  const headers = { origin: "null", authorization: `Bearer ${token}` };
  const first = await app.request("/api/v1/screens/home", { headers });
  expect(first.status).toBe(200);
  const etag = first.headers.get("etag") ?? "";
  expect(etag).not.toBe("");
  const again = await app.request("/api/v1/screens/home", { headers: { ...headers, "if-none-match": etag } });
  expect(again.status).toBe(304);
  expect(again.headers.get("access-control-allow-origin")).toBe("*");
  expect(again.headers.get("access-control-expose-headers")).toBe("ETag");
  // So does a whole season's list (here an unknown title: the refusal carries them as well).
  const season = await app.request(`/api/v1/titles/ti_${"0".repeat(16)}/seasons/1/items`, { headers });
  expect(season.headers.get("access-control-expose-headers")).toBe("ETag");
  // The empty search screen's one answer carries the chips too: the screen borrows nothing from Home.
  const empty = await app.request("/api/v1/search/suggestions", { headers });
  expect(empty.status).toBe(200);
  expect(await empty.json()).toMatchObject({ popular: [], chips: { langs: [], selected: [] } });
});

test("the server ID survives a restart", async () => {
  const again = await buildApp({ env, log: createLogger("error", () => {}) });
  closers.push(again.close);
  const first = (await client.GET("/api/v1/hello")).data?.id;
  expect(await (await again.app.request("/api/v1/hello")).json()).toMatchObject({ id: first });
});

test("the served openapi.json lists the system routes", async () => {
  const doc = (await client.GET("/api/v1/openapi.json")).data as { openapi: string; paths: Record<string, unknown> };
  expect(doc.openapi).toBe("3.1.0");
  expect(Object.keys(doc.paths)).toContain("/api/v1/version");
});

test("an unknown path is a problem+json 404", async () => {
  const res = await app.request("/api/v1/nope");
  expect(res.status).toBe(404);
  expect(res.headers.get("content-type")).toBe("application/problem+json");
  expect(((await res.json()) as { code: string }).code).toBe("server.not-found");
});

test("an agent with a CLI-made token calls server_status over /mcp", async () => {
  const out: string[] = [];
  await expect(agentToken(["create", "claude"], env.DATABASE_URL, () => {})).rejects.toThrow("no admin yet");
  const { db } = booted.handles.get("core.db") as Db;
  const owner = newId("us");
  await db.insert(person).values({ id: owner, name: "Host Admin", language: "en", createdAt: new Date() });
  await db.insert(roleGrant).values({ personId: owner, role: "admin", flags: DEFAULT_FLAGS, updatedAt: new Date() });
  expect(await agentToken(["create", "claude", "admin.read,read"], env.DATABASE_URL, (l) => out.push(l))).toBe(0);
  const token = out[0] ?? "";
  const call = async (method: string, params?: unknown) => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
    return ((await res.json()) as { result: any }).result;
  };
  expect((await call("initialize", { protocolVersion: "2025-06-18" })).serverInfo).toEqual({
    name: "catodi",
    version: VERSION,
  });
  const status = JSON.parse(
    (await call("tools/call", { name: "server_status", arguments: { modules: true } })).content[0].text,
  );
  expect(status).toMatchObject({ version: VERSION, workerProtocol: WORKER_PROTOCOL });
  expect((status as { modules: string[] }).modules).toEqual([
    "core.kernel",
    "core.db",
    "core.events",
    "core.jobs",
    "core.workers",
    "core.mcp",
    "catodi.system",
    "core.tokenbox",
    "core.audit",
    "core.settings",
    "core.mail",
    "core.access",
    "core.identity",
    "core.profiles",
    "core.files",
    "core.share",
    "core.requests",
    "core.backup",
    "video.catalog",
    "video.match",
    "video.scan",
    "video.search",
    "video.markers",
    "video.state",
    "video.lists",
    "video.collections",
    "video.screens",
    "video.discover",
    "video.reports",
    "video.playback",
    "video.ratings",
    "video.health",
    "video.cleanup",
    "video.content-reports",
    "video.guest",
    "video.downloads",
    "video.remote",
  ]);
  const found = JSON.parse(
    (await call("tools/call", { name: "search_library", arguments: { q: "padrino" } })).content[0].text,
  );
  expect(found).toEqual({ items: [], otherLanguages: { count: 0, langs: [] }, people: [] });

  expect(await agentToken(["revoke", "claude"], env.DATABASE_URL, () => {})).toBe(0);
  const res = await app.request("/mcp", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" });
  expect(res.status).toBe(401);
});

test("server_status with read is the short public view; admin.read sees the rest", async () => {
  // The owner the test above made is still admin; "Start with server_status" must hold for a household agent too.
  const status = async (scopes: string) => {
    const out: string[] = [];
    expect(await agentToken(["create", `status-${scopes}`, scopes], env.DATABASE_URL, (l) => out.push(l))).toBe(0);
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${out[0]}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "server_status" } }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
    const result = ((await res.json()) as { result: any }).result;
    expect(result.isError).toBeUndefined();
    return JSON.parse(result.content[0].text);
  };
  expect(await status("read")).toEqual({
    name: expect.any(String),
    version: VERSION,
    status: "ok",
    source: system.sourceLinks(process.env.CATODI_BUILD).source,
  });
  expect(await status("admin.read")).toMatchObject({ version: VERSION, workerProtocol: WORKER_PROTOCOL });
  expect(await status("admin.read")).toHaveProperty("uptimeS");
});

test("wave 1 contract routes are mounted: an admin route wants a session, invalid input is a 400", async () => {
  const invites = await app.request("/api/v1/invites");
  expect(invites.status).toBe(401);
  expect((await app.request("/api/v1/search?q=padrino")).status).toBe(401);
  expect(((await invites.json()) as { code: string }).code).toBe("auth.sign-in-required");
  const bad = await app.request("/api/v1/auth/password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "anna" }),
  });
  expect(bad.status).toBe(400);
});

test("the CLI refuses unknown commands and scopes", async () => {
  expect(await agentToken([], env.DATABASE_URL, () => {})).toBe(1);
  await expect(agentToken(["create", "x", "root"], env.DATABASE_URL, () => {})).rejects.toThrow("scopes must be");
});

test("auth rule 8: each credential opens its own door only", async () => {
  const { db } = booted.handles.get("core.db") as Db;
  const at = new Date();
  const us = newId("us");
  await db.insert(person).values({ id: us, name: "Rule Eight", language: "en", createdAt: at });
  const sessionToken = newSecret("s");
  await db.insert(session).values({
    id: newId("dv"),
    tokenHash: hashSecret(sessionToken),
    personId: us,
    deviceName: "Test",
    platform: "other",
    appVersion: "0",
    createdAt: at,
    lastSeenAt: at,
  });
  const req = (path: string, token: string, method = "POST") =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: method === "GET" ? undefined : "{}",
    });
  // A session token on /mcp and the worker API.
  expect((await req("/mcp", sessionToken)).status).toBe(401);
  expect((await req("/api/v1/workers", sessionToken)).status).toBe(401);
  // Agent, worker and device-code tokens on the REST API and the event stream.
  for (const kind of ["a", "w", "d"] as const) {
    expect((await req("/api/v1/me", newSecret(kind), "GET")).status).toBe(401);
    expect((await req("/api/v1/events", newSecret(kind), "GET")).status).toBe(401);
  }
  // A worker token on /mcp.
  expect((await req("/mcp", newSecret("w"))).status).toBe(401);
});

test("the host CLI turns password sign-in back on after blocked, as system, with an activity row", async () => {
  const sql = postgres(env.DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    // Straight into the table: the API refuses blocked without proxy sign-in, a lost proxy is how a host gets here.
    await sql`INSERT INTO setting (key, value, updated_at, updated_by)
      VALUES ('auth.passwordMode', ${sql.json("blocked")}, now(), 'system')`;
    expect(await passwordModeCmd(["admins"], env.DATABASE_URL, registry(MODULES), "catodi", () => {})).toBe(1);
    const out: string[] = [];
    expect(await passwordModeCmd(["everyone"], env.DATABASE_URL, registry(MODULES), "catodi", (l) => out.push(l))).toBe(
      0,
    );
    expect(out[0]).toContain("restart");
    // "everyone" is the default, so the row goes away.
    expect(await sql`SELECT 1 FROM setting WHERE key = 'auth.passwordMode'`).toHaveLength(0);
    const [row] = await sql`SELECT actor, params FROM activity WHERE kind = 'setting.changed' ORDER BY at DESC LIMIT 1`;
    expect(row).toMatchObject({ actor: "system", params: { key: "auth.passwordMode", change: "default" } });
  } finally {
    await sql.end();
  }
});

test("on a fresh database no due job runs before the module that owns it has started", async () => {
  const own = `server_jobs_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
  await admin.unsafe(`CREATE SCHEMA "${own}"`);
  const dir = mkdtempSync(join(tmpdir(), "catodi-server-jobs-"));
  const errors: string[] = [];
  const log = createLogger("error", (line) => errors.push(line));
  const second = await buildApp({
    env: { CATODI_DATA: dir, CATODI_CACHE: join(dir, "cache"), DATABASE_URL: `${DB}?search_path=${own}` },
    log,
  });
  // ponytail: a guard, not a proof: the race depends on timing; the order in app.ts (start after boot) is the fix.
  await Bun.sleep(1500); // the first tick runs at once and claims every due schedule
  await second.close();
  await admin.unsafe(`DROP SCHEMA "${own}" CASCADE`);
  rmSync(dir, { recursive: true, force: true });
  expect(errors.filter((l) => l.includes("has not started"))).toEqual([]);
});

test("/.well-known/* and /oauth/* answer 404 problem+json while server.publicUrl is empty (never from a Host header)", async () => {
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
    "/oauth/authorize",
  ]) {
    const res = await app.request(path);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
  }
});

test("the request line names the route pattern that answered, never the path with its IDs", async () => {
  const got: string[] = [];
  const log = createLogger("info", (l) => got.push(l));
  const req = new Request("http://h/api/v1/titles/tt_01kav9ft00k000000000000000?lang=de");
  const res = await app.fetch(req);
  await logRequest(log, req, res, 3);
  const line = JSON.parse(got[0] as string);
  expect(line).toMatchObject({ msg: "request", method: "GET", route: "/api/v1/titles/:ti", status: res.status, ms: 3 });
  expect(got[0]).not.toContain("01kav9ft");
  // Nothing answered: the catch-all middleware's pattern, still no path.
  const miss = new Request("http://h/nope/al_secretish");
  await logRequest(log, miss, await app.fetch(miss), 1);
  expect(got[1]).not.toContain("secretish");
});

test("a path ID of the wrong shape is a 404, like a missing one, not invalid input (ADMIN-25)", async () => {
  const res = await app.request("/api/v1/screens/title/ti_doesnotexist");
  expect(res.status).toBe(404);
  expect(await res.json()).toMatchObject({ code: "server.no-such-id" });
});

test("a body that is not JSON is invalid input, not a server error", async () => {
  const before = lines.length;
  const res = await app.request("/api/v1/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  });
  expect(res.status).toBe(400);
  expect(await res.json()).toMatchObject({ code: "server.invalid-input" });
  expect(lines.slice(before).join("\n")).not.toContain("unhandled error");
});
