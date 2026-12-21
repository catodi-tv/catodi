// The OAuth 2.1 wire shapes of core/mcp's authorization server (auth spec §19, W5.4). These are public standards'
// formats (RFC 6749, 7009, 7591, 8414, 9728, the MCP authorization spec, client ID metadata documents), so they keep
// their snake_case names; they are not /api/v1 routes and not in openapi.json. Form bodies are parsed into these.
import { z } from "@hono/zod-openapi";
import { AgentScope } from "./mcp.ts";

/** `scope`: space-separated, every one ours; unknown scopes are dropped, not an error (RFC 6749 §3.3). */
export const scopeList = z.string().max(500);

/** RFC 9728, at /.well-known/oauth-protected-resource (and …/mcp). */
export const ProtectedResource = z.object({
  resource: z.url(),
  authorization_servers: z.array(z.url()).length(1),
  scopes_supported: z.array(AgentScope),
  bearer_methods_supported: z.tuple([z.literal("header")]),
});

/** RFC 8414, at /.well-known/oauth-authorization-server. */
export const AuthorizationServer = z.object({
  issuer: z.url(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  registration_endpoint: z.url(),
  revocation_endpoint: z.url(),
  scopes_supported: z.array(AgentScope),
  response_types_supported: z.tuple([z.literal("code")]),
  grant_types_supported: z.tuple([z.literal("authorization_code"), z.literal("refresh_token")]),
  code_challenge_methods_supported: z.tuple([z.literal("S256")]),
  token_endpoint_auth_methods_supported: z.tuple([z.literal("none")]),
  revocation_endpoint_auth_methods_supported: z.tuple([z.literal("none")]),
  authorization_response_iss_parameter_supported: z.literal(true),
  client_id_metadata_document_supported: z.literal(true),
});

/** A redirect URI we accept: https, or http on a loopback host (any port). Matched exactly afterwards. */
export const redirectUri = z
  .string()
  .max(500)
  .refine((v) => {
    if (/[#\s]/.test(v)) return false;
    try {
      const u = new URL(v);
      if (u.username || u.password) return false;
      if (u.protocol === "https:") return true;
      return u.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(u.hostname);
    } catch {
      return false;
    }
  }, "https, or http on a loopback host, without a fragment");

/** A client ID metadata document (fetched from the https client_id) and a registration request (RFC 7591) alike. */
export const ClientMetadata = z.object({
  client_name: z.string().trim().min(1).max(60).optional(),
  client_uri: z.url().optional(),
  redirect_uris: z.array(redirectUri).min(1).max(5),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.literal("none").default("none"),
  scope: scopeList.optional(),
});

/** A metadata document also names itself: its client_id equals the URL it was fetched from. */
export const ClientIdDocument = ClientMetadata.extend({ client_id: z.url() });

/** RFC 7591 §3.2.1. */
export const Registered = ClientMetadata.extend({ client_id: z.string(), client_id_issued_at: z.int() });

/** GET /oauth/authorize. */
export const AuthorizeQuery = z.object({
  response_type: z.literal("code"),
  client_id: z.string().max(500),
  redirect_uri: z.string().max(500),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal("S256"),
  state: z.string().min(1).max(500),
  scope: scopeList.optional(),
  resource: z.url().optional(),
});

/** POST /oauth/token, one of the two grants. */
export const TokenRequest = z.discriminatedUnion("grant_type", [
  z.object({
    grant_type: z.literal("authorization_code"),
    code: z.string().max(200),
    redirect_uri: z.string().max(500),
    client_id: z.string().max(500),
    code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
    resource: z.url().optional(),
  }),
  z.object({
    grant_type: z.literal("refresh_token"),
    refresh_token: z.string().max(200),
    client_id: z.string().max(500),
    scope: scopeList.optional(),
    resource: z.url().optional(),
  }),
]);

export const TokenResponse = z.object({
  access_token: z.string().startsWith("ctk_a_"),
  token_type: z.literal("Bearer"),
  expires_in: z.literal(3600),
  refresh_token: z.string().startsWith("ctk_r_"),
  scope: z.string(),
});

/** RFC 6749 §5.2 and RFC 7591 §3.2.2. */
export const OAuthError = z.object({
  error: z.enum([
    "invalid_request",
    "invalid_client",
    "invalid_grant",
    "unauthorized_client",
    "unsupported_grant_type",
    "invalid_scope",
    "invalid_redirect_uri",
    "invalid_client_metadata",
    "access_denied",
    "temporarily_unavailable",
  ]),
  error_description: z.string().optional(),
});

/** POST /oauth/revoke (RFC 7009): always 200, whatever the token was. */
export const RevokeRequest = z.object({
  token: z.string().max(200),
  token_type_hint: z.enum(["access_token", "refresh_token"]).optional(),
  client_id: z.string().max(500).optional(),
});
