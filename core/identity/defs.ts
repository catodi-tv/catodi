// Identity's errors, settings and environment (auth spec §4, §5, §14), apart from index.ts so the code files can
// import them without a cycle.
import { identity as contract } from "@catodi/contract";
import { defineEnv, defineError, defineSetting, Problem } from "@catodi/kernel";
import { z } from "zod";
import { localHost } from "./throttle.ts";

const e = (code: string, status: number, title: string, next?: string) =>
  defineError({ code, status, title, ...(next ? { next } : {}) });

export const identityErrors = {
  signInFailed: e("auth.sign-in-failed", 401, "Sign-in failed."),
  signInRequired: e("auth.sign-in-required", 401, "Sign in first."),
  throttled: e("auth.throttled", 429, "Too many tries. Wait a moment, then try again."),
  stepUpRequired: e("auth.step-up-required", 403, "Confirm it's you first."),
  originRefused: e("auth.origin-refused", 403, "Requests from another web page are refused."),
  passwordOff: e("auth.password-off", 403, "Password sign-in is off for this person on this server."),
  passwordWeak: e("auth.password-weak", 400, "Use a password of 8 to 256 characters."),
  nameTaken: e("auth.name-taken", 409, "Someone in the household already has this name."),
  codeInvalid: e("auth.code-invalid", 400, "The sign-in code is unknown, used or expired. Start again."),
  redirectRefused: e("auth.redirect-refused", 400, "This app address is not allowed to receive a sign-in."),
  recoveryInvalid: e("auth.recovery-invalid", 404, "This recovery link is unknown, used or expired."),
  setupDone: e("setup.done", 404, "This server is already set up."),
  setupCodeInvalid: e("setup.code-invalid", 401, "The setup code is wrong. It is in the server log."),
  inviteInvalid: e("invite.invalid", 404, "This invite is unknown, used, revoked or expired.", "invites"),
  deviceCodeInvalid: e("device-code.invalid", 404, "This code is unknown, decided or expired."),
  personNotFound: e("person.not-found", 404, "There is no such person.", "users"),
  deviceNotFound: e("device.not-found", 404, "There is no such device.", "users"),
  totpRequired: e("auth.totp-required", 401, "Enter the code from your authenticator app, or a recovery code."),
  totpInvalid: e("auth.totp-invalid", 401, "That code is wrong, used or expired."),
  totpOn: e("auth.totp-on", 409, "Two-step sign-in is already on. Turn it off first."),
  totpNotStarted: e("auth.totp-not-started", 409, "Start turning on two-step sign-in again: the last start expired."),
  secondFactorRequired: e(
    "auth.second-factor-required",
    403,
    "Admin changes by an agent need two-step sign-in: turn it on in Settings → Security, then enter its code.",
  ),
  accountLocked: e(
    "auth.account-locked",
    403,
    "This account is locked: its sign-in, two-step sign-in, profiles, share links and agent connections cannot be changed.",
  ),
  lastWayIn: e("auth.last-way-in", 409, "This is your only way to sign in. Set a password or ask an admin first."),
  // OIDC (auth spec §17): the callback sends these back as ?error=, the start's HTML page and testOidc show them.
  oidcOff: e("oidc.off", 404, "Sign-in with the identity provider is not set up.", "settings"),
  oidcStateInvalid: e(
    "oidc.state-invalid",
    400,
    "This sign-in expired or was started in another browser. Start again.",
  ),
  oidcProviderError: e("oidc.provider-error", 502, "The identity provider did not answer as expected.", "signin_test"),
  oidcNotAllowed: e("oidc.not-allowed", 403, "The identity provider does not put you in a group allowed here."),
  oidcNoAccount: e("oidc.no-account", 403, "There is no account for you here yet. Ask an admin to add you."),
  oidcDisabled: e("oidc.disabled", 403, "This account is disabled."),
  oidcTaken: e("oidc.taken", 409, "This provider account is already linked to someone else."),
  oidcReauthFailed: e(
    "oidc.reauth-failed",
    403,
    "The provider did not confirm a fresh sign-in with the account linked here. Sign in there again.",
  ),
  oidcIssuerMismatch: e(
    "oidc.issuer-mismatch",
    502,
    "The provider names another issuer than the one set; copy its issuer exactly.",
    "settings",
  ),
};

/** A locked person (ADMIN-25) changes no credential: 403 auth.account-locked. Before any step-up, so no code is spent. */
export function requireUnlocked(me: { locked?: boolean }): void {
  if (me.locked) throw new Problem(identityErrors.accountLocked);
}

