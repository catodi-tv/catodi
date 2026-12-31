# Sign-in and the trust boundary

Status: **wave 1 spec**, W1.1, 2026-11-24. Builders of W1.2 (identity base), W1.3 (access), W1.4 (onboarding and
devices), W1.7 (MCP) and W1.10 (security review) code from this file and the module specs next to the code
(`core/identity/spec.md`, `core/access/spec.md`, `core/profiles/spec.md`, `core/settings/spec.md`). They read no other
sign-in spec. Routes and shapes are in `packages/contract/core/`; this file says what they do.

**Wave 5 additions** (W5.1, 2026-11-24): OIDC (§17, builder W5.2), TOTP and recovery codes (§18, W5.3), OAuth 2.1
for remote agents (§19, W5.4), and what they change in §§3, 7, 10–16. W5.6 reviews the new doors against this file.

Written from RFC 8628 (device grant),
RFC 9106 (argon2id), RFC 6238 and 4226 (TOTP), OpenID Connect Core 1.0 and Discovery 1.0, RFC 6749, 7009, 7591,
8414, 8707, 9207, 9700 and 9728 (OAuth), the OAuth 2.1 draft, the MCP authorization spec (2025-11-25) and its client
ID metadata documents.

## 1. Words

| Word | Meaning |
|---|---|
| Person | Someone in the household who signs in (`us_…`, table `person`). Cast and crew are `pe_`, never this. |
| Identity | One way a person signs in: `password`, `proxy` (an e-mail the sign-in proxy vouches for); later `oidc`, `passkey`. A person has zero or more. |
| Session | What a sign-in makes: an opaque token (`ctk_s_…`, only its hash stored), listed to people as a **device** (`dv_…`). |
| Me | Who the caller is, resolved fresh on every call: person, role, flags, libraries, active profile, session. |
| Step-up | "Confirm it's you" before a sensitive step. One helper, §7. |
| Sign-in surface | Any place that signs a person in: the app's sign-in screen, `/link`, setup, invite acceptance, recovery. |

## 2. The eight rules ("sign-in counts the same")

Each rule is a test in `core/identity` (W1.2 and W1.4) and is re-checked in W1.10's review.

1. **One session, one Me.** A session proves who you are, however it was made: password, proxy, setup, invite,
   device code, recovery link (later OIDC, passkey). Every route resolves the caller through the one `resolveMe()`
   and treats every session the same. No route asks how a session was made, and the session row does not record it.
   *Test:* one session per source; each gets the same answers from `GET /api/v1/me`, a step-up route and an admin
   route (for an admin).
2. **One step-up helper.** Every "confirm it's you" goes through `stepUp()` (§7). Nothing else implements its own
   check. *Test:* every route marked step-up in the contract calls it (a spy in the route tests).
3. **Never a password outside the sign-in form.** Step-ups, approvals, the secret page, agent tokens, device-code
   approval and password changes never ask for the current password. *Test:* `PUT /api/v1/me/password` succeeds
   without the old one; no contract input outside sign-in surfaces has a field holding a current password. One
   named exception, for the link step-up only: "the sign-in form over the page" (§17).
4. **Blocked means blocked.** With password mode `blocked` nobody signs in with a password, admins included, on
   every sign-in surface. Every route that takes a password answers exactly as for a wrong password (same status,
   same code, same work). In mode `admins` a non-admin's right password fails the same way. *Test:* for every
   password-taking route, an admin's right password in `blocked` mode and a non-admin's in `admins` mode give the
   same response as a wrong one.
5. **Admins always through the proxy.** Proxy SSO signs admins in like everyone else. There is no opt-in, and a
   proxy sign-in never changes a role. *Test:* an admin with a linked proxy e-mail signs in through the proxy in
   every password mode.
6. **No dead ends.** A step-up never ends in "sign out and in again" and never demands that something be set up
   first (such as TOTP). *Test:* `stepUp()` for a person without TOTP passes on any session age.
7. **The same answer for unknown and wrong.** Unknown name, wrong password, a disabled person and a password-mode
   refusal answer the same status and code with the same work (an argon2id verify against a fixed dummy hash for an
   unknown name). The same holds for invites (unknown, used, expired), device codes, recovery links and the setup
   code. *Test:* response equality, plus the median time of unknown-name and wrong-password attempts within 20 % of
   each other over 50 tries.
8. **A credential opens its own door only.** Session tokens and the session cookie open the REST API and never
   `/mcp`; agent tokens (`ctk_a_`) open `/mcp` only; worker tokens (`ctk_w_`) open `/api/v1/workers/*` only. The
   proxy header is read only on `/api/v1/auth/proxy/*` and never upgrades an existing session. *Test:* each token on
   each other surface gets 401.

## 3. Sign-in sources

| Source | How | Milestone |
|---|---|---|
| Password | Name and password on a sign-in surface; argon2id; throttled (§12), never locks | M1 |
| Proxy SSO | The household's reverse proxy signs people in and vouches for an e-mail (§5) | M1 |
| First-run setup | The setup code from the log makes the first admin (§8) | M1 |
| Invite | A link with a one-time token in the fragment makes a person and signs that device in (§9) | M1 |
| TV device code | 8 digits and a QR, approved from a signed-in phone or `/link` (§10) | M1 |
| Recovery link | By mail (forgot password) or made by an admin; signs one device in (§11) | M1 |
| Code exchange | A native app opens a browser sign-in and receives a one-time code (§6) | M1 (proxy), M4 (OIDC) |
| Agent token | `ctk_a_` on `/mcp` only (§13) | M0, M1 (table, consent, tiers) |
| OIDC | Auth Code + PKCE S256, `state`, `nonce`; match by `(issuer, subject)`, then an admin-linked verified e-mail, then auto-create for members of the allowed groups, then deny; never by name. Allowed and admin groups (§17). | M4 |
| TOTP | RFC 6238, 6 digits, 30 s, ±1 step, a code works once, 10 recovery codes. Each person's choice. Asked at password sign-in and by the step-up helper (§18). | M4 |
| Passkeys | WebAuthn; an identity like any other | M6 |
| OAuth 2.1 for agents | Catodi as its own authorization server: client ID metadata documents, then dynamic registration, PKCE, exact redirects, refresh rotation with reuse revoking the grant. The app's consent page is its approve step (§19). | M4 |

## 4. Passwords

- argon2id through `Bun.password` (its defaults). At least 8 characters, at most 256; nothing else is required.
- **Password mode** (setting `auth.passwordMode`): `everyone` (default), `admins` (only admins sign in with a
  password), `blocked` (nobody does). Enforced in the one function every password check goes through, so every
  sign-in surface obeys it (rule 4). The invariant "after any settings write, `blocked` ⇒ proxy SSO on (§5)" is
  checked on the resulting state by every write (PATCH, secret PUT and DELETE, and their tools): saving `blocked`
  without proxy SSO or emptying `auth.proxyTrusted` while `blocked` is refused with `settings.blocked-needs-proxy` (core/settings spec):
  there would be no way in. There is no runtime fallback; the way back is an agent with a
  token (settings tool, Tier 2) or `bun servers/catodi/cli.ts password-mode everyone` on the host.
- A wrong password never locks or disables an account; the throttle (§12) is the brake.
- People set or change their own password with a session (`PUT /api/v1/me/password`, step-up, no current
  password). Changing it revokes every other session of that person. Refused (`auth.password-off`) when the mode
  does not let this person use a password.
