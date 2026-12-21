import { afterAll, beforeEach, expect, test } from "bun:test";
import { activity, createAudit } from "@catodi/audit";
import { parseId } from "@catodi/ids";
import { createLogger, defineSetting, type ModuleContext, Problem, problemResponse } from "@catodi/kernel";
import { openDb } from "@catodi/kernel/db";
import { createEvents, event } from "@catodi/kernel/events";
import { createTokenbox } from "@catodi/tokenbox";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq, ne } from "drizzle-orm";
import postgres from "postgres";
import { z } from "zod";
import { createSettings, PUBLIC_URL, SERVER_NAME, type SettingDecl, setting, settingsModule } from "./index.ts";

// Own Postgres schema for this file (core may not import tools/testdb).
const URL = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const name = `core_settings_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(URL, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${name}"`);
const t = await openDb(URL, { setting, activity, event }, { searchPath: name, max: 4 });
const lines: string[] = [];
const log = createLogger("debug", (l) => lines.push(l));
const events = createEvents({ db: t, log });
const audit = createAudit({ db: t });
const tokenbox = createTokenbox(Buffer.alloc(32, 7));
afterAll(async () => {
  await t.close();
  await pg.unsafe(`DROP SCHEMA "${name}" CASCADE`);
  await pg.end();
});

// The keys other modules declare, as they declare them (identity and mail depend on this package, not the reverse).
const decl = (module: string, s: ReturnType<typeof defineSetting>): SettingDecl => ({ ...s, module });
const DEFS: SettingDecl[] = [
  decl("core.settings", SERVER_NAME),
  decl("core.settings", PUBLIC_URL),
  ...[
    defineSetting({
      key: "auth.passwordMode",
      schema: z.enum(["everyone", "admins", "blocked"]),
      default: "everyone",
      reason: "r",
      effect: "e",
    }),
    defineSetting({ key: "auth.proxyTrusted", schema: z.array(z.string()), default: [], reason: "r", effect: "e" }),
    defineSetting({ key: "auth.oidcIssuer", schema: z.string(), default: "", reason: "r", effect: "e" }),
    defineSetting({ key: "auth.oidcClientId", schema: z.string(), default: "", reason: "r", effect: "e" }),
  ].map((s) => decl("core.identity", s)),
  ...[
    defineSetting({ key: "mail.host", schema: z.string(), default: "", reason: "r", effect: "e" }),
    defineSetting({ key: "mail.port", schema: z.int().min(1).max(65535), default: 587, reason: "r", effect: "e" }),
    defineSetting({ key: "mail.password", schema: z.string(), default: "", secret: true, reason: "r", effect: "e" }),
  ].map((s) => decl("core.mail", s)),
];
const make = (envProxySecret?: string) =>
  createSettings({ db: t, tokenbox, audit, events, log, defs: DEFS, envProxySecret });
const ADMIN = "us_01jdx3k7m9q2r4s6t8v0w2y4z6";
const PROXY = "p".repeat(32);

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e instanceof Problem ? e.def.code : String(e);
  }
  return "no error";
};

beforeEach(async () => {
  await t.db.delete(setting).where(ne(setting.key, "server.id"));
  await t.db.delete(activity);
});

test("a PATCH with one bad key or value changes nothing", async () => {
  const s = await make();
  expect(await code(s.patch({ "server.name": "Den", "server.nope": 1 }, ADMIN))).toBe("settings.unknown-key");
  expect(await code(s.patch({ "server.name": "Den", "mail.port": 0 }, ADMIN))).toBe("settings.invalid-value");
  expect(await code(s.patch({ "server.name": "Den", "mail.password": "x" }, ADMIN))).toBe(
    "settings.secret-on-own-page",
  );
  expect(await code(s.patch({ "server.publicUrl": "https://tv.example.org/catodi" }, ADMIN))).toBe(
    "settings.invalid-value",
  );
  expect(s.get("server.name")).toBe("");
  expect(await t.db.select().from(activity)).toHaveLength(0);
  await s.patch({ "server.name": "Den", "server.publicUrl": "https://tv.example.org" }, ADMIN);
  expect(s.get("server.name")).toBe("Den");
  const rows = await t.db.select().from(activity);
  expect(rows.map((r) => r.params)).toContainEqual({ key: "server.name", change: "value" });
});

