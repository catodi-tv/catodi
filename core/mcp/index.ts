// MCP (spec.md): `/mcp` for agents, agent tokens made on the consent page, Tier 1 confirmations and Tier 2 approvals.
import { accessModule } from "@catodi/access";
import { auditModule } from "@catodi/audit";
import { identityModule } from "@catodi/identity";
import { idPattern } from "@catodi/ids";
import { defineModule, type McpApp, type McpTool, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { settingsModule } from "@catodi/settings";
import { tokenboxModule } from "@catodi/tokenbox";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { createOAuth, type OAuth, oauthErrors } from "./oauth/oauth.ts";
import { mountOAuthRoutes } from "./oauth/routes.ts";
import { mountMcpRoutes, tokenOut } from "./routes.ts";
import * as schema from "./schema.ts";
import { mcpHandler } from "./server.ts";
import { createMcpStore, type McpStore, mcpErrors } from "./tokens.ts";

export * from "./oauth/fetch.ts";
export * from "./oauth/oauth.ts";
export * from "./oauth/routes.ts";
export * from "./routes.ts";
export * from "./schema.ts";
export * from "./server.ts";
export * from "./tokens.ts";

export type Mcp = {
  store: McpStore;
  oauth: OAuth;
  /** The `/mcp` handler; the composition root passes the registry's tools and its own name and version. */
  handler(opts: {
    tools: Map<string, McpTool>;
    server: { name: string; version: string };
    app: McpApp;
  }): (req: Request) => Promise<Response>;
};

// boot runs a module's routes right after its start, so this is always the store of the server being booted.
let started: McpStore | undefined;
let startedOAuth: OAuth | undefined;
const store = () => {
  if (!started) throw new Error("core.mcp has not started");
  return started;
};
const oauthOf = () => {
  if (!startedOAuth) throw new Error("core.mcp has not started");
  return startedOAuth;
};

const agentId = z.string().regex(idPattern("ag"));

export const mcpModule = defineModule<OpenAPIHono, Mcp>({
  id: "core.mcp",
  needs: ["core.db", "core.identity", "core.access", "core.audit", "core.tokenbox", "core.settings"],
  schema,
  errors: [...Object.values(mcpErrors), ...Object.values(oauthErrors)],
  jobs: {
    "mcp.prune": {
      everyMs: 24 * 3600_000,
      run: async () => {
        await store().prune();
        await oauthOf().prune();
      },
    },
  },
  start: (ctx) => {
    const audit = ctx.need(auditModule);
    const settings = ctx.need(settingsModule);
    started = createMcpStore({
      db: ctx.need(dbModule),
      access: ctx.need(accessModule),
      audit,
      tokenbox: ctx.need(tokenboxModule),
    });
    const s = started;
    const publicUrl = () => settings.get<string>("server.publicUrl");
    startedOAuth = createOAuth({ db: ctx.need(dbModule), audit, tokens: s, publicUrl, log: ctx.log });
    audit.namesWith("ag", (ids) => s.names(ids));
    return {
      store: s,
      oauth: startedOAuth,
      handler: ({ tools, server, app }) =>
        mcpHandler({
          tools,
          app,
          tokens: s,
          approvals: s.approvals,
          publicUrl,
          log: ctx.log,
          server,
        }),
    };
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const access = ctx.need(accessModule);
    mountMcpRoutes(app, { store: store(), identity, access });
    mountOAuthRoutes(app, { oauth: oauthOf(), identity, access });
  },
  mcpTools: [
    {
      name: "agent_connections",
      description:
        "Every agent token and OAuth connection in the household (whose, name, client, scopes, expiry, last use). revoke ends one; another person's or your own needs confirmation. New tokens are made by a person on Catodi's Agents page, never here.",
      scope: "admin.write",
      input: z.discriminatedUnion("action", [
        z.object({ action: z.literal("list") }),
        z.object({ action: z.literal("revoke"), token: agentId }),
      ]),
      covers: ["listAgentTokens", "revokeAgentToken"],
      tier: async (input: { action: string; token?: string }, ctx) => {
        if (input.action !== "revoke" || !input.token) return null;
        const t = await store().get(input.token);
        if (!t) throw new Problem(mcpErrors.tokenNotFound);
        if (t.id === ctx.agent)
          return { tier: 1, summary: `Revoke "${t.name}", the token this agent is using: it loses access at once.` };
        if (t.personId !== ctx.person)
          return { tier: 1, summary: `Revoke another person's agent token "${t.name}".`, preview: tokenOut(t) };
        return null;
      },
      run: async (input: { action: string; token?: string }, ctx) => {
        if (input.action === "list") {
          const items = await store().list(null);
          const clients = await store().clients(items);
          return { items: items.map((t) => tokenOut(t, clients)) };
        }
        if (!(await store().revoke(input.token ?? "", ctx.agent))) throw new Problem(mcpErrors.tokenNotFound);
        return { revoked: input.token };
      },
    },
  ],
});