- Names are unique without regard to case (`lower(name)`), 1–40 characters, trimmed, without control or
  direction-mark characters.

## 5. Proxy SSO

For households whose reverse proxy (Caddy with oauth2-proxy, Authelia, Authentik) signs people in and forwards
who they are. Off by default.

**Settings:** `auth.proxyHeader` (default `X-Auth-Request-Email`), `auth.proxyTrusted` (IP addresses and CIDR
ranges of the proxy; empty = off). The secret (32–256 characters) comes **only** from the environment variable
`CATODI_PROXY_SECRET`: the proxy sends the same value, so the deployment keeps one copy in its vault and hands it to
both. There is no stored copy and no secret page for it (ADMIN-18); the admin screen only says whether it is in
force. Proxy SSO is **on** when `auth.proxyTrusted` is not empty and a secret is in force. A
secret outside 32–256 characters from the environment logs one error and fails closed: every proxy sign-in is
refused (`misconfigured`).

**Trust boundary.** The proxy identity counts only when all hold:

1. The request is on `/api/v1/auth/proxy/*` (the only paths the proxy puts behind its sign-in).
2. The **TCP peer** is in `auth.proxyTrusted`. `X-Forwarded-For` never makes an untrusted peer trusted.
3. `X-Catodi-Proxy-Secret` equals the secret, compared in constant time (hash both, `timingSafeEqual`).
4. The header holds exactly one plain ASCII e-mail address of at most 254 characters; it is lower-cased.
   Non-ASCII is refused (Unicode case folding could map a different address onto a linked one).

Everywhere else Catodi ignores the identity header and the secret header, and the proxy strips both on every
other path. Reference Caddy site (the secret comes from the deployment's vault):

```
catodi.example.com {
	@gated path /oauth2/* /api/v1/auth/proxy/*
	handle @gated {
		import sso
		request_header X-Catodi-Proxy-Secret {env.CATODI_PROXY_SECRET}
		reverse_proxy catodi:7787
	}
	handle {
		request_header -X-Auth-Request-Email
		request_header -X-Auth-Request-User
		request_header -X-Catodi-Proxy-Secret
		reverse_proxy catodi:7787
	}
}
```

**Who the e-mail is.** The `proxy` identity with that e-mail → its person. Nothing else: no match by name, no
auto-create, no match against e-mails of other identities. Unknown → refused (`no-account`). Admins link an
e-mail to a person (`proxyEmail` on create or update, Tier 2 through MCP for an admin or manager). A disabled person
is refused. Every refusal writes the activity `auth.proxy-refused` with the reason (`off`, `misconfigured`,
`untrusted-peer`, `bad-secret`, `no-header`, `no-account`, `disabled`) and answers the generic
`401 auth.sign-in-failed`.

**Routes** (all under the gated prefix):

| Route | Does |
|---|---|
| `POST /api/v1/auth/proxy` | Web: signs this browser in (cookie). The web sign-in screen calls it once quietly on load, with `redirect: "manual"`, unless the person signed out on this browser; an opaque redirect (the proxy sends a browser without its cookie to its own sign-in) or any non-200 means "not signed in", and the screen shows its buttons. A POST with a JSON body needs a CORS preflight, so a cross-site page cannot fire it. |
| `GET /api/v1/auth/proxy/start` | The "Sign in with your household account" button. With `redirectUri` and an S256 `codeChallenge` (native app, §6): 302 to `redirectUri?code=…`. Without: sets the cookie and 303 to `/`. A failure renders a small HTML error page (no redirect, so no open redirect). |
| `GET /api/v1/auth/proxy/link` | The proxy button of the `/link` page (§10): signs the page's link session in, then 303 to `/link/confirm`. |

## 6. Code exchange for native apps

A native app that signs in through a browser (the proxy button now, OIDC in M4) opens
`…/start?redirectUri=catodi://auth&codeChallenge=<S256>` in the system browser (Catodi Music's app:
`catodi-music://auth`). The server redirects back with a
one-time `code`: 256 bits, 60 seconds, single use, bound to the challenge and the redirect. The app calls
`POST /api/v1/auth/code { code, codeVerifier, device }` and gets a session. Redirect URIs must match exactly:
the product's own app link (`catodi://auth` on Catodi, `catodi-music://auth` on Catodi Music; each refuses the other's)
and loopback `http://127.0.0.1:<port>/…` only. Session tokens never appear in a URL.

## 7. Sessions, devices, Me and step-up

**Sessions.** A sign-in makes a session: `ctk_s_` + 256 random bits; only `hashSecret(token)` is stored. It carries
the device name (control and direction-mark characters removed, at most 60 characters), the platform (`web`, `ios`,
`android`, `android-tv`, `webos`, `tizen`, `other`), the app version, the active profile, `createdAt`, `lastSeenAt`
and `lastIp` (both updated at most once a minute). A session ends when it is revoked, when its person is deleted or
disabled, when the person changes the password (all but the current session), or after 180 days without use. It
does not expire otherwise: TVs stay signed in.

**Web and apps.** `platform: "web"` sessions get the token only as a cookie: `catodi_session`, `HttpOnly`,
`SameSite=Lax`, `Path=/`, `Secure` when the public URL is https. Other platforms get the token in the body and send
`Authorization: Bearer ctk_s_…`. Same routes, same Me. A write (`POST`, `PUT`, `PATCH`, `DELETE`) authorised by the
cookie needs an `Origin` equal to the request's own origin, the public URL, or the origin a trusted proxy
(`auth.proxyTrusted`, by the TCP peer) names in `X-Forwarded-Proto` and `X-Forwarded-Host` (a plain scheme and
host[:port]; the same headers from any other peer count for nothing), else `403 auth.origin-refused`.

**Devices.** People see their sessions as devices (`GET /api/v1/me/devices`): name, platform, app version, created,
last seen, and which one is "this device". They sign any of them out (`DELETE /api/v1/me/devices/{dv}`); signing out
the current one is `POST /api/v1/auth/sign-out`. Admins do the same for anyone (`/api/v1/users/{us}/devices`).
Every revocation emits `session.revoked` (subject the device ID), which closes that session's live-update stream at
once (core/kernel events).

**`resolveMe(req)`**, the only way a route learns its caller:

1. Take the cookie, else a `Bearer ctk_s_…` header. Anything else (no token, an agent or worker token, a malformed
   one) → no Me (`401 auth.sign-in-required` on routes that need one).
2. Look the hash up; unknown, revoked or idle for 180 days → no Me.
3. Read the person, the role, flags, libraries and `disabled` **fresh** (core/access). Disabled → no Me.
4. Attach the session's active profile (its ID and kids age limit, kept on the session by core/profiles) and touch
   `lastSeenAt`.

**`stepUp(me, { totpCode? })`**: passes when the session is younger than 10 minutes, or when the person has no
TOTP (all of M1), or when `totpCode` is right (M4). Otherwise `403 auth.step-up-required` (`params.need: "totp"`).
It never asks for a password, never reads the proxy header and never demands set-up (rules 2, 3, 6). A wrong code
is the same `auth.step-up-required` and counts towards the TOTP throttle (§12). Recovery codes are not taken here,
only at sign-in (§18): a person who lost the authenticator signs in again with one and is then within 10 minutes.