test("a setting the environment decides is read-only: only its env value may be stored, and the list names it", async () => {
  const s = await createSettings({
    db: t,
    tokenbox,
    audit,
    events,
    log,
    defs: DEFS,
    fromEnv: { "server.publicUrl": { name: "CATODI_PUBLIC_URL", value: "https://media.example.org" } },
  });
  expect(await code(s.patch({ "server.publicUrl": "https://other.example.org" }, ADMIN))).toBe(
    "settings.from-environment",
  );
  expect(await code(s.patch({ "server.publicUrl": null }, ADMIN))).toBe("settings.from-environment");
  await s.patch({ "server.publicUrl": "https://media.example.org" }, "system");
  expect(s.get("server.publicUrl")).toBe("https://media.example.org");
  const item = s.list().find((i) => i.key === "server.publicUrl");
  expect(item).toMatchObject({ value: "https://media.example.org", env: "CATODI_PUBLIC_URL" });
  expect((await make()).list().find((i) => i.key === "server.publicUrl")).not.toHaveProperty("env");
});

test("values and the server ID survive a restart; null and the default delete the row", async () => {
  const s = await make();
  await s.patch({ "mail.port": 465, "server.name": "Attic" }, ADMIN);
  const again = await make();
  expect(again.get("mail.port")).toBe(465);
  expect(again.serverId()).toBe(s.serverId());
  expect(parseId(again.serverId())).toBe("sv");
  await again.patch({ "mail.port": null, "server.name": "" }, ADMIN);
  expect(again.get("mail.port")).toBe(587);
  expect((await t.db.select().from(setting)).map((r) => r.key)).toEqual(["server.id"]);
});

test("a server ID from before D15 is replaced by an sv_ one on start", async () => {
  await t.db
    .update(setting)
    .set({ value: "0".repeat(26) })
    .where(eq(setting.key, "server.id"));
  const s = await make();
  expect(parseId(s.serverId())).toBe("sv");
  expect((await make()).serverId()).toBe(s.serverId());
});

test("a secret never appears in a response, a log line, an activity row or an event", async () => {
  const s = await make();
  const canary = "canary-7f3a9c-smtp-password";
  const seen: string[] = [];
  s.onChange((keys) => seen.push(...keys));
  await s.setSecret("mail.password", canary, ADMIN);
  expect(s.secret("mail.password")).toBe(canary);
  expect(seen).toEqual(["mail.password"]);
  const item = s.list().find((i) => i.key === "mail.password");
  expect(item).toMatchObject({ value: null, secret: true, set: true });
  const everywhere = JSON.stringify([
    s.list(),
    lines,
    await t.db.select().from(activity),
    await t.db.select().from(event),
    await t.db.select().from(setting),
  ]);
  expect(everywhere).not.toContain(canary);
  expect(await code(s.setSecret("server.name", "x", ADMIN))).toBe("settings.unknown-key");
  await s.setSecret("mail.password", null, ADMIN);
  expect(s.list().find((i) => i.key === "mail.password")?.set).toBe(false);
});

test("a mail destination change clears the mail password; another change keeps it", async () => {
  const s = await make();
  await s.patch({ "mail.host": "smtp.example.org" }, ADMIN);
  await s.setSecret("mail.password", "secret-1", ADMIN);
  await s.patch({ "server.name": "Den", "mail.host": "smtp.example.org" }, ADMIN); // same host: no move
  expect(s.secret("mail.password")).toBe("secret-1");
  await s.patch({ "mail.host": "smtp.other.org" }, ADMIN);
  expect(s.secret("mail.password")).toBeUndefined();
  expect((await t.db.select().from(activity)).map((r) => r.params)).toContainEqual({
    key: "mail.password",
    change: "secret-cleared",
  });
});

