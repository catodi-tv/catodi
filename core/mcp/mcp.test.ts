// core/mcp against its own Postgres schema with an injected clock; access, audit and identity are fakes that keep to
// their module's handle. Covers the agent token store, /mcp, Tier 1 and Tier 2, and the HTTP routes.
import { afterAll, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { type Access, type AccessRow, allowedScopes } from "@catodi/access";
import type { ActivityEntry } from "@catodi/audit";
import { person } from "@catodi/identity";
import { newId } from "@catodi/ids";
import { createLogger, defineError, kernelErrors, type McpTool, Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createTokenbox } from "@catodi/tokenbox";
import { OpenAPIHono } from "@hono/zod-openapi";
import postgres from "postgres";
import { z } from "zod";
import { confirmGrant, mountMcpRoutes } from "./routes.ts";
import * as schema from "./schema.ts";
import { argsHash, canonical, mcpHandler } from "./server.ts";
import { createMcpStore } from "./tokens.ts";

const URL_ = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `w1_7_mcp_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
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

const viewer: AccessRow = {
  role: "viewer",
  flags: { request: false, autoApprove: false, download: true, manageCollections: false },
  libraries: null,
  disabled: false,
};
const grants = new Map<string, AccessRow>();
const access: Pick<Access, "get" | "allowedScopes"> = {
  get: async (id) => grants.get(id) ?? viewer,
  allowedScopes,
};
const recorded: ActivityEntry[] = [];
const audit = { record: async (_tx: unknown, e: ActivityEntry) => void recorded.push(e) };
const store = createMcpStore({ db: t, access, audit, tokenbox: createTokenbox(randomBytes(32)), now });

const addPerson = async (role: AccessRow["role"]) => {
  const id = newId("us", clock);
  await t.db.insert(person).values({ id, name: id, language: "en", createdAt: new Date(clock) });
  grants.set(id, { ...viewer, role });
  return id;
};
const anna = await addPerson("admin");
const ben = await addPerson("admin");
const vic = await addPerson("viewer");

beforeEach(() => {
  recorded.length = 0;
  for (const id of [anna, ben]) grants.set(id, { ...viewer, role: "admin" });
});

// --- Store ---

test("scopes are capped by the role when made; nothing allowed is refused", async () => {
  const made = await store.create(vic, { name: "phone", scopes: ["read", "admin.read"], expiresInDays: 30 }, vic);
  expect(made.agentToken.scopes).toEqual(["read"]);
  expect(made.token).toMatch(/^ctk_a_[A-Za-z0-9_-]{43}$/);
  expect(recorded.map((r) => r.kind.kind)).toEqual(["agent-token.created"]);
  const refused = store.create(vic, { name: "x", scopes: ["admin.write"], expiresInDays: 30 }, vic);
  await expect(refused).rejects.toMatchObject({ def: { code: "mcp.scopes-not-allowed" } });
});

test("admin.write lasts at most 90 days; only the hash is stored", async () => {
  const { token, agentToken } = await store.create(
    anna,
    { name: "claude", scopes: ["admin.write"], expiresInDays: 365 },
    anna,
  );
  expect(agentToken.expiresAt.getTime() - clock).toBe(90 * 86_400_000);
  const rows = await t.sql`select * from agent_token where id = ${agentToken.id}`;
  expect(JSON.stringify(rows)).not.toContain(token);
});

test("find: lastUsedAt at most once a minute, expiry, and no other kind of token", async () => {
  const { token, agentToken } = await store.create(anna, { name: "a", scopes: ["read"], expiresInDays: 30 }, anna);
  expect((await store.find(token))?.id).toBe(agentToken.id);
  const first = (await store.get(agentToken.id))?.lastUsedAt?.getTime();
  expect(first).toBe(clock);
  clock += 30_000;
  await store.find(token);
  expect((await store.get(agentToken.id))?.lastUsedAt?.getTime()).toBe(first);
  clock += 31_000;
  await store.find(token);
  expect((await store.get(agentToken.id))?.lastUsedAt?.getTime()).toBe(clock);
  expect(await store.find(token.replace("ctk_a_", "ctk_s_"))).toBeUndefined();
  clock += 31 * 86_400_000;
  expect(await store.find(token)).toBeUndefined();
  clock -= 31 * 86_400_000;
});

test("a demotion or disabling revokes tokens the new access does not allow; a promotion widens nothing", async () => {
  const p = await addPerson("admin");
  const admin = await store.create(p, { name: "a", scopes: ["admin.read"], expiresInDays: 30 }, p);
  const read = await store.create(p, { name: "r", scopes: ["read"], expiresInDays: 30 }, p);
  grants.set(p, { ...viewer, role: "manager" });
  expect(await store.find(admin.token)).toBeUndefined();
  expect(recorded.at(-1)).toMatchObject({ kind: { kind: "agent-token.revoked" }, params: { why: "access-changed" } });
  expect((await store.find(read.token))?.scopes).toEqual(["read"]);
  grants.set(p, { ...viewer, role: "admin", disabled: true });
  expect(await store.list(p)).toEqual([]);
  expect(await store.find(read.token)).toBeUndefined();
});

// --- /mcp ---

const log = createLogger("error", () => {});
const busy = defineError({ code: "library.scan-running", status: 409, title: "A scan is running.", next: "jobs" });
let runs = 0;
let plan: string | undefined;
let ranOn: string | undefined;
const tools = new Map<string, McpTool>(
  [
    { name: "server_status", description: "Status.", scope: "admin.read", run: async () => ({ up: true }) },
    {
      name: "echo",
      description: "Echo.",
      scope: "admin.read",
      input: z.object({ text: z.string() }),
      run: async (i: { text: string }, ctx: { agent: string; person: string }) => ({ text: i.text, ...ctx, log: 0 }),
    },
    { name: "boom", description: "Fails.", scope: "admin.read", run: async () => Promise.reject(new Error("/x/y")) },
    { name: "busy", description: "Busy.", scope: "admin.read", run: async () => Promise.reject(new Problem(busy)) },
    { name: "titles", description: "Titles.", scope: "read", run: async () => [1, 2] },
    {
      name: "wipe",
      description: "Removes things.",
      scope: "admin.write",
      input: z.object({ what: z.string(), tier: z.number().default(1) }),
      tier: (i: { what: string; tier: number }) =>
        i.tier ? { tier: i.tier as 1 | 2, summary: `Remove ${i.what}.`, preview: { what: i.what }, plan } : null,
      run: async (i: { what: string }, ctx: { plan?: string; showToApprover?: (v: unknown) => Promise<void> }) => {
        runs++;
        ranOn = ctx.plan;
        if (i.what === "secret") await ctx.showToApprover?.({ link: "https://catodi.local/recover#k" });
        return { removed: i.what };
      },
    },
    {
      name: "browse",
      description: { video: "Browse films.", music: "Browse albums." },
      scope: "admin.read",
      input: z.discriminatedUnion("action", [
        z.object({ action: z.literal("rows") }),
        z.object({ action: z.literal("get"), id: z.string().regex(/^al_[a-z2-7]{16}$/) }),
        z.object({ action: z.literal("set"), mode: z.enum(["on", "off"]), name: z.string().optional() }),
      ]),
      run: async (i: { action: string; name?: string }) => {
        if (i.action === "set" && !i.name) throw new Problem(kernelErrors.invalidInput, { field: "name" });
        return {
          art: { url: "/a" },
          items: [
            {
              id: "al_1",
              art: { url: "/a" },
              posterUrl: "/p",
              year: null,
              at: new Date(0),
              tracks: [{ n: 1, x: null }],
            },
          ],
        };
      },
    },
    { name: "music_search", description: "Search.", scope: "admin.read", run: async () => ({}) },
    {
      name: "nest",
      description: "Nested.",
      scope: "admin.read",
      input: z.object({
        rule: z.discriminatedUnion("kind", [z.object({ kind: z.literal("a") }), z.object({ kind: z.literal("b") })]),
        album: z.string().regex(/^al_[a-z2-7]{16}$/),
      }),
      run: async () => ({}),
    },
  ].map((tool) => [tool.name, tool as McpTool]),
);
const mcp = mcpHandler({
  app: "video",
  tools,
  tokens: store,
  approvals: store.approvals,
  publicUrl: () => "https://catodi.example",
  log,
  server: { name: "catodi", version: "0.0.0" },
  now,
});
const claude = await store.create(
  anna,
  { name: "claude", scopes: ["admin.read", "admin.write"], expiresInDays: 30 },
  anna,
);
const other = await store.create(ben, { name: "other", scopes: ["admin.write"], expiresInDays: 30 }, ben);
const reader = await store.create(anna, { name: "reader", scopes: ["read"], expiresInDays: 30 }, anna);
const admin = claude.token;

const post = (body: unknown, token = admin, headers: Record<string, string> = {}) =>
  mcp(
    new Request("http://catodi.local:7787/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
type Result = Record<string, unknown> & {
  content?: { text: string }[];
  isError?: boolean;
  tools?: { name: string; description: string; inputSchema: Record<string, unknown> }[];
};
/** The answer's one text block, parsed (the server sends no structuredContent). */
const parsed = (r?: Result) => (r?.content?.[0] ? JSON.parse(r.content[0].text) : {}) as Record<string, unknown>;
const rpc = async (method: string, params?: unknown, token = admin) =>
  (await (await post({ jsonrpc: "2.0", id: 1, method, params }, token)).json()) as {
    result?: Result;
    error?: { code: number };
  };
const call = async (name: string, args: Record<string, unknown>, token = admin) =>
  parsed((await rpc("tools/call", { name, arguments: args }, token)).result);

test("no token, a wrong token or a session token gets 401 with a problem", async () => {
  for (const token of ["", "ctk_a_nope", admin.replace("ctk_a_", "ctk_s_")]) {
    const res = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, token);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    expect(((await res.json()) as { code: string }).code).toBe("mcp.token-invalid");
  }
});

test("a browser page on another origin is refused; the same origin is fine", async () => {
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  expect((await post(ping, admin, { origin: "http://evil.example" })).status).toBe(403);
  expect((await post(ping, admin, { origin: "http://catodi.local:7787" })).status).toBe(200);
});

test("initialize negotiates the protocol version", async () => {
  const known = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t" } });
  expect(known.result?.protocolVersion).toBe("2025-06-18");
  expect(known.result?.capabilities).toEqual({ tools: {} });
  expect((await rpc("initialize", { protocolVersion: "1999-01-01" })).result?.protocolVersion).toBe("2025-11-25");
  const bad = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, admin, { "mcp-protocol-version": "1999-01-01" });
  expect(bad.status).toBe(400);
});

test("tools/list shows the tools the scopes allow; tiered tools explain the tiers and take their arguments", async () => {
  const list = (await rpc("tools/list")).result?.tools ?? [];
  expect(list.map((x) => x.name)).toEqual([
    "server_status",
    "echo",
    "boom",
    "busy",
    "wipe",
    "browse",
    "music_search",
    "nest",
  ]);
  expect(list[5]?.description).toBe("Browse films.");
  expect(list[1]?.inputSchema.required).toEqual(["text"]);
  const wipe = list[4];
  expect(wipe?.description).toContain("confirmation-required");
  expect(Object.keys(wipe?.inputSchema.properties as object)).toEqual([
    "what",
    "tier",
    "confirmToken",
    "approvalId",
    "dryRun",
  ]);
  expect(((await rpc("tools/list", {}, reader.token)).result?.tools ?? []).map((x) => x.name)).toEqual(["titles"]);
});

test("tools/call runs the tool with parsed input, the agent's ag_ ID, its owner and its scopes", async () => {
  expect(await call("echo", { text: "hi" })).toEqual({
    text: "hi",
    agent: claude.agentToken.id,
    person: anna,
    scopes: ["admin.read", "admin.write"],
    log: 0,
  });
  const list = (await rpc("tools/call", { name: "titles" }, reader.token)).result;
  expect(list?.structuredContent).toBeUndefined();
  expect(Object.keys(list ?? {})).toEqual(["content"]);
  expect(list?.content?.[0]?.text).toBe("[1,2]");
});

test("tool errors come back as problems with code and next; nothing internal leaks", async () => {
  expect((await call("echo", { text: 1 })).code).toBe("server.invalid-input");
  expect(await call("busy", {})).toMatchObject({ code: "library.scan-running", next: "jobs" });
  expect((await call("server_status", {}, reader.token)).code).toBe("mcp.scope-missing");
  const boom = (await rpc("tools/call", { name: "boom" })).result;
  expect(boom?.isError).toBe(true);
  expect(JSON.stringify(boom)).not.toContain("/x/y");
  expect((await rpc("tools/call", { name: "nope" })).error?.code).toBe(-32602);
});

test("JSON-RPC edges: unknown method, notifications, bad JSON, batches, GET", async () => {
  expect((await rpc("resources/list")).error?.code).toBe(-32601);
  expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
  expect((await post("{nope")).status).toBe(400);
  expect((await post([{ jsonrpc: "2.0", id: 1, method: "ping" }])).status).toBe(400);
  const get = await mcp(new Request("http://catodi.local:7787/mcp", { headers: { authorization: `Bearer ${admin}` } }));
  expect(get.status).toBe(405);
});

// --- Tier 1 ---

test("canonical arguments ignore key order", () => {
  expect(canonical({ b: [1, { d: 1, c: 2 }], a: null })).toBe('{"a":null,"b":[1,{"c":2,"d":1}]}');
  expect(argsHash({ a: 1, b: 2 })).toBe(argsHash({ b: 2, a: 1 }));
});

test("Tier 1: nothing runs without the token; the identical call runs once; replays and changes are refused", async () => {
  runs = 0;
  const ask = await call("wipe", { what: "cache" });
  expect(ask).toMatchObject({ status: "confirmation-required", summary: "Remove cache.", expiresInS: 300 });
  expect(runs).toBe(0);
  const confirmToken = ask.confirmToken as string;
  expect(await call("wipe", { tier: 1, confirmToken, what: "cache" })).toEqual({ removed: "cache" });
  expect(runs).toBe(1);
  expect((await call("wipe", { what: "cache", confirmToken })).code).toBe("mcp.confirmation-invalid");

  const changed = (await call("wipe", { what: "cache" })).confirmToken as string;
  expect((await call("wipe", { what: "library", confirmToken: changed })).code).toBe("mcp.confirmation-invalid");
  // Used once, even by a wrong try.
  expect((await call("wipe", { what: "cache", confirmToken: changed })).code).toBe("mcp.confirmation-invalid");

  const foreign = (await call("wipe", { what: "cache" }, other.token)).confirmToken as string;
  expect((await call("wipe", { what: "cache", confirmToken: foreign })).code).toBe("mcp.confirmation-invalid");

  // The yes was to another plan (files changed since): the person is asked again.
  const old = (await call("wipe", { what: "cache" })).confirmToken as string;
  plan = "2 files";
  expect((await call("wipe", { what: "cache", confirmToken: old })).code).toBe("mcp.confirmation-invalid");
  plan = undefined;

  const late = (await call("wipe", { what: "cache" })).confirmToken as string;
  clock += 301_000;
  expect((await call("wipe", { what: "cache", confirmToken: late })).code).toBe("mcp.confirmation-invalid");
  expect(runs).toBe(1);

  // The tool runs on the plan of the yes.
  plan = "2 files";
  await call("wipe", { what: "cache", confirmToken: (await call("wipe", { what: "cache" })).confirmToken });
  expect(ranOn).toBe("2 files");
  plan = undefined;
});

test("dryRun previews and runs nothing", async () => {
  runs = 0;
  expect(await call("wipe", { what: "cache", dryRun: true })).toMatchObject({ status: "confirmation-required" });
  expect(await call("wipe", { what: "cache", tier: 2, dryRun: true })).toMatchObject({
    status: "dry-run",
    tier: 2,
    preview: { what: "cache" },
  });
  expect(await call("wipe", { what: "cache", tier: 0, dryRun: true })).toMatchObject({ status: "dry-run", tier: null });
  expect(runs).toBe(0);
});

// --- Tier 2 ---

test("Tier 2: waits for the page, runs once after Approve; denied and expired are final", async () => {
  runs = 0;
  const ask = await call("wipe", { what: "people", tier: 2 });
  expect(ask).toMatchObject({ status: "approval-required", summary: "Remove people." });
  const ap = ask.approvalId as string;
  expect((ask.approval as { url: string }).url).toBe(`https://catodi.example/approve/${ap}`);
  const again = { what: "people", tier: 2, approvalId: ap };
  expect((await call("wipe", again)).code).toBe("mcp.approval-pending");
  expect((await call("wipe", { ...again, what: "others" })).code).toBe("mcp.approval-invalid");
  expect((await call("wipe", again, other.token)).code).toBe("mcp.approval-not-found");
  await expect(store.approvals.decide(ap, ben, "approved")).rejects.toMatchObject({
    def: { code: "mcp.approval-not-found" },
  });
  expect(runs).toBe(0);

  expect((await store.approvals.decide(ap, anna, "approved")).state).toBe("approved");
  expect(recorded.at(-1)).toMatchObject({ kind: { kind: "approval.decided" }, params: { decision: "approved" } });
  expect(await call("wipe", again)).toEqual({ removed: "people" });
  expect((await call("wipe", again)).code).toBe("mcp.approval-expired");
  expect(runs).toBe(1);

  const denied = (await call("wipe", { what: "x", tier: 2 })).approvalId as string;
  await store.approvals.decide(denied, anna, "denied");
  expect((await call("wipe", { what: "x", tier: 2, approvalId: denied })).code).toBe("mcp.approval-denied");

  const late = (await call("wipe", { what: "y", tier: 2 })).approvalId as string;
  clock += 10 * 60_000;
  expect((await store.approvals.view(late, anna)).state).toBe("expired");
  await expect(store.approvals.decide(late, anna, "approved")).rejects.toMatchObject({
    def: { code: "mcp.approval-expired" },
  });
  expect(runs).toBe(1);
});

