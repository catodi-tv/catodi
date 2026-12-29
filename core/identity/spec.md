# Identity

`core.identity` (needs `core.db`, `core.events`, `core.settings`, `core.audit`, `core.access`, `core.mail`, and from
M4 `core.tokenbox` for TOTP secrets). Behaviour is [docs/specs/auth.md](../../docs/specs/auth.md);
this file says what the module owns and offers. Builders: W1.2 (everything except the W1.4 folders), W1.4
(`setup/`, `invites/`, `devices/` for device codes, `recovery/`, and the `/link` page).

`core.profiles` starts after identity (it needs persons) and makes a person's first profile itself when it is first
asked for one, so identity never calls profiles. A session's active profile is two plain columns here, the profile
ID and its kids age limit (null for a grown-up profile), written only by profiles through `setProfile` and
`refreshProfile`, so `resolveMe` and `core.access` know about kids mode without reading profiles.

## Status

Built (W1.2): passwords and their throttles, password mode, sessions and devices, `resolveMe`, `stepUp`, the code
exchange (§6), proxy SSO (`signInWithProxy`, `startProxySignIn`), people (admin routes and the `users` tool;
`user_manage` for create and update), the SSE hook and `session.revoked`. The SSE hook re-reads Me on every 60 s
re-check, so a demotion or a switch to a kids profile narrows an open stream.

Devices (ADMIN-24): `listMyDevices` lists last used first; `revokeMyOtherDevices` (`DELETE /api/v1/me/devices`)
signs out every device of the caller except the one asking, one `device.revoked` entry each. The sign-in methods'
`proxyHere` (APP-54) is true only when proxy SSO is on and the request came from a trusted proxy peer: the sign-in
screens show the household button only then, so a LAN address that skips the proxy never offers a button that fails.

Built (W1.4): first run (`setup/`: the code in one warning line, `listSetupFolders`, `completeSetup` making the
admin, the libraries through `core.files` and `server.publicUrl` from the browser's Origin), invites (`invites/`,
the `invites` tool for list, viewer invites and revoke), TV device codes and the `/link` page (`devices/`, with
`GET /api/v1/auth/proxy/link` as the page's proxy button) and recovery (`recovery/`: forgot-password mail, the
admin link, redeem). `index.ts` wires them (`createOnboarding`, `mountOnboarding`); they share one 20-a-minute
limiter for invite inspect, invite accept and recovery redeem. Still 501 until core/mcp's tiers (W1.7): manager
invites and `user_recovery_link` through MCP (Tier 2, link on the approval page), and the `user_manage` actions
that need a tier (delete, sign out a device, add an admin or manager, give one a new e-mail).

The product (kernel `Product`, set by each server's composition root and passed to `boot`) names the server where a
person reads it: the TOTP issuer, the `/link` and sign-in error pages, the setup log line and its port, the fallback
server name; `allowedRedirect` accepts exactly `${appScheme}://auth` (plus loopback) on the OIDC and proxy native
starts.

Built (W5.3): TOTP in `totp/` (auth spec §18). `totp.ts` holds RFC 4226/6238 (`hotp`, `matchStep`), RFC 4648
base32, the recovery codes and `createTotp` (state, check with the spent `lastStep`, recovery codes, enrolment,
turn off, renew, the per-person throttle). The core hooks it in: `stepUp` (session younger than 10 minutes, or no
TOTP, or a right code), `passwordFactor` after `checkPassword` on `POST /api/v1/auth/password`, the `/link`
password sign-in (`POST /link/totp`) and a mailed recovery redeem, `secondFactor` for admin agent scopes
(`createAgentToken` in core/mcp; W5.4's consent uses the same), `resetTotp` for admins (route and `user_manage`
`reset_totp`, Tier 2). `Me.totp` and `User.totp` come from the `totp` table. Secrets are sealed with core/tokenbox,
bound to `totp:<person>`.

Built (W5.2): OIDC in `oidc/oidc.ts` (auth spec §17): the six `auth.oidc*` settings (`defs.ts`), the start and
callback routes, `disconnectMyOidc`, `testOidc` with the `signin_test` tool, `oidcEmail` on `user_manage` (Tier 2
for an admin), the `/link` page's OIDC button (`mountLink` returns the hook the callback signs a link session in
with), the `oidc` field of the sign-in methods and of `User`, and the lockout invariant in core/settings. Tests in
`oidc/oidc.test.ts` against `tools/fake-oidc`. oauth4webapi keeps the JWKS for 5 minutes (stricter than the spec's
hour); an unknown `kid` refetches once by handing it a fresh copy of the provider metadata. `Me.oidc.linked` (read
with the access and TOTP state, in parallel) drives Settings → Security in both apps (`packages/account`
`oidcSection`): link on the web (native apps have no browser session), unlink as a step-up.