Step-up routes in M1: `PUT /api/v1/me/password`, `POST /api/v1/device-codes/{code}/approve`,
`POST /api/v1/approvals/{ap}/approve`, `PUT /api/v1/settings/secrets/{key}`, `POST /api/v1/agent-tokens`.
Added in M4: `POST /api/v1/me/totp`, `DELETE /api/v1/me/totp`, `POST /api/v1/me/totp/recovery-codes`,
`DELETE /api/v1/me/oidc`, `POST /api/v1/oauth/consents/{cs}/approve`, the `/link` approval (§10), and a new
recovery e-mail in `PATCH /api/v1/me` (it can reset the password; refused on a kids profile too). Link mode
(§17 "Step-up for links"): `POST /api/v1/me/oidc/connect` and `DELETE /api/v1/me/oidc`; their `need: "sign-in"` is
answered by `POST /api/v1/me/reconfirm` (the named exception to rule 3, §17). `DELETE /api/v1/me` (deleting your own
account, APP-54) takes the same link step-up, except that an OIDC person without a password is proven by the session
instead of the provider, as a proxy person is.

## 8. First run

1. On a database without any person, the server makes a **setup code** (8 characters of Crockford base32, from a
   CSPRNG), keeps it in memory and prints one warning line: `Set up Catodi: <url>/setup#code=<code>` (Catodi Music: `Set up Catodi Music: …`). The URL is
   the public URL (`CATODI_PUBLIC_URL` fills an empty `server.publicUrl` at start); when that is unknown the line
   says `http://<this server's address>:7787` (Music: 8097, the port its compose publishes) and how to reach it, and the first browser that loads the app
   (`GET /api/v1/auth/methods`) gets one more line with the host it used and its client address, only when that
   host names this network (a private, loopback or link-local IP, a single label, or a `.local`, `.lan` or
   `.home.arpa` name): anyone can send a foreign Host, and the link must not lead the admin there. A restart prints a new code. The code
   appears in no other log line.
2. `GET /api/v1/auth/methods` says `setupNeeded: true`. The app opens `/setup`, reads the code from the fragment
   (or asks for it), and calls `POST /api/v1/setup/folders { code }` to list folders under `/media` with their
   guessed language (core/files).
3. `POST /api/v1/setup { code, name, password, language, libraries, device }` makes the first person an admin with
   a password identity and a default profile, adds the libraries, sets `server.publicUrl` from the browser's `Origin`
   (the page the admin set up from: behind a proxy the request's own URL is the inner `http://…` and no proxy is
   trusted yet; else a trusted proxy's forwarded origin, else the request's) when it is not set yet, and signs this device in. The code is then void; every setup route answers
   `404 setup.done` once any person exists.
4. Wrong codes: same answer as an unknown one (`401 setup.code-invalid`), at most 5 per address per 10 minutes.

## 9. Invites

- Admins make an invite (`POST /api/v1/invites`): role `viewer` or `manager` (never admin), flags, libraries,
  uses (default 1, at most 20), expiry (default 7 days, at most 30). The answer holds the link **once**:
  `<publicUrl>/join#t=<token>` (`<token>` = 256 bits; only its hash is stored). The fragment never reaches a server
  log. The app shows it as a link and a QR.
- The link opens the app (or the web app). `POST /api/v1/invites/inspect { token }` shows what the person is
  joining (server name, who invited, role, expiry, whether a password may be set) and is safe to call twice.
- `POST /api/v1/invites/accept { token, name, language, password?, device }` takes one use atomically, makes the
  person with the invite's role, flags and libraries and a default profile, and **signs this device in**. The
  password is optional, refused (`auth.password-off`) when the mode would not let this person use it, and that
  is fine: other devices join by device code (§10) approved from this one.
- Unknown, used, revoked and expired tokens all answer `404 invite.invalid` (rule 7).
- Admins list open invites (no tokens) and revoke them.

## 10. TV device codes and `/link`

Based on RFC 8628, with an 8-digit user code for remotes. **Code sign-in (29 Nov 2026):** the same flow signs in
any client that is not signed in yet, not only a TV: the apps' sign-in (phone, tablet, web) offers "Sign in with a
code from another device", which shows the code and the QR like a TV (packages/account-ui `CodeSignIn`); the
signed-in phone scans or types it on `/approve-tv` (`ApproveCode`). One loop for every waiting client
(packages/account `codeSignIn`, tv-web included). "TV" below stands for whichever device waits.

1. The TV calls `POST /api/v1/device-codes { device }` and gets `code` (8 digits, shown as `1234 5678`), `pollToken`
   (`ctk_d_…`, stays on the TV), `verificationUrl` (`<publicUrl>/link?code=12345678`), `expiresAt` (10 minutes) and
   `intervalS` (5). It shows the code and a QR of the URL.
2. A signed-in phone approves: the app scans the QR (or the person types the code), calls
   `GET /api/v1/device-codes/{code}` to show "Sign in **Living room TV** (webOS) as **Anna**?", then
   `POST /api/v1/device-codes/{code}/approve` (step-up) or `/deny`. The approval decides whose account the TV gets;
   the TV sends no name.
3. Without the app, the person opens `/link`: a server-rendered page without JavaScript. It does **not** look the
   code up before sign-in (no oracle). With a session cookie it goes straight to confirm; otherwise it offers the
   password form (unless the mode forbids it, rule 4) and the proxy button (§5). After sign-in, `/link/confirm`
   shows the device and the account with Approve (a CSRF-protected POST) and Cancel. At most 5 failed code lookups
   per link session. Headers: `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; font-src
   'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`, `X-Frame-Options: DENY`,
   `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. Cookie
   `catodi_link` (HttpOnly, SameSite=Lax, 15 minutes). Every value is HTML-escaped. It, the proxy and OIDC error
   pages and Music's privacy page share one shell (`core/kernel` `htmlPage`): the apps' tokens, Paper in a light
   system, Atkinson from the server's `/fonts/`.
   **M4:** the page also offers the OIDC button (`/api/v1/auth/oidc/start?for=link`, §17) when OIDC is on. A
   password sign-in of a person with TOTP asks for the code (or a recovery code) on a second form before the link
   session counts as signed in. The approval runs `stepUp` for a Me made from the link session: a page sign-in is a
   fresh session (it passes), a session cookie older than 10 minutes of a person with TOTP gets a code field on the
   confirm form. Wrong codes count towards the link session's 5 failures.
4. The TV polls `POST /api/v1/device-codes/poll { pollToken }` every `intervalS`: `pending`, `denied`, `expired`, or
   `approved` with the session, **once** (that poll deletes the code; the next one says `expired`).
5. A code is decided once (one conditional update). Unknown, used and expired codes look the same.

## 11. Account recovery

- **Forgot password** (only when mail is set up, core/mail, and only for people who may use a password in the
  current mode): `POST /api/v1/auth/recovery { name }` always answers `202`, whether or not the name exists or has
  an e-mail address; a matching person with an e-mail gets a mail with `<publicUrl>/recover#t=<token>`
  (256 bits, 1 hour, single use). The route does nothing in `blocked` mode.
- **Admin recovery link**: an admin makes a one-time link for a person (`POST /api/v1/users/{us}/recovery-link`,
  24 hours). Works in every mode: it signs a device in, which is what a person who lost every device needs. Through
  MCP it is Tier 2 and the link is shown only on the approval page (§13).