test("the lockout invariant holds on every path, and allows what keeps a way in", async () => {
  const blocked = "settings.blocked-needs-proxy";
  // No CATODI_PROXY_SECRET: no secret in force, so blocked is refused even with a trusted proxy.
  const s = await make();
  expect(await code(s.patch({ "auth.passwordMode": "blocked" }, ADMIN))).toBe(blocked);
  expect(await code(s.patch({ "auth.passwordMode": "blocked", "auth.proxyTrusted": ["10.0.0.2"] }, ADMIN))).toBe(
    blocked,
  );
  const env = await make(PROXY);
  await env.patch({ "auth.passwordMode": "blocked", "auth.proxyTrusted": ["10.0.0.2"] }, ADMIN);
  expect(await code(env.patch({ "auth.proxyTrusted": [] }, ADMIN))).toBe(blocked);
  expect(await code(env.patch({ "auth.passwordMode": "blocked", "auth.proxyTrusted": [] }, ADMIN))).toBe(blocked);
  expect(env.get("auth.proxyTrusted")).toEqual(["10.0.0.2"]);
  // An environment secret outside 32-256 characters turns proxy sign-in off.
  expect(await code((await make("short")).patch({ "server.name": "x" }, ADMIN))).toBe(blocked);
  expect(await code((await make("x".repeat(257))).patch({ "server.name": "x" }, ADMIN))).toBe(blocked);
  await env.patch({ "auth.passwordMode": "everyone", "auth.proxyTrusted": [] }, ADMIN);
});

test("ADMIN-18: the proxy secret is no setting; a write for it is refused as unknown", async () => {
  const s = await make(PROXY);
  expect(s.list().map((i) => i.key)).not.toContain("auth.proxySecret");
  expect(await code(s.setSecret("auth.proxySecret", PROXY, ADMIN))).toBe("settings.unknown-key");
  expect(await code(s.setSecret("auth.proxySecret", null, ADMIN))).toBe("settings.unknown-key");
  expect(await code(s.patch({ "auth.proxySecret": PROXY }, ADMIN))).toBe("settings.unknown-key");
});

test("the lockout invariant counts OIDC as a way in (auth spec §17)", async () => {
  const s = await make();
  const blocked = "settings.blocked-needs-proxy";
  expect(await code(s.patch({ "auth.passwordMode": "blocked", "auth.oidcIssuer": "https://id.example" }, ADMIN))).toBe(
    blocked,
  ); // no client ID
  const oidc = {
    "auth.passwordMode": "blocked",
    "auth.oidcIssuer": "https://id.example",
    "auth.oidcClientId": "catodi",
  };
  expect(await code(s.patch(oidc, ADMIN))).toBe(blocked); // no public URL: OIDC stays off
  await s.patch({ ...oidc, "server.publicUrl": "https://tv.example.org" }, ADMIN);
  expect(s.get("auth.passwordMode")).toBe("blocked");
  expect(await code(s.patch({ "server.publicUrl": "" }, ADMIN))).toBe(blocked);
  expect(s.get("server.publicUrl")).toBe("https://tv.example.org");
  expect(await code(s.patch({ "auth.oidcIssuer": "" }, ADMIN))).toBe(blocked);
  expect(await code(s.patch({ "auth.oidcClientId": "" }, ADMIN))).toBe(blocked);
  await s.patch({ "auth.passwordMode": "everyone" }, ADMIN);
  // With proxy sign-in on as well (CATODI_PROXY_SECRET), OIDC may go.
  const env = await make(PROXY);
  await env.patch({ ...oidc, "auth.proxyTrusted": ["10.0.0.2"] }, ADMIN);
  await env.patch({ "auth.oidcIssuer": "", "auth.oidcClientId": "" }, ADMIN);
  expect(env.get("auth.oidcIssuer")).toBe("");
  await env.patch({ "auth.passwordMode": "everyone", "auth.proxyTrusted": [] }, ADMIN);
});

test("a stored secret that no longer opens counts as not set", async () => {
  const s = await make();
  await s.setSecret("mail.password", "secret-1", ADMIN);
  const other = await createSettings({
    db: t,
    tokenbox: createTokenbox(Buffer.alloc(32, 9)),
    audit,
    events,
    log,
    defs: DEFS,
  });
  expect(other.secret("mail.password")).toBeUndefined();
  expect(lines.some((l) => l.includes("does not open"))).toBe(true);
});