Link step-up (28 Nov, auth spec §17 "Step-up for links"): `connectMyOidc` (answers the start path with a one-time
grant for the session), `reauthMyOidc` (a forced fresh login through the linked provider, `prompt=login`
`max_age=0`, checked against the linked `(iss, sub)` and `auth_time`, then on to the link or the unlink),
`disconnectMyOidc` with the same proof, and `dismissMyOidcNotice`. `stepUp`'s link mode (`linkProof`): code, else a
the sign-in form over the page for a usable password (`need: "sign-in"`, then `reconfirmMe`
`POST /api/v1/me/reconfirm`: the sign-in's password check and two-step for the signed-in person, no new session,
nobody signed out; this session's next link step within 10 minutes passes once, kept in memory), else the provider,
else the session. Every new link sets `identity.notice` and keeps the account's e-mail
(`Me.oidc { linked, email, notice }`); both apps show the notice, and the link mail below goes out too. Schema:
`identity.notice` (Drizzle only; the migration is generated at the merge).

Link mail (28 Nov, the owner's decision, the D6 exception): every new link also
mails the person at `person.email` when mail is set up (`mailLinked` in `oidc/oidc.ts`, kind `oidc-linked`; auth
spec §17 "Mail on every new link"). It runs after the answer and only logs a failure; `oidc.mailed()` lets tests
wait. Tests: `oidc/oidc.test.ts` ("link mail: …") and `servers/catodi` / `servers/music` `link-mail.test.ts` (a
local SMTP sink and `tools/fake-oidc` on local ports).

The `/link` page: `GET /link[?code=]` (a session cookie goes straight on; otherwise the password form unless the
mode is `blocked`, and the proxy button when proxy SSO is on and the request came through the trusted proxy), `POST /link` (password sign-in), `GET /link/confirm`
(asks for the code when none is held, else shows device and account), `POST /link/confirm` (a code),
`POST /link/approve`, and `POST /link/totp` (the code or a recovery code after a right password of a person with
TOTP). Link sessions live in memory (cookie `catodi_link`, 15 minutes); every form carries the session's CSRF token,
and a wrong token or the fifth failure (lookup or code) ends the session. A sign-in on the page counts as the
step-up; a session cookie goes through `stepUp`, so an old one of a person with TOTP gets a code field on confirm. Strings come from `packages/i18n` (`link*`), in the browser's language.

Files: `defs.ts` (errors, settings, env), `identity.ts` (the core every route and sign-in surface calls),
`routes.ts`, `proxy.ts` (proxy SSO: the four trust checks, `auth.proxy-refused` with its seven reasons, 20 a minute
per address, the two routes; `proxy.person(req)` is the one way to learn who the proxy vouches for, and
`plainEmail()` is the one e-mail rule for the header and for linking), `throttle.ts` (client address, TCP peer,
`/64` keys, limiters), `body-limit.ts` (`limitBodies`, both servers' body limit: 8 MB on every route, 128 MB on `/mcp`
for `state_merge` when the request states its length). A sign-in surface checks a password with
`checkPassword(name, password, ip)` (throttles, mode, disabled, same answer and work for every refusal) and signs a
device in with `createSession(tx, …)` or `signIn(…)`, then answers with `signedIn(c, …)` (cookie for web, token
otherwise). The server's fetch handler notes the TCP peer with `notePeer(req, ip)`. Session and link cookies are
`Secure` only when the request came over https (direct, or `X-Forwarded-Proto: https` from a trusted proxy) or names
the host of an https `server.publicUrl` (`secureCookie(req)`), so a household on plain `http://<lan ip>:<port>` stays
signed in.

**Locked account (ADMIN-25).** An admin locks a person (`PATCH /api/v1/users/{us}` `locked`, MCP `user_manage`
update, the user page in both apps) for a login several people share, such as the public demo. A locked person still
signs in on any new device (password, device code, `/link`, a recovery link without a password) and may change the
language and sign itself out, but `requireUnlocked(me)` (defs.ts) refuses with 403 `auth.account-locked`, before any
step-up: the password change, TOTP start, confirm, off and new recovery codes, name or e-mail in `PATCH /api/v1/me`,
signing out other devices, OIDC connect and unlink, a recovery redeem that sets a password (and no recovery mail is
sent), agent tokens, OAuth consent and Tier 2 approvals (core/mcp `confirmGrant`), creating, changing and deleting profiles (core/profiles), new share links (core/share; revoking stays) and
Music's ListenBrainz and Last.fm connections. `Me.locked` says it, and both apps leave those controls out.

## Owns

| Table | Holds |
|---|---|
| `person` | `us_` ID, name (unique by `lower(name)`), language (UI, BCP 47 base code), optional e-mail (recovery only), `locked`, `createdAt` |
| `identity` | One way a person signs in: `kind` (`password`, `proxy`, `oidc`; later `passkey`), `subject` (the proxy e-mail; the OIDC `sub`, empty while an admin-linked e-mail waits; empty for password), `issuer` (OIDC only), `email` (OIDC: the admin-linked e-mail), `secret` (argon2id hash for password), `createdAt`, `lastUsedAt` (OIDC). Unique `(kind, issuer, subject)` where `subject` is not empty; at most one password and one OIDC identity per person. |
| `totp` | M4 (W5.3): person (primary key), sealed `secret`, `pendingSecret` and `pendingUntil`, `enabledAt`, `lastStep`, `recoveryHashes` (auth spec §18) |
| `session` | `dv_` ID, `tokenHash`, person, device name, platform, app version, active profile and its kids age limit, `createdAt`, `lastSeenAt`, `lastIp` |
| `device_code` | 8-digit code, `pollHash`, device name and platform, state (`pending`, `approved`, `denied`), the approving person, `expiresAt` |
| `invite` | `iv_` ID, `tokenHash`, made by, role, flags, libraries, uses left, `expiresAt`, `revokedAt` |
| `recovery_token` | `tokenHash`, person, made by (`mail` or an admin's ID), `expiresAt`, `usedAt` |

The daily `identity.prune-sessions` job deletes sessions idle for 180 days, expired recovery tokens, and invites that
are expired, used up or revoked.

The setup code, `/link` sessions, one-time exchange codes, OIDC transactions and throttle counters live in memory:
a restart voids them, which is safe.

## Provides (`Identity`, see `index.ts`)

- `resolveMe(req)`: the one way to learn the caller (auth spec §7). `requireMe(req)` throws `auth.sign-in-required`,
  and takes the language of `X-Catodi-Language` (what the app shows right now) for this answer; `GET /me` keeps the saved one.
- `stepUp(me, { totpCode? }, link?)`: the one step-up helper (auth spec §7); `link: true` is its link mode (§17).
- `person(id)`, `revokeSessions(personId, { except? })`.
- `setProfile(sessionId, profileId, kidsMaxAge)` and `refreshProfile(profileId, kidsMaxAge | "deleted")`: for
  core/profiles only.
- At start it calls `events.authorizeWith(...)` so `GET /api/v1/events` streams to sessions, re-checked every 60 s,
  and it emits `session.revoked` (subject the device ID) on every revocation.

## Settings

`auth.passwordMode`, `auth.proxyHeader`, `auth.proxyTrusted`, each with its reason in `defs.ts`; environment
`CATODI_PROXY_SECRET`, the only source of the proxy secret (ADMIN-18: no stored copy, so the proxy and Catodi read
one vault value).

M4 (W5.2), reasons to declare:

| Key | Default | Reason |
|---|---|---|
| `auth.oidcIssuer` | empty (off) | Only the household knows its identity provider |
| `auth.oidcClientId` | empty | The provider gives each app its own client |
| `auth.oidcClientSecret` (secret) | empty | Providers that make confidential clients need it; public clients use PKCE alone |
| `auth.oidcName` | `OIDC` | The button should say what people know ("Authentik", "Google") |
| `auth.oidcAllowedGroups` | empty | Lets the provider decide who may join; also what allows auto-create |
| `auth.oidcAdminGroups` | empty | Households that manage admins at the provider |

All `auth.*`, so changing them through MCP is Tier 2 (core/settings `needsApproval`).

## Routes

The `identity` routes of `packages/contract/core/identity.ts`. Admin routes and their MCP tools:

| Tool | Scope | Covers | Tier |
|---|---|---|---|
| `users` | `admin.read` | `listUsers`, `getUser`, `listUserDevices` | – |
| `user_manage` | `admin.write` | `createUser`, `updateUser`, `deleteUser`, `revokeUserDevice` | delete: 2; linking a proxy e-mail to an admin: 2; signing out someone else's devices: 1 |
| `user_recovery_link` | `admin.write` | `createRecoveryLink` | 2, link shown on the approval page |
| `invites` | `admin.write` | `listInvites`, `createInvite`, `revokeInvite` | manager invite: 2 (link on the approval page); viewer invite link returned once with `oneTimeCredential: true` |
| `user_manage` (M4) | `admin.write` | adds `resetUserTotp` (action `reset_totp`) and `oidcEmail` on create and update | reset_totp: 2; linking an OIDC e-mail to an admin: 2 (like the proxy e-mail) |
| `signin_test` (M4) | `admin.read` | `testOidc` | – |

People's own M4 routes (no tool: a person does them in the app): `startTotp`, `confirmTotp`, `turnOffTotp`,
`renewRecoveryCodes`, `connectMyOidc`, `reauthMyOidc`, `disconnectMyOidc`, `dismissMyOidcNotice`; the browser
routes `startOidcSignIn` and `oidcCallback`.

Deleting a person deletes their sessions, identities, invites made by them stay (made-by becomes null), and asks
`core.access` first (last-admin guard). Deleting is final; there is no trash for people. One path, `deletePerson`,
for an admin's delete (`deleteUser`, `user_manage`) and your own (`deleteMe`, APP-54): in one transaction, rows with a
foreign key to the person or their profiles cascade, and every module that keeps per-person rows without one
registers `onDeletePerson(tx, personId)` at start: video.reports and video.content-reports delete the person's
reports, video.playback their playback settings and the names in their playback sessions, music.discover the
"created for you" cache of their profiles, core.backup their merge-ledger facts (the mapping row stays, emptied, so
a later merge of the same file leaves them out), and this module the IP of their activity entries (the entries stay,
named by ID only). `servers/*/delete-me.test.ts` checks that no column naming a person or profile still holds theirs.

`deleteMe` (`DELETE /api/v1/me`) is a person's own delete: refused on a kids profile (`access.kids-profile`), for a
locked account (`auth.account-locked`) and for the last enabled admin (`access.last-admin`), behind the link step-up
(auth spec §17) with one difference: an OIDC person without a password or two-step is not sent to the provider, the
session is the proof (as for a proxy person). It clears the cookie. No MCP tool: a person does it in the app.

## Tests

The auth spec's eight rules (§2) and its §§4–12 limits, each as a `bun test` against a real Postgres schema with an
injected clock (`identity.test.ts` for W1.2, `onboarding.test.ts` for W1.4, which repeats rule 1 for the setup,
invite, device-code and recovery sources). W1.4's flows also run once through `packages/client`
(`servers/catodi/onboarding.test.ts`): fresh database → setup → admin; invite → person; device code approved → TV
session.

M4: W5.2's tests in `oidc/oidc.test.ts` against `tools/fake-oidc`, W5.3's in `totp/totp.test.ts`, each listed in auth
spec §§17–18; the eight rules of §2 get an OIDC row (rule 1: an OIDC session answers like the others; rule 4:
`blocked` with OIDC on).
