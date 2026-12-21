// Catodi as its own OAuth 2.1 authorization server for remote MCP clients (auth spec §19; RFC 6749, 7009, 7591, 8414,
// 8707, 9700, 9728, the MCP authorization spec, client ID metadata documents). A grant is an `agent_token` row with
// `client_id` set, so /mcp, scopes, the fresh access check, tiers and revocation work as for a page token.
// Consents and codes live in memory: one server process, and both last minutes.
import { createHash, randomBytes } from "node:crypto";
import type { Audit } from "@catodi/audit";
import type { oauth } from "@catodi/contract";
import { identityErrors } from "@catodi/identity";
import { hashSecret, newId, newSecret, parseSecret } from "@catodi/ids";
import { AGENT_SCOPES, type AgentScope, defineError, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { z } from "zod";
import { agentToken, oauthClient } from "../schema.ts";
import { DAY, type McpStore, mcpActivities, POWER } from "../tokens.ts";
import { type ClientDocument, FetchRefused, fetchClientDocument, isDocumentId } from "./fetch.ts";

const MINUTE = 60_000;
export const CONSENT_MS = 10 * MINUTE;
export const CODE_MS = 60_000;
export const ACCESS_MS = 3600_000;
/** Consents waiting at once; beyond it the oldest goes, so an unauthenticated flood cannot grow memory. */
export const MAX_CONSENTS = 1000;
/** Registered clients that never completed a grant (auth spec §12); beyond it registration waits for mcp.prune. */
export const MAX_UNUSED_CLIENTS = 1000;
/** A grant ends this long after its last refresh, and at the latest a year (90 days with admin scopes) after consent. */
const IDLE_DAYS = 30;
const LIFE_DAYS = 365;
const POWER_DAYS = 90;
const DOC_FRESH_MS = DAY;
/** A failed refresh keeps the cached document for another day. */
const DOC_STALE_MS = 2 * DAY;
const DEFAULT_SCOPES: AgentScope[] = ["read", "watch"];

export const oauthErrors = {
  consentNotFound: defineError({
    code: "oauth.consent-not-found",
    status: 404,
    title: "This connection request expired, was answered, or belongs to someone else: start it again in the app.",
  }),
};

export type OAuthClient = typeof oauthClient.$inferSelect;
type ErrorCode = z.infer<typeof oauth.OAuthError>["error"];
/** An RFC 6749 error answer of the token or registration endpoint. */
export class OAuthFail extends Error {
  constructor(
    readonly error: ErrorCode,
    readonly description?: string,
  ) {
    super(error);
  }
}

type Consent = {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
  scopes: AgentScope[];
  personId?: string;
  expires: number;
};
type Code = Omit<Consent, "personId" | "state"> & {
  personId: string;
  name: string;
  expires: number;
  /** Set once the code was exchanged: a second use revokes this grant. */
  grant?: string;
};

/** Who a connection is, as the consent page and the lists show it (packages/contract OAuthClientInfo). */
export const clientInfo = (c: OAuthClient, redirectUri = c.redirectUris[0] ?? "") => ({
  clientId: c.clientId,
  name: c.name,
  verifiedHost: c.kind === "document" ? new URL(c.clientId).host : null,
  redirectHost: URL.canParse(redirectUri) ? new URL(redirectUri).host : "",
});

/** Ours, in our order; unknown ones dropped (RFC 6749 §3.3). */
export const parseScopes = (s: string | undefined): AgentScope[] => {
  const asked = new Set((s ?? "").split(" "));
  return AGENT_SCOPES.filter((x) => asked.has(x));
};

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
const secret256 = () => randomBytes(32).toString("base64url");

/** Equal, or for an http loopback URI equal but for the port (RFC 8252 §7.3). */
export function sameRedirect(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  if (!URL.canParse(registered) || !URL.canParse(asked)) return false;
  const a = new URL(registered);
  const b = new URL(asked);
  if (a.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(a.hostname)) return false;
  a.port = "";
  b.port = "";
  return a.href === b.href;
}

export type OAuthDeps = {
  db: Db;
  audit: Pick<Audit, "record">;
  tokens: Pick<McpStore, "get" | "revoke">;
  publicUrl: () => string;
  log: Logger;
  fetchDocument?: (clientId: string) => Promise<ClientDocument>;
  now?: () => number;
};

export function createOAuth(deps: OAuthDeps) {
  const { db, audit, tokens, log } = deps;
  const now = deps.now ?? Date.now;
  const fetchDocument = deps.fetchDocument ?? ((id: string) => fetchClientDocument(id));
  // shortcut: consents and codes live in this process, lost on restart; move them to the db for several processes.
  const consents = new Map<string, Consent>();
  const codes = new Map<string, Code>();
  const sweep = () => {
    for (const [k, c] of consents) if (c.expires <= now()) consents.delete(k);
    // A spent code is kept a little longer, so its reuse still finds the grant to revoke.
    for (const [k, c] of codes) if (c.expires + CONSENT_MS <= now()) codes.delete(k);
  };

  /** The client, fetching or refreshing a metadata document as needed; undefined when unknown or unfetchable. */
  async function client(clientId: string): Promise<OAuthClient | undefined> {
    const [row] = await db.db.select().from(oauthClient).where(eq(oauthClient.clientId, clientId));
    if (!isDocumentId(clientId)) return row?.kind === "registered" ? row : undefined;
    if (row && now() - row.createdAt.getTime() < DOC_FRESH_MS) return row;
    try {
      const doc = await fetchDocument(clientId);
      const fresh = {
        clientId,
        name: doc.client_name ?? new URL(clientId).host,
        redirectUris: doc.redirect_uris,
        kind: "document" as const,
        createdAt: new Date(now()),
      };
      await db.db.insert(oauthClient).values(fresh).onConflictDoUpdate({ target: oauthClient.clientId, set: fresh });
      return { lastGrantAt: row?.lastGrantAt ?? null, ...fresh };
    } catch (err) {
      log("warn", "OAuth client document refused", {
        clientId,
        why: err instanceof FetchRefused ? err.message : String(err),
      });
      return row && now() - row.createdAt.getTime() < DOC_STALE_MS ? row : undefined;
    }
  }

  /** Where the browser goes back to the client: the redirect URI with our parameters and `iss` (RFC 9207). */
  function back(redirectUri: string, params: Record<string, string>) {
    const u = new URL(redirectUri);
    for (const [k, v] of Object.entries({ ...params, iss: deps.publicUrl() })) u.searchParams.set(k, v);
    return u.href;
  }

  const live = (cs: string, personId: string) => {
    sweep();
    const c = consents.get(cs);
    if (!c || (c.personId && c.personId !== personId)) throw new Problem(oauthErrors.consentNotFound);
    c.personId = personId;
    return c;
  };

  /** The grant's end: 30 days after now, never past its life from consent. */
  const endOf = (createdAt: number, scopes: AgentScope[]) =>
    new Date(
      Math.min(
        now() + IDLE_DAYS * DAY,
        createdAt + (scopes.some((s) => POWER.includes(s)) ? POWER_DAYS : LIFE_DAYS) * DAY,
      ),
    );

  const answer = (access: string, refresh: string, scopes: AgentScope[]) => ({
    access_token: access,
    token_type: "Bearer" as const,
    expires_in: 3600 as const,
    refresh_token: refresh,
    scope: scopes.join(" "),
  });

  return {
    client,

    /** RFC 9728 and RFC 8414; undefined while `server.publicUrl` is empty (never from a Host header). */
    metadata() {
      const base = deps.publicUrl();
      if (!base) return undefined;
      return {
        resource: {
          resource: `${base}/mcp`,
          authorization_servers: [base],
          scopes_supported: [...AGENT_SCOPES],
          bearer_methods_supported: ["header"] as ["header"],
        },
        server: {
          issuer: base,
          authorization_endpoint: `${base}/oauth/authorize`,
          token_endpoint: `${base}/oauth/token`,
          registration_endpoint: `${base}/oauth/register`,
          revocation_endpoint: `${base}/oauth/revoke`,
          scopes_supported: [...AGENT_SCOPES],
          response_types_supported: ["code"] as ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"] as ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"] as ["S256"],
          token_endpoint_auth_methods_supported: ["none"] as ["none"],
          revocation_endpoint_auth_methods_supported: ["none"] as ["none"],
          authorization_response_iss_parameter_supported: true as const,
          client_id_metadata_document_supported: true as const,
        },
      };
    },

    /** RFC 7591: public clients only. */
    async register(meta: z.infer<typeof oauth.ClientMetadata>) {
      const [unused] = await db.db
        .select({ n: sql<number>`count(*)::int` })
        .from(oauthClient)
        .where(and(eq(oauthClient.kind, "registered"), isNull(oauthClient.lastGrantAt)));
      if ((unused?.n ?? 0) >= MAX_UNUSED_CLIENTS)
        throw new Problem(identityErrors.throttled, { retryAfterS: DAY / 1000 });
      const row: OAuthClient = {
        clientId: newId("oc", now()),
        name: meta.client_name ?? "MCP client",
        redirectUris: meta.redirect_uris,
        kind: "registered",
        createdAt: new Date(now()),
        lastGrantAt: null,
      };
      await db.db.insert(oauthClient).values(row);
      return {
        ...meta,
        client_name: row.name,
        token_endpoint_auth_method: "none" as const,
        client_id: row.clientId,
        client_id_issued_at: Math.floor(now() / 1000),
      };
    },

    /**
     * GET /oauth/authorize. `page`: an unknown client or redirect, rendered as HTML (never a redirect, so no open
     * redirect). `redirect`: the consent page, or the client with an error.
     */
    async authorize(
      q: Record<string, string>,
    ): Promise<{ page: "unknown-client" | "bad-redirect" } | { redirect: string }> {
      const c = q.client_id ? await client(q.client_id) : undefined;
      if (!c) return { page: "unknown-client" };
      const redirectUri = q.redirect_uri ?? "";
      if (!c.redirectUris.some((r) => sameRedirect(r, redirectUri))) return { page: "bad-redirect" };
      const fail = (error: ErrorCode) => ({
        redirect: back(redirectUri, { error, ...(q.state ? { state: q.state } : {}) }),
      });
      if (q.response_type !== "code" || !q.state || q.state.length > 500) return fail("invalid_request");
      if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge ?? ""))
        return fail("invalid_request");
      if (q.resource !== undefined && q.resource !== `${deps.publicUrl()}/mcp`) return fail("invalid_request");
      const scopes = q.scope === undefined ? DEFAULT_SCOPES : parseScopes(q.scope);
      if (!scopes.length) return fail("invalid_scope");
      sweep();
      while (consents.size >= MAX_CONSENTS) consents.delete(consents.keys().next().value as string);
      const cs = secret256();
      consents.set(cs, {
        clientId: c.clientId,
        redirectUri,
        challenge: q.code_challenge as string,
        state: q.state,
        scopes,
        expires: now() + CONSENT_MS,
      });
      return { redirect: `${deps.publicUrl()}/oauth/consent#cs=${cs}` };
    },

    /** The consent for this person; the first look binds it to them. */
    async consent(cs: string, personId: string) {
      const c = live(cs, personId);
      const cl = await client(c.clientId);
      if (!cl) throw new Problem(oauthErrors.consentNotFound);
      return { consent: c, client: clientInfo(cl, c.redirectUri), expiresAt: new Date(c.expires).toISOString() };
    },

    /** Approve with the scopes to store (already ∩ asked ∩ allowed by the caller); answers the redirect with a code. */
    approve(cs: string, personId: string, scopes: AgentScope[], name: string) {
      const c = live(cs, personId);
      consents.delete(cs);
      const code = secret256();
      codes.set(code, { ...c, personId, scopes, name, expires: now() + CODE_MS });
      return back(c.redirectUri, { code, state: c.state });
    },

    deny(cs: string, personId: string) {
      const c = live(cs, personId);
      consents.delete(cs);
      return back(c.redirectUri, { error: "access_denied", state: c.state });
    },

    /** The asked scopes of a live consent (the caller caps them). */
    asked: (cs: string, personId: string) => live(cs, personId).scopes,

    /** POST /oauth/token; throws OAuthFail. */
    async token(req: z.infer<typeof oauth.TokenRequest>) {
      if (req.resource !== undefined && req.resource !== `${deps.publicUrl()}/mcp`)
        throw new OAuthFail("invalid_request", "resource must be this server's /mcp");
      if (req.grant_type === "authorization_code") {
        sweep();
        const c = codes.get(req.code);
        if (!c) throw new OAuthFail("invalid_grant");
        if (c.grant !== undefined) {
          // RFC 9700 §4.5: a code used twice was stolen; the grant it made goes.
          if (c.grant) await tokens.revoke(c.grant, "system");
          throw new OAuthFail("invalid_grant");
        }
        c.grant = ""; // spent by any try
        if (c.expires <= now()) throw new OAuthFail("invalid_grant", "the code expired");
        if (c.clientId !== req.client_id || c.redirectUri !== req.redirect_uri) throw new OAuthFail("invalid_grant");
        if (s256(req.code_verifier) !== c.challenge) throw new OAuthFail("invalid_grant", "wrong code_verifier");
        const access = newSecret("a");
        const refresh = newSecret("r");
        const id = newId("ag", now());
        const days = c.scopes.some((s) => POWER.includes(s)) ? POWER_DAYS : LIFE_DAYS;
        await db.db.transaction(async (tx) => {
          await tx.insert(agentToken).values({
            id,
            personId: c.personId,
            name: c.name,
            tokenHash: hashSecret(access),
            scopes: c.scopes,
            createdAt: new Date(now()),
            expiresAt: endOf(now(), c.scopes),
            clientId: c.clientId,
            accessUntil: new Date(now() + ACCESS_MS),
            refreshHash: hashSecret(refresh),
            refreshedAt: new Date(now()),
          });
          await tx
            .update(oauthClient)
            .set({ lastGrantAt: new Date(now()) })
            .where(eq(oauthClient.clientId, c.clientId));
          await audit.record(tx, {
            kind: mcpActivities.tokenCreated,
            actor: c.personId,
            subject: id,
            params: { days },
          });
        });
        c.grant = id;
        // The owner's access is read fresh: a demotion between consent and exchange already narrows nothing silently.
        const t = await tokens.get(id);
        if (!t) throw new OAuthFail("invalid_grant");
        return answer(access, refresh, t.scopes);
      }

      if (parseSecret(req.refresh_token) !== "r") throw new OAuthFail("invalid_grant");
      const hash = hashSecret(req.refresh_token);
      const [row] = await db.db
        .select()
        .from(agentToken)
        .where(or(eq(agentToken.refreshHash, hash), eq(agentToken.refreshPrevHash, hash)));
      if (!row || row.clientId !== req.client_id) throw new OAuthFail("invalid_grant");
      if (row.refreshHash !== hash) {
        await tokens.revoke(row.id, "system", "refresh-reuse");
        throw new OAuthFail("invalid_grant", "refresh token reused: the connection was revoked");
      }
      const t = await tokens.get(row.id); // expired, or the owner's access changed: gone
      if (!t) throw new OAuthFail("invalid_grant");
      const scopes = req.scope === undefined ? t.scopes : parseScopes(req.scope);
      if (!scopes.length || !scopes.every((s) => t.scopes.includes(s)))
        throw new OAuthFail("invalid_grant", "scope may narrow, never widen");
      const access = newSecret("a");
      const refresh = newSecret("r");
      const [won] = await db.db
        .update(agentToken)
        .set({
          tokenHash: hashSecret(access),
          accessUntil: new Date(now() + ACCESS_MS),
          refreshHash: hashSecret(refresh),
          refreshPrevHash: hash,
          refreshedAt: new Date(now()),
          scopes,
          expiresAt: endOf(t.createdAt.getTime(), scopes),
        })
        .where(and(eq(agentToken.id, t.id), eq(agentToken.refreshHash, hash)))
        .returning({ id: agentToken.id });
      if (!won) throw new OAuthFail("invalid_grant");
      await db.db
        .update(oauthClient)
        .set({ lastGrantAt: new Date(now()) })
        .where(eq(oauthClient.clientId, req.client_id));
      return answer(access, refresh, scopes);
    },

    /** RFC 7009: an access or refresh token of a grant ends the grant; anything else is ignored. */
    async revoke(token: string) {
      const kind = parseSecret(token);
      if (kind !== "a" && kind !== "r") return;
      const hash = hashSecret(token);
      const [row] = await db.db
        .select({ id: agentToken.id })
        .from(agentToken)
        .where(
          and(
            isNotNull(agentToken.clientId),
            kind === "a" ? eq(agentToken.tokenHash, hash) : eq(agentToken.refreshHash, hash),
          ),
        );
      if (row) await tokens.revoke(row.id, "system");
    },

    /**
     * Daily: clients without a grant a day after registering (or after the last fetch of their document), or without
     * one for 90 days. Anyone may name a document; one still in use is fetched again when asked for.
     */
    async prune() {
      const hasGrant = sql`exists (select 1 from ${agentToken} where ${agentToken.clientId} = ${oauthClient.clientId})`;
      await db.db
        .delete(oauthClient)
        .where(
          and(
            sql`not ${hasGrant}`,
            or(
              and(isNull(oauthClient.lastGrantAt), lt(oauthClient.createdAt, new Date(now() - DAY))),
              lt(oauthClient.lastGrantAt, new Date(now() - 90 * DAY)),
            ),
          ),
        );
    },
  };
}

export type OAuth = ReturnType<typeof createOAuth>;
