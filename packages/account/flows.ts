// The account flows, one implementation for both apps: sign-in, recovery, invites, two-step, agent tokens, devices,
// OAuth consent, people admin. Each app passes its own `api` (its server address and session) and calls these;
// only the screens differ. Core routes are the same on Catodi and Catodi Music (servers/*, core/identity).
import type { createCatodiClient, paths, Schemas } from "@catodi/client";
import { call, factorOf, type Need, needsSecond, stepUpNeed } from "./api.ts";
import { type Days, expiryFor, type Scope } from "./scopes.ts";

type Client = ReturnType<typeof createCatodiClient>;
type Json<P extends keyof paths, M extends keyof paths[P]> = paths[P][M] extends {
  requestBody: { content: { "application/json": infer B } };
}
  ? B
  : never;

export const createAccount = (api: () => Client) => ({
  /** Sign in with a password (and the second field), or ask for a recovery mail; redeem a recovery link. */
  signIn: {
    password: (body: Json<"/api/v1/auth/password", "post">) => call(api().POST("/api/v1/auth/password", { body })),
    recovery: (name: string) => call(api().POST("/api/v1/auth/recovery", { body: { name: name.trim() } })),
    redeem: (body: Json<"/api/v1/auth/recovery/redeem", "post">) =>
      call(api().POST("/api/v1/auth/recovery/redeem", { body })),
    /** The same check for the signed-in person, from the form shown over a page (link step-up need "sign-in"). */
    reconfirm: (body: Json<"/api/v1/me/reconfirm", "post">) => call(api().POST("/api/v1/me/reconfirm", { body })),
    signOut: () => call(api().POST("/api/v1/auth/sign-out")),
    setPassword: (body: Json<"/api/v1/me/password", "put">) => call(api().PUT("/api/v1/me/password", { body })),
    /** Deletes the signed-in person on this server (APP-54); the link step-up (a code, or the sign-in form first). */
    deleteAccount: (totpCode?: string) => call(api().DELETE("/api/v1/me", { body: { totpCode } })),
  },
  /** An invite link: what it offers, and accepting it. */
  invites: {
    inspect: (token: string) => call(api().POST("/api/v1/invites/inspect", { body: { token } })),
    accept: (body: Json<"/api/v1/invites/accept", "post">) => call(api().POST("/api/v1/invites/accept", { body })),
    list: () => call(api().GET("/api/v1/invites")),
    create: (body: Json<"/api/v1/invites", "post">) => call(api().POST("/api/v1/invites", { body })),
    revoke: (iv: string) => call(api().DELETE("/api/v1/invites/{iv}", { params: { path: { iv } } })),
  },
  /** Two-step sign-in (auth spec §18); start, renew and turn off are step-ups (they take the code when asked). */
  totp: {
    start: (totpCode?: string) => call(api().POST("/api/v1/me/totp", { body: { totpCode } })),
    confirm: (code: string) => call(api().POST("/api/v1/me/totp/confirm", { body: { code } })),
    renew: (totpCode?: string) => call(api().POST("/api/v1/me/totp/recovery-codes", { body: { totpCode } })),
    off: (totpCode?: string) => call(api().DELETE("/api/v1/me/totp", { body: { totpCode } })),
  },
  /**
   * The person's own OIDC identity (auth spec §17). Linking and unlinking take the link step-up; linking runs in
   * the browser (the provider's page, with the session cookie) from the path `connect` answers, and the callback
   * comes back to /settings/security (`?error=…` on a refusal). Use oidcStep, which also handles need "oidc".
   */
  oidc: {
    connect: (totpCode?: string) => call(api().POST("/api/v1/me/oidc/connect", { body: { totpCode } })),
    reauth: (next: "connect" | "unlink") => call(api().POST("/api/v1/me/oidc/reauth", { body: { next } })),
    disconnect: (totpCode?: string) => call(api().DELETE("/api/v1/me/oidc", { body: { totpCode } })),
    dismissNotice: () => call(api().DELETE("/api/v1/me/oidc/notice")),
  },
  /** Agent tokens (auth spec §13): the person's own, or everyone's for an admin (`all`). */
  agents: {
    list: (all = false) => call(api().GET("/api/v1/agent-tokens", { params: { query: all ? { all: "true" } : {} } })),
    /** A token's name, scopes and expiry (cut to 90 days with a risky scope); the token itself comes back once. */
    create: (a: { name: string; scopes: Iterable<Scope>; days: Days; totpCode?: string }) =>
      call(
        api().POST("/api/v1/agent-tokens", {
          body: {
            name: a.name.trim(),
            scopes: [...a.scopes],
            expiresInDays: expiryFor(a.scopes, a.days),
            totpCode: a.totpCode,
          },
        }),
      ),
    revoke: (ag: string) => call(api().DELETE("/api/v1/agent-tokens/{ag}", { params: { path: { ag } } })),
  },
  /** Signed-in devices: the person's own, and (admin) anyone's. */
  devices: {
    mine: () => call(api().GET("/api/v1/me/devices")),
    revokeMine: (dv: string) => call(api().DELETE("/api/v1/me/devices/{dv}", { params: { path: { dv } } })),
    /** Every device of mine except this one. */
    revokeOthers: () => call(api().DELETE("/api/v1/me/devices")),
    of: (us: string) => call(api().GET("/api/v1/users/{us}/devices", { params: { path: { us } } })),
    revokeOf: (us: string, dv: string) =>
      call(api().DELETE("/api/v1/users/{us}/devices/{dv}", { params: { path: { us, dv } } })),
  },
  /** The OAuth consent page (auth spec §19): what the client asks for, then approve or deny; both end in a redirect. */
  consent: {
    get: (cs: string) => call(api().GET("/api/v1/oauth/consents/{cs}", { params: { path: { cs } } })),
    approve: (cs: string, body: Json<"/api/v1/oauth/consents/{cs}/approve", "post">) =>
      call(api().POST("/api/v1/oauth/consents/{cs}/approve", { params: { path: { cs } }, body })),
    deny: (cs: string) => call(api().POST("/api/v1/oauth/consents/{cs}/deny", { params: { path: { cs } } })),
  },
  /** People admin: list, one person, their access, sign-in help (recovery link, two-step reset), remove. */
  people: {
    list: () => call(api().GET("/api/v1/users", { params: { query: { limit: 100 } } })),
    get: (us: string) => call(api().GET("/api/v1/users/{us}", { params: { path: { us } } })),
    create: (body: Json<"/api/v1/users", "post">) => call(api().POST("/api/v1/users", { body })),
    setAccess: (us: string, body: Schemas["Access"]) =>
      call(api().PUT("/api/v1/users/{us}/access", { params: { path: { us } }, body })),
    setOidcEmail: (us: string, oidcEmail: string | null) =>
      call(api().PATCH("/api/v1/users/{us}", { params: { path: { us } }, body: { oidcEmail } })),
    /** A login several people share (a demo): it signs in, but changes no credential (ADMIN-25). */
    setLocked: (us: string, locked: boolean) =>
      call(api().PATCH("/api/v1/users/{us}", { params: { path: { us } }, body: { locked } })),
    recoveryLink: (us: string) => call(api().POST("/api/v1/users/{us}/recovery-link", { params: { path: { us } } })),
    resetTotp: (us: string) => call(api().DELETE("/api/v1/users/{us}/totp", { params: { path: { us } } })),
    remove: (us: string) => call(api().DELETE("/api/v1/users/{us}", { params: { path: { us } } })),
  },
});