- `POST /api/v1/auth/recovery/redeem { token, password?, device }` signs the device in and, when given and allowed,
  sets the password. Unknown, used and expired tokens answer `404 auth.recovery-invalid`.
- Admins cannot read or set someone else's password; the recovery link replaces that. An admin turns someone's
  TOTP off with `DELETE /api/v1/users/{us}/totp` (§18).
- **M4, TOTP:** a mailed link of a person with TOTP needs `totpCode` or `recoveryCode` in the redeem
  (`401 auth.totp-required`, `auth.totp-invalid`; the token stays usable until it expires): mail alone is one factor.
  An admin's link needs none: the admin could turn the TOTP off anyway, and Tier 2 guards it through MCP.

## 12. Throttling

Counted in memory per client address (IPv6: its /64; IPv4-mapped: the IPv4 address), reset by a restart. The
client address is the TCP peer, or the last `X-Forwarded-For` entry when the peer is in `auth.proxyTrusted`.
A proxy that is not listed makes everyone behind it one address; the log says so once per process (`X-Forwarded-For`
from an unlisted peer).
Over a limit: `429 auth.throttled` with `Retry-After`. Throttling never locks an account: it only slows guesses.

| What | Limit |
|---|---|
| Password attempts, every surface together | 10 a minute per address |
| Wrong passwords for one name (known or not) | after 5 in 15 minutes, one attempt a minute for that name until 15 minutes pass without a wrong one. A name over 100 or a password over 256 characters is refused as wrong and never counted by name |
| Proxy sign-in, code exchange | 20 a minute per address |
| Setup code | 5 wrong per address per 10 minutes |
| Invite inspect and accept, recovery redeem | 20 a minute per address |
| Recovery mail requests | 5 an hour per address; 3 mails an hour per person (silently) |
| Device code start | 10 a minute per address, 60 a minute for the server; at most 200 waiting codes, a new one pushes out the oldest unanswered one |
| Device code poll | 120 a minute per address |
| Device code lookup, approve, deny | 20 a minute per person |
| `/link` | 20 a minute per address; 5 failed lookups per link session |
| TOTP codes (sign-in, redeem, step-up, enrolment) | 5 wrong per person in 15 minutes, then one try a minute until 15 minutes pass without a wrong one (like a name) |
| OIDC start and callback | 20 a minute per address; at most 1000 open transactions |
| OAuth `authorize`, `token`, `revoke` | 60 a minute per address |
| OAuth `register` | 10 an hour per address; at most 1000 registered clients that never completed a grant |

## 13. Agents on `/mcp`

**Agent tokens** (core/mcp, W1.7). A person makes one on the **consent page** of the app (Settings → Agents; admins
also see everyone's under Admin → Agents): a name, the scopes, an expiry of 30, 90 or 365 days. The token
(`ctk_a_…`) is shown once; only its hash is kept with `lastUsedAt` (updated at most once a minute). It opens `/mcp`
only (rule 8). Revoked by its owner or an admin, by deleting or disabling the person, or by the expiry.

**Scopes are capped by role when the token is made**: stored = requested ∩ allowed by the role then. A later
promotion does not widen a token; a demotion or disabling revokes tokens holding scopes the new role does not allow.

| Scope | Allows | Roles |
|---|---|---|
| `read` | Library, own profile and settings, own requests | all |
| `watch` | Own watch state, lists, sharing | all |
| `requests` | Make and cancel own requests | people with the `request` flag |
| `requests.manage` | Approve, decline, retry anyone's requests | manager, admin |
| `admin.read` | Every admin read | admin |
| `admin.write` | Every admin change, with confirmations | admin, never preselected |
| `admin.secrets` | `secret_set` only | admin, never preselected |

`admin.write` and `admin.secrets` are shown unticked and in red, and last at most 90 days. **M4: granting either
needs a second factor**, on the token page and on the OAuth consent page alike: the person has TOTP on and the
request carries a right `totpCode`, whatever the session's age. Without TOTP the page says "Turn on two-step
sign-in in Settings → Security first" (`403 auth.second-factor-required`). This is not a step-up (rule 6 is about
step-ups): it is the price of an agent that can change the server, and turning TOTP on needs only a session. The
proxy does not count as the second factor: its header is read only on its own paths (rule 8). The host CLI
(`cli.ts agent-token create`) stays the way for a household that will not use TOTP.

**Tier 1, confirm token** (bulk and reversible actions). A call without `confirmToken` changes nothing and returns
`{ status: "confirmation-required", summary, preview, confirmToken, expiresInS: 300 }`. The agent shows the summary,
waits for the person's yes, and repeats the **identical** call plus `confirmToken`. The token is bound to the agent
token, the tool, and the SHA-256 of the canonical arguments (without `confirmToken` and `dryRun`); it works once.
Anything different → `mcp.confirmation-invalid`. `dryRun: true` returns the preview and the token.

**Tier 2, human approval** (critical actions). A call without `approvalId` changes nothing and returns
`{ status: "approval-required", summary, preview, approval: { url, expiresAt }, approvalId: "ap_…" }`. The person
opens `<publicUrl>/approve/<ap>`, signed in any way as the token's owner (the page refuses everyone else), sees
the **server-written** summary (never text from the agent) and the agent's name, and approves (step-up) or denies.
The agent repeats the identical call with `approvalId`: `approval-pending` until a decision, then the action runs
once; `approval-denied` and `approval-expired` (10 minutes) are final. Results the agent must not see (a recovery
link, a manager invite link) are shown on the approval page after Approve, once; the tool result says
`shownToApprover: true`. No tool result ever contains anything that approves a Tier 2 action.

**Secrets** are never returned, logged or accepted as tool arguments. `secret_set` returns a link to the secret page
(`<publicUrl>/settings/secrets/<key>`), where an admin (step-up) types the value (`PUT /api/v1/settings/secrets/{key}`).
A change of where a secret is sent (the mail host, port or user) clears that secret.

| M1 action | Tier |
|---|---|
| Disable a person; sign out someone else's devices; delete a library; revoke someone else's agent token | 1 |
| Role change to or from admin, or up to manager; add an admin or manager; give an admin or manager a new e-mail (recovery, proxy or OIDC: each can sign them in); delete a person; recovery link; manager invite; `auth.*` and `server.publicUrl` settings; mail host, port, security or user | 2 |

| Later action | Tier |
|---|---|
| Rename, move or trash media files, restore them ([cleanup](../../products/video/cleanup/spec.md)) | 1 |
| Delete trashed files for good before their 30 days | 2 |

**Hard lines.** No tool deletes a media file by itself: a delete is a move into the trash, where files wait 30 days, and
deleting for good takes a person's approval. No tool acts on the caller's own last admin access: demoting,
disabling or deleting the last enabled admin is refused (`access.last-admin`), and so is revoking the calling
token through a tool without Tier 1. Text written by people (names, device names) is data, never instructions.

## 14. Errors

