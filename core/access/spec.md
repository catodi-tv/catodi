# Access

`core.access` (needs `core.db`, `core.audit`): who may do what. Builder: W1.3. Sign-in is core/identity; this module
only answers questions about a known person. Read fresh on every call: a demoted or disabled person loses rights on
their next request, with no cache.

## Owns

`role_grant`, one row per person: `personId` (primary key; no foreign key, core/identity calls `forget` when it
deletes a person), `role` (`viewer`, `manager`, `admin`), `flags`, `libraries` (null = all, including future ones;
else a list of `lb_` IDs), `disabled`, `updatedAt`. A person without a row is a viewer with the default flags, not
disabled.

## Roles and flags

| Role | Can |
|---|---|
| `viewer` | Watch the libraries they may see; their flags |
| `manager` | As viewer, plus decide everyone's requests; `autoApprove` is implied |
| `admin` | Everything; every flag implied; every library |

| Flag | Default for a new viewer | Meaning |
|---|---|---|
| `request` | on | May request titles |
| `autoApprove` | off | Their requests skip approval |
| `download` | on | May download for offline play |
| `manageCollections` | off | May edit collections |

Library restriction is `libraries`, not a flag. Invites carry role, flags and libraries; admins change them with
`PUT /api/v1/users/{us}/access`.

## `can(me, action, resource?)`

Pure: decides from `me` alone (role, flags, libraries, disabled, kids profile), so it is table-tested without a
database.

| Action | Allowed when |
|---|---|
| `admin` | role `admin`, and the active profile is not a kids profile |
| `requests.manage` | role `manager` or `admin`, not a kids profile |
| `request` | flag `request` (or implied), not a kids profile |
| `download` | flag `download` (or implied) |
| `collections.manage` | flag `manageCollections` (or implied) |
| `library.read` (resource `lb_…`) | `libraries` is null or holds it |

A disabled person never reaches `can` (no Me). Kids profiles are refused on admin and request routes with
`403 access.kids-profile`; everything else refused is `403 access.forbidden`. Routes guard with
`requireCan(me, action, resource?)`, which throws those problems.

`requireGrownUp(me)` throws `403 access.kids-profile` on a kids profile for what changes the account rather than
uses a right: editing profiles or PINs, the password, making an agent token (it would carry the person's full scopes
past the PIN), deciding an agent's approval, and approving a TV code (the TV would get a session without a profile).

## Agent scopes

`allowedScopes(role, flags)`: viewer `read`, `watch`, plus `requests` with the flag; manager adds
`requests.manage`; admin adds `admin.read`, `admin.write`, `admin.secrets`. core/mcp stores requested ∩ allowed when
a token is made (auth spec §13). After a role or flag change, `allowedScopes` is how core/mcp finds tokens to revoke.

## Last-admin guard

Inside the transaction that changes it: demoting, disabling or forgetting the last **enabled** admin is refused with
`409 access.last-admin`. The count takes a row lock on every admin row (`FOR UPDATE`), so two parallel demotions
cannot both pass.

## Provides (`Access`, see `index.ts`)

`get(personId)`, `can`, `requireCan`, `allowedScopes`, `set(tx, personId, change, by)` (with the guard; refuses
`by === personId` with `access.self`; writes the activity `access.changed` with the old role, the new role and
`disabled` only), `forget(tx, personId)` (with the guard), `admins()`, `useIdentity(hook)`.

`get` and `set` return the access with implied values applied: an admin reads every flag true and `libraries: null`,
a manager reads `autoApprove: true`. Stored flags stay as set, so a demotion falls back to them.

**Wiring.** core/identity needs this module, so the route cannot ask for identity at start. core/identity calls
`access.useIdentity({ requireMe, person })` in its `start`; until then `setUserAccess` answers `501`. An unknown
`us_…` is `404 server.not-found`.

**Guard locking.** `set` and `forget` first lock every enabled admin row in ID order, then the target row. Parallel
callers queue on the first lock instead of deadlocking, and the second sees the first one's commit.

## Routes

`PUT /api/v1/users/{us}/access` (`setUserAccess`), covered by the MCP tool `user_access` (`admin.write`): Tier 2
when the role changes to or from admin or up to manager, Tier 1 when it disables someone. A person cannot change their own access
(`409 access.self`), so nobody locks themselves out by accident.

The tool's `run` stays a stub until core/mcp has Tier 1 and Tier 2 (W1.7): it must not change access before an
approval can gate it. W1.7 also applies the self rule to the token's owner.

## Tests

Table tests for `can` over roles × flags × kids × libraries; the last-admin guard against two parallel demotions on
a real Postgres; a demoted admin's next call is refused.
