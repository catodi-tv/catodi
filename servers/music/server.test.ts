// W7.0 acceptance: servers/music boots on a fresh database with setup, sign-in, MCP and jobs from core.

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { system } from "@catodi/contract";
import { createLogger, logRequest, registry } from "@catodi/kernel";
import postgres from "postgres";
import { buildApp, MODULES, MUSIC_DATABASE_URL, VERSION, WORKER_PROTOCOL } from "./app.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-music-"));
const media = join(data, "media");
mkdirSync(join(media, "musik"), { recursive: true });
writeFileSync(join(media, "musik", "x.flac"), "x");
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `music_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const env = { CATODI_DATA: data, CATODI_MEDIA: media, DATABASE_URL: `${DB}?search_path=${schema}` };
const { app, booted, close } = await buildApp({ env, log: createLogger("warn", (l) => lines.push(l)) });
afterAll(async () => {
  await close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.end();
  rmSync(data, { recursive: true, force: true });
});

const call = async (path: string, init: { method?: string; token?: string; body?: unknown } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      "content-type": "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  return {
    status: res.status,
    json: (text ? JSON.parse(text) : undefined) as Record<string, unknown> & { items?: unknown[] },
  };
};
const phone = { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" } as const;

test("Music's own database by default, and every module id unique", () => {
  const reg = registry(MODULES);
  expect(reg.env.find((e) => e.name === "DATABASE_URL")?.default).toBe(MUSIC_DATABASE_URL);
  expect(reg.modules.map((m) => m.id)).not.toContain("core.workers");
  expect(reg.modules.filter((m) => m.id.startsWith("music.")).length).toBe(17);
});

test("health, version and hello without sign-in", async () => {
  expect((await call("/api/v1/health")).json).toEqual({ status: "ok" });
  expect((await call("/api/v1/version")).json).toEqual({
    version: VERSION,
    minAppVersion: "0.0.0",
    workerProtocol: WORKER_PROTOCOL,
    ...system.sourceLinks(process.env.CATODI_BUILD),
  });
  expect((await call("/api/v1/hello")).json).toMatchObject({
    id: expect.stringMatching(/^sv_/),
    product: "catodi-music",
  });
  expect((await call("/api/v1/nope")).json.code).toBe("server.not-found");
});

let adminToken = "";

test("fresh database → setup link → admin; password sign-in works afterwards", async () => {
  expect((await call("/api/v1/auth/methods")).json.setupNeeded).toBe(true);
  const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
  expect(code).toHaveLength(8);
  // The line names this product and the port its compose publishes (INFRA-7), not Catodi's 7787.
  expect(lines.join("\n")).toContain(`Set up Catodi Music: http://<this server's address>:8097/setup#code=${code}`);
  const setup = await call("/api/v1/setup", {
    body: {
      code,
      name: "Anna",
      password: "a good password",
      language: "de",
      libraries: [{ name: "Musik", language: "de", paths: [join(media, "musik")] }],
      device: phone,
    },
  });
  expect(setup.status).toBe(200);
  const me = await call("/api/v1/me", { token: setup.json.token as string });
  expect(me.json.role).toBe("admin");
  const signIn = await call("/api/v1/auth/password", {
    body: { name: "Anna", password: "a good password", device: phone },
  });
  expect(signIn.status).toBe(200);
  adminToken = signIn.json.token as string;
  expect((await call("/api/v1/me", { token: adminToken })).json.role).toBe("admin");
  expect(
    (await call("/api/v1/auth/password", { body: { name: "Anna", password: "wrong", device: phone } })).status,
  ).toBe(401);
});

test("jobs from core: the admin sees the scheduled core jobs", async () => {
  const jobs = await call("/api/v1/jobs", { token: adminToken });
  expect(jobs.status).toBe(200);
  expect(Array.isArray(jobs.json.items)).toBe(true);
  expect((await call("/api/v1/jobs")).status).toBe(401);
});

