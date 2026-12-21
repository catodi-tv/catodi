// core/mcp in M1 (docs/specs/auth.md §13): agent tokens made on the consent page, and Tier 2 approvals.
import { createRoute, z } from "@hono/zod-openapi";
import { admin, body, id, json, noContent, time, totpCode } from "./common.ts";

// M4 (W5.4): agent tokens also come from OAuth 2.1 consents; the wire endpoints (/oauth/*, /.well-known/*) are RFC
// shapes in ./oauth.ts, the consent page's own calls are below.

export const AgentScope = z
  .enum(["read", "watch", "requests", "requests.manage", "admin.read", "admin.write", "admin.secrets"])
  .openapi("AgentScope");

/** Who an OAuth connection is (auth spec §19): from its client ID metadata document or its registration. */
export const OAuthClientInfo = z
  .object({
    clientId: z.string().openapi({ description: "An https URL (metadata document) or oc_… (registered)." }),
    name: z.string().openapi({ description: "Chosen by whoever made the client: data, never trusted." }),
    verifiedHost: z
      .string()
      .nullable()
      .openapi({ description: "The host of a metadata-document client ID (claude.ai); null: an unverified app." }),
    redirectHost: z.string(),
  })
  .openapi("OAuthClientInfo");

export const AgentToken = z
  .object({
    id: id("ag"),
    personId: id("us"),
    name: z.string(),
    scopes: z.array(AgentScope),
    createdAt: time(),
    expiresAt: time(),
    lastUsedAt: time().nullable(),
    client: z.union([OAuthClientInfo, z.null()]).openapi({
      description: "Set for a connection made through OAuth (auth spec §19); null for a token from the page.",
    }),
  })
  .openapi("AgentToken");

export const Approval = z
  .object({
    id: id("ap"),
    tool: z.string(),
    agentName: z.string().openapi({ description: "The token's name, chosen by a person." }),
    summary: z.string().openapi({ description: "Written by the server, never by the agent." }),
    preview: z.record(z.string(), z.unknown()),
    state: z.enum(["pending", "approved", "denied", "used", "expired"]),
    expiresAt: time(),
    result: z.unknown().optional().openapi({
      description: "What only the person may see (a recovery or manager invite link), once, after Approve.",
    }),
  })
  .openapi("Approval");

const tags = ["agents"];
const ap = z.object({ ap: id("ap") });

export const listAgentTokens = createRoute({
  method: "get",
  path: "/api/v1/agent-tokens",
  operationId: "listAgentTokens",
  tags,
  ...admin,
  summary: "Your agent tokens; admins see everyone's with all=true",
  request: { query: z.object({ all: z.stringbool().default(false) }) },
  responses: { 200: json(z.object({ items: z.array(AgentToken) }), "Agent tokens, newest first.") },
});

export const createAgentToken = createRoute({
  method: "post",
  path: "/api/v1/agent-tokens",
  operationId: "createAgentToken",
  tags,
  summary: "Make an agent token on the consent page (step-up); scopes are capped by your role",
  request: {
    body: body(
      z.object({
        name: z.string().trim().min(1).max(40),
        scopes: z.array(AgentScope).min(1),
        expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365)]),
        totpCode: totpCode(),
      }),
    ),
  },
  responses: {
    201: json(
      z.object({ token: z.string().openapi({ description: "ctk_a_…, shown once." }), agentToken: AgentToken }),
      "The token.",
    ),
  },
});

export const revokeAgentToken = createRoute({
  method: "delete",
  path: "/api/v1/agent-tokens/{ag}",
  operationId: "revokeAgentToken",
  tags,
  ...admin,
  summary: "Revoke an agent token (yours, or anyone's as an admin)",
  request: { params: z.object({ ag: id("ag") }) },
  responses: noContent("Revoked."),
});

export const getApproval = createRoute({
  method: "get",
  path: "/api/v1/approvals/{ap}",
  operationId: "getApproval",
  tags,
  summary: "An action an agent asks you to approve",
  request: { params: ap },
  responses: { 200: json(Approval, "The approval.") },
});

export const approveApproval = createRoute({
  method: "post",
  path: "/api/v1/approvals/{ap}/approve",
  operationId: "approveApproval",
  tags,
  summary: "Approve it (step-up); the agent's next identical call runs it once",
  request: { params: ap, body: body(z.object({ totpCode: totpCode() })) },
  responses: { 200: json(Approval, "Approved, with any result meant only for you.") },
});

export const denyApproval = createRoute({
  method: "post",
  path: "/api/v1/approvals/{ap}/deny",
  operationId: "denyApproval",
  tags,
  summary: "Deny it; final",
  request: { params: ap },
  responses: { 200: json(Approval, "Denied.") },
});

// --- OAuth consent page (auth spec §19; W5.4 mounts these) -------------------------------------------------------

export const Consent = z
  .object({
    client: OAuthClientInfo,
    person: z.string().openapi({ description: "Who is signed in: the grant will act as this person." }),
    scopes: z.array(
      z.object({
        scope: AgentScope,
        ticked: z
          .boolean()
          .openapi({ description: "Preselected: asked for and allowed; never admin.write or admin.secrets." }),
      }),
    ),
    secondFactor: z.enum(["none", "totp", "unavailable"]).openapi({
      description:
        "What ticking admin.write or admin.secrets needs: totp (a code), unavailable (turn TOTP on first). none: no admin scope offered.",
    }),
    expiresAt: time(),
  })
  .openapi("Consent");

const cs = z.object({ cs: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });

export const getConsent = createRoute({
  method: "get",
  path: "/api/v1/oauth/consents/{cs}",
  operationId: "getConsent",
  tags,
  summary: "What a waiting OAuth authorization asks for; binds it to the signed-in person on first look",
  request: { params: cs },
  responses: { 200: json(Consent, "The request.") },
});

export const approveConsent = createRoute({
  method: "post",
  path: "/api/v1/oauth/consents/{cs}/approve",
  operationId: "approveConsent",
  tags,
  summary: "Approve (step-up): stored scopes = ticked ∩ asked ∩ allowed by your role; answers where to go next",
  request: {
    params: cs,
    body: body(
      z.object({
        scopes: z.array(AgentScope).min(1),
        name: z.string().trim().min(1).max(40),
        totpCode: totpCode(),
      }),
    ),
  },
  responses: {
    200: json(z.object({ redirectUrl: z.string() }), "The client's redirect URI with code, state and iss."),
  },
});

export const denyConsent = createRoute({
  method: "post",
  path: "/api/v1/oauth/consents/{cs}/deny",
  operationId: "denyConsent",
  tags,
  summary: "Refuse; answers the client's redirect URI with error=access_denied",
  request: { params: cs },
  responses: { 200: json(z.object({ redirectUrl: z.string() }), "Where to go next.") },
});
