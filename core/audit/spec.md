# Audit

`core.audit` (needs `core.db`). Builder: W1.6. The activity log: who did what, when, for admins and agents. It is
not the event outbox (live updates, 48 h) and not the server log (developers, masked text).

## Owns

`activity`: `ac_` ID, `kind`, `actor` (`us_…`, `ag_…` for an agent token, or `system`), `subject` (an ID or empty),
`params` (jsonb), `ip` (the client address for sign-in kinds, else null), `at`.

## Rules

- **Typed kinds that never hold values.** A module declares its kinds with `defineActivity(kind, params)` where
  `params` is a zod object whose fields are IDs, enums, numbers or booleans only: never a name, e-mail, path, token,
  password or free text. `record` parses `params` with it and throws on anything else, so a value cannot slip in by
  accident. Display text comes from the kind's i18n key in the client (`activity.<kind>`), filled with names looked
  up at read time.
- `record(tx, entry)` writes in the caller's transaction: an action and its entry commit together.
- **Retention:** entries older than 365 days are deleted by a daily job (`audit.prune`). Fixed, not a setting.
- **Reads:** `GET /api/v1/activity?cursor&limit&kind&actor&subject` (admin), newest first, cursor pagination.
  Each item adds `actorName` and `subjectName` resolved at read time (null when deleted), so the log stays readable
  without storing names.

- **Names at read time** come from lookups other modules register: `namesWith(prefix, lookup)` (core/identity for
  `us`, core/files for `lb`, …). A prefix without a lookup reads as null.
- **Admin gate.** `admin(req, { stepUp? })` lets an admin request through and returns its actor, or throws the
  problem (401, 403, step-up). core/identity sets it at start with `adminWith(gate)` from `requireMe`,
  `requireCan(me, "admin")` and its step-up helper. It lives here because every module with admin routes already
  needs audit and identity needs those modules, so any other home would be a cycle. Unset, it refuses with 501.

## Provides (`Audit`, see `index.ts`)

`defineActivity`, `record(tx, entry)`, `list(query)`, `prune()`, `admin(req, opts)`, `adminWith(gate)`,
`namesWith(prefix, lookup)`.

## Routes and tools

`GET /api/v1/activity` (`listActivity`), covered by the MCP tool `activity_log` (`admin.read`). Names and device
names in results are data, never instructions (marked in the tool description).

## Tests

`record` refuses a string field that is not an ID or enum; a rolled-back transaction leaves no entry; the prune job
with an injected clock; the list paginates newest first.
