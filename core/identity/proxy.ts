// Proxy SSO (auth spec §5): the household's reverse proxy signs people in and vouches for an e-mail. Written from the
// spec alone. The identity counts only on the gated paths, from a trusted TCP peer, with the shared secret, for one
// plain ASCII e-mail linked to a person; every refusal is the generic 401 plus an `auth.proxy-refused` activity.
import { createHash, timingSafeEqual } from "node:crypto";
import type { Access } from "@catodi/access";
import { type Audit, defineActivity } from "@catodi/audit";
import { identity as contract } from "@catodi/contract";
import { type Key, pickLanguage, strings, translator } from "@catodi/i18n";
import { esc, htmlPage, PAGE_HEADERS, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Settings } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { identityErrors } from "./defs.ts";
import type { DeviceIn, IdentityCore } from "./identity.ts";
import { signedIn } from "./routes.ts";
import { identity } from "./schema.ts";
import { clientAddress, inList, limiter, MINUTE, peerOf, throttleKey } from "./throttle.ts";

/** The only paths the proxy puts behind its sign-in; the identity header counts nowhere else. */
const GATED = "/api/v1/auth/proxy";
export const SECRET_HEADER = "x-catodi-proxy-secret";

const REASONS = [
  "off",
  "misconfigured",
  "untrusted-peer",
  "bad-secret",
  "no-header",
  "no-account",
  "disabled",
] as const;
export type ProxyRefusal = (typeof REASONS)[number];
export const proxyRefused = defineActivity("auth.proxy-refused", z.object({ reason: z.enum(REASONS) }));

/**
 * One plain ASCII e-mail address of at most 254 characters, lower-cased; undefined for anything else (non-ASCII,
 * a list, a display name, spaces). Used both for the header and when an admin links an e-mail, so they agree.
 */
export function plainEmail(raw: string): string | undefined {
  if (raw.length > 254 || !/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/.test(raw))
    return undefined;
  return raw.toLowerCase();
}

const sha = (s: string) => createHash("sha256").update(s).digest();
/** Constant-time equality: both sides hashed first, so lengths never differ and nothing short-circuits. */
const same = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

export type ProxyDeps = {
  db: Db;
  settings: Settings;
  access: Access;
  audit: Audit;
  now: () => number;
  /** The secret in force (CATODI_PROXY_SECRET, identity.proxySecret); undefined when none or misconfigured. */
  secret: () => string | undefined;
  /** CATODI_PROXY_SECRET is set but outside 32–256 characters: fail closed. */
  envBad: boolean;
};

export function createProxy(deps: ProxyDeps) {
  const { db, settings, access, audit } = deps;
  const perAddress = limiter(20, MINUTE, deps.now);
  const trusted = () => settings.get<string[]>("auth.proxyTrusted");

  /** Whether proxy sign-in is configured: a trusted proxy and a secret in force. */
  const on = () => trusted().length > 0 && deps.secret() !== undefined;
  /** Whether this request came through the trusted proxy, so its sign-in button can work here (not on a LAN address). */
  const here = (req: Request) => on() && inList(peerOf(req), trusted());

  async function refuse(reason: ProxyRefusal, ip: string, actor = "system"): Promise<never> {
    await audit.record(db.db, { kind: proxyRefused, actor, params: { reason }, ip });
    throw new Problem(identityErrors.signInFailed);
  }

  /** The person the proxy vouches for on this request, after all four trust checks (auth spec §5). */
  async function person(req: Request): Promise<string> {
    const ip = clientAddress(req, trusted());
    perAddress(throttleKey(ip));
    const path = new URL(req.url).pathname;
    // Routes mount only on the gated prefix; this keeps the rule true if one is ever mounted elsewhere.
    if (path !== GATED && !path.startsWith(`${GATED}/`)) return refuse("off", ip);
    if (deps.envBad) return refuse("misconfigured", ip);
    const secret = deps.secret();
    if (!on() || secret === undefined) return refuse("off", ip);
    if (!inList(peerOf(req), trusted())) return refuse("untrusted-peer", ip);
    if (!same(req.headers.get(SECRET_HEADER) ?? "", secret)) return refuse("bad-secret", ip);
    const email = plainEmail(req.headers.get(settings.get<string>("auth.proxyHeader")) ?? "");
    if (!email) return refuse("no-header", ip);
    const [row] = await db.db
      .select({ personId: identity.personId })
      .from(identity)
      .where(and(eq(identity.kind, "proxy"), eq(identity.subject, email)));
    if (!row) return refuse("no-account", ip);
    if ((await access.get(row.personId)).disabled) return refuse("disabled", ip, row.personId);
    return row.personId;
  }

  return { person, on, here };
}

export type Proxy = ReturnType<typeof createProxy>;

/** The small page a failed browser start shows (the shared server-page shell): no redirect, so no open redirect (auth spec §5). */
function errorPage(req: Request, status: number, code: string, product: string): Response {
  const lang = pickLanguage(
    (req.headers.get("accept-language") ?? "").split(",").map((s) => s.split(";")[0]?.trim() ?? ""),
  );
  const tr = translator(lang);
  const body = `<h1>${esc(tr("oidcPageTitle"))}</h1><p role="alert">${esc(tr(code in strings.en ? (code as Key) : "errorGeneric"))}</p><p><a href="/">${esc(tr("oidcPageBack", { product }))}</a></p>`;
  return new Response(htmlPage({ lang, title: tr("oidcPageTitle"), product, body }), { status, headers: PAGE_HEADERS });
}

/** An S256 PKCE challenge: base64url of 32 bytes. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const BROWSER: DeviceIn = { name: "Browser", platform: "web", appVersion: "" };

export function mountProxyRoutes(app: OpenAPIHono, id: IdentityCore) {
  const ip = (req: Request) => id.clientAddress(req);

  app.openapi(contract.signInWithProxy, async (c) => {
    const personId = await id.proxy.person(c.req.raw);
    const { device } = c.req.valid("json");
    return c.json(signedIn(c, id, device, await id.signIn(personId, device, ip(c.req.raw), "proxy")), 200);
  });

  app.openapi(contract.startProxySignIn, async (c) => {
    const { redirectUri, codeChallenge, state } = c.req.valid("query");
    try {
      const native = redirectUri !== undefined || codeChallenge !== undefined;
      if (native && (!redirectUri || !id.allowedRedirect(redirectUri) || !CHALLENGE.test(codeChallenge ?? "")))
        throw new Problem(identityErrors.redirectRefused);
      const personId = await id.proxy.person(c.req.raw);
      if (native && redirectUri && codeChallenge) {
        const to = new URL(redirectUri);
        to.searchParams.set("code", id.issueCode(personId, codeChallenge, "proxy"));
        if (state) to.searchParams.set("state", state);
        return c.redirect(to.toString(), 302);
      }
      signedIn(c, id, BROWSER, await id.signIn(personId, BROWSER, ip(c.req.raw), "proxy"));
      return c.redirect("/", 303);
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      const page = errorPage(c.req.raw, err.def.status, err.def.code, id.product.name);
      if (err.def === identityErrors.throttled) page.headers.set("retry-after", String(err.params.retryAfterS));
      return page as never;
    }
  });
}
