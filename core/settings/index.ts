// Settings (spec.md): stores the values modules declare with defineSetting, all-or-nothing changes, secrets sealed
// by tokenbox and typed only on Catodi's secret page. Values live in memory (one server process), loaded at start
// and kept in step on every write; every write goes through `write`, which checks the state after the change.
import { hostname } from "node:os";
import { type Audit, auditModule, createAudit, defineActivity } from "@catodi/audit";
import { settings as contract } from "@catodi/contract";
import { newId } from "@catodi/ids";
import {
  createLogger,
  defineError,
  defineModule,
  defineSetting,
  type Logger,
  Problem,
  type Registry,
  type Setting,
} from "@catodi/kernel";
import { type Db, dbModule, openDb } from "@catodi/kernel/db";
import { createEvents, type Events, eventsModule } from "@catodi/kernel/events";
import { type Tokenbox, tokenboxModule } from "@catodi/tokenbox";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "./schema.ts";
import { setting } from "./schema.ts";

export * from "./schema.ts";

export type SettingItem = z.infer<typeof contract.SettingItem>;
export type SettingDecl = Setting & { module: string };

export type Settings = {
  /** The current value (the default when none is stored). Secrets: use `secret`. */
  get<T = unknown>(key: string): T;
  /** The opened secret, or undefined when not set; only for the module that declared it. */
  secret(key: string): string | undefined;
  /** All or nothing; null puts a key back to its default. `by` is `us_…`, `ag_…` or `system`. */
  patch(values: Record<string, unknown>, by: string): Promise<SettingItem[]>;
  setSecret(key: string, value: string | null, by: string): Promise<void>;
  list(): SettingItem[];
  /** Made once at first start; not a setting. */
  serverId(): string;
  /** Called after a committed change with the changed keys. */
  onChange(fn: (keys: string[]) => void): () => void;
};

export const settingsErrors = {
  unknownKey: defineError({ code: "settings.unknown-key", status: 400, title: "There is no setting with this key." }),
  invalidValue: defineError({
    code: "settings.invalid-value",
    status: 400,
    title: "The value does not fit the setting.",
    next: "settings",
  }),
  secretOnOwnPage: defineError({
    code: "settings.secret-on-own-page",
    status: 400,
    title: "Secrets are typed on Catodi's secret page, never sent with other settings.",
    next: "secret_set",
  }),
  fromEnvironment: defineError({
    code: "settings.from-environment",
    status: 409,
    title: "This setting comes from the server's environment (see env); change it there and restart.",
  }),
  blockedNeedsProxy: defineError({
    code: "settings.blocked-needs-proxy",
    status: 409,
    title:
      "Password sign-in can stay blocked only while proxy sign-in or OIDC is set up; after this change nobody could sign in.",
  }),
};

export const SERVER_NAME = defineSetting({
  key: "server.name",
  schema: z.string().trim().max(40),
  default: "",
  reason: "Tells two servers apart in discovery and on TVs when a household runs more than one.",
  effect:
    "The name /api/v1/hello and the apps show; empty uses the host name, or the product's name (Catodi, Catodi Music) when that is a container ID. Applies at once.",
});

/** The name the apps show: the set name, else the host name unless it is a container ID or localhost, then `product`. */
export const serverName = (set: string, product: string, host = hostname()) =>
  set || (/^([0-9a-f]{12}|[0-9a-f]{64}|localhost)$/i.test(host) ? product : host);

