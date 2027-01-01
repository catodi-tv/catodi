// W1.12 acceptance through the generated client: a worker waiting to join is approved by an admin (as the app's
// Workers page does) and enrols; revoking it locks it out; jobs are listed, run now and cancelled by the admin and by
// an MCP tool, and the activity log names each actor.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCatodiClient } from "@catodi/client";
import type { Jobs } from "@catodi/jobs";
import { createLogger } from "@catodi/kernel";
import { PROTOCOL } from "@catodi/transcode";
import postgres from "postgres";
import { buildApp } from "./app.ts";

const data = mkdtempSync(join(tmpdir(), "catodi-admin-jobs-"));
const DB = process.env.TEST_DATABASE_URL || "postgres://catodi:catodi@127.0.0.1:55432/catodi";
const schema = `w1_12_${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
const pg = postgres(DB, { max: 1, onnotice: () => {} });
await pg.unsafe(`CREATE SCHEMA "${schema}"`);
const lines: string[] = [];
const { app, booted, close } = await buildApp({
  env: {
    CATODI_DATA: data,
    CATODI_CACHE: join(data, "cache"),
    CATODI_MEDIA: data,
    DATABASE_URL: `${DB}?search_path=${schema}`,
  },
  log: createLogger("warn", (l) => lines.push(l)),
});
afterAll(async () => {
  await close();
  await pg.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
  await pg.end();
  rmSync(data, { recursive: true, force: true });
});

const client = (token?: string) =>
  createCatodiClient({
    baseUrl: "http://catodi.local:7787",
    fetch: async (req) => app.fetch(req),
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
  });
/** The worker API is not in the contract (protocols/transcode); a plain call. */
const workerCall = async (path: string, body: unknown, token?: string) => {
  const res = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

const code = lines.find((l) => l.includes("Set up Catodi:"))?.match(/\/setup#code=([0-9a-z]{8})"/)?.[1] ?? "";
const setup = await client().POST("/api/v1/setup", {
  body: {
    code,
    name: "Anna",
    password: "a good password",
    language: "en",
    libraries: [],
    device: { name: "Anna's phone", platform: "ios", appVersion: "0.1.0" },
  },
});
const admin = client(setup.data?.token);
const annaId = setup.data?.me.person.id ?? "";

test("a worker approved by an admin enrols and registers; revoked, it is locked out", async () => {
  const start = await workerCall("/api/v1/workers/enrolments", { name: "mac-mini" });
  expect(start.status).toBe(201);
  const waiting = (await admin.GET("/api/v1/workers")).data;
  expect(waiting?.enrolments.map((e) => [e.name, e.userCode])).toEqual([["mac-mini", start.body.userCode]]);

  const wrong = await admin.POST("/api/v1/workers/enrolments/approve", { body: { userCode: "0000 0000" } });
  expect(wrong.response.status).toBe(404);
  const ok = await admin.POST("/api/v1/workers/enrolments/approve", { body: { userCode: start.body.userCode } });
  expect(ok.response.status).toBe(204);

  const got = await workerCall("/api/v1/workers/enrolments/token", { deviceCode: start.body.deviceCode });
  expect(got.status).toBe(200);
  const caps = { backend: "cpu", host: "mini", ffmpeg: "ffmpeg version 7.0.2", kinds: ["probe"], units: 1 };
  const reg = await workerCall(
    "/api/v1/workers",
    { version: "0.1.0", protocol: PROTOCOL, name: "mac-mini", capabilities: caps },
    got.body.token,
  );
  expect(reg.status).toBe(201);
  const wk = reg.body.workerId as string;
  const listed = (await admin.GET("/api/v1/workers")).data;
  expect(listed?.workers.find((w) => w.id === wk)?.capabilities.backend).toBe("cpu");
  expect(listed?.enrolments).toEqual([]);

  const revoked = await admin.DELETE("/api/v1/workers/{wk}", { params: { path: { wk } } });
  expect(revoked.response.status).toBe(204);
  const after = await workerCall(`/api/v1/workers/${wk}/claims`, { kinds: ["probe"], freeUnits: 1 }, got.body.token);
  expect(after.status).toBe(401);

  const log = (await admin.GET("/api/v1/activity", { params: { query: { limit: 10 } } })).data?.items ?? [];
  expect(log.filter((a) => a.kind.startsWith("worker.")).map((a) => [a.kind, a.actor])).toEqual([
    ["worker.revoked", annaId],
    ["worker.approved", annaId],
  ]);
});

test("jobs: listed, run now and cancelled by the admin and by an agent, each named in the activity log", async () => {
  const jobs = booted.handles.get("core.jobs") as Jobs;
  const later = new Date(Date.now() + 3600_000);
  const a = await jobs.enqueue("transcode.probe", { kind: "probe", source: { path: "/m/a.mkv" } }, { runAt: later });
  const b = await jobs.enqueue("transcode.probe", { kind: "probe", source: { path: "/m/b.mkv" } }, { runAt: later });

  const queued = (await admin.GET("/api/v1/jobs", { params: { query: { state: "queued" } } })).data?.items ?? [];
  expect(queued.filter((j) => j.kind === "transcode.probe").map((j) => j.id)).toEqual([b.id, a.id]);

  const now = await admin.POST("/api/v1/jobs/{jb}/run-now", { params: { path: { jb: a.id } } });
  expect(Date.parse(now.data?.runAt ?? "")).toBeLessThan(later.getTime());
  const cancelled = await admin.POST("/api/v1/jobs/{jb}/cancel", { params: { path: { jb: a.id } } });
  expect(cancelled.data?.state).toBe("cancelled");
  // An ended job comes back unchanged, and nothing is logged for it.
  expect((await admin.POST("/api/v1/jobs/{jb}/cancel", { params: { path: { jb: a.id } } })).data?.state).toBe(
    "cancelled",
  );
  const missing = "jb_01jdx3k7m9q2r4s6t8v0w2y4z6";
  expect((await admin.POST("/api/v1/jobs/{jb}/run-now", { params: { path: { jb: missing } } })).response.status).toBe(
    404,
  );

  const tool = booted.mcpTools.get("job_manage");
  const ctx = { log: createLogger("error", () => {}), agent: "ag_01jdx3k7m9q2r4s6t8v0w2y4z6", person: annaId };
  const byAgent = (await tool?.run({ action: "cancel", job: b.id } as never, ctx)) as { state: string };
  expect(byAgent.state).toBe("cancelled");

  // The jobs tool: a summary by default, rows only when filtered, kind by name or prefix.
  const list = booted.mcpTools.get("jobs") as NonNullable<ReturnType<typeof booted.mcpTools.get>>;
  const sum = (await list.run({} as never, ctx)) as { summary: Record<string, Record<string, number>> };
  expect(sum.summary["transcode.probe"]).toEqual({ cancelled: 2 });
  expect(Object.keys(sum)).toEqual(["summary", "next", "failed"]);
  const rows = (await list.run({ kind: "transcode.", limit: 1 } as never, ctx)) as { items: { id: string }[] };
  expect(rows.items.map((j) => j.id)).toEqual([b.id]);
  expect(((await list.run({ kind: "transcode" } as never, ctx)) as { items: unknown[] }).items).toEqual([]);

  const log = (await admin.GET("/api/v1/activity", { params: { query: { limit: 20 } } })).data?.items ?? [];
  expect(log.filter((x) => x.kind.startsWith("job.")).map((x) => [x.kind, x.subject, x.actor])).toEqual([
    ["job.cancelled", b.id, ctx.agent],
    ["job.cancelled", a.id, annaId],
    ["job.run-now", a.id, annaId],
  ]);
});

test("user_manage tiers: delete, a new admin or manager and a new e-mail on one need approval, someone else's device a confirmation", async () => {
  const tool = booted.mcpTools.get("user_manage");
  const ctx = { log: createLogger("error", () => {}), agent: "ag_01jdx3k7m9q2r4s6t8v0w2y4z6", person: annaId };
  const tier = async (input: object, person = annaId) =>
    (await tool?.tier?.(input as never, { ...ctx, person }))?.tier ?? null;
  const access = {
    role: "admin",
    flags: { request: true, autoApprove: false, download: false, manageCollections: false },
    libraries: null,
  };
  expect(await tier({ action: "delete", user: annaId })).toBe(2);
  expect(await tier({ action: "update", user: annaId, proxyEmail: "anna@example.org" })).toBe(2);
  expect(await tier({ action: "update", user: annaId, name: "Anna B" })).toBeNull();
  expect(await tier({ action: "create", name: "Carl", proxyEmail: "carl@example.org", access })).toBe(2);
  // Recovery mail signs in whoever reads it, so the plain e-mail counts like a linked one.
  expect(await tier({ action: "update", user: annaId, email: "new@example.org" })).toBe(2);
  expect(await tier({ action: "update", user: annaId, email: null })).toBeNull();
  const ask = await tool?.tier?.({ action: "update", user: annaId, email: "new@example.org" } as never, ctx);
  expect(ask?.summary).toContain("new@example.org"); // the approver judges by the address
  expect(await tier({ action: "create", name: "Carl", email: "carl@example.org", access })).toBe(2);
  expect(await tier({ action: "create", name: "Carl", access })).toBe(2);
  expect(await tier({ action: "create", name: "Carl", access: { ...access, role: "manager" } })).toBe(2);
  expect(await tier({ action: "create", name: "Carl", access: { ...access, role: "viewer" } })).toBeNull();
  expect(await tier({ action: "revoke_device", user: annaId, device: "dv_x" })).toBeNull();
  expect(await tier({ action: "revoke_device", user: annaId, device: "dv_x" }, "us_someone_else")).toBe(1);
});
