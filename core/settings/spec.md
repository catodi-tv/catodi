# Settings

`core.settings` (needs `core.db`, `core.tokenbox`, `core.audit`). Builder: W1.6. Stores the values a household may
change (principle 2). Declarations stay where they are: each module lists its settings in `defineModule({ settings })`
with `key`, `schema`, `default`, `reason`, `effect` and `secret?` (core/kernel); this module stores and serves them.

## Owns

`setting`: `key` (primary key), `value` (jsonb; a secret's value is a tokenbox-sealed string, bound to its key),
`updatedAt`, `updatedBy` (`us_…`, an agent token ID, or `system`). Only values that differ from the default are
stored; setting a value back to its default deletes the row.

**Server facts** live in the same table but are not settings: `server.id` (made once at first start, 26 lowercase
base32 characters, replacing `$CATODI_DATA/server-id`). They are not listed, not changeable, and never in a bundle
export. `server.name` and `server.publicUrl` are ordinary settings declared here.

## Settings declared here

| Key | Default | Why |
|---|---|---|
| `server.name` | empty (the host name) | Shown in discovery and on TVs when there is more than one server |
| `server.publicUrl` | empty, then the origin of the first admin's browser at setup | Invite, recovery, approval and QR links must work from outside the home |

## Rules

- **Reads.** `GET /api/v1/settings` lists every declared setting: key, value (secrets: `{ set: boolean }` only),
  default, `reason`, `effect`, `secret`, module, and the JSON Schema of the value. The MCP `settings` tool returns
  the same. Values come from memory, loaded at start and kept in step on every write (one server process).
- **Writes are all-or-nothing.** `PATCH /api/v1/settings { values: { key: value | null } }` (null = back to
  default) checks every key and value first; one unknown key (`settings.unknown-key`) or one invalid value
  (`settings.invalid-value`, `params.key`) changes nothing. A secret key in a PATCH is refused
  (`settings.secret-on-own-page`). Then one transaction writes the rows and the activity, and emits
  `setting.changed` (subject the key, audience `admins`, no value).
- **Checks across keys** run on the state *after* the write, before it is committed, here (the only two in M1; a
  hook comes when there are more), in the one function every write goes through (`patch` and `setSecret`, so PATCH,
  the secret PUT and DELETE, and their MCP tools all obey it):
  - **Lockout invariant:** after any write, `auth.passwordMode` is `blocked` only if proxy SSO is on
    (`auth.proxyTrusted` not empty and `CATODI_PROXY_SECRET` in force, auth spec §5) or, from M4 (W5.2), OIDC is on
    (`auth.oidcIssuer` and `auth.oidcClientId` set, auth spec §17). A write that breaks it is refused
    with `settings.blocked-needs-proxy` and changes nothing. This covers setting `blocked` and emptying
    `auth.proxyTrusted` while `blocked`. The proxy secret is no setting (ADMIN-18): it comes only from the
    environment, so no write can clear it, and a secret PUT or DELETE for `auth.proxySecret` answers
    `settings.unknown-key`.
  - `server.publicUrl` must be an absolute http(s) URL without a path. While `CATODI_PUBLIC_URL` is set it decides
    the value: a change to anything else answers `409 settings.from-environment`, and the list names the variable
    (`env`) so Admin → Sign-in shows the address read-only with its source.
- **Secrets** are typed only on a Catodi page: `PUT /api/v1/settings/secrets/{key} { value }` (admin, step-up) or
  `DELETE` to clear. The value is sealed with tokenbox before it reaches the database, never logged, never in an
  activity entry (only "set" or "cleared"), never in any answer. A setting whose change moves where a secret is
  sent (`mail.host`, `mail.port`, `mail.security`, `mail.username`) clears that secret in the same write.
- **Effect.** A module reads its values through `get(key)` on each use (cheap, in memory), so a change applies at
  once unless the `effect` text says otherwise.

- **One writer at a time.** Writes are queued in the process; each plans its change on the current state inside
  the queue, so two parallel writes cannot both pass the lockout check.
- **Activity:** one `setting.changed` per key, params `key` (an enum of the declared keys) and `change` (`value`,
  `default`, `secret-set`, `secret-cleared`). Never a value.
- **Admin gate.** The routes ask `core.audit`'s admin gate for the actor (see core/audit); the secret PUT asks it
  with `stepUp`. Until core/identity sets the gate, every admin route answers 501.

## Provides (`Settings`, see `index.ts`)

`get(key)`, `secret(key)` (opened value or undefined; for the owning module only), `patch(values, by)`,
`setSecret(key, value | null, by)`, `list()`, `serverId()`, `onChange(fn)`.

## Routes and tools

| Route | Tool | Scope | Tier |
|---|---|---|---|
| `GET /api/v1/settings` (`getSettings`) | `settings` | `admin.read` | – |
| `PATCH /api/v1/settings` (`updateSettings`) | `settings_update` | `admin.write` | 2 for `auth.*`, `server.publicUrl` and the mail destination; else none (shows before and after) |
| `PUT`/`DELETE /api/v1/settings/secrets/{key}` (`setSecret`, `clearSecret`) | `secret_set` | `admin.secrets` | returns the secret page link; clearing is Tier 2 |

`needsApproval(key)` names the Tier 2 keys. `settings_update` with such a key and `secret_set` with `action: clear`
declare Tier 2 (core/mcp spec): they change nothing until the person approved on the approval page. The secret page link is `<server.publicUrl>/settings/secrets/<key>` (a relative
path while the public URL is empty).

## Tests

(`settings.test.ts`) A PATCH with one bad key changes nothing; a secret never appears in any response, log line or activity row (a canary
value searched in all three); a mail host change clears the mail password; values survive a restart.
Lockout invariant, one row per path, each changing nothing and answering `settings.blocked-needs-proxy`: PATCH
`auth.passwordMode: "blocked"` without proxy SSO; PATCH emptying `auth.proxyTrusted` while `blocked`; PATCH that sets
`blocked` and empties `auth.proxyTrusted` in one go; any of these with an environment secret outside 32–256
characters. PATCH `blocked` together with a non-empty `auth.proxyTrusted` succeeds when `CATODI_PROXY_SECRET` is in
force. A secret write for `auth.proxySecret` answers `settings.unknown-key`.