export const PASSWORD_MODE = defineSetting({
  key: "auth.passwordMode",
  schema: contract.PasswordMode,
  default: "everyone",
  reason: "A household whose sign-in proxy signs people in turns passwords off, for everyone or for all but admins.",
  effect:
    "everyone: anyone may sign in with a password; admins: only admins; blocked: nobody, admins included, on every sign-in screen. blocked needs proxy sign-in set up. Applies at once.",
});

export const PROXY_HEADER = defineSetting({
  key: "auth.proxyHeader",
  schema: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
  default: "X-Auth-Request-Email",
  reason: "Sign-in proxies name the header with the signed-in e-mail differently (oauth2-proxy, Authelia, Authentik).",
  effect: "The header read on /api/v1/auth/proxy/* for the e-mail the proxy vouches for. Applies at once.",
});

export const PROXY_TRUSTED = defineSetting({
  key: "auth.proxyTrusted",
  schema: z.array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()])).max(20),
  default: [],
  reason: "Only the household knows the address of its reverse proxy; empty keeps proxy sign-in off.",
  effect:
    "Addresses and ranges whose requests may carry the proxy identity and whose X-Forwarded-For names the client. List the proxy's exact address. Applies at once.",
});

export const CATODI_PROXY_SECRET = defineEnv({
  name: "CATODI_PROXY_SECRET",
  default: "",
  reason:
    "Proves a request came through the proxy's signed-in route, so a neighbour on the same network cannot forge the e-mail header. The proxy sends the same value, so both read it from the deployment's vault.",
  effect:
    "The value the proxy sends as X-Catodi-Proxy-Secret on /api/v1/auth/proxy/*; the only place the secret is set. 32 to 256 characters; unset or another length keeps proxy sign-in off. Read once at start.",
  secret: true,
});

export const CATODI_PUBLIC_URL = defineEnv({
  name: "CATODI_PUBLIC_URL",
  default: "",
  reason:
    "A server behind a proxy sees only its inner address, so the setup link in the log cannot name the public one by itself.",
  effect:
    "Sets server.publicUrl at start (over a stored one, so a changed domain takes effect), before the setup link is logged. Scheme and host only, e.g. https://media.example.org.",
});

const groups = z.array(z.string().trim().min(1).max(100)).max(20);

export const OIDC_ISSUER = defineSetting({
  key: "auth.oidcIssuer",
  // https, or http only for an address in this network (a provider on the same host or LAN).
  schema: z.union([
    z.literal(""),
    z.url({ protocol: /^https?$/ }).refine((u) => {
      const url = new URL(u);
      return !url.username && !url.search && !url.hash && (url.protocol === "https:" || localHost(url.hostname));
    }, "https, or http only for a local address; no query or fragment"),
  ]),
  default: "",
  reason: "Only the household knows its identity provider (Authentik, Authelia, Keycloak, Pocket ID, Google).",
  effect:
    "The provider's issuer URL, exactly as its discovery document names it. With a client ID and the public URL set, the sign-in screens show its button. Applies at once.",
});

export const OIDC_CLIENT_ID = defineSetting({
  key: "auth.oidcClientId",
  schema: z.string().trim().max(200),
  default: "",
  reason: "The provider gives each app its own client.",
  effect: "The client ID the provider made for Catodi; empty keeps OIDC off. Applies at once.",
});

export const OIDC_CLIENT_SECRET = defineSetting({
  key: "auth.oidcClientSecret",
  schema: z.union([z.literal(""), z.string().min(1).max(500)]),
  default: "",
  secret: true,
  reason: "Providers that make confidential clients need it; public clients use PKCE alone.",
  effect: "Sent as HTTP Basic to the provider's token endpoint when set. Applies at once.",
});

export const OIDC_NAME = defineSetting({
  key: "auth.oidcName",
  schema: z.string().trim().min(1).max(40),
  default: "OIDC",
  reason: "The button should say what people know (Authentik, Google).",
  effect: "The label of the sign-in button: Sign in with <name>. Applies at once.",
});

export const OIDC_ALLOWED_GROUPS = defineSetting({
  key: "auth.oidcAllowedGroups",
  schema: groups,
  default: [],
  reason: "Lets the provider decide who may join; it is also what allows new accounts to be made on first sign-in.",
  effect:
    "Empty: anyone the provider signs in whose account is linked may enter, and nobody new is made. Set: only members of one of these groups (the groups claim) may sign in, and members without an account get a viewer account. Applies at once.",
});

export const OIDC_ADMIN_GROUPS = defineSetting({
  key: "auth.oidcAdminGroups",
  schema: groups,
  default: [],
  reason: "Households that manage admins at their provider.",
  effect:
    "Empty: OIDC never changes a role. Set: every OIDC sign-in makes members admins and turns admins outside these groups into viewers (never the last admin). Applies at the next sign-in.",
});
