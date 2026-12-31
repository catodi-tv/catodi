// Agent tokens and Tier 2 approvals in Postgres (docs/specs/auth.md §13, spec.md). A token (`ctk_a_…`) is shown once;
// only its SHA-256 is kept. Its owner's access is read fresh on every use: a token whose scopes the owner's role no
// longer allows, or whose owner is disabled, is revoked the moment it is seen.
import type { Access } from "@catodi/access";
import { type Audit, defineActivity } from "@catodi/audit";
import { hashSecret, newId, newSecret, parseSecret } from "@catodi/ids";
import { type AgentScope, defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tokenbox } from "@catodi/tokenbox";
import { and, desc, eq, gt, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import { agentToken, approval, oauthClient } from "./schema.ts";

const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
/** A pending approval waits this long for a decision; an approved one this long for the agent's call (auth spec §13). */
export const APPROVAL_MS = 10 * MINUTE;
/** `admin.write` and `admin.secrets` last at most this long (auth spec §13). */
export const POWER_DAYS = 90;
export const POWER: AgentScope[] = ["admin.write", "admin.secrets"];

export const mcpErrors = {
  tokenInvalid: defineError({
    code: "mcp.token-invalid",
    status: 401,
    title: "This endpoint needs a valid agent token (Authorization: Bearer ctk_a_…).",
  }),
  scopeMissing: defineError({
    code: "mcp.scope-missing",
    status: 403,
    title: "The agent token does not have the scope this tool needs.",
  }),
  originRefused: defineError({
    code: "mcp.origin-refused",
    status: 403,
    title: "Requests from another web origin are refused.",
  }),
  scopesNotAllowed: defineError({
    code: "mcp.scopes-not-allowed",
    status: 403,
    title: "Your role allows none of the scopes asked for.",
  }),
  tokenNotFound: defineError({
    code: "mcp.agent-token-not-found",
    status: 404,
    title: "There is no such agent token.",
  }),
  confirmationInvalid: defineError({
    code: "mcp.confirmation-invalid",
    status: 409,
    title:
      "The confirm token is unknown, used, expired, or was made for other arguments or files that changed since: call again without it for a new one.",
  }),
  approvalNotFound: defineError({ code: "mcp.approval-not-found", status: 404, title: "There is no such approval." }),
  unknownId: defineError({
    code: "mcp.unknown-id",
    status: 404,
    title: "There is nothing with this ID: take IDs from the tool named in next.",
  }),
  approvalInvalid: defineError({
    code: "mcp.approval-invalid",
    status: 409,
    title: "This approval was made for another agent, tool or arguments: repeat the identical call.",
  }),
  approvalPending: defineError({
    code: "mcp.approval-pending",
    status: 409,
    title: "The person has not decided yet: wait, then repeat the identical call with the same approvalId.",
  }),
  approvalDenied: defineError({ code: "mcp.approval-denied", status: 403, title: "The person denied this action." }),
  approvalExpired: defineError({
    code: "mcp.approval-expired",
    status: 410,
    title: "The approval expired or was used: call again without approvalId to ask again.",
  }),
};

export const mcpActivities = {
  tokenCreated: defineActivity("agent-token.created", z.object({ days: z.number() })),
  tokenRevoked: defineActivity(
    "agent-token.revoked",
    z.object({ why: z.enum(["revoked", "access-changed", "refresh-reuse"]) }),
  ),
  approvalDecided: defineActivity("approval.decided", z.object({ decision: z.enum(["approved", "denied"]) })),
};

type RevokeWhy = "revoked" | "access-changed" | "refresh-reuse";
export type AgentToken = Omit<typeof agentToken.$inferSelect, "scopes"> & { scopes: AgentScope[] };
export type ApprovalRow = typeof approval.$inferSelect;
export type ApprovalState = ApprovalRow["state"] | "expired";
/** The approval as its page shows it (packages/contract Approval). */
export type ApprovalView = {
  id: string;
  tool: string;
  agentName: string;
  summary: string;
  preview: Record<string, unknown>;
  state: ApprovalState;
  expiresAt: string;
  result?: unknown;
};

export type McpStoreDeps = {
  db: Db;
  access: Pick<Access, "get" | "allowedScopes">;
  audit: Pick<Audit, "record">;
  tokenbox: Pick<Tokenbox, "seal" | "open">;
  now?: () => number;
};

export function createMcpStore(deps: McpStoreDeps) {
  const { db, access, audit, tokenbox } = deps;
  const now = deps.now ?? Date.now;
  const at = () => new Date(now());
  const tok = (r: typeof agentToken.$inferSelect) => r as AgentToken;

  async function revokeRows(ids: string[], by: string, why: RevokeWhy) {
    if (!ids.length) return;
    await db.db.transaction(async (tx) => {
      const gone = await tx.delete(agentToken).where(inArray(agentToken.id, ids)).returning({ id: agentToken.id });
      for (const g of gone)
        await audit.record(tx, { kind: mcpActivities.tokenRevoked, actor: by, subject: g.id, params: { why } });
    });
  }

  /** Drops expired rows and revokes those whose owner's access no longer allows them; returns the rest. */
  async function settle(rows: AgentToken[]): Promise<AgentToken[]> {
    const live = rows.filter((r) => r.expiresAt.getTime() > now());
    const allowed = new Map<string, AgentScope[] | null>();
    for (const personId of new Set(live.map((r) => r.personId))) {
      const a = await access.get(personId);
      allowed.set(personId, a.disabled ? null : access.allowedScopes(a.role, a.flags));
    }
    const ok = (r: AgentToken) => {
      const scopes = allowed.get(r.personId);
      return !!scopes && r.scopes.every((s) => scopes.includes(s));
    };
    await revokeRows(
      live.filter((r) => !ok(r)).map((r) => r.id),
      "system",
      "access-changed",
    );
    return live.filter(ok);
  }

  const view = (r: ApprovalRow, agentName: string, result?: unknown): ApprovalView => ({
    id: r.id,
    tool: r.tool,
    agentName,
    summary: r.summary,
    preview: r.preview as Record<string, unknown>,
    state: stateOf(r),
    expiresAt: r.expiresAt.toISOString(),
    ...(result === undefined ? {} : { result }),
  });
  const stateOf = (r: ApprovalRow): ApprovalState =>
    (r.state === "pending" || r.state === "approved") && r.expiresAt.getTime() <= now() ? "expired" : r.state;

  /** The approval with its token's owner and name; undefined unless `personId` owns the token. */
  async function owned(ap: string, personId: string) {
    const [row] = await db.db
      .select({ a: approval, name: agentToken.name })
      .from(approval)
      .innerJoin(agentToken, eq(approval.agentTokenId, agentToken.id))
      .where(and(eq(approval.id, ap), eq(agentToken.personId, personId)));
    if (!row) throw new Problem(mcpErrors.approvalNotFound);
    return row;
  }

  return {
    /** Scopes are capped by the owner's role now (stored = asked ∩ allowed); the token is returned once. */
    async create(personId: string, ask: { name: string; scopes: AgentScope[]; expiresInDays: number }, by: string) {
      const a = await access.get(personId);
      const allowed = a.disabled ? [] : access.allowedScopes(a.role, a.flags);
      const scopes = [...new Set(ask.scopes)].filter((s) => allowed.includes(s));
      if (!scopes.length) throw new Problem(mcpErrors.scopesNotAllowed, { allowed });
      const days = scopes.some((s) => POWER.includes(s)) ? Math.min(ask.expiresInDays, POWER_DAYS) : ask.expiresInDays;
      const token = newSecret("a");
      const row: AgentToken = {
        id: newId("ag", now()),
        personId,
        name: ask.name,
        tokenHash: hashSecret(token),
        scopes,
        createdAt: at(),
        expiresAt: new Date(now() + days * DAY),
        lastUsedAt: null,
        clientId: null,
        accessUntil: null,
        refreshHash: null,
        refreshPrevHash: null,
        refreshedAt: null,
      };
      await db.db.transaction(async (tx) => {
        await tx.insert(agentToken).values(row);
        await audit.record(tx, { kind: mcpActivities.tokenCreated, actor: by, subject: row.id, params: { days } });
      });
      return { token, agentToken: row };
    },

    /** Newest first; one person's, or everyone's with null. */
    async list(personId: string | null): Promise<AgentToken[]> {
      const rows = await db.db
        .select()
        .from(agentToken)
        .where(personId ? eq(agentToken.personId, personId) : undefined)
        .orderBy(desc(agentToken.createdAt));
      return settle(rows.map(tok));
    },

    /** The OAuth clients of these tokens' grants, by client ID. */
    async clients(rows: AgentToken[]) {
      const ids = [...new Set(rows.flatMap((r) => (r.clientId ? [r.clientId] : [])))];
      const found = ids.length ? await db.db.select().from(oauthClient).where(inArray(oauthClient.clientId, ids)) : [];
      return new Map(found.map((c) => [c.clientId, c]));
    },

    async get(id: string): Promise<AgentToken | undefined> {
      const [row] = await db.db.select().from(agentToken).where(eq(agentToken.id, id));
      return row ? (await settle([tok(row)]))[0] : undefined;
    },

    /** False when there was no such token. */
    async revoke(id: string, by: string, why: RevokeWhy = "revoked"): Promise<boolean> {
      const [row] = await db.db.select({ id: agentToken.id }).from(agentToken).where(eq(agentToken.id, id));
      if (!row) return false;
      await revokeRows([id], by, why);
      return true;
    },

    /** The live token for a bearer value, or undefined. Touches `lastUsedAt` at most once a minute. */
    async find(token: string): Promise<AgentToken | undefined> {
      if (parseSecret(token) !== "a") return undefined;
      const [row] = await db.db
        .select()
        .from(agentToken)
        .where(eq(agentToken.tokenHash, hashSecret(token)));
      const live = row && (await settle([tok(row)]))[0];
      // A grant's access token lives an hour; the grant itself until `expiresAt` (auth spec §19).
      if (!live || (live.accessUntil && live.accessUntil.getTime() <= now())) return undefined;
      if (!live.lastUsedAt || live.lastUsedAt.getTime() <= now() - MINUTE) {
        live.lastUsedAt = at();
        await db.db.update(agentToken).set({ lastUsedAt: live.lastUsedAt }).where(eq(agentToken.id, live.id));
      }
      return live;
    },

    /** Daily: expired tokens, tokens their owner may no longer hold, and approvals older than a day. */
    async prune() {
      await db.db.delete(agentToken).where(lt(agentToken.expiresAt, at()));
      await settle((await db.db.select().from(agentToken)).map(tok));
      await db.db.delete(approval).where(lt(approval.createdAt, new Date(now() - DAY)));
    },

    approvals: {
      async ask(agentId: string, tool: string, argsHash: string, summary: string, preview: Record<string, unknown>) {
        const row = {
          id: newId("ap", now()),
          agentTokenId: agentId,
          tool,
          argsHash,
          summary,
          preview,
          createdAt: at(),
          expiresAt: new Date(now() + APPROVAL_MS),
        };
        await db.db.insert(approval).values(row);
        return row;
      },

      /** Turns an approved approval for exactly this call into `used`, once; throws for every other state. */
      async claim(ap: string, agentId: string, tool: string, argsHash: string) {
        const [row] = await db.db.select().from(approval).where(eq(approval.id, ap));
        if (!row || row.agentTokenId !== agentId) throw new Problem(mcpErrors.approvalNotFound);
        if (row.tool !== tool || row.argsHash !== argsHash) throw new Problem(mcpErrors.approvalInvalid);
        const state = stateOf(row);
        if (state === "pending") throw new Problem(mcpErrors.approvalPending, { approvalId: ap });
        if (state === "denied") throw new Problem(mcpErrors.approvalDenied);
        const [won] = await db.db
          .update(approval)
          .set({ state: "used" })
          .where(and(eq(approval.id, ap), eq(approval.state, "approved"), gt(approval.expiresAt, at())))
          .returning({ id: approval.id });
        if (!won) throw new Problem(mcpErrors.approvalExpired);
      },

      /** Keeps a result for the approver's page only, sealed; it is shown once. */
      async keep(ap: string, value: unknown) {
        const sealed = tokenbox.seal(JSON.stringify(value ?? null), ap);
        await db.db.update(approval).set({ sealedResult: sealed }).where(eq(approval.id, ap));
      },

      /** For the token's owner only; a kept result is in it once, then deleted. */
      async view(ap: string, personId: string): Promise<ApprovalView> {
        const { a, name } = await owned(ap, personId);
        if (!a.sealedResult) return view(a, name);
        const [taken] = await db.db
          .update(approval)
          .set({ sealedResult: null })
          .where(and(eq(approval.id, ap), eq(approval.sealedResult, a.sealedResult)))
          .returning({ id: approval.id });
        const plain = taken ? tokenbox.open(a.sealedResult, ap) : undefined;
        return view(a, name, plain === undefined ? undefined : JSON.parse(plain));
      },

      /** Approve or deny a pending, unexpired approval; the owner of the token only (step-up is the route's). */
      async decide(ap: string, personId: string, decision: "approved" | "denied"): Promise<ApprovalView> {
        const { a, name } = await owned(ap, personId);
        if (stateOf(a) !== "pending") throw new Problem(mcpErrors.approvalExpired, { state: stateOf(a) });
        const decided = await db.db.transaction(async (tx) => {
          const [row] = await tx
            .update(approval)
            .set({
              state: decision,
              decidedAt: at(),
              ...(decision === "approved" ? { expiresAt: new Date(now() + APPROVAL_MS) } : {}),
            })
            .where(and(eq(approval.id, ap), eq(approval.state, "pending"), gt(approval.expiresAt, at())))
            .returning();
          if (!row) throw new Problem(mcpErrors.approvalExpired);
          await audit.record(tx, {
            kind: mcpActivities.approvalDecided,
            actor: personId,
            subject: ap,
            params: { decision },
          });
          return row;
        });
        return view(decided, name);
      },
    },

    /** Names for `ag_…` IDs in the activity log. */
    async names(ids: string[]) {
      const rows = ids.length
        ? await db.db
            .select({ id: agentToken.id, name: agentToken.name })
            .from(agentToken)
            .where(inArray(agentToken.id, ids))
        : [];
      return new Map(rows.map((r) => [r.id, r.name]));
    },
  };
}

export type McpStore = ReturnType<typeof createMcpStore>;