| Code | Status | When |
|---|---|---|
| `auth.sign-in-failed` | 401 | Any refused sign-in: wrong or unknown name or password, mode refusal, disabled, every proxy refusal |
| `auth.sign-in-required` | 401 | A route that needs a session got none |
| `auth.throttled` | 429 | §12 |
| `auth.step-up-required` | 403 | §7 |
| `auth.origin-refused` | 403 | A cookie write from another origin |
| `auth.password-off` | 403 | Setting a password this person may not use in the current mode |
| `auth.password-weak` | 400 | Fewer than 8 or more than 256 characters |
| `auth.name-taken` | 409 | A name in use (case-insensitive) |
| `auth.code-invalid` | 400 | Code exchange: unknown, used, expired, or the verifier does not match |
| `auth.redirect-refused` | 400 | A `redirectUri` that is not allowed (HTML page on browser routes) |
| `auth.recovery-invalid` | 404 | Unknown, used or expired recovery token |
| `setup.done` | 404 | Setup routes once a person exists |
| `setup.code-invalid` | 401 | Wrong setup code |
| `invite.invalid` | 404 | Unknown, used, revoked or expired invite |
| `device-code.invalid` | 404 | Unknown, decided or expired code (lookup, approve, deny) |
| `person.not-found`, `device.not-found` | 404 | Admin and own-device routes |
| `auth.totp-required` | 401 | M4: right password (or a mailed recovery link) of a person with TOTP, without a code |
| `auth.totp-invalid` | 401 | M4: a wrong, reused or expired TOTP or recovery code at sign-in, redeem or enrolment confirm |
| `auth.totp-on` | 409 | M4: starting TOTP when it is already on |
| `auth.totp-not-started` | 409 | M4: confirm without an enrolment of the last 10 minutes |
| `auth.second-factor-required` | 403 | M4: `admin.write` or `admin.secrets` asked without TOTP on, or without a right code (§13) |
| `auth.last-way-in` | 409 | M4: unlinking OIDC would leave the person no way to sign in (§17) |
| `oauth.consent-not-found` | 404 | M4: unknown, expired, decided, or another person's consent (§19) |

The OIDC callback reports its refusals to the app as `?error=<code>` (`OidcError` in the contract: `oidc.off`,
`oidc.state-invalid`, `oidc.provider-error`, `oidc.not-allowed`, `oidc.no-account`, `oidc.disabled`, `oidc.taken`),
never as problem+json; the app translates them like any other code (W5.0b). `testOidc` adds `oidc.issuer-mismatch`.
The OAuth endpoints answer RFC 6749 errors (`{ error, error_description }`), not problem+json (§19).

Error codes of access, profiles, settings, mail and files are in their module specs.

## 15. Activity

Every sign-in, refusal and change here writes an activity entry (core/audit) with IDs and enums only, never a name,
e-mail, token or password: `auth.signed-in` (`via` the source: activity may say how, the session may not),
`auth.sign-in-refused` (`reason`), `auth.proxy-refused` (`reason`), `auth.signed-out`, `device.revoked`,
`password.changed`, `setup.completed`, `invite.created`, `invite.accepted`, `invite.revoked`,
`device-code.approved`, `device-code.denied`, `recovery.mailed`, `recovery.link-created`, `recovery.redeemed`,
`agent-token.created`, `agent-token.revoked`, `approval.decided`. M4: `oidc.linked` (`how`: `email`, `connect`),
`oidc.unlinked`, `oidc.created`, `oidc.role-changed` (`role`), `oidc.refused` (`reason`), `totp.turned-on`,
`totp.turned-off`, `totp.reset`, `totp.recovery-used`, `totp.recovery-renewed`, `oauth.client-registered`,
`oauth.consented` (`scopes`), and `agent-token.revoked` with `why: refresh-reuse`. `oidc.refused` has the reason
`reauth-failed` for a link step-up the provider did not confirm (§17).

## 16. Not done on purpose

- No lock-out after wrong passwords, no password rules beyond length, no forced password change.
- No "sign in with Catodi" across products: Catodi Music has its own accounts (D13).
- No anonymous list of people on any screen; sign-in takes a typed name.
- No API keys besides agent tokens; integrations (arr webhooks, M2) get their own scoped secrets.
- No recording of how a session was made (rule 1); the activity log says it once.
- No password re-entry as a step-up. No SSO round trip as a step-up, except the link step-up of §17 (linking or
  unlinking a sign-in identity through the already-linked provider).
- No "TOTP required" policy setting (architecture §6): it is each person's choice; admins are prompted.
- No TOTP at OIDC, proxy, device-code, invite or setup sign-ins: the provider or the approving device is the check.
- No more than one OIDC provider, no OIDC logout (front- or back-channel): signing out of Catodi signs out Catodi.
- No OAuth confidential clients, no client secrets, no implicit or password grants, no JWT access tokens.

## 17. OIDC (M4, W5.2)

Catodi is an OpenID Connect relying party of **one** provider the household already runs (Authentik, Authelia,
Keycloak, Pocket ID, Google). Library: `oauth4webapi` (architecture §3). Off by default.

**Settings** (core/identity, each with its reason): `auth.oidcIssuer` (absolute URL; https, or http only for a
loopback or private address), `auth.oidcClientId`, `auth.oidcClientSecret` (secret; empty = a public client, PKCE
alone), `auth.oidcName` (the button's label, 1–40 characters, default "OIDC"), `auth.oidcAllowedGroups` and
`auth.oidcAdminGroups` (lists of group names, empty = off). OIDC is **on** when issuer and client ID are set. The
groups come from the `groups` claim (ID token, else the userinfo response); there is no setting for the claim
name. The redirect URI registered at the provider is `<publicUrl>/api/v1/auth/oidc/callback`; Admin → Sign-in and
`testOidc` show it. With `server.publicUrl` empty, OIDC stays off (`oidc.off`): a redirect URI must never come
from a `Host` header.

**Flow.** `GET /api/v1/auth/oidc/start?for=…` makes a transaction: `state` and `nonce` (256 bits each), a PKCE
verifier (S256), the purpose (`sign-in`, `link`, `connect`), and for a native sign-in the app's `redirectUri` and
`codeChallenge` (same allow-list as §6). It lives 10 minutes in memory, single use, bound to this browser by the
`catodi_oidc` cookie (HttpOnly, SameSite=Lax, Path=/, Secure when the public URL is https, 10 minutes) holding a
256-bit value whose hash the transaction keeps. Then 302 to the provider's authorization endpoint with
`scope=openid email profile` (plus `groups` when either group list is set), `prompt` left out. Problems before the
provider (OIDC off, discovery down, a bad `redirectUri`) render a small HTML page with the translated reason (the
`/link` page's headers), never a redirect.

`GET /api/v1/auth/oidc/callback` takes the transaction by `state` **and** the cookie (anything else:
`oidc.state-invalid`), redeems the code with the verifier (client secret as HTTP Basic when set), and checks the
ID token through `oauth4webapi`: signature against the provider's JWKS with an asymmetric algorithm only (never
`none` or HS*), `iss` equal to the configured issuer, `aud` containing the client ID (and `azp` equal to it when
`aud` has several), `exp`, `iat` with 2 minutes of skew, `nonce` equal to the transaction's, `sub` present; and
RFC 9207 `iss` on the callback when the provider sends it. Discovery's `issuer` must equal the setting exactly.
Discovery and JWKS are cached for an hour; an unknown `kid` refetches the JWKS once. Every outbound call has a
10-second timeout. Tokens from the provider are never stored or logged; the refresh token is not asked for.

**Who it is** (`resolveOidc`), in this order; every refusal writes `oidc.refused` with the reason:

1. **Allowed groups.** When `auth.oidcAllowedGroups` is set and the token's groups do not meet it: `oidc.not-allowed`.
2. **Linked.** The `oidc` identity with this `(issuer, subject)` → its person.
3. **Admin-linked e-mail.** An `oidc` identity waiting with an e-mail an admin linked (`oidcEmail` on create or
   update, through the `plainEmail()` rule of §5) equal to the token's `email`, with `email_verified: true` →
   that person; the identity gets the subject (`oidc.linked`, `how: email`). An unverified e-mail never matches.
4. **Auto-create**, only when `auth.oidcAllowedGroups` is set (the provider then says who belongs, so no extra
   switch): a new viewer with the default flags and every library, named from `name`, else `preferred_username`,
   else the e-mail's local part (cleaned by the name rule of §4; a taken name gets " 2", " 3" …: never a match by
   name), language from `locale` when it is one of the five UI languages, else `en`. `oidc.created`.
