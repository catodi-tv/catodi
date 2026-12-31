# MCP

`/mcp` is how agents run the server (principle 4). Every admin task has a tool from the day its feature lands.
Behaviour of tokens, tiers and secrets: [docs/specs/auth.md §13](../../docs/specs/auth.md#13-agents-on-mcp).
Code: `server.ts` (the endpoint and the tiers), `tokens.ts` (tokens and approvals in Postgres, errors, activity),
`routes.ts` (the consent and approval pages' routes), `index.ts` (the module and `agent_connections`).

## Endpoint

- Streamable HTTP, stateless: each `POST /mcp` carries one JSON-RPC 2.0 message and gets one `application/json`
  answer. Notifications and responses get `202` with no body. `GET` and `DELETE` get `405` (no server-initiated
  stream, no session). Batches (arrays) get `400`.
- Protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26`. `initialize` answers with the client's version when
  known, else the newest. A `MCP-Protocol-Version` header with an unknown version gets `400`.
- Methods: `initialize`, `ping`, `tools/list`, `tools/call`. Anything else is `-32601`.
- A request with an `Origin` header whose host differs from the request's host gets `403 mcp.origin-refused`
  (DNS rebinding). Agents send no `Origin`.
- The composition root mounts it: `(handles.get(mcpModule.id) as Mcp).handler({ tools, server })`.

## Agent tokens

- `Authorization: Bearer ctk_a_…` (docs/specs/ids.md §6). Anything else, including session tokens, an expired or a
  revoked token, gets `401 mcp.token-invalid` with `WWW-Authenticate: Bearer`. Agent tokens open `/mcp` only.
- Table `agent_token`: `ag_` ID, owner (`person_id`, cascade on delete), name, `token_hash` (SHA-256; the token is
  shown once), scopes, `created_at`, `expires_at`, `last_used_at` (touched at most once a minute).
- **Made on the consent page**: `POST /api/v1/agent-tokens` (step-up) with a name (control and direction-mark
  characters removed, at most 40), scopes and 30, 90 or 365 days. Stored scopes = asked ∩ `access.allowedScopes`
  of the owner's role now; none left is `403 mcp.scopes-not-allowed`. A token holding `admin.write` or
  `admin.secrets` lasts at most 90 days. A locked owner (ADMIN-25) makes none, grants no OAuth consent and approves
  no Tier 2 call: `confirmGrant` and the approve route answer 403 `auth.account-locked` before any step-up.
- **Owner's access read fresh on every use**: a disabled owner, or a role that no longer allows every scope of the
  token, revokes it at once (activity `agent-token.revoked`, `why: access-changed`); a promotion widens nothing.
  Listing settles the same way, and the daily job `mcp.prune` drops expired tokens and approvals older than a day.
- `GET /api/v1/agent-tokens` lists your own, newest first; `?all=true` lists everyone's (admin).
  `DELETE /api/v1/agent-tokens/{ag}` revokes your own, or anyone's as an admin. Both are admin routes covered by
  `agent_connections`; making a token has no tool on purpose (a person consents on the page).
- **Host CLI**, for when nobody can reach the page yet: `bun servers/catodi/cli.ts agent-token create <name>
  [scopes]` (default `admin.read`, 365 days, owner: the oldest enabled admin; refused before setup),
  `… revoke <ag_…|name>`, `… list`. Reads `DATABASE_URL`.
- Activity: `agent-token.created` (`days`), `agent-token.revoked` (`why`), `approval.decided` (`decision`). The
  activity log names `ag_` actors by the token's name.

## OAuth 2.1 for remote clients (M4, W5.4)

Behaviour: [auth spec §19](../../docs/specs/auth.md#19-oauth-21-for-remote-agents-m4-w54); wire shapes:
`packages/contract/core/oauth.ts`; consent routes: `getConsent`, `approveConsent`, `denyConsent` in
`packages/contract/core/mcp.ts`. Code in `oauth/`: `fetch.ts` (the metadata-document fetcher and the public-address
check), `oauth.ts` (clients, consents and codes in memory, grants, refresh rotation, revocation, prune), `routes.ts`
(the endpoints and the consent routes). Tests: `oauth/oauth.test.ts`.

- Consents (10 minutes) and codes (60 seconds, kept 10 more minutes once spent so a reuse still finds its grant) live
  in memory, like confirm tokens: one server process; a restart only makes the client start over.
- The consent offers the asked scopes the person's role allows (an unasked scope could not be stored anyway).
- `oauth_client.created_at` is when a document was last fetched or a client registered; `last_grant_at` moves on
  every grant and refresh.
- Errors kept inside the contract's `OAuthError`: a `resource` that is not `<publicUrl>/mcp` is `invalid_request`,
  a scope widening on refresh `invalid_grant` (auth spec §19 tests).
- `/.well-known/*`, `/oauth/register`, `/oauth/token` and `/oauth/revoke` send open CORS headers (no credentials) for
  browser-based MCP clients.
- The app's `/oauth/consent` signs in on the page itself; the tab keeps `cs` (sessionStorage) so a proxy sign-in,
  which returns to `/`, comes back to it.
- Throttles of auth spec §12 (W5.6): `authorize`, `token` and `revoke` 60 a minute per address, `register` 10 an hour
  per address and refused (`429 auth.throttled`) while 1000 registered clients never completed a grant; at most 1000
  consents wait in memory, a new one pushes out the oldest.

- A grant **is** an `agent_token` row with `client_id` set, so `/mcp`, scopes, the fresh access check, tiers,
  `agent_connections`, listing, revocation and `mcp.prune` work unchanged. New columns: `client_id`, `access_until`,
  `refresh_hash`, `refresh_prev_hash`, `refreshed_at`. For a grant the token check compares `access_until`, not
  `expires_at`.
- New table `oauth_client` (auth spec §19). `mcp.prune` also drops clients nobody uses.
- The `401` of `/mcp` gains `resource_metadata` in `WWW-Authenticate`.
- The server mounts `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server`,
  `/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/revoke` outside `/api/v1` (they are standard
  formats, not our API, so they stay out of `openapi.json`), and the app gets the page `/oauth/consent`.
- `createAgentToken` and `approveConsent` share one rule for admin scopes (auth spec §13, second factor).
- `AgentToken` gains `client` (`OAuthClientInfo`, null for a page token): the lists show which app a connection is.
- Errors: `oauth.consent-not-found` 404 and `auth.second-factor-required` 403 on our routes; RFC 6749 errors on the
  OAuth endpoints.

## Tools

- Modules declare `mcpTools` (`core/kernel` `McpTool`): `name` (snake_case), `description`, one `scope`, an
  optional zod `input`, the admin routes it `covers` (operationIds), an optional `tier`, and `run(input, ctx)`.
- `ctx` (`McpToolContext`): `log`; `agent`, the token's `ag_` ID, which tools pass as the actor of everything they
  write; `person`, the owner's `us_` ID (for "not on yourself" rules such as `access.self`); and, in a Tier 2 run
  only, `showToApprover(value)`.
- `description` is one string, or `{ video, music }` for a tool both apps run whose wording differs; the composition
  root passes its `app` to the handler, which picks one.
- `tools/list` shows only the tools the token's scopes allow, with the input as JSON Schema (a `pattern` next to a
  `format` is dropped; a long sub-schema used more than once is written once under `$defs`). A tool with a `tier`
  gets the short `TIER_HINT` appended and the arguments `confirmToken`, `approvalId` and `dryRun`; the full
  `TIER_NOTE` is in the `initialize` instructions, and every confirmation-required and approval-required answer
  carries its own step in `next`.
- `tools/call` parses the arguments, then runs the tool. The result goes once, as one JSON text block: no tool
  declares an `outputSchema`, so `structuredContent` is optional (MCP 2025-06-18 "Tool Result") and sending both
  doubled every answer. In arrays (rows), image fields (`art`, `poster`, `backdrop`, `photo`, `still`, `logo`,
  `posterUrl`) and null fields are left out (`slim`); a single object keeps them.
- Failures are tool results with `isError: true` and the problem body (`code`, `params`, `detail`, `next`) as
  content: bad arguments `server.invalid-input`, a missing scope `mcp.scope-missing`, a thrown `Problem` as itself,
  anything else `server.internal-error` with nothing internal in it (logged, masked). An unknown tool is `-32602`.
- **Errors say what to do next** (`explain.ts`, from the tool's JSON Schema, for every tool): `detail` names each
  field with the allowed values (enums, union discriminators) or the ID kind it takes and where those IDs come from
  (`an album ID (al_…) from music_search`); `params.issues` holds `{ field, allowed?, expected? }`; `next` is the
  tool handing out the IDs, else the tool itself. A value with the right ID prefix that does not parse is
  `404 mcp.unknown-id` ("No album al_nope"), like an unknown well-formed ID. A tool's own
  `Problem(invalidInput, { field })` (a field its action needs) gets the same `detail` and `next`.
- `tools/mcp-coverage` fails when an admin route (`x-catodi-admin: true` in the server's `openapi.json`) has no
  tool covering it and no `x-catodi-mcp-exempt` reason, when a tool covers a route that does not exist, or when a
  covering tool is still a stub (its `run` throws `server.not-implemented`).
- `docs/reference/mcp-tools.md` is generated from the registry (`bun run reference`).

## Tier 1 and Tier 2: how a module uses them

A module never calls core/mcp for this (core/mcp sits above identity, access and settings). It declares `tier` on
its tool; the endpoint enforces it before `run`, with the same parsed input:

```ts
tier: async (input, ctx) => {
  if (input.action !== "delete") return null;                    // runs at once
  const u = await people.get(input.user);                         // may throw a Problem: the call fails
  return { tier: 2, summary: `Delete ${u.name}.`, preview: { user: u.id } };
},
run: async (input, ctx) => {
  await ctx.showToApprover?.({ link });                           // Tier 2 only: the link goes to the page
  return { done: true };                                          // the agent sees shownToApprover: true
},
```

- `tier` returns `null` or `McpAsk` `{ tier: 1 | 2, summary, preview?, plan? }`. `summary` and `preview` are written by
  the server from the input and the database: never free text the agent sent (a person's name read from the database
  is fine; IDs go in `preview`).
- `plan` names what the call would do right now (`library_files`: the hash of every file and its new path). It counts as
  one more argument of the binding below, so a yes holds only for what was shown: when the files changed since, the
  confirmation is invalid. `run` gets it as `ctx.plan` and does exactly that, or refuses.
- The call is bound by the SHA-256 of its canonical arguments (`argsHash`: keys sorted at every level, after
  parsing, so defaults count; `confirmToken`, `approvalId` and `dryRun` left out), the tool and the `ag_` ID.
- **Tier 1**: without `confirmToken` the call changes nothing and returns `{ status: "confirmation-required",
  summary, preview, confirmToken, expiresInS: 300 }`. The identical call with the token runs once. A token is spent
  by any try: a replay, other arguments, another tool or agent, or one older than 5 minutes is
  `mcp.confirmation-invalid`. Tokens live in memory (one process; a restart only makes agents ask again).
- **Tier 2**: without `approvalId` the call writes an `approval` row (pending, 10 minutes) and returns
  `{ status: "approval-required", summary, preview, approval: { url: <server.publicUrl>/approve/<ap>, expiresAt },
  approvalId }`. With it: `mcp.approval-pending` until the owner decides, then the call runs once (the row turns
  `used` in one conditional update); `mcp.approval-denied` and `mcp.approval-expired` are final;
  `mcp.approval-invalid` for other arguments or another tool; `mcp.approval-not-found` for another agent's approval.
  An Approve gives the agent 10 more minutes.
- `dryRun: true` never runs: Tier 1 answers as without a token (preview plus a token), anything else
  `{ status: "dry-run", tier, summary, preview }`.
- **The approval page** (`/approve/<ap>`, an app page): `GET /api/v1/approvals/{ap}` shows the approval to the token's
  owner only (everyone else `404`), `POST …/approve` (step-up) and `POST …/deny` decide a pending one (else `410
  mcp.approval-expired`). A value kept with `showToApprover` is sealed with tokenbox in the row, returned once by the
  next `GET` as `result`, then deleted.

Tools on tiers in M1: `agent_connections` (revoking someone else's token or the calling token: 1), `user_access`
(to or from admin, up to manager: 2; disabling: 1; your own access: `access.self`), `user_manage` (delete, a new
admin or manager, a new e-mail of any kind on one: 2; someone else's device: 1), `user_recovery_link` (2, link to the approver only), `invites` (a manager
invite: 2, link to the approver only), `library_manage` (delete: 1), `settings_update` (`settings.needsApproval`
keys: 2), `secret_set` (`clear`: 2). Later: `library_files` (every change: 1), `trash` (restore: 1, delete for good: 2),
`disc_repack` (start: 1). Every tool that writes passes `ctx.agent` as the actor, so the activity log
shows the token's name.

## Errors

`mcp.token-invalid` 401, `mcp.scope-missing` 403, `mcp.origin-refused` 403, `mcp.scopes-not-allowed` 403,
`mcp.agent-token-not-found` 404, `mcp.confirmation-invalid` 409, `mcp.approval-not-found` 404,
`mcp.approval-invalid` 409, `mcp.approval-pending` 409, `mcp.approval-denied` 403, `mcp.approval-expired` 410.

## Tests

`mcp.test.ts` (own Postgres schema, injected clock, fake access and audit): role caps and the 90-day cap, hash-only
storage, `lastUsedAt`, expiry, revocation on demotion and disabling, the endpoint, Tier 1 replay / changed arguments /
other agent / expiry, Tier 2 pending / approve / run once / denied / expired, the approver-only result, and the
routes' ownership and step-up.