test("routes ask the admin gate and answer with problems; tools return reason and effect", async () => {
  const handles: Record<string, unknown> = {
    "core.db": t,
    "core.events": events,
    "core.tokenbox": tokenbox,
    "core.audit": audit,
  };
  const ctx = {
    log,
    env: {},
    settings: DEFS,
    need: (m: { id: string }) => handles[m.id],
  } as unknown as ModuleContext;
  await settingsModule.start?.(ctx);
  const app = new OpenAPIHono();
  app.onError((err) => problemResponse(err));
  settingsModule.routes?.(app, ctx);
  let stepUp: unknown;
  audit.adminWith(async (req, opts) => {
    stepUp = opts?.stepUp;
    if (!req.headers.get("x-admin")) throw new Problem({ code: "auth.sign-in-required", status: 401, title: "t" });
    return ADMIN;
  });
  expect((await app.request("/api/v1/settings")).status).toBe(401);
  const h = { "x-admin": "1", "content-type": "application/json" };
  const list = (await (await app.request("/api/v1/settings", { headers: h })).json()) as { items: { key: string }[] };
  expect(list.items.map((i) => i.key)).toContain("server.name");
  const bad = await app.request("/api/v1/settings", {
    method: "PATCH",
    headers: h,
    body: JSON.stringify({ values: { "server.nope": 1 } }),
  });
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { code: string; params: unknown }).params).toEqual({ key: "server.nope" });
  const put = await app.request("/api/v1/settings/secrets/mail.password", {
    method: "PUT",
    headers: h,
    body: JSON.stringify({ value: "canary-secret" }),
  });
  expect(put.status).toBe(204);
  expect(stepUp).toEqual({ totpCode: undefined });
  expect(await put.text()).toBe("");

  const tool = (n: string) => settingsModule.mcpTools?.find((x) => x.name === n);
  const brief = (await tool("settings")?.run({} as never, { log, agent: "claude", person: "us_anna" })) as {
    items: Record<string, unknown>[];
  };
  // Without a section only key, value and default; secrets only whether they are set.
  expect(brief.items.find((i) => i.key === "server.name")).toEqual({ key: "server.name", value: "", default: "" });
  expect(brief.items.find((i) => i.key === "mail.password")).toEqual({ key: "mail.password", secret: true, set: true });
  expect(JSON.stringify(brief)).not.toContain("canary-secret");
  const read = (await tool("settings")?.run({ section: "server" } as never, {
    log,
    agent: "claude",
    person: "us_anna",
  })) as {
    items: { key: string; reason: string; effect: string; set?: boolean }[];
  };
  expect(read.items.find((i) => i.key === "server.name")).toMatchObject({
    reason: SERVER_NAME.reason,
    effect: SERVER_NAME.effect,
  });
  expect(JSON.stringify(read)).not.toContain("canary-secret");
  const toolCtx = { log, agent: "ag_claude", person: "us_anna" };
  expect(
    await tool("settings_update")?.tier?.({ values: { "auth.passwordMode": "admins" } } as never, toolCtx),
  ).toMatchObject({
    tier: 2,
    summary: "Change auth.passwordMode.",
  });
  expect(await tool("settings_update")?.tier?.({ values: { "server.name": "Den" } } as never, toolCtx)).toBeNull();
  expect(await tool("secret_set")?.tier?.({ key: "mail.password", action: "clear" } as never, toolCtx)).toMatchObject({
    tier: 2,
  });
  await tool("settings_update")?.run({ values: { "server.name": "Den" } } as never, {
    log,
    agent: "claude",
    person: "us_anna",
  });
  const link = (await tool("secret_set")?.run({ key: "mail.password", action: "set" } as never, {
    log,
    agent: "claude",
    person: "us_anna",
  })) as {
    url: string;
    set: boolean;
  };
  expect(link).toMatchObject({ url: "/settings/secrets/mail.password", set: true });
  expect(
    await code(
      tool("secret_set")?.run({ key: "server.name", action: "set" } as never, {
        log,
        agent: "claude",
        person: "us_anna",
      }) ?? Promise.resolve(),
    ),
  ).toBe("settings.unknown-key");
});