test("a result for the approver is shown on the page once, never to the agent", async () => {
  const ap = (await call("wipe", { what: "secret", tier: 2 })).approvalId as string;
  await store.approvals.decide(ap, anna, "approved");
  const res = (await rpc("tools/call", { name: "wipe", arguments: { what: "secret", tier: 2, approvalId: ap } }))
    .result;
  expect(parsed(res)).toEqual({ removed: "secret", shownToApprover: true });
  expect(JSON.stringify(res)).not.toContain("recover#k");
  const rows = await t.sql`select sealed_result from approval where id = ${ap}`;
  expect(JSON.stringify(rows)).not.toContain("recover#k");
  expect((await store.approvals.view(ap, anna)).result).toEqual({ link: "https://catodi.local/recover#k" });
  expect((await store.approvals.view(ap, anna)).result).toBeUndefined();
});

// --- Routes ---

const stepUps: string[] = [];
/** People an admin locked (ADMIN-25). */
const locked = new Set<string>();
const app = new OpenAPIHono({
  defaultHook: (r) => {
    if (!r.success) throw new Problem(kernelErrors.invalidInput);
  },
});
app.onError((err) => problemResponse(err));
mountMcpRoutes(app, {
  store,
  identity: {
    requireMe: async (req) => {
      const id = req.headers.get("x-test-user");
      if (!id) throw new Problem(kernelErrors.notFound);
      const a = grants.get(id) ?? viewer;
      return { person: { id }, ...a, profile: null, locked: locked.has(id) } as never;
    },
    stepUp: async (me) => void stepUps.push(me.person.id),
    secondFactor: async () => {},
  },
  access: {
    requireCan: (me) => {
      if (me.role !== "admin") throw new Problem(defineError({ code: "access.forbidden", status: 403, title: "No." }));
    },
  },
});
const http = (user: string, method: string, path: string, body?: unknown) =>
  app.request(path, {
    method,
    headers: { "x-test-user": user, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test("routes: make with step-up, list own or all as admin, revoke own or anyone's as admin", async () => {
  const made = await http(vic, "POST", "/api/v1/agent-tokens", {
    name: "My‮ phone",
    scopes: ["read", "watch"],
    expiresInDays: 30,
  });
  expect(made.status).toBe(201);
  const body = (await made.json()) as { token: string; agentToken: { id: string; name: string } };
  expect(body.agentToken.name).toBe("My phone");
  expect(stepUps).toContain(vic);
  const mine = (await (await http(vic, "GET", "/api/v1/agent-tokens")).json()) as { items: { id: string }[] };
  expect(mine.items[0]?.id).toBe(body.agentToken.id);
  expect((await http(vic, "GET", "/api/v1/agent-tokens?all=true")).status).toBe(403);
  const all = (await (await http(anna, "GET", "/api/v1/agent-tokens?all=true")).json()) as { items: unknown[] };
  expect(all.items.length).toBeGreaterThan(1);
  expect((await http(vic, "DELETE", `/api/v1/agent-tokens/${claude.agentToken.id}`)).status).toBe(403);
  expect((await http(anna, "DELETE", `/api/v1/agent-tokens/${body.agentToken.id}`)).status).toBe(204);
  expect(await store.find(body.token)).toBeUndefined();
  expect((await http(anna, "DELETE", `/api/v1/agent-tokens/${body.agentToken.id}`)).status).toBe(404);
});

test("routes: only the token's owner sees and decides an approval; Approve needs step-up", async () => {
  const ap = (await call("wipe", { what: "z", tier: 2 })).approvalId as string;
  expect((await http(ben, "GET", `/api/v1/approvals/${ap}`)).status).toBe(404);
  const seen = (await (await http(anna, "GET", `/api/v1/approvals/${ap}`)).json()) as Record<string, unknown>;
  expect(seen).toMatchObject({ id: ap, tool: "wipe", agentName: "claude", summary: "Remove z.", state: "pending" });
  stepUps.length = 0;
  const ok = await http(anna, "POST", `/api/v1/approvals/${ap}/approve`, {});
  expect(((await ok.json()) as { state: string }).state).toBe("approved");
  expect(stepUps).toEqual([anna]);
  expect((await http(anna, "POST", `/api/v1/approvals/${ap}/deny`)).status).toBe(410);
});

test("ADMIN-25: a locked person makes no agent token and approves nothing, before any step-up", async () => {
  const ap = (await call("wipe", { what: "locked", tier: 2 })).approvalId as string;
  locked.add(anna);
  stepUps.length = 0;
  const token = await http(anna, "POST", "/api/v1/agent-tokens", { name: "x", scopes: ["read"], expiresInDays: 30 });
  expect([token.status, ((await token.json()) as { code: string }).code]).toEqual([403, "auth.account-locked"]);
  const ok = await http(anna, "POST", `/api/v1/approvals/${ap}/approve`, {});
  expect([ok.status, ((await ok.json()) as { code: string }).code]).toEqual([403, "auth.account-locked"]);
  // The OAuth consent grants through the same confirmGrant.
  const me = { person: { id: anna }, locked: true } as never;
  await expect(confirmGrant({ stepUp: async () => {}, secondFactor: async () => {} }, me, ["read"])).rejects.toThrow();
  expect(stepUps).toEqual([]);
  locked.delete(anna);
  expect((await http(anna, "POST", `/api/v1/approvals/${ap}/approve`, {})).status).toBe(200);
});

test("a refused call names the field, the allowed values or the ID kind, and the tool to call next", async () => {
  const none = await call("browse", {});
  expect(none).toMatchObject({ code: "server.invalid-input", next: "browse" });
  expect(none.detail).toBe('action: required; one of "rows", "get", "set"');
  expect(none.params).toEqual({ issues: [{ field: "action", allowed: ["rows", "get", "set"] }] });
  expect((await call("browse", { action: "set" })).detail).toBe('mode: required; one of "on", "off"');
  // An ID field points at the tool that hands such IDs out.
  const id = await call("browse", { action: "get" });
  expect(id).toMatchObject({ next: "music_search", detail: "id: required; an album ID (al_…) from music_search" });
  expect((await call("browse", { action: "get", id: "tr_aaaaaaaaaaaaaaaa" })).detail).toBe(
    "id: got a track ID (tr_…); an album ID (al_…) from music_search",
  );
  // The right prefix with nothing behind it is a plain not-found, not a pattern.
  expect(await call("browse", { action: "get", id: "al_nope" })).toMatchObject({
    code: "mcp.unknown-id",
    status: 404,
    detail: "No album al_nope: album IDs come from music_search.",
    next: "music_search",
    params: { field: "id", id: "al_nope", kind: "album" },
  });
  // An agent may paste anything: the echoed ID is cut short.
  type Answer = { code: string; detail: string; params: { id?: string; issues: { field: string }[] } };
  const long = (await call("browse", { action: "get", id: `al_${"z".repeat(500)}` })) as Answer;
  expect(long.code).toBe("mcp.unknown-id");
  expect(String(long.params.id).length).toBe(65);
  expect(long.detail.length).toBeLessThan(140);
  // An unknown ID next to other problems: every problem is named, not only the ID.
  const both = (await call("nest", { rule: { kind: "x" }, album: "al_nope" })) as Answer;
  expect(both).toMatchObject({ code: "server.invalid-input" });
  expect(both.params.issues.map((i) => i.field).sort()).toEqual(["album", "rule.kind"]);
  // A nested discriminator that was given is "not allowed", not "required" (judged by the last path segment).
  expect(both.detail).toContain('rule.kind: not allowed; one of "a", "b"');
  expect(both.detail).toContain("No album al_nope");
  expect((await call("nest", { rule: {}, album: "al_nope" })).detail).toContain("rule.kind: required");
  // A field the action needs, thrown by the tool itself, gets the same hints.
  expect(await call("browse", { action: "set", mode: "on" })).toMatchObject({
    code: "server.invalid-input",
    detail: 'name: required for action "set" (string)',
    params: { field: "name", issues: [{ field: "name" }] },
  });
  expect((await call("echo", { text: 1 })).detail).toBe("text: expected string, received number");
});

test("answers are text only, and rows carry no image fields or nulls, but dates", async () => {
  const res = (await rpc("tools/call", { name: "browse", arguments: { action: "rows" } })).result;
  expect(Object.keys(res ?? {})).toEqual(["content"]);
  expect(parsed(res)).toEqual({
    art: { url: "/a" },
    items: [{ id: "al_1", at: "1970-01-01T00:00:00.000Z", tracks: [{ n: 1 }] }],
  });
});
