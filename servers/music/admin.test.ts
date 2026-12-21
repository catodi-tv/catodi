// W7.4: music.admin on the running server: the page index covers every setting and admin tool, the log viewer, the
// apps' error reports and the privacy page.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, registry } from "@catodi/kernel";
import { ADMIN_GROUPS, logBuffer } from "@catodi/music";
import postgres from "postgres";
import { buildApp, HIDDEN_TOOLS, MODULES } from "./app.ts";

test("every setting and every admin tool of the server is on an admin page, and every page's tool exists", () => {
  const reg = registry(MODULES);
  const pages = ADMIN_GROUPS.flatMap((g) => g.pages);
  const areas = new Set(pages.flatMap((p) => p.areas));
  const onPages = new Set(pages.flatMap((p) => p.tools));
  const offPage = reg.settings.filter((s) => !areas.has(s.key.split(".")[0] ?? "")).map((s) => s.key);
  expect(offPage).toEqual([]);
  // The tools Music does not serve (HIDDEN_TOOLS) are on no page either.
  const adminTools = [...reg.mcpTools.values()]
    .filter((t) => [t.scope].flat().some((s) => s.startsWith("admin")) && !HIDDEN_TOOLS.includes(t.name))
    .map((t) => t.name);
  expect(adminTools.filter((t) => !onPages.has(t))).toEqual([]);
  expect([...onPages].filter((t) => !reg.mcpTools.has(t) || HIDDEN_TOOLS.includes(t))).toEqual([]);
  expect(new Set(pages.map((p) => p.id)).size).toBe(pages.length);
});

const data = mkdtempSync(join(tmpdir(), "catodi-music-admin-"));
mkdirSync(join(data, "media"), { recursive: true });
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `music_admin_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const env = { CATODI_DATA: data, CATODI_MEDIA: join(data, "media"), DATABASE_URL: `${DB}?search_path=${schema}` };
// As main.ts does: every line also goes into the log viewer's buffer.
const log = createLogger("info", (l) => {
  lines.push(l);
  logBuffer.push(l);
});
const { app, close } = await buildApp({ env, log });
afterAll(async () => {
  await close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.end();
  rmSync(data, { recursive: true, force: true });
});

const call = async (path: string, init: { token?: string; body?: unknown; raw?: string } = {}) => {
  const res = await app.request(path, {
    method: init.body === undefined && init.raw === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  });
  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    text,
    // biome-ignore lint/suspicious/noExplicitAny: answers of many routes, checked field by field below
    json: (text.startsWith("{") ? JSON.parse(text) : {}) as any,
  };
};
const device = { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" } as const;
const code = lines.join("\n").match(/\/setup#code=([0-9a-z]{8})/)?.[1] ?? "";
const setup = await call("/api/v1/setup", {
  body: { code, name: "Anna", password: "a good password", language: "de", libraries: [], device },
});
const admin = setup.json.token as string;
if (!admin) throw new Error(`setup failed: ${setup.text}`);

test("the admin pages: grouped, searchable, admins only", async () => {
  expect((await call("/api/v1/admin/pages")).status).toBe(401);
  const all = await call("/api/v1/admin/pages", { token: admin });
  expect(all.status).toBe(200);
  expect(all.json.groups.map((g: { id: string }) => g.id)).toEqual(["people", "library", "requests", "system"]);
  const backups = await call("/api/v1/admin/pages?q=BACKUP", { token: admin });
  expect(backups.json.groups).toEqual([
    {
      id: "system",
      pages: [
        {
          id: "backups",
          settings: ["backup.folder", "backup.every", "backup.keep"],
          tools: ["backups", "backup_now", "state_merge"],
        },
      ],
    },
  ]);
  // A word of a setting's effect finds its page, with only the matching settings.
  const smtp = await call("/api/v1/admin/pages?q=smtp", { token: admin });
  const mail = smtp.json.groups[0].pages[0];
  expect(mail.id).toBe("mail");
  expect(mail.settings.length).toBeGreaterThan(0);
  expect((await call("/api/v1/admin/pages?q=nothing-like-this", { token: admin })).json.groups).toEqual([]);
});

test("an app's error report: signed in, scrubbed, in the log viewer as source client, 20 a minute", async () => {
  const report = {
    kind: "error",
    message: "fetch /s/abcdefghijklmnop failed?code=123456 at row 4",
    route: "/album/al_x",
    appVersion: "0.1.0",
    platform: "ios",
  };
  expect((await call("/api/v1/diagnostics", { body: report })).status).toBe(401);
  expect((await call("/api/v1/diagnostics", { token: admin, body: { ...report, route: "/a?x=1" } })).status).toBe(400);
  expect((await call("/api/v1/diagnostics", { token: admin, raw: `{"m":"${"x".repeat(20_000)}"}` })).status).toBe(413);
  expect((await call("/api/v1/diagnostics", { token: admin, body: report })).status).toBe(204);
  const got = await call("/api/v1/logs?source=client&level=error", { token: admin });
  expect(got.status).toBe(200);
  const [line] = got.json.items;
  expect(line.msg).toBe("client diagnostics");
  expect(line.fields.message).not.toContain("abcdefghijklmnop");
  expect(line.fields.message).not.toContain("123456");
  expect(line.fields.person).toMatch(/^us_/);
  for (let i = 0; i < 19; i++) await call("/api/v1/diagnostics", { token: admin, body: report });
  const over = await call("/api/v1/diagnostics", { token: admin, body: report });
  expect(over.status).toBe(429);
  expect(over.json.code).toBe("auth.throttled");
});

test("the log viewer: admins only, searchable, request lines from the server", async () => {
  expect((await call("/api/v1/logs")).status).toBe(401);
  log("warn", "scan stopped", { library: "lb_x" });
  const hit = await call("/api/v1/logs?q=scan%20stopped&level=warn", { token: admin });
  expect(hit.json.items).toHaveLength(1);
  expect(hit.json.items[0]).toMatchObject({ level: "warn", source: "server", fields: { library: "lb_x" } });
  expect((await call("/api/v1/logs?limit=501", { token: admin })).status).toBe(400);
});

test("the privacy page: public, locked down, in the asked language", async () => {
  const res = await call("/privacy?lang=de");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/html");
  expect(res.headers.get("content-language")).toBe("de");
  expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(res.text).toContain("Datenschutz");
});
