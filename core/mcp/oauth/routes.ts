// The OAuth endpoints (standard formats, outside /api/v1 and openapi.json) and the consent page's routes (auth spec
// §19). Every OAuth endpoint and both .well-known documents answer 404 while `server.publicUrl` is empty.
import { type Access, requireGrownUp } from "@catodi/access";
import { mcp as contract, oauth as wire } from "@catodi/contract";
import { pickLanguage, translator } from "@catodi/i18n";
import { type IdentityCore, limiter, type Me, MINUTE, throttleKey } from "@catodi/identity";
import { esc, htmlPage, kernelErrors, PAGE_HEADERS, Problem } from "@catodi/kernel";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { confirmGrant, tokenName } from "../routes.ts";
import { mcpErrors } from "../tokens.ts";
import { type OAuth, OAuthFail } from "./oauth.ts";

type Identity = Pick<IdentityCore, "requireMe" | "stepUp" | "secondFactor" | "clientAddress" | "product">;

const NO_STORE = { "cache-control": "no-store", pragma: "no-cache" };
const fail = (e: OAuthFail, status = 400) =>
  Response.json(
    { error: e.error, ...(e.description ? { error_description: e.description } : {}) },
    { status: e.error === "invalid_client" ? 401 : status, headers: NO_STORE },
  );

/** A form or JSON body as flat strings. */
async function fields(req: Request): Promise<Record<string, string>> {
  const type = req.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/json")) {
      const j = (await req.json()) as Record<string, unknown>;
      return Object.fromEntries(Object.entries(j ?? {}).filter(([, v]) => typeof v === "string")) as Record<
        string,
        string
      >;
    }
    return Object.fromEntries(new URLSearchParams(await req.text()));
  } catch {
    return {};
  }
}

export function mountOAuthRoutes(
  app: OpenAPIHono,
  deps: { oauth: OAuth; identity: Identity; access: Pick<Access, "allowedScopes"> },
) {
  const { oauth, identity, access } = deps;
  const notFound = () => {
    throw new Problem(kernelErrors.notFound);
  };
  const meta = () => oauth.metadata() ?? notFound();
  // Public on purpose (remote clients reach them past the proxy), so throttled per address (auth spec §12).
  const perMinute = limiter(60, MINUTE, Date.now);
  const registrations = limiter(10, 60 * MINUTE, Date.now);
  const keyOf = (c: Context) => throttleKey(identity.clientAddress(c.req.raw));
  const slow = (c: Context) => perMinute(keyOf(c));

  // Browser-based MCP clients read discovery and call the token endpoints from their own origin; no cookies ride.
  for (const p of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    app.use(p, cors());
    app.get(p, (c) => c.json(meta().resource));
  }
  app.use("/.well-known/oauth-authorization-server", cors());
  app.get("/.well-known/oauth-authorization-server", (c) => c.json(meta().server));

  /** The page for an unknown client or a redirect URI that does not match: no redirect, so no open redirect. */
  const errorPage = (c: Context, key: "oauthUnknownClient" | "oauthBadRedirect") => {
    const lang = pickLanguage(
      (c.req.header("accept-language") ?? "").split(",").map((s) => s.split(";")[0]?.trim() ?? ""),
    );
    const tr = translator(lang);
    const title = tr("oauthErrorTitle");
    const body = `<h1>${esc(title)}</h1><p role="alert">${esc(tr(key))}</p>`;
    return new Response(htmlPage({ lang, title, product: identity.product.name, body }), {
      status: 400,
      headers: PAGE_HEADERS,
    });
  };

  app.get("/oauth/authorize", async (c) => {
    meta();
    slow(c);
    const out = await oauth.authorize(c.req.query());
    if ("page" in out) return errorPage(c, out.page === "unknown-client" ? "oauthUnknownClient" : "oauthBadRedirect");
    return c.redirect(out.redirect, 303);
  });

  app.use("/oauth/register", cors());
  app.post("/oauth/register", async (c) => {
    meta();
    registrations(keyOf(c));
    const parsed = wire.ClientMetadata.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const redirect = parsed.error.issues.some((i) => i.path[0] === "redirect_uris");
      return fail(new OAuthFail(redirect ? "invalid_redirect_uri" : "invalid_client_metadata"));
    }
    return Response.json(await oauth.register(parsed.data), { status: 201, headers: NO_STORE });
  });

  app.use("/oauth/token", cors());
  app.post("/oauth/token", async (c) => {
    meta();
    slow(c);
    const f = await fields(c.req.raw);
    if (f.grant_type !== "authorization_code" && f.grant_type !== "refresh_token")
      return fail(new OAuthFail(f.grant_type ? "unsupported_grant_type" : "invalid_request"));
    const parsed = wire.TokenRequest.safeParse(f);
    if (!parsed.success) return fail(new OAuthFail("invalid_request"));
    try {
      return Response.json(await oauth.token(parsed.data), { headers: NO_STORE });
    } catch (e) {
      if (e instanceof OAuthFail) return fail(e);
      throw e;
    }
  });

  app.use("/oauth/revoke", cors());
  app.post("/oauth/revoke", async (c) => {
    meta();
    slow(c);
    const parsed = wire.RevokeRequest.safeParse(await fields(c.req.raw));
    if (parsed.success) await oauth.revoke(parsed.data.token);
    return c.body(null, 200);
  });

  // --- The consent page's calls ---

  const allowedFor = (m: Me) => access.allowedScopes(m.role, m.flags);

  app.openapi(contract.getConsent, async (c) => {
    const m = await identity.requireMe(c.req.raw);
    const { consent, client, expiresAt } = await oauth.consent(c.req.valid("param").cs, m.person.id);
    const allowed = allowedFor(m);
    const offered = consent.scopes.filter((s) => allowed.includes(s));
    const risky = offered.some((s) => s === "admin.write" || s === "admin.secrets");
    return c.json(
      {
        client,
        person: m.person.name,
        scopes: offered.map((scope) => ({ scope, ticked: scope !== "admin.write" && scope !== "admin.secrets" })),
        secondFactor: !risky ? ("none" as const) : m.totp?.on ? ("totp" as const) : ("unavailable" as const),
        expiresAt,
      },
      200,
    );
  });

  app.openapi(contract.approveConsent, async (c) => {
    const m = await identity.requireMe(c.req.raw);
    requireGrownUp(m);
    const { cs } = c.req.valid("param");
    const { scopes: ticked, name, totpCode } = c.req.valid("json");
    const asked = oauth.asked(cs, m.person.id);
    const allowed = allowedFor(m);
    const scopes = asked.filter((s) => ticked.includes(s) && allowed.includes(s));
    if (!scopes.length) throw new Problem(mcpErrors.scopesNotAllowed, { allowed });
    await confirmGrant(identity, m, scopes, totpCode);
    return c.json({ redirectUrl: oauth.approve(cs, m.person.id, scopes, tokenName(name)) }, 200);
  });

  app.openapi(contract.denyConsent, async (c) => {
    const m = await identity.requireMe(c.req.raw);
    return c.json({ redirectUrl: oauth.deny(c.req.valid("param").cs, m.person.id) }, 200);
  });
}