export type Account = ReturnType<typeof createAccount>;

/**
 * What Settings → Security shows about OIDC, the same in both apps: nothing while it is off and not linked; the
 * linked account by e-mail (so a link the person did not make is seen), with unlink; and the link button (another
 * account once linked) on the web only: native apps and the TV have no session cookie in the browser, so they say
 * where to do it.
 */
export function oidcSection(
  methods: Pick<Schemas["SignInMethods"], "oidc"> | null,
  me: Pick<Schemas["Me"], "oidc"> | null,
  web: boolean,
): { name: string; linked: boolean; email: string | null; connect: boolean } | null {
  const linked = !!me?.oidc?.linked;
  if (!methods?.oidc && !linked) return null;
  return {
    name: methods?.oidc?.name ?? "OIDC",
    linked,
    email: (linked && me?.oidc?.email) || null,
    connect: web && !!methods?.oidc,
  };
}

/** The "… was connected" notice every app shows after a new link until the person dismisses it (auth spec §17). */
export function oidcNotice(
  methods: Pick<Schemas["SignInMethods"], "oidc"> | null,
  me: Pick<Schemas["Me"], "oidc"> | null,
): { key: "securityOidcNotice" | "securityOidcNoticeAnon"; name: string; email: string } | null {
  if (!me?.oidc?.linked || !me.oidc.notice) return null;
  const email = me.oidc.email ?? "";
  return { key: email ? "securityOidcNotice" : "securityOidcNoticeAnon", name: methods?.oidc?.name ?? "OIDC", email };
}

/**
 * The sign-in form's password submit, the same in both apps (auth spec §4, §18). With a `device` it signs in and
 * answers what the server gave (the app's signedIn takes it). With "again" the form is shown over a page for the link
 * step-up (§17, rule 3's named exception): the same check for the signed-in person, which makes no session and signs
 * nobody out ("confirmed"). "second" when two-step asks for the second field (an authenticator or recovery code).
 */
export async function submitPassword(
  account: Account,
  f: { name: string; password: string; second: string | null },
  device: Json<"/api/v1/auth/password", "post">["device"] | "again",
) {
  const body = { name: f.name.trim(), password: f.password, ...(f.second ? factorOf(f.second) : {}) };
  try {
    if (device === "again") {
      await account.signIn.reconfirm(body);
      return "confirmed" as const;
    }
    return await account.signIn.password({ ...body, device });
  } catch (e) {
    if (needsSecond(e)) return "second" as const;
    throw e;
  }
}

/**
 * Link (connect) or unlink with the link step-up (auth spec §17), from Settings → Security:
 * - `{ provider }`: the browser goes there next (the link's start, or the linked provider's fresh login when the
 *   step-up asked for it; that page goes on to the same step);
 * - `"done"`: unlinked.
 * Need "totp" or "sign-in" from the server is thrown for the screen (attempt): the code field, or the sign-in form
 * over the page (submitPassword "again"), after which the same step is called again and passes, once.
 */
export async function oidcStep(
  account: Account,
  step: "connect" | "unlink",
  o: { code?: string; need?: Need } = {},
): Promise<{ provider: string } | "done"> {
  const totpCode = o.need === "totp" ? o.code : undefined;
  try {
    if (step === "connect") return { provider: (await account.oidc.connect(totpCode)).path };
    await account.oidc.disconnect(totpCode);
    return "done";
  } catch (e) {
    if (stepUpNeed(e, false) === "oidc") return { provider: (await account.oidc.reauth(step)).path };
    throw e;
  }
}