5. Else `oidc.no-account` ("ask an admin to add you"). A disabled person: `oidc.disabled`.

**Admin groups.** When `auth.oidcAdminGroups` is set, every OIDC sign-in sets the role from it: in the group →
`admin`; an admin not in it → `viewer`. The last enabled admin is never demoted (`access.last-admin` is logged and
the sign-in goes on). `oidc.role-changed`. Unset: OIDC never touches a role. (The proxy never changes a role,
rule 5; OIDC does only through this setting.)

**After the match**, by purpose: `sign-in` signs the device in like the proxy start (§5: web cookie and 303 to `/`;
native 302 to `redirectUri?code=` for the §6 exchange), `link` signs the `/link` page's session in and 303s to
`/link/confirm`, `connect` (Settings → Security, needs a session cookie in the same browser and the one-time grant below) links
this `(issuer, subject)` to the signed-in person instead of resolving one, replacing the OIDC identity they had
(`oidc.taken` when it belongs to someone else; `oidc.linked`, `how: connect`). `reauth` checks the proof of the
link step-up below. Refusals go back as `?error=` to `/sign-in` (web), the `redirectUri` (native, after its checks
passed), `/link` (link) or `/settings/security` (connect, reauth). TOTP is never asked here (§18).

**Step-up for links** (security advisor, 28 Nov 2026). Adding or removing a way in is the one thing an old or
stolen session must not do alone, so linking (`POST /api/v1/me/oidc/connect { totpCode? }`) and unlinking
(`DELETE /api/v1/me/oidc`, same body) go through `stepUp` in its link mode, in this order:

| The person | Session younger than 10 minutes | Older |
|---|---|---|
| Two-step on | passes | the authenticator code (`need: "totp"`) |
| A password the mode lets them use, no two-step | passes | the sign-in form over the page (`need: "sign-in"`, below): Security opens the app's own sign-in form as an overlay; confirmed, the step goes on where it was; cancelled, nothing changed and they are still signed in |
| OIDC linked, no usable password (OIDC only, password sign-in `blocked`, or `admins` for a non-admin) | passes | re-authenticate through the linked provider (`need: "oidc"`) |
| Proxy only (no password, no OIDC, no two-step), or no factor at all | passes | passes: the proxy is the authority, and nothing else could be asked (rule 6) |

The routes take no password at all (a sent one is dropped unread). The normal path is: sign in, go to Security,
Connect: the session is fresh and nothing is asked.

**Exception to rule 3: the sign-in form over the page** (owner, 28 Nov 2026, option b2). *What it allows:* for the
link step-up's `need: "sign-in"` row only, the app shows its real sign-in form component (name prefilled, password,
the two-step field when the server asks for it; no second password field anywhere) over Settings → Security, and
`POST /api/v1/me/reconfirm { name, password, totpCode?, recoveryCode? }` checks it. The check is the sign-in's own
(`checkPassword` with its throttles, rules 4 and 7, then the two-step of §18) and must name the signed-in person
(another person's right password is the same `auth.sign-in-failed`, counted, recorded and the same work as a
wrong one). It makes **no session**, sets no cookie and
signs nobody out: it marks **this session** (by its device ID, in memory) so that its next link step (connect or
unlink) within 10 minutes passes, **once**; another session of the same person never inherits it. It is a cookie write,
so the `Origin` rule of §7 applies, and the connect's one-time start grant below is unchanged. *Only for this
step-up:* no other step-up, approval, secret page or token route takes a password, and the link routes themselves
still take none. *Why:* the earlier answer to this row, "Sign in again", signed the session out and in, which broke
rule 6 ("never sign out and in again"); a sign-in form over the page keeps the person where they were and asks for
nothing a sign-in would not.