export const PUBLIC_URL = defineSetting({
  key: "server.publicUrl",
  // Links are built by appending paths, so no path, query, fragment or credentials.
  schema: z.union([
    z.literal(""),
    z.url({ protocol: /^https?$/ }).refine((u) => /^https?:\/\/[^/?#@\s]+$/.test(u), "Scheme and host only, no path."),
  ]),
  default: "",
  reason:
    "Invite, recovery, approval and TV links must work from outside the home; only the household knows its address.",
  effect:
    "The address every link and QR code Catodi makes starts with. Set from the first admin's browser at setup. Applies at once.",
});

/** A secret and the settings that say where it is sent: changing one of them clears the secret (spec.md). */
const DESTINATIONS: Record<string, string[]> = {
  "mail.password": ["mail.host", "mail.port", "mail.security", "mail.username"],
};

/** Keys an agent may change only with the person's approval (auth spec §13, Tier 2). */
export const needsApproval = (key: string) =>
  key.startsWith("auth.") || key === "server.publicUrl" || Object.values(DESTINATIONS).flat().includes(key);

const SERVER_ID = "server.id";
type Change = "value" | "default" | "secret-set" | "secret-cleared";
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function createSettings(deps: {
  db: Db;
  tokenbox: Tokenbox;
  audit: Pick<Audit, "record">;
  events: Pick<Events, "emit">;
  log: Logger;
  defs: readonly SettingDecl[];
  /** The proxy secret from the environment, which wins over the stored one (auth spec §5). */
  envProxySecret?: string;
  /**
   * Settings an environment variable decides, by key: the variable and its value. Their value is read-only here (a
   * patch to anything else answers settings.from-environment; core/identity copies the value in at start) and the
   * list names the variable, so the apps show where the value comes from.
   */
  fromEnv?: Record<string, { name: string; value: string }>;
}): Promise<Settings> {
  const { db, tokenbox, audit, events, log, defs } = deps;
  const byKey = new Map(defs.map((d) => [d.key, d]));
  const keys = defs.map((d) => d.key);
  const CHANGED = defineActivity(
    "setting.changed",
    z.object({
      key: z.enum(keys.length ? (keys as [string, ...string[]]) : ["server.name"]),
      change: z.enum(["value", "default", "secret-set", "secret-cleared"]),
    }),
  );
  const jsonSchemas = new Map(
    defs.map((d) => {
      try {
        return [d.key, z.toJSONSchema(d.schema) as Record<string, unknown>];
      } catch {
        return [d.key, {}];
      }
    }),
  );

  // Made once; ON CONFLICT keeps the first one when two servers start at once.
  await db.db
    .insert(setting)
    .values({
      key: SERVER_ID,
      value: newId("sv"),
      updatedAt: new Date(),
      updatedBy: "system",
    })
    .onConflictDoNothing();
  // An ID from before D15 has no `sv_` prefix: replace it (testing phase, no compatibility, principle 5).
  await db.db
    .update(setting)
    .set({ value: newId("sv"), updatedAt: new Date() })
    .where(and(eq(setting.key, SERVER_ID), sql`${setting.value} #>> '{}' NOT LIKE 'sv\_%'`));
  let stored = new Map((await db.db.select().from(setting)).map((r) => [r.key, r.value as unknown]));
  const serverId = String(stored.get(SERVER_ID));
  stored.delete(SERVER_ID);
  const listeners = new Set<(keys: string[]) => void>();
  const unopened = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  const open = (key: string, from: Map<string, unknown>) => {
    const sealed = from.get(key);
    if (typeof sealed !== "string") return undefined;
    const plain = tokenbox.open(sealed, key);
    if (plain === undefined && !unopened.has(key)) {
      unopened.add(key);
      log("warn", "a stored secret does not open (new tokenbox key?): it counts as not set", { key });
    }
    return plain;
  };
  const value = (key: string, from: Map<string, unknown>) => (from.has(key) ? from.get(key) : byKey.get(key)?.default);

  /** The lockout invariant (auth spec §4, §17): blocked only while proxy sign-in or OIDC is on. */
  function lockedOut(next: Map<string, unknown>) {
    if (!byKey.has("auth.passwordMode") || value("auth.passwordMode", next) !== "blocked") return false;
    // The proxy secret lives only in the environment (CATODI_PROXY_SECRET, ADMIN-18).
    const env = deps.envProxySecret ?? "";
    const secretOn = env.length >= 32 && env.length <= 256;
    const trusted = value("auth.proxyTrusted", next);
    // From M4 (auth spec §17) OIDC is a way in too: an issuer, a client ID and the public URL (as oidcOn() in identity).
    const oidcOn =
      !!value("auth.oidcIssuer", next) && !!value("auth.oidcClientId", next) && !!value("server.publicUrl", next);
    return !(Array.isArray(trusted) && trusted.length > 0 && secretOn) && !oidcOn;
  }

  /** Every write: checks the state after it, then one transaction for rows, activity and events. Serialised. */
  /** `plan` runs inside the queue, on the current state, and throws a Problem to change nothing. */
  function write(plan: () => Map<string, { stored: unknown; change: Change }>, by: string) {
    const run = queue.then(async () => {
      const changes = plan();
      if (!changes.size) return;
      const next = new Map(stored);
      for (const [key, c] of changes) c.stored === undefined ? next.delete(key) : next.set(key, c.stored);
      if (lockedOut(next)) throw new Problem(settingsErrors.blockedNeedsProxy);
      await db.db.transaction(async (tx) => {
        for (const [key, c] of changes) {
          if (c.stored === undefined) await tx.delete(setting).where(eq(setting.key, key));
          else {
            const row = { value: c.stored, updatedAt: new Date(), updatedBy: by };
            await tx
              .insert(setting)
              .values({ key, ...row })
              .onConflictDoUpdate({ target: setting.key, set: row });
          }
          await audit.record(tx, { kind: CHANGED, actor: by, params: { key, change: c.change } });
          await events.emit(tx, { type: "setting.changed", subject: key, audience: "admins" });
        }
      });
      stored = next;
      for (const key of changes.keys()) unopened.delete(key);
      for (const fn of listeners) fn([...changes.keys()]);
    });
    queue = run.catch(() => {});
    return run;
  }

  const api: Settings = {
    get<T>(key: string) {
      const def = byKey.get(key);
      if (!def) throw new Error(`unknown setting ${key}`);
      if (def.secret) throw new Error(`setting ${key} is a secret: use secret()`);
      return value(key, stored) as T;
    },
    secret(key) {
      if (!byKey.get(key)?.secret) throw new Error(`setting ${key} is not a secret`);
      return open(key, stored);
    },
    async patch(values, by) {
      await write(() => {
        const changes = new Map<string, { stored: unknown; change: Change }>();
        for (const [key, raw] of Object.entries(values)) {
          const def = byKey.get(key);
          if (!def) throw new Problem(settingsErrors.unknownKey, { key });
          if (def.secret) throw new Problem(settingsErrors.secretOnOwnPage, { key });
          let next = def.default;
          if (raw !== null) {
            const parsed = def.schema.safeParse(raw);
            if (!parsed.success) throw new Problem(settingsErrors.invalidValue, { key });
            next = parsed.data;
          }
          const env = deps.fromEnv?.[key];
          if (env && !same(next, env.value)) throw new Problem(settingsErrors.fromEnvironment, { key, env: env.name });
          if (same(next, value(key, stored))) continue;
          const isDefault = same(next, def.default);
          changes.set(key, { stored: isDefault ? undefined : next, change: isDefault ? "default" : "value" });
        }
        for (const [secret, moves] of Object.entries(DESTINATIONS))
          if (stored.has(secret) && moves.some((k) => changes.has(k)))
            changes.set(secret, { stored: undefined, change: "secret-cleared" });
        return changes;
      }, by);
      return api.list();
    },
    async setSecret(key, plain, by) {
      const def = byKey.get(key);
      if (!def?.secret) throw new Problem(settingsErrors.unknownKey, { key });
      if (plain !== null && (!plain || !def.schema.safeParse(plain).success))
        throw new Problem(settingsErrors.invalidValue, { key });
      await write(() => {
        if (plain !== null) return new Map([[key, { stored: tokenbox.seal(plain, key), change: "secret-set" }]]);
        return stored.has(key) ? new Map([[key, { stored: undefined, change: "secret-cleared" }]]) : new Map();
      }, by);
    },
    list: () =>
      defs.map((d) => ({
        key: d.key,
        module: d.module,
        value: d.secret ? null : value(d.key, stored),
        default: d.secret ? null : d.default,
        secret: !!d.secret,
        ...(d.secret ? { set: open(d.key, stored) !== undefined } : {}),
        ...(deps.fromEnv?.[d.key] ? { env: deps.fromEnv[d.key]?.name } : {}),
        reason: d.reason,
        effect: d.effect,
        schema: jsonSchemas.get(d.key) ?? {},
      })),
    serverId: () => serverId,
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
  return api;
}

/** Where an admin types a secret: the app's secret page under the public URL. */
export const secretPage = (publicUrl: string, key: string) => `${publicUrl}/settings/secrets/${key}`;

// The MCP tools need the started handle; the latest boot wins (one server per process).
let started: Settings | undefined;
const handle = () => {
  if (!started) throw new Error("core.settings has not started");
  return started;
};

export const settingsModule = defineModule({
  id: "core.settings",
  needs: ["core.db", "core.events", "core.tokenbox", "core.audit"],
  schema,
  settings: [SERVER_NAME, PUBLIC_URL],
  errors: Object.values(settingsErrors),
  start: async (ctx) => {
    started = await createSettings({
      db: ctx.need(dbModule),
      tokenbox: ctx.need(tokenboxModule),
      audit: ctx.need(auditModule),
      events: ctx.need(eventsModule),
      log: ctx.log,
      defs: ctx.settings,
      envProxySecret: ctx.env.CATODI_PROXY_SECRET,
      // core/identity declares CATODI_PUBLIC_URL and copies it in at start (setup.ts announce).
      fromEnv: ctx.env.CATODI_PUBLIC_URL
        ? { "server.publicUrl": { name: "CATODI_PUBLIC_URL", value: ctx.env.CATODI_PUBLIC_URL.replace(/\/+$/, "") } }
        : undefined,
    });
    return started;
  },
  routes: (app, ctx) => {
    const a = app as OpenAPIHono;
    const admin = () => ctx.need(auditModule).admin;
    a.openapi(contract.getSettings, async (c) => {
      await admin()(c.req.raw);
      return c.json({ items: handle().list() }, 200);
    });
    a.openapi(contract.updateSettings, async (c) => {
      const by = await admin()(c.req.raw);
      return c.json({ items: await handle().patch(c.req.valid("json").values, by) }, 200);
    });
    a.openapi(contract.setSecret, async (c) => {
      const { value, totpCode } = c.req.valid("json");
      const by = await admin()(c.req.raw, { stepUp: { totpCode } });
      await handle().setSecret(c.req.valid("param").key, value, by);
      return c.body(null, 204);
    });
    a.openapi(contract.clearSecret, async (c) => {
      const by = await admin()(c.req.raw);
      await handle().setSecret(c.req.valid("param").key, null, by);
      return c.body(null, 204);
    });
  },
  mcpTools: [
    {
      name: "settings",
      description:
        "Every setting's key, value and default (secrets show only whether they are set). With section (the key's first part, e.g. auth, mail, backup) or key: those settings in full, with the reason each exists, its effect and its value schema. Read a section before changing it.",
      scope: "admin.read",
      covers: ["getSettings"],
      input: z.object({
        section: z
          .string()
          .regex(/^[a-z][a-zA-Z0-9]*$/)
          .optional(),
        key: z.string().max(80).optional(),
      }),
      run: async (input: { section?: string; key?: string }) => {
        const all = handle().list();
        if (!input.section && !input.key)
          return {
            items: all.map(({ key, value, default: d, secret, set, env }) =>
              secret ? { key, secret, set } : { key, value, default: d, ...(env ? { env } : {}) },
            ),
          };
        return {
          items: all
            .filter((i) => (input.key ? i.key === input.key : i.key.startsWith(`${input.section}.`)))
            .map(({ schema: { $schema: _, ...schema }, ...i }) => ({ ...i, schema })),
        };
      },
    },
    {
      name: "settings_update",
      description:
        "Change settings, all or nothing: one bad key or value changes nothing. null puts a key back to its default. Sign-in settings, the public URL and the mail destination need the person's approval in Catodi. Secrets are refused here: use secret_set.",
      scope: "admin.write",
      input: contract.updateSettings.request.body.content["application/json"].schema,
      covers: ["updateSettings"],
      // Sign-in, the public URL and the mail destination are Tier 2 (auth spec §13).
      tier: (input: { values: Record<string, unknown> }) => {
        const held = Object.keys(input.values).filter(needsApproval);
        return held.length
          ? { tier: 2, summary: `Change ${held.join(", ")}.`, preview: { values: input.values } }
          : null;
      },
      run: async (input: { values: Record<string, unknown> }, ctx) => ({
        items: await handle().patch(input.values, ctx.agent),
      }),
    },
    {
      name: "secret_set",
      description:
        "Gives the person a link to Catodi's secret page, where they type a secret setting (the mail password, the proxy secret) themselves. Never send a secret value through this or any tool. action clear removes a secret after the person's approval.",
      scope: "admin.secrets",
      input: z.object({ key: z.string(), action: z.enum(["set", "clear"]).default("set") }),
      covers: ["setSecret", "clearSecret"],
      // Clearing a secret is Tier 2: the key is checked first, so the approval page names a real secret.
      tier: (input: { key: string; action: "set" | "clear" }) => {
        if (
          !handle()
            .list()
            .some((i) => i.key === input.key && i.secret)
        )
          throw new Problem(settingsErrors.unknownKey, { key: input.key });
        return input.action === "clear" ? { tier: 2, summary: `Clear the secret ${input.key}.` } : null;
      },
      run: async (input: { key: string; action: "set" | "clear" }, ctx) => {
        const s = handle();
        const item = s.list().find((i) => i.key === input.key && i.secret);
        if (!item) throw new Problem(settingsErrors.unknownKey, { key: input.key });
        if (input.action === "clear") {
          await s.setSecret(input.key, null, ctx.agent);
          return { key: input.key, set: false };
        }
        return {
          key: input.key,
          set: item.set ?? false,
          url: secretPage(s.get<string>("server.publicUrl"), input.key),
          instructions: "Give the person this link; they type the value there themselves, signed in as an admin.",
        };
      },
    },
  ],
});

/**
 * Both servers' CLI `password-mode everyone`: password sign-in back on after `blocked` (auth spec §4), written straight
 * into the database as `system`, with its activity row. `service` is the compose service to restart.
 */
export async function passwordModeCmd(
  args: string[],
  databaseUrl: string,
  reg: Pick<Registry<unknown>, "schema" | "settings">,
  service: string,
  out: (line: string) => void,
): Promise<number> {
  if (args.join(" ") !== "everyone") {
    out("usage: password-mode everyone   (turns password sign-in back on for everyone)");
    return 1;
  }
  const db = await openDb(databaseUrl, reg.schema, { max: 1, migrations: process.env.CATODI_MIGRATIONS || undefined });
  try {
    const log = createLogger("error", () => {});
    const settings = await createSettings({
      db,
      // "everyone" never seals or opens a secret.
      tokenbox: { seal: () => "", open: () => undefined },
      audit: createAudit({ db }),
      events: createEvents({ db, log }),
      log,
      defs: reg.settings,
    });
    await settings.patch({ "auth.passwordMode": "everyone" }, "system");
    // ponytail: a running server keeps its settings in memory; reload on another process's setting.changed if the
    // restart ever bothers anyone.
    out(`Password sign-in is on for everyone. Restart the server to apply it: docker compose restart ${service}`);
    return 0;
  } finally {
    await db.close();
  }
}
