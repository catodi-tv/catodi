import { expect, test } from "bun:test";
import { z } from "zod";
import { defineError } from "./errors.ts";
import { kernelModule } from "./kernel.ts";
import { createLogger } from "./log.ts";
import { BootError, boot, defineModule, defineSetting, type Module, registry, type Setting } from "./module.ts";

const CATODI = { name: "Catodi", appScheme: "catodi", port: 7787 };

const quiet = createLogger("error", () => {});
const folder = defineSetting({
  key: "backup.folder",
  schema: z.string(),
  default: "/data/backups",
  reason: "Backups belong on another disk than the database.",
  effect: "Where the nightly backup is written. Applies at the next run.",
});
const bootError = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(BootError);
    return (e as BootError).message;
  }
  throw new Error("expected a BootError");
};

test("modules start after the modules they need, and get their handles", async () => {
  const order: string[] = [];
  const jobs = defineModule({
    id: "core.jobs",
    start: () => {
      order.push("jobs");
      return { enqueue: (k: string) => `queued ${k}` };
    },
  });
  const requests = defineModule({
    id: "core.requests",
    needs: ["core.jobs"],
    start: (ctx) => {
      order.push("requests");
      return { sync: () => ctx.need(jobs).enqueue("requests.sync") };
    },
  });
  const app: string[] = [];
  const booted = await boot<string[]>([kernelModule, requests, jobs], {
    app,
    env: {},
    log: quiet,
    product: CATODI,
  });
  expect(order).toEqual(["jobs", "requests"]);
  expect(booted.modules.map((m) => m.id)).toEqual(["core.kernel", "core.jobs", "core.requests"]);
  expect((booted.handles.get("core.requests") as { sync: () => string }).sync()).toBe("queued requests.sync");
  expect(booted.config.DATABASE_URL).toBe("postgres://postgres@postgres/catodi");
});

test("routes are mounted on the app in order", async () => {
  const mounted: string[] = [];
  const m = defineModule<string[]>({ id: "core.a", routes: (app) => app.push("/api/v1/a") });
  await boot([m], { app: mounted, env: {}, log: quiet, product: CATODI });
  expect(mounted).toEqual(["/api/v1/a"]);
});

test("a missing dependency stops boot with a clear message", () => {
  const msg = bootError(() => registry([defineModule({ id: "core.requests", needs: ["core.jobs"] })]));
  expect(msg).toContain('module "core.requests" needs "core.jobs", which is not enabled in this server');
});

test("a cycle stops boot and names it", () => {
  const msg = bootError(() =>
    registry([defineModule({ id: "core.a", needs: ["core.b"] }), defineModule({ id: "core.b", needs: ["core.a"] })]),
  );
  expect(msg).toContain("core.a → core.b → core.a");
});

test("a setting without reason or effect stops boot", () => {
  const noReason = { ...folder, reason: "" } as Setting;
  const noEffect = { ...folder, key: "backup.other", effect: "  " } as Setting;
  const msg = bootError(() => registry([defineModule({ id: "core.backup", settings: [noReason, noEffect] })]));
  expect(msg).toContain('setting "backup.folder" in "core.backup" has no reason');
  expect(msg).toContain('setting "backup.other" in "core.backup" has no effect');
});

test("a default that fails its schema, a bad key and duplicates stop boot, all listed at once", () => {
  const bad = defineSetting({ ...folder, key: "Backup", schema: z.number(), default: 5 });
  const msg = bootError(() =>
    registry([
      defineModule({ id: "core.a", settings: [folder, { ...bad, default: "x" } as Setting] }),
      defineModule({
        id: "core.b",
        settings: [folder],
        errors: [defineError({ code: "b.x", status: 400, title: "X" })],
      }),
      defineModule({ id: "core.c", errors: [defineError({ code: "b.x", status: 400, title: "X" })] }),
    ]),
  );
  expect(msg).toContain('setting "Backup" in "core.a": key is not <area>.<name>');
  expect(msg).toContain("the default does not match its schema");
  expect(msg).toContain('setting "backup.folder" is declared twice (again in "core.b")');
  expect(msg).toContain('error code "b.x" is declared twice');
});

test("a required environment variable that is missing stops boot", async () => {
  const m: Module = { id: "core.mail", env: [{ name: "SMTP_URL", reason: "r", effect: "Where mail goes." }] };
  await expect(boot([m], { app: null, env: {}, log: quiet, product: CATODI })).rejects.toThrow(
    "environment variable SMTP_URL is not set",
  );
  const ok = await boot([m], { app: null, env: { SMTP_URL: "smtp://x" }, log: quiet, product: CATODI });
  expect(ok.config.SMTP_URL).toBe("smtp://x");
});

test("a module may only ask for what it needs", async () => {
  const a = defineModule({ id: "core.a", start: () => 1 });
  const b = defineModule({ id: "core.b", start: (ctx) => ctx.need(a) });
  await expect(boot([a, b], { app: null, env: {}, log: quiet, product: CATODI })).rejects.toThrow(
    "without listing it in needs",
  );
});

test("duplicate jobs and tools stop boot", () => {
  const job = { run: async () => {} };
  const tool = { name: "server_status", description: "Status.", scope: "admin.read" as const, run: async () => ({}) };
  const msg = bootError(() =>
    registry([
      defineModule({ id: "core.a", jobs: { "x.run": job }, mcpTools: [tool] }),
      defineModule({ id: "core.b", jobs: { "x.run": job }, mcpTools: [{ ...tool, description: "" }] }),
      defineModule({ id: "core.c", mcpTools: [{ ...tool, name: "Server-Status" }] }),
    ]),
  );
  expect(msg).toContain('"Server-Status" in "core.c": name is not snake_case');
  expect(msg).toContain('job "x.run" is declared twice');
  expect(msg).toContain('MCP tool "server_status" is declared twice');
  expect(msg).toContain("has no description");
});
