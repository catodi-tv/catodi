// W11.6: invites on Catodi Music (core's identity routes, mounted here): an admin makes a link, the guest inspects and
// accepts it and is a viewer; the `invites` tool is registered.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, registry } from "@catodi/kernel";
import { ADMIN_GROUPS } from "@catodi/music";
import postgres from "postgres";
import { buildApp, MODULES } from "./app.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-music-inv-"));
mkdirSync(join(data, "media"), { recursive: true });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `music_inv_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const env = { CATODI_DATA: data, CATODI_MEDIA: join(data, "media"), DATABASE_URL: `${DB}?search_path=${schema}` };
const { app, close } = await buildApp({ env, log: createLogger("warn", (l) => lines.push(l)) });
afterAll(async () => {
  await close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.end();
  rmSync(data, { recursive: true, force: true });
});

const call = async (path: string, init: { token?: string; body?: unknown; method?: string } = {}) => {
  const res = await app.request(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  // biome-ignore lint/suspicious/noExplicitAny: answers of many routes, checked field by field below
  return { status: res.status, json: (text.startsWith("{") ? JSON.parse(text) : {}) as any };
};
const phone = { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" } as const;
const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
const setup = await call("/api/v1/setup", {
  body: { code, name: "Anna", password: "a good password", language: "de", libraries: [], device: phone },
});
const admin = setup.json.token as string;

test("an admin's invite link lets a guest in as a viewer; revoked ones do not", async () => {
  expect((await call("/api/v1/invites", { body: { role: "viewer" } })).status).toBe(401);
  const made = await call("/api/v1/invites", { token: admin, body: { role: "viewer" } });
  expect(made.status).toBe(201);
  expect(made.json.link.url).toContain("#t=");
  const token = made.json.link.url.split("#t=")[1] as string;
  expect((await call("/api/v1/invites/inspect", { body: { token } })).json.invitedBy).toBe("Anna");
  const joined = await call("/api/v1/invites/accept", {
    body: { token, name: "Bruno", language: "it", device: phone },
  });
  expect(joined.json.me.role).toBe("viewer");
  // The link works once.
  expect(
    (await call("/api/v1/invites/accept", { body: { token, name: "Carla", language: "it", device: phone } })).status,
  ).toBe(404);
  const second = await call("/api/v1/invites", { token: admin, body: { role: "viewer" } });
  expect((await call(`/api/v1/invites/${second.json.invite.id}`, { token: admin, method: "DELETE" })).status).toBe(204);
  const list = await call("/api/v1/invites", { token: admin });
  expect(list.json.items.map((i: { id: string }) => i.id)).not.toContain(second.json.invite.id);
});

test("the `invites` MCP tool is part of Music: it covers the three routes and is on the People admin page", () => {
  const tool = registry(MODULES).mcpTools.get("invites");
  expect(tool?.scope).toBe("admin.write");
  expect(tool?.covers).toEqual(["listInvites", "createInvite", "revokeInvite"]);
  expect(ADMIN_GROUPS.flatMap((g) => g.pages).find((p) => p.id === "people")?.tools).toContain("invites");
  // Agent tokens with admin.write need two-step sign-in (auth spec), so the tool is not run here; core's own tests do.
});

test("the people page's routes work on Music: list, change role, recovery link, two-step enrolment, remove", async () => {
  const made = await call("/api/v1/invites", { token: admin, body: { role: "viewer" } });
  const token = made.json.link.url.split("#t=")[1] as string;
  await call("/api/v1/invites/accept", { body: { token, name: "Dario", language: "en", device: phone } });
  const list = await call("/api/v1/users", { token: admin });
  const dario = list.json.items.find((u: { name: string }) => u.name === "Dario");
  expect(dario.access.role).toBe("viewer");
  const put = await call(`/api/v1/users/${dario.id}/access`, {
    token: admin,
    method: "PUT",
    body: { ...dario.access, role: "manager" },
  });
  expect(put.status).toBe(200);
  const link = await call(`/api/v1/users/${dario.id}/recovery-link`, { token: admin, method: "POST" });
  expect(link.json.url).toContain("/recover");
  expect((await call("/api/v1/me/totp", { token: admin, body: {} })).json.otpauthUrl).toStartWith("otpauth://");
  expect((await call(`/api/v1/users/${dario.id}`, { token: admin, method: "DELETE" })).status).toBe(204);
});
