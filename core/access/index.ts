// Access (spec.md): roles, flags, library sets, agent scope caps and the last-admin guard, read fresh on every call.
import { type Audit, auditModule, defineActivity } from "@catodi/audit";
import { access as contract } from "@catodi/contract";
import { type AgentScope, defineError, defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { type Db, dbModule } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "./schema.ts";
import { roleGrant } from "./schema.ts";

export * from "./schema.ts";

export type Role = z.infer<typeof contract.Role>;
export type AccessRow = z.infer<typeof contract.Access>;

/** What `can` needs to know about the caller: core/identity's Me fits it. */
export type Subject = {
  role: Role;
  flags: z.infer<typeof contract.Flags>;
  libraries: string[] | null;
  profile: { kidsMaxAge: number | null } | null;
};

export type Action = "admin" | "requests.manage" | "request" | "download" | "collections.manage" | "library.read";

/** What the access route needs from core/identity, which needs this module and so cannot be asked for at start. */
export type IdentityHook = {
  /** Throws 401 auth.sign-in-required. */
  requireMe(req: Request): Promise<Subject & { person: { id: string } }>;
  person(id: string): Promise<unknown | undefined>;
};

export type Access = {
  /** Fresh from the database; a person without a row is an enabled viewer with the default flags. */
  get(personId: string): Promise<AccessRow>;
  /** Pure: decides from `me` alone. */
  can(me: Subject, action: Action, resource?: string): boolean;
  /** Throws 403 access.kids-profile or access.forbidden. */
  requireCan(me: Subject, action: Action, resource?: string): void;
  allowedScopes(role: Role, flags: Subject["flags"]): AgentScope[];
  /** With the last-admin guard; writes the activity. `by` is the acting `us_…` or `ag_…`. */
  set(tx: Tx, personId: string, change: AccessRow, by: string): Promise<AccessRow>;
  /** Before core/identity deletes a person; with the last-admin guard. */
  forget(tx: Tx, personId: string): Promise<void>;
  admins(): Promise<string[]>;
  /** core/identity calls this at start; until then the access route answers 501. */
  useIdentity(hook: IdentityHook): void;
};

export const accessErrors = {
  forbidden: defineError({ code: "access.forbidden", status: 403, title: "You may not do this." }),
  kidsProfile: defineError({
    code: "access.kids-profile",
    status: 403,
    title: "Not on a kids profile: switch to a grown-up profile.",
  }),
  lastAdmin: defineError({
    code: "access.last-admin",
    status: 409,
    title: "This is the last enabled admin: make someone else admin first.",
    next: "user_access",
  }),
  self: defineError({ code: "access.self", status: 409, title: "Ask another admin to change your own access." }),
};

export const ACCESS_CHANGED = defineActivity(
  "access.changed",
  z.object({ from: contract.Role, to: contract.Role, disabled: z.boolean() }),
);

export const DEFAULT_FLAGS: Subject["flags"] = {
  request: true,
  autoApprove: false,
  download: true,
  manageCollections: false,
};

/** Implied flags read true: every flag of an admin, a manager's autoApprove. Admins see every library. */
export function effective(row: AccessRow): AccessRow {
  if (row.role === "admin")
    return {
      ...row,
      flags: { request: true, autoApprove: true, download: true, manageCollections: true },
      libraries: null,
    };
  if (row.role === "manager") return { ...row, flags: { ...row.flags, autoApprove: true } };
  return row;
}

const KIDS_REFUSED: Action[] = ["admin", "requests.manage", "request"];

export function can(me: Subject, action: Action, resource?: string): boolean {
  const kids = me.profile?.kidsMaxAge != null;
  if (kids && KIDS_REFUSED.includes(action)) return false;
  const { role, flags, libraries } = effective({
    role: me.role,
    flags: me.flags,
    libraries: me.libraries,
    disabled: false,
  });
  switch (action) {
    case "admin":
      return role === "admin";
    case "requests.manage":
      return role === "manager" || role === "admin";
    case "request":
      return flags.request;
    case "download":
      return flags.download;
    case "collections.manage":
      return flags.manageCollections;
    case "library.read":
      return libraries === null || (resource !== undefined && libraries.includes(resource));
  }
}

export function requireCan(me: Subject, action: Action, resource?: string): void {
  if (can(me, action, resource)) return;
  const kids = me.profile?.kidsMaxAge != null;
  throw new Problem(kids && KIDS_REFUSED.includes(action) ? accessErrors.kidsProfile : accessErrors.forbidden);
}

/**
 * A kids profile changes nothing about the account: no profiles or PINs, no password, no agent tokens, no approvals
 * (an agent token would carry the person's full role past the PIN). No profile selected counts as grown-up.
 */
export function requireGrownUp(me: Pick<Subject, "profile">): void {
  if (me.profile?.kidsMaxAge != null) throw new Problem(accessErrors.kidsProfile);
}

export function allowedScopes(role: Role, flags: Subject["flags"]): AgentScope[] {
  if (role === "admin")
    return ["read", "watch", "requests", "requests.manage", "admin.read", "admin.write", "admin.secrets"];
  const scopes: AgentScope[] = ["read", "watch"];
  if (flags.request) scopes.push("requests");
  if (role === "manager") scopes.push("requests.manage");
  return scopes;
}

const DEFAULT_ROW: AccessRow = { role: "viewer", flags: DEFAULT_FLAGS, libraries: null, disabled: false };
const toRow = (r: typeof roleGrant.$inferSelect): AccessRow => ({
  role: r.role,
  flags: r.flags,
  libraries: r.libraries ?? null,
  disabled: r.disabled,
});
const enabledAdmin = (r: AccessRow) => r.role === "admin" && !r.disabled;

/** The handle plus what the access route reads: the identity hook, once core/identity has set it. */
export type AccessInternal = Access & { identity(): IdentityHook | null };

export function createAccess(deps: { db: Db; audit: Pick<Audit, "record">; now?: () => number }): AccessInternal {
  const { db, audit } = deps;
  const now = deps.now ?? Date.now;
  let identity: IdentityHook | null = null;

  /** Locks every enabled admin row (in ID order, so parallel callers queue instead of deadlocking) and the target. */
  async function lockFor(tx: Tx, personId: string) {
    const admins = await tx.execute<{ person_id: string }>(
      sql`select person_id from role_grant where role = 'admin' and not disabled order by person_id for update`,
    );
    const [row] = await tx.select().from(roleGrant).where(eq(roleGrant.personId, personId)).for("update");
    return { admins: admins.length, old: row ? toRow(row) : DEFAULT_ROW };
  }

  const guard = (admins: number, old: AccessRow, next: AccessRow | null) => {
    if (enabledAdmin(old) && !(next && enabledAdmin(next)) && admins <= 1) throw new Problem(accessErrors.lastAdmin);
  };

  return {
    async get(personId) {
      const [row] = await db.db.select().from(roleGrant).where(eq(roleGrant.personId, personId));
      return effective(row ? toRow(row) : DEFAULT_ROW);
    },
    can,
    requireCan,
    allowedScopes,
    async set(tx, personId, change, by) {
      if (by === personId) throw new Problem(accessErrors.self);
      const { admins, old } = await lockFor(tx, personId);
      guard(admins, old, change);
      const values = { ...change, libraries: change.libraries, updatedAt: new Date(now()) };
      await tx
        .insert(roleGrant)
        .values({ personId, ...values })
        .onConflictDoUpdate({ target: roleGrant.personId, set: values });
      await audit.record(tx, {
        kind: ACCESS_CHANGED,
        actor: by,
        subject: personId,
        params: { from: old.role, to: change.role, disabled: change.disabled },
      });
      return effective(change);
    },
    async forget(tx, personId) {
      const { admins, old } = await lockFor(tx, personId);
      guard(admins, old, null);
      await tx.delete(roleGrant).where(eq(roleGrant.personId, personId));
    },
    async admins() {
      const rows = await db.db
        .select({ id: roleGrant.personId })
        .from(roleGrant)
        .where(and(eq(roleGrant.role, "admin"), eq(roleGrant.disabled, false)));
      return rows.map((r) => r.id);
    },
    useIdentity(hook) {
      identity = hook;
    },
    identity: () => identity,
  };
}

/** The access route, on its own so tests mount it without booting. */
export function mountAccessRoutes(app: OpenAPIHono, access: AccessInternal, db: Db) {
  app.openapi(contract.setUserAccess, async (c) => {
    const id = access.identity();
    if (!id) throw new Problem(kernelErrors.notImplemented, {}, "core/identity has not wired core/access");
    const me = await id.requireMe(c.req.raw);
    requireCan(me, "admin");
    const { us } = c.req.valid("param");
    if (!(await id.person(us))) throw new Problem(kernelErrors.notFound);
    const change = c.req.valid("json");
    const now = await db.db.transaction((tx) => access.set(tx, us, change, me.person.id));
    return c.json(now, 200);
  });
}

// boot runs a module's routes right after its start, so this is always the handle of the server being booted.
let started: AccessInternal | undefined;
let startedDb: Db | undefined;

type AccessIn = AccessRow & { user: string };
/** The person's name for a tier summary; 404 when there is no such person. */
async function named(user: string) {
  const p = (await started?.identity()?.person(user)) as { name: string } | undefined;
  if (!p) throw new Problem(kernelErrors.notFound);
  return p.name;
}

export const accessModule = defineModule<OpenAPIHono, Access>({
  id: "core.access",
  needs: ["core.db", "core.audit"],
  schema,
  errors: Object.values(accessErrors),
  start: (ctx) => {
    startedDb = ctx.need(dbModule);
    started = createAccess({ db: startedDb, audit: ctx.need(auditModule) as Audit });
    return started;
  },
  routes: (app, ctx) => {
    if (started) mountAccessRoutes(app, started, ctx.need(dbModule));
  },
  mcpTools: [
    {
      name: "user_access",
      description:
        "Set a person's role (viewer, manager, admin), flags, libraries, or disable them. Making or unmaking an admin, or making a manager, needs the person's approval in Catodi; disabling someone needs confirmation. The last enabled admin cannot be demoted or disabled.",
      scope: "admin.write",
      input: contract.Access.extend({ user: contract.setUserAccess.request.params.shape.us }),
      covers: ["setUserAccess"],
      // Tiers (auth spec §13): to or from admin and up to manager is Tier 2 (as a manager invite), disabling Tier 1. Your own access is never the tool's.
      tier: async (input: AccessIn, ctx) => {
        if (input.user === ctx.person) throw new Problem(accessErrors.self);
        const name = await named(input.user);
        const old = await (started as AccessInternal).get(input.user);
        if (old.role !== input.role && (old.role === "admin" || input.role !== "viewer"))
          return {
            tier: 2,
            summary:
              old.role === "admin"
                ? `Take admin rights from ${name}.`
                : `Make ${name} ${input.role === "admin" ? "an admin" : "a manager"}.`,
            preview: { user: input.user, from: old.role, to: input.role },
          };
        if (input.disabled && !old.disabled)
          return { tier: 1, summary: `Disable ${name}: every device signs out.`, preview: { user: input.user } };
        return null;
      },
      run: async (input: AccessIn, ctx) => {
        const a = started as AccessInternal;
        if (input.user === ctx.person) throw new Problem(accessErrors.self);
        await named(input.user);
        const { user, ...change } = input;
        return (startedDb as Db).db.transaction((tx) => a.set(tx, user, change, ctx.agent));
      },
    },
  ],
});
