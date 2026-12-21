// The consent page's agent token routes and the approval page's routes (packages/contract/core/mcp.ts).
import { type Access, requireGrownUp } from "@catodi/access";
import { mcp as contract } from "@catodi/contract";
import { type IdentityCore, type Me, requireUnlocked } from "@catodi/identity";
import { Problem } from "@catodi/kernel";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { clientInfo, type OAuthClient } from "./oauth/oauth.ts";
import type { AgentToken, McpStore } from "./tokens.ts";
import { mcpErrors } from "./tokens.ts";

/** The wire shape: times as RFC 3339, never a hash; `client` for an OAuth grant (its client, when still known). */
export const tokenOut = (t: AgentToken, clients: Map<string, OAuthClient> = new Map()) => {
  const c = t.clientId ? clients.get(t.clientId) : undefined;
  return { ...tokenFields(t), client: c ? clientInfo(c) : null };
};
const tokenFields = (t: AgentToken) => ({
  id: t.id,
  personId: t.personId,
  name: t.name,
  scopes: t.scopes,
  createdAt: t.createdAt.toISOString(),
  expiresAt: t.expiresAt.toISOString(),
  lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
});

/** Control and direction-mark characters out, as for device names: the approval page shows the name. */
const UNSAFE = /[\p{Cc}\p{Cf}]/gu;
export const tokenName = (s: string) => s.replace(UNSAFE, "").trim().slice(0, 40) || "Agent";

/** Granting agent scopes (page token or consent): admin scopes need the second factor, anything else a step-up. */
export async function confirmGrant(
  identity: Pick<IdentityCore, "stepUp" | "secondFactor">,
  me: Me,
  scopes: readonly string[],
  totpCode?: string,
) {
  // A locked (shared demo) account grants no agent anything (ADMIN-25).
  requireUnlocked(me);
  // Stronger than the step-up, which would spend the same code first, so it takes the step-up's place (auth §13).
  if (scopes.some((s) => s === "admin.write" || s === "admin.secrets"))
    await identity.secondFactor(me, scopes, totpCode);
  else await identity.stepUp(me, { totpCode });
}

export function mountMcpRoutes(
  app: OpenAPIHono,
  deps: {
    store: McpStore;
    identity: Pick<IdentityCore, "requireMe" | "stepUp" | "secondFactor">;
    access: Pick<Access, "requireCan">;
  },
) {
  const { store, identity, access } = deps;
  const me = (req: Request) => identity.requireMe(req);

  app.openapi(contract.listAgentTokens, async (c) => {
    const m = await me(c.req.raw);
    const all = c.req.valid("query").all;
    if (all) access.requireCan(m, "admin");
    const items = await store.list(all ? null : m.person.id);
    const clients = await store.clients(items);
    return c.json({ items: items.map((t) => tokenOut(t, clients)) }, 200);
  });

  app.openapi(contract.createAgentToken, async (c) => {
    const m = await me(c.req.raw);
    requireGrownUp(m);
    const { totpCode, name, ...ask } = c.req.valid("json");
    await confirmGrant(identity, m, ask.scopes, totpCode);
    const made = await store.create(m.person.id, { ...ask, name: tokenName(name) }, m.person.id);
    return c.json({ token: made.token, agentToken: tokenOut(made.agentToken) }, 201);
  });

  app.openapi(contract.revokeAgentToken, async (c) => {
    const m = await me(c.req.raw);
    const t = await store.get(c.req.valid("param").ag);
    if (!t) throw new Problem(mcpErrors.tokenNotFound);
    if (t.personId !== m.person.id) access.requireCan(m, "admin");
    await store.revoke(t.id, m.person.id);
    return c.body(null, 204);
  });

  app.openapi(contract.getApproval, async (c) => {
    const m = await me(c.req.raw);
    return c.json(await store.approvals.view(c.req.valid("param").ap, m.person.id), 200);
  });

  app.openapi(contract.approveApproval, async (c) => {
    const m = await me(c.req.raw);
    requireGrownUp(m);
    requireUnlocked(m);
    await identity.stepUp(m, { totpCode: c.req.valid("json").totpCode });
    return c.json(await store.approvals.decide(c.req.valid("param").ap, m.person.id, "approved"), 200);
  });

  app.openapi(contract.denyApproval, async (c) => {
    const m = await me(c.req.raw);
    return c.json(await store.approvals.decide(c.req.valid("param").ap, m.person.id, "denied"), 200);
  });
}