- **The grant.** `connect` answers `{ path }`: `/api/v1/auth/oidc/start?for=connect&grant=…`, a one-time grant for
  this session (person and device), 5 minutes, in memory. The start refuses `for=connect` without it (another
  session's, a used, a late or a reauth grant: the `oidc.state-invalid` page). The POST is a cookie write, so the
  `Origin` rule of §7 means no other page can start a connect (no login-CSRF that links an attacker's account).
- **The new identity's round trip proves nothing.** It shows control of that provider account, not of this Catodi
  account, so the step-up is always done before the grant is made.
- **`need: "oidc"`.** `POST /api/v1/me/oidc/reauth { next: "connect" | "unlink" }` answers a `for=reauth` grant
  path. The start sends `prompt=login` and `max_age=0`; the callback takes it only when the ID token's
  `(iss, sub)` are the linked identity's and `auth_time` is no older than the transaction's start (2 minutes of
  skew). A provider that keeps its old login, sends no `auth_time` or signs in another account:
  `oidc.reauth-failed`, nothing changes. Proven, `next: "connect"` goes straight on to the provider for the new
  identity (`prompt=login`, so another account can be picked) and links it as above; `next: "unlink"` unlinks (the
  last-way-in rule below still holds: `?error=auth.last-way-in`). Both end at `/settings/security`.
- **Where.** Settings → Security in both apps (packages/account: `oidcSection`, `oidcStep`, `submitPassword`), on the web only; once
  linked it offers "Link another … account". Native apps and the TV do not offer Connect (no session cookie in the
  browser) and say where to do it.

**No auto-link by e-mail.** Nothing links an OIDC identity because the person's own e-mail (`person.email`, the
proxy e-mail) matches the token's. The only e-mail match is step 3 of "Who it is": an e-mail an **admin** linked
(an admin action, Tier 2 for an admin or manager) and the provider's `email_verified: true`. That is the safe choice: the admin
vouches for the address and the provider for its owner. A first sign-in through an invite or auto-create makes a
new account and is not a link.

**Notice of every new link.** Each link (`how: connect` and `how: email`) sets `notice` on the identity and keeps
the provider account's e-mail (plain, as at the link). `Me.oidc` is `{ linked, email, notice }`: Settings →
Security shows the linked account by e-mail (so a link the person did not make is seen and can be unlinked), and
both apps show "<provider> account <e-mail> was connected" over every screen until the person answers "That was
me" (`DELETE /api/v1/me/oidc/notice`) or unlinks it.

**Mail on every new link** (28 Nov 2026, the owner's decision; an exception to D6). Every successful link (`how:
connect` and `how: email`, the same points that set `notice`) also sends one purely informational mail, so a person
learns about a link they did not make even when whoever holds the session dismisses the in-app card:

- Only when mail is set up (`mail.configured()`); without it nothing happens: no error, no retry.
- Only to the linked person, at their own e-mail (`person.email`), never to the admins and never to the provider
  account's address; a person without an e-mail gets none.
- Content (`core/mail` kind `oidc-linked`, in the person's language): the provider's name (`auth.oidcName`), the
  provider account's e-mail, else its display name (left out when it looks like an address or a URL), the date and
  time of the link, and "If this wasn't you, remove it under Settings → Security and tell your admin." No link, no
  button, no token.
- It goes out after the answer and never blocks or fails the link; a failed send is logged (`link mail not sent`)
  and dropped.

The exception allows this one mail and nothing else: D6 still rules out every other notification.

**Data.** The `identity` row of kind `oidc` gets `issuer`, `subject` (empty while it waits on an admin-linked
e-mail), that `email` (once linked: the account's e-mail as at the link) and `notice` (a link not acknowledged). Unique `(kind, issuer, subject)` for linked rows; at most one `oidc` identity per person.
`DELETE /api/v1/me/oidc` (link step-up) unlinks your own; refused with `auth.last-way-in` when it is your last way in:
no password identity the current mode lets you use and no linked proxy e-mail while proxy SSO is on. (Device codes and recovery links
still work, but they need another signed-in device or an admin.) Admins unlink with `oidcEmail: null`.

**Password mode.** The lockout invariant of §4 becomes "`blocked` ⇒ proxy SSO on **or OIDC on**" (core/settings).
Clearing `auth.oidcIssuer` or `auth.oidcClientId` while `blocked` and proxy SSO off is refused like the proxy case.

**`testOidc`** (admin, tool `signin_test`, `admin.read`): fetches discovery with the saved settings, uncached, and
answers `{ ok, issuer, error, callbackUrl }`.

**Tests (W5.2)** against `tools/fake-oidc` (a small provider: discovery, JWKS with a rotating RSA key, authorize,
token, userinfo; knobs for a wrong `iss`, `aud`, `nonce`, an HS256 or `none` token, an expired token, a missing
`email_verified`, groups): every match rule and every refusal above, never a match by name; state replay and another
browser's cookie; the native code exchange with the verifier; admin groups promote and demote but never the last
admin; `blocked` mode with OIDC on lets everyone in through OIDC and nobody through a password. Link step-up (28 Nov):
each row of its table for connect and unlink, the sign-in form over the page (wrong, unknown and another person's
password refused; another origin refused; two-step asked and taken; `blocked` refused like a wrong password; no new
session; once, for this session only, 10 minutes), the grant (missing, another session's, replayed, late, a reauth
grant, another origin), reauth refusing another account, a stale provider login and a missing `auth_time`, the
notice (in Me, dismissed), and no link by the person's own e-mail; `tools/fake-oidc` gives `auth_time`
(now with `prompt=login` or `max_age=0`) and the `staleLogin` and `noAuthTime` knobs.

## 18. TOTP and recovery codes (M4, W5.3)

RFC 6238 over RFC 4226: HMAC-SHA-1, 6 digits, 30-second steps, the current step ±1. A step that once worked is
spent for that person (`lastStep` kept; a code from that step or an earlier one fails), so a code works once. The
secret is 20 random bytes, sealed with core/tokenbox at rest, shown once as RFC 4648 base32 and as
`otpauth://totp/Catodi:<name>?secret=…&issuer=Catodi` (Music: `otpauth://totp/Catodi%20Music:<name>?…&issuer=Catodi%20Music`; label parts and issuer percent-encoded) (QR code in the app). Codes compare in constant time.

**Each person's choice.** No policy setting. The app prompts admins without TOTP once per device on the admin page
("Turn on two-step sign-in"), dismissible; nobody is ever forced (rule 6).

| Step | Route | Rules |
|---|---|---|
| Start | `POST /api/v1/me/totp` (step-up) | A new secret, waiting 10 minutes; `auth.totp-on` when on |
| Confirm | `POST /api/v1/me/totp/confirm { code }` | The first right code turns it on and answers 10 recovery codes once (`totp.turned-on`) |
| Turn off | `DELETE /api/v1/me/totp` (step-up, so a code once the session is older than 10 minutes) | Secret and recovery codes deleted (`totp.turned-off`) |
| New recovery codes | `POST /api/v1/me/totp/recovery-codes` (step-up) | 10 new ones; the old set stops working (`totp.recovery-renewed`) |
| Admin reset | `DELETE /api/v1/users/{us}/totp` (admin; tool `user_manage` action `reset_totp`, **Tier 2**) | Not on yourself (`access.self`); signs no device out (`totp.reset`) |

**Recovery codes.** Ten, each `xxxxx-xxxxx` (50 random bits in Crockford base32, lowercase; input is trimmed and
lowercased). Stored as SHA-256 hashes (high-entropy, so no slow hash), each works once (`totp.recovery-used`). Taken
only at sign-in surfaces (password sign-in, `/link` password sign-in, mailed recovery redeem), never by `stepUp`.
`Me.totp.recoveryCodesLeft` lets the app warn at 3 or fewer.

**Where TOTP is asked.** At password sign-in (every surface, §2 rule 4 still applies first): name and password
right, TOTP on → `totpCode` or `recoveryCode` needed (`401 auth.totp-required` without, `auth.totp-invalid` when
wrong). The password check runs in full first, so the timing of rule 7 holds; a wrong code counts towards the TOTP
throttle (§12), never the password one. In `stepUp` (§7), at a mailed recovery redeem (§11), and when granting
admin scopes to an agent (§13). Never at OIDC, proxy, device-code, invite or setup sign-ins.

**Data.** `totp`: person (primary key, cascade), `secret` (sealed), `pendingSecret` and `pendingUntil` (an
enrolment), `enabledAt`, `lastStep`, `recoveryHashes` (text array). Deleting the person deletes it. The household
bundle (architecture §17) does not carry secrets: after an import people turn TOTP on again.

**Tests (W5.3):** the RFC 6238 appendix B vectors (SHA-1, 8 digits there, truncated rule checked with 6 here),
±1 step and not ±2, a code works once, enrolment expiry, recovery codes once each, `stepUp` with and without TOTP
at 9 and 11 minutes, the sign-in surfaces with right, wrong and missing codes, the timing of rule 7, the admin
reset's Tier 2 and `access.self`, and the `/link` page's code form.

## 19. OAuth 2.1 for remote agents (M4, W5.4)

Remote MCP clients (claude.ai, ChatGPT, Claude Code, Cursor) connect to `<publicUrl>/mcp` with no pasted token:
Catodi is its own authorization server, as the MCP authorization spec expects. A connection is an agent token
like the ones from the page (§13): same `ctk_a_` access token, same scopes and caps, same `/mcp`-only door (rule
8), same Tier 1 and 2, listed and revoked in the same places. Wire shapes: `packages/contract/core/oauth.ts`.

**Discovery.**

1. `/mcp` without a valid token answers `401` with `WWW-Authenticate: Bearer
   resource_metadata="<publicUrl>/.well-known/oauth-protected-resource/mcp"` (and `error="invalid_token"` when a
   token was sent).
2. `GET /.well-known/oauth-protected-resource/mcp` (and the same without `/mcp`), RFC 9728: `resource`
   `<publicUrl>/mcp`, one authorization server `<publicUrl>`, our scopes, header bearer only.
3. `GET /.well-known/oauth-authorization-server`, RFC 8414: issuer `<publicUrl>`, the four endpoints below, `code`,
   `authorization_code` and `refresh_token`, S256 only, auth method `none` only,
   `authorization_response_iss_parameter_supported` and `client_id_metadata_document_supported`.

All of them, `/oauth/token`, `/oauth/register`, `/oauth/revoke` and `/mcp` must reach Catodi **without** the sign-in
proxy in front (staging's `/.well-known/*` sat behind the SSO; deploy/ gets a Caddy note). `/oauth/authorize` only
redirects to the app, which signs in any way it likes. With `server.publicUrl` empty these answer 404: issuer and
resource must not come from a `Host` header.

**Clients** (table `oauth_client`: `client_id` primary key, `name`, `redirect_uris`, `kind` `document` or
`registered`, `created_at` (fetched or registered), `last_grant_at`):

- **Client ID metadata documents first.** A `client_id` that is an https URL with a path is fetched (GET, `Accept:
  application/json`): https only, port 443, no redirects, 5 s, 64 KB; the host's addresses resolved once and every
  one must be public (no loopback, private, link-local, CGNAT, multicast or reserved range, IPv4 or IPv6, mapped
  forms included), and the connection goes to that checked address (no second lookup). The document must parse as
  `ClientIdDocument` and name the same `client_id`. Cached 24 hours; a failed refresh keeps the cached copy for
  another 24. A document nobody holds a grant for goes like a registered client (below): a day after its last fetch,
  or 90 days after its last grant. The client's name is shown as **"<client_name> (verified: <host>)"**.
- **Dynamic registration** (RFC 7591) at `POST /oauth/register` for clients without one: unauthenticated by design,
  public clients only (`token_endpoint_auth_method: none`, else `invalid_client_metadata`), 1–5 redirect URIs,
  `client_name` up to 60 characters. Answers `201` with an `oc_…` client ID. Shown as **"Unverified app
  "<client_name>""**. A registered client without a grant 24 hours after registering, or without a live grant for
  90 days, is deleted by the daily `mcp.prune`.
- **Redirect URIs** are https, or http on `127.0.0.1`, `[::1]` or `localhost` with any port; no fragment, no user
  info. A request's `redirect_uri` must equal one of the client's exactly (loopback: the port may differ, RFC
  8252 §7.3). No allow-list setting: the consent page shows the redirect host in bold.

**Authorize.** `GET /oauth/authorize` (`AuthorizeQuery`): `response_type=code`, `client_id`, `redirect_uri`,
`code_challenge` with `S256`, `state`, `scope` (absent: `read watch`), `resource` (when sent, it must be
`<publicUrl>/mcp`, RFC 8707). An unknown or unfetchable client or a redirect URI that does not match renders an
HTML error page (no redirect, so no open redirect); every other problem redirects to the redirect URI with
`error`, `state` and `iss`. Then a **consent** is kept in memory for 10 minutes under a 256-bit `cs` and the browser
goes 303 to the app page `/oauth/consent#cs=<cs>` (in the fragment, so it never reaches a log).

**Consent page** (an app page, like `/approve/<ap>`). Not signed in: the app's sign-in screen with every way this
server offers (password with TOTP, OIDC, the proxy button), then back. Signed in: `GET
/api/v1/oauth/consents/{cs}` binds the consent to this person (anyone else then gets `oauth.consent-not-found`)
and shows the client's name as above, the redirect host in bold, "wants to use Catodi as **Anna**", and one
checkbox per asked scope the person's role allows (core/access `allowedScopes`), asked-for ones ticked except
`admin.write` and `admin.secrets` (unticked, red), plus a name field (default the client's name). Approve: `POST
…/approve { scopes, name, totpCode? }` (step-up; admin scopes need the second factor of §13) stores scopes = ticked
∩ asked ∩ allowed now, and answers `redirectUrl` = the redirect URI with `code`, `state` and `iss`. Deny answers it
with `error=access_denied`. The app navigates there. The page takes the `cs` out of the address bar once read and keeps it in the tab for those 10 minutes
(so a sign-in on the way comes back to it, and a reload, Back or restored tab never shows an answered one). It
does so with `history.replaceState` on its own History entry, so no entry in the tab's History holds `#cs=` (the
authorize URL before it was a 303, never an entry), and a fragment never goes out in a Referer. Answered in this tab:
for 5 minutes a reload or Back shows only "Done. You can close this tab.", no button. A request that is gone
(`oauth.consent-not-found` or a 404) shows only that message, with no button, and the tab forgets it; a network
error, a 5xx or a 401 keeps it. Approve and deny are cookie writes, so the Origin rule of §7
holds.

**Code and tokens.** The code is 256 bits, 60 seconds, single use, bound to client, redirect URI, challenge and
the consent. `POST /oauth/token` (form body, `TokenRequest`, `Cache-Control: no-store`):

- `authorization_code`: the code, the same `redirect_uri` and `client_id`, and a `code_verifier` whose S256 equals
  the challenge. A second use of a code revokes the grant it made (RFC 9700 §4.5). Makes the grant: an
  `agent_token` row with `client_id`, the name, the scopes, and answers `TokenResponse`: `access_token`
  (`ctk_a_…`, 1 hour), `refresh_token` (`ctk_r_…`), `expires_in: 3600`, `scope`.
- `refresh_token`: the refresh token and the same `client_id`; `scope` may narrow, never widen. Answers a new
  access token **and a new refresh token**; the old pair stops working at once. The row keeps the hash of the
  previous refresh token: **presenting it again (reuse) deletes the grant** (`agent-token.revoked`, `why:
  refresh-reuse`) and answers `invalid_grant`. A grant ends 30 days after its last refresh, and at the latest 365
  days after consent (90 with `admin.write` or `admin.secrets`, as for tokens from the page).
- The owner's access is read fresh on every refresh and every `/mcp` call (core/mcp): a demotion or disabling
  revokes the grant as it revokes a page token.

`POST /oauth/revoke` (RFC 7009, `RevokeRequest`): an access or refresh token of a grant deletes the grant; always
`200`. A person revokes a connection in Settings → Agents, an admin in Admin → Agents or with `agent_connections`;
deleting or disabling the person revokes every grant (core/mcp).

**Data.** `agent_token` gains `client_id` (null for a page token), `access_until` (null for a page token, whose
`expires_at` is its life), `refresh_hash`, `refresh_prev_hash`, `refreshed_at`. A grant's `expires_at` is its end
by the rules above. Only hashes are stored.

**Tests (W5.4):** a fake client registers (DCR), is sent to the consent page, a signed-in viewer approves `read
watch admin.write` and gets `read watch` only, exchanges the code with the verifier, calls a tool on `/mcp`,
refreshes, and the old refresh token's reuse deletes the grant; the metadata-document fetcher refuses hosts that
resolve to loopback, private or mapped addresses (an injected resolver) and documents naming another `client_id`;
a mismatched redirect gets the HTML
page; a wrong verifier, a second code use, a scope widening on refresh and an expired code get `invalid_grant`;
admin scopes need the TOTP code; the `.well-known` documents parse as the contract's shapes.