test("an agent token calls server_status over Music's own /mcp", async () => {
  const made = await call("/api/v1/agent-tokens", {
    token: adminToken,
    body: { name: "claude", scopes: ["admin.read"], expiresInDays: 30 },
  });
  expect(made.status).toBe(201);
  const rpc = async (method: string, params?: unknown) => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${made.json.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
    return ((await res.json()) as { result: any }).result;
  };
  expect((await rpc("initialize", { protocolVersion: "2025-06-18" })).serverInfo).toEqual({
    name: "catodi-music",
    version: VERSION,
  });
  const status = JSON.parse(
    (await rpc("tools/call", { name: "server_status", arguments: { modules: true } })).content[0].text,
  ) as {
    modules: string[];
  };
  expect(status.modules).toContain("music.library");
  expect(status.modules).toContain("core.identity");
  // A session token never opens /mcp (auth rule 8).
  expect(
    (await app.request("/mcp", { method: "POST", headers: { authorization: `Bearer ${adminToken}` } })).status,
  ).toBe(401);
});

test("server_status with read is the short public view; admin.read sees the rest", async () => {
  const status = async (scopes: string[]) => {
    const made = await call("/api/v1/agent-tokens", {
      token: adminToken,
      body: { name: `status-${scopes.join("-")}`, scopes, expiresInDays: 30 },
    });
    expect(made.status).toBe(201);
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${made.json.token}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "server_status" } }),
    });
    // biome-ignore lint/suspicious/noExplicitAny: answers are read field by field
    const result = ((await res.json()) as { result: any }).result;
    expect(result.isError).toBeUndefined();
    return JSON.parse(result.content[0].text);
  };
  expect(await status(["read"])).toEqual({
    name: expect.any(String),
    version: VERSION,
    status: "ok",
    source: system.sourceLinks(process.env.CATODI_BUILD).source,
  });
  expect(await status(["admin.read"])).toMatchObject({ version: VERSION, minAppVersion: expect.any(String) });
  expect(await status(["admin.read"])).toHaveProperty("uptimeS");
});

test("a tool that trashes music asks first: the files with a confirm token, deleting for good by link", async () => {
  // tools/list and tools/call both read this map.
  for (const name of ["duplicates", "duplicate_resolve", "library_files", "trash"])
    expect(booted.mcpTools.get(name)?.scope).toBe(name === "duplicates" ? "admin.read" : "admin.write");
  const ask = (name: string, input: object) => booted.mcpTools.get(name)?.tier?.(input as never, {} as never);
  const code = (p: unknown) =>
    Promise.resolve(p).then(
      () => "ok",
      (e) => e.def?.code,
    );
  // Nothing is asked or done for a list; what there is no file for is refused before anyone is asked.
  expect(await ask("library_files", { action: "status" })).toBeNull();
  expect(await ask("trash", { action: "list" })).toBeNull();
  expect(await code(ask("library_files", { action: "trash", duplicates: "all" }))).toBe("files.nothing-to-do");
  expect(await code(ask("library_files", { action: "trash" }))).toBe("server.invalid-input");
});

test("the server ID survives a restart", async () => {
  const first = (await call("/api/v1/hello")).json.id;
  const again = await buildApp({ env, log: createLogger("error", () => {}) });
  expect(await (await again.app.request("/api/v1/hello")).json()).toMatchObject({ id: first });
  await again.close();
  expect(booted.modules.length).toBe(MODULES.length);
});

test("the request line names the route pattern that answered, never the path with its IDs", async () => {
  const got: string[] = [];
  const log = createLogger("info", (l) => got.push(l));
  const req = new Request("http://h/api/v1/albums/al_01kav9ft00k000000000000000");
  const res = await app.fetch(req);
  await logRequest(log, req, res, 3);
  const line = JSON.parse(got[0] as string);
  expect(line).toMatchObject({ msg: "request", method: "GET", route: "/api/v1/albums/:al", status: res.status, ms: 3 });
  expect(got[0]).not.toContain("01kav9ft");
  // Nothing answered: the catch-all middleware's pattern, still no path.
  const miss = new Request("http://h/nope/al_secretish");
  await logRequest(log, miss, await app.fetch(miss), 1);
  expect(got[1]).not.toContain("secretish");
});

test("a path ID of the wrong shape is a 404, like a missing one, not invalid input (ADMIN-25)", async () => {
  const res = await app.request("/api/v1/albums/al_doesnotexist");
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
