# Requests

`core.requests` (needs `core.db`, `core.events`, `core.jobs`, `core.audit`, `core.identity`, `core.access`,
`core.profiles`, `core.files`, `core.tokenbox`). **Builder: W4.2**; D30 (7 Dec 2026) moved the connectors out. Architecture §11 (CRP v1),
§9 (events; no notifications, D6), §8 (routes). Protocol: [protocols/request/spec.md](../../protocols/request/spec.md).
Contract: `packages/contract/core/requests.ts`. Written fresh from this spec and the CRP text
(no other request tool's code).

The household asks for a film, a series, some seasons, or a missing language of something it has. Managers
approve. Catodi sends the request to a **target**: a request service (its own repo, [catodi-requests](https://github.com/catodi-tv/catodi-requests), and a separate container) that
hands it to the download app the household runs, over CRP HTTP (`callService`). Catodi shows where it is (**phase**), and flips it to **available** when the library has it in the asked language.

## 1. Tables

- `request_target(id tg_, name, kind, language, enabled, url, secret, hook_secret, described jsonb, libraries
  text[], hook_base, hook_connected_at, health_ok, health_code, health_message, health_at, created_at)`. `secret` and `hook_secret`
  are tokenbox-sealed (bound to the target ID); `secret` is null until set. `name` is unique without regard to case.
- `request(id rq_, person_id, subject, alt text[], kind, seasons int[] null, episodes jsonb null, releases text null, language, name, artist null, year, poster_url,
  title_id, status, phase jsonb, detail_code, detail_message, reason, target_id, external_ref, decided_by,
  created_at, updated_at, decided_at, sent_at, available_at)`. `person_id` cascades on delete (a person's requests
  go with them); `target_id` is set null when a target is removed. Indexes: `(status)`, `(person_id, updated_at)`,
  `(subject, target_id)`.
- No `request_event` table (architecture §5 listed one): the history is the activity log plus the events.
  ponytail: add it if a request page ever needs its own timeline.

## 2. The status machine (one writer)

`REQUEST_TRANSITIONS` in the contract is the table; `transition(tx, rq, action, by)` in this module is the only code
that changes `request.status`, as one conditional `UPDATE … WHERE status = ANY(from)`. A lost race is
`request.invalid-state` (409).

| Action | From | To | Who or what |
|---|---|---|---|
| (create) | – | `pending`, or `approved` | the requester; `approved` when they may auto-approve (flag `autoApprove`; managers and admins imply it) |
| `approve` | pending | approved | a manager; may move it to another target of the same kind (the duplicate check runs again) |
| `decline` | pending | declined | a manager, with an optional reason the requester sees |
| `cancel` | pending, approved, processing, failed | cancelled | the requester from `pending` only; a manager from any of them |
| `retry` | failed, or processing while its phase is `not-found` | approved | sends it again, so the target searches again; a manager any time; the requester for their own request once a day (`request.retry-later`, 429; `canRetry` says if now) |
| `send` | approved | processing | the module, after `submit` answered |
| `fail` | approved, processing | failed | `submit` failed; `status` answered `gone`; the target was removed |
| `arrive` | pending, approved, processing, failed | available | the library has it (§6) |
| `stop` | available | cancelled | the requester or a manager (`cancelRequest`), only for an artist's `releases: "new"` (§4a) |

- `approved` is short: approving (or creating with auto-approve, or retrying) sends at once, inside the call (at most
  20 s), and the answer is `processing` or `failed` (still 200). The sync job resends an `approved` request older
  than 5 minutes (a crash between approve and send).
- Cancel and decline of a request already sent (`external_ref`) ask the target to `withdraw` (CRP §3) what no
  other open (pending, approved, processing) request at that target for the same ref or subject still wants: a
  movie or album only when no other wants it; a series' seasons and episodes one by one (a season stays while
  another wants it or one of its episodes), an all-seasons request only when no other wants any. Only for a service
  whose `describe` lists `capabilities.withdraw`; best effort after the transition: a failure is logged and moves the
  target's health, never the cancel. A request cancelled or declined while its `submit` is still at the target is
  withdrawn once that answers, and the asker gets it as cancelled. Nothing is deleted or removed at the backend; unsent requests reach nothing. `available` (but for `stop`), `declined` and `cancelled` are final.
- `detail` holds the code (and an admin message) of the last failure; it clears on `retry`. `reason` is the
  decline reason as written.

## 3. Targets

- One row per **request service, kind and language** (D30): name, kind, language (null: any), the service's address
  (`url`, e.g. `http://requests-arr:8780`), its token (sealed), the libraries its files land in (empty: every library
  of the kind), `hookBase`, and `described`: the service's last `describe` (refreshed by every test and by the
  sync job, one `describe` per enabled target each run, so a changed config file shows within 5 minutes). The service holds everything about the
  backend (its URL and key, quality and 4K profiles, root folder, tags, extra options, path map; its
  spec §2). One service often backs two targets (films and series), each with its own libraries.
- **At most one enabled target per kind and language** (`request.target-taken`): the language picks the target, so
  there is no "default" flag.
- **Pairing:** a new target is disabled until its token is set. The token is typed only on Catodi's page
  (`setRequestTargetSecret`, admin, step-up), never through an agent; responses say `hasSecret`. It is stored only
  once the service answers `describe` with it and lists the target's kind (else `request.target-unauthorized` /
  `-unreachable` 502, `request.kind-unserved` 400, nothing stored); that answer becomes `described`. Setting it
  enables the target when no other enabled target has its kind and language (else it stays off and the admin decides).
- **Changing the URL clears the token** (like core/mail's host rule): an `updateRequestTarget` whose `url` differs
  from the stored one sets `secret` and `described` null and `enabled` false in the same write, until the token is
  typed again. Otherwise an agent or a session without step-up could point the target at its own host and have
  `testRequestTarget {targetId}`, `findRequestable` or the sync job send the stored token there. The kind cannot
  change (create a new target). A call that needs the token of a target without one answers 409
  `request.target-no-secret`.
- **Test** (`testRequestTarget`): `{targetId}` (the stored address and token; refreshes `described`) or
  `{url, secret, kind}` as typed. The service answers `describe` and `test` with the target's route (the backend
  its lookups and submits reach is reachable and has the config's names; a failure names the backend). Answers `{ app, version, kinds, scopes, webhooks, quality4k }`.
- The hook secret is made with the target (32 random bytes, base64url) and shown inside `hookUrl`
  (`<publicUrl>/api/v1/request-targets/{tg}/hooks/{secret}`) to admins only.
- Health: a call that changes it records `health_ok`, `health_code` (`request.target-unreachable`,
  `request.target-unauthorized`, …), `health_message` (the service's own words, e.g. the names its backend has;
  the token cut out) and `health_at` (since when the code is so; an unchanged state writes nothing). Every failed
  test or describe moves it, whatever the code; a submit only for a code about the target itself (not `invalid`,
  `not-found`: that one title). A failed
  test, describe or webhook call answers the admin with the code and the service's message as `detail`. Admin page and `video.health` show it; the admin page shows a test's answer at the target's row. Admins also get
  `config.active`, the target's approved and processing requests, and `config.service` (name and version).
- Removing a target fails its `approved` and `processing` requests with `request.target-removed` and keeps them
  (`target_id` null); `pending` and `failed` ones only lose the target. `approve` (without a `targetId`) and `retry`
  of a request without a target, or whose target was turned off, pick the enabled target for its kind and language, as create does, in the same
  transition; with none it is `request.no-target` and nothing changes (a requester's daily retry stays).
- **Request button:** `listRequestTargets` gives people who may request the enabled targets, with name, kind and
  language and `scopes` only (what the service takes, e.g. `episodes`; the app offers single episodes
  only there; `findRequestable` says the same). No enabled target of a kind: clients show no request button for
  that kind (architecture §11). A kids profile and a person without the `request` flag get an empty list. `kinds` (what
  `wishKinds` says) goes to everyone: the app shows or hides Discover by it.
- **Wish lists:** `wishKinds` (handle) gives the kinds an enabled target takes, whoever asks (kinds only, no target details); video.discover lists only titles of those kinds.
- **Admin page (both apps, Admin → Requests; packages/account-ui `request-targets.tsx`):** everything above works by
  hand, without an agent, and names no download app. The list shows each target's kind, language, address, on/off,
  token, health and active requests. The add form takes name, kind (the app's: films and series, or albums, tracks
  and artists), language (video only; any, or one), address and libraries (the kind's, by folder name, packages/lang
  `kindOfName`; those in the target's language ticked by default), then goes to the token page. Edit adds what the
  service said it is, Test, on/off and remove, whose confirm names `config.active`. Webhook (only when the service
  says its backend sends them): "Set up webhook" has the service make it at its backend (below), with its state; the
  URL keeps a copy button and where to paste it by hand.
- **Webhook set up through the service** (`connectHook` / `disconnectHook`, sent with the target's route;
  `connectRequestTargetHook`, `disconnectRequestTargetHook`, `request_targets_manage` `connect-hook` /
  `disconnect-hook`, admin): the service makes or updates one entry named "Catodi" at the backend that serves the
  target's kind and language, pointing at `hookUrl`, never a second one; disconnect removes only that entry.
  `hookConnectedAt` records it; a new URL or `hookBase` clears it (set it up again). `hookBase` (optional, an
  http(s) address) replaces the public URL in `hookUrl` when the backend cannot reach the public one. A service
  whose `describe` says no webhooks answers `request.hook-unsupported`.
- **update changes only the fields given** (`TargetPatch` has no defaults): an omitted list or flag is kept.
- **Migration (7 Dec 2026, pre-v1):** targets from before D30 named the backend itself and are deleted; their
  approved and processing requests fail with `request.target-removed`.

## 4. Finding and creating

- **Search** (`searchRequestable`): TMDB search in the caller's language through the product's catalog hook (§8),
  the best 20 (`limit`, at most 40), each with `titleId` when the library has it. Video: films and series together, a name that is the
  query first, then by TMDB's vote count (the best known; popularity is only this week's trend). `catalogue: "unreachable"` (and no items) when the hook
  could not ask its catalogue and had nothing cached: not the same as nothing found, so a client offers to try again.
  Before that, the enabled targets of the kind whose `describe` lists it under `search` are asked (CRP `search`, 6 s
  at most): their hits come as `catalogue: "target"`. A hit may carry the backend's own subject (`tidal:album:<n>`,
  `tidal:track:<n>`, `tidal:artist:<n>`), which no catalogue can name later: its name, artist, year and cover are kept
  in memory (1000), then on the request, and passed to the hook as `found`.
- **Music: the targets' search comes first** (a hook with `same`, §8): it answers in well under a second and with
  covers, MusicBrainz often only after some. The hook is asked when no enabled target can search the kind, its search
  fails, or it finds nothing; no kind means albums. Each hit says what stands: `requested` (an active request asks for
  it, under this or its other ID; an artist: for every album) and for an artist `newAlbums` (§4a). An album has
  `release` and `tracks` when the service says them, to tell versions apart.
- **Find** (`findRequestable`): what the library has of a subject per language (from `title_language` and
  `item_language`, through the hook), and for each enabled target of the kind, in parallel: `lookup` at the target
  and its `state` (`requestable` with the seasons it would ask for, `available`, `requested`, `not-found`,
  `unreachable`). Plus the active requests for the subject, without names. A kids profile and a person without the
  `request` flag get no targets and no requests, and no target is asked. This is "8 of 24 in German → request
  the rest".
- **Create** (`createRequest`), in order:
  1. The caller has the `request` flag and is not on a kids profile (`request.not-allowed`, 403).
  2. Target: `targetId`; else the enabled target of the kind for `language`; with no language, the profile's
     audio languages in order (those it shows first, then the other `chips`, `wanted`), then the language-null target, then the only one (`request.no-target`, 400).
  3. Scope: a movie takes no seasons (`request.invalid-scope`). A series without seasons asks for the seasons
     missing in the target's language (aired episodes only, specials only when asked); with seasons, each must be
     listed by TMDB (`request.invalid-scope`, `params.season`). **Single episodes** (`episodes`, not
     together with `seasons`): only for a target whose connector lists `episodes` (`params.scope`), each within a
     season TMDB lists and its episode count (`params.season`, `params.episode`); those the library has in the
     language (`have` gives the episode numbers per season) are left out, unaired ones stay. `releases` only for an
     artist; `new` only for a target whose connector lists `releases`. No call reaches the target for a refused scope.
  4. Already there: a movie with a copy in the language, a series with no missing season in scope, or no asked
     episode left, inside the target's libraries → `request.already-available` (409, `params.titleId`). An artist is
     never already there (more albums can come). A request **again** (`again`, below) skips this step.
  5. Duplicate, under one transaction-level advisory lock per subject (music: per kind, since one album has a
     MusicBrainz ID and one of the target's; `same`, §8, compares name and artist): active requests (pending, approved,
     processing, failed) for the same subject and target. A movie: `request.already-requested` (409,
     `params.requestId`). A series: the asked seasons minus those already covered; none left →
     `request.already-requested`; else the request keeps only the rest. An active all-seasons request covers every
     season. Single episodes: those covered by an active request for their whole season or for that episode drop
     out the same way; a single-episode request covers no whole season. A request again is covered only by other
     active requests again (a plain request does not hold it back, nor it a plain one).
  6. Insert with `name`, `year`, `poster_url` and `alt` (the other IDs the catalog hook knows), then `approved` and
     send for someone who may auto-approve, else `pending`.
- **Again** (`RequestInput.again`, `request.again` jsonb): it must always be possible to ask again for what the
  library has, or what was asked before. `again` is `{ problem, note? }`, the content report's shape: `problem`
  `better-quality` or `broken`, `note` free text (at most 500). No new status: it is approved, sent, cancelled and
  withdrawn like any request. The scope goes out as asked, whatever the library holds (a series without seasons:
  every season). `better-quality` is a 4K request (§4.4), also for an entry the target has already; `broken` is
  sent as it was (HD), so the backend searches afresh. Not for an artist (`request.invalid-scope`, `params.scope`
  `again`). Find answers `available` and `requested` targets with `quality` (`existing` with a 4K profile), so the
  apps can offer it. Nothing is deleted at the backend: an arr grabs only an upgrade, so the apps tell the requester
  of a `broken` video request still processing that the old file may need deleting there by hand.
- **Send** (only to an enabled target; a disabled one fails it with `request.no-target`): `submit` with `subjects`
  (`[subject, …alt]`) and the scope (the service holds the backend's options; `not-found` there fails the request with
  `request.not-at-target`); store `external_ref`, `sent_at`, `send`. A `CrpError`
  becomes `fail` with `request.target-<code>` (`unreachable`, `unauthorized`, `invalid`, `internal`) and
  the service's message (naming the backend) for managers.

### 4.4 HD or 4K

- A video target offers 4K when its service's `describe().quality4k` lists its kind (a `qualityProfile4k` in the
  service's config file); `RequestTarget.quality4k` says so to everyone who may request.
- **Offered only for a new entry at the target:** find's `TargetFit.quality` is `choose` when the target has a 4K
  profile and its `lookup` has no `externalRef` (not added there yet; a missing language counts, since each
  language has its own arr), `existing` when the target has the title already (more seasons, re-monitoring a
  movie): the arr sets the profile per movie or series, so that entry keeps its own and the app says so ("Uses the
  series' current quality"). `null` without a 4K profile.
- `RequestInput.quality` (`hd` default, `4k`); `4k` where the target has no 4K profile or the title already exists
  there → `request.quality-unavailable` (400; one `lookup` checks it). A request again for `better-quality` is 4K
  without the new-entry rule: only the 4K profile is needed. Stored on the request (`request.quality`),
  shown as "4K" in the request lists and the queue; `request_create` takes it too.
- Sending: `quality: "4k"` for every 4K request, as asked; a service without a 4K profile for it answers `invalid`
  (the request fails with `request.target-invalid`), never a silent HD copy. Approving a 4K request to another
  target without 4K, or re-picking one after its target was removed, is `request.quality-unavailable`. Radarr and
  Sonarr add with that profile; an existing entry moves to it (only a request again sends 4K for one). Tidarr ignores it (music has no 4K choice).

## 4a. Albums, tracks and artists (Catodi Music, W7.3, W8.8)

Kind `album` (subject `mbid:release-group:<uuid>`, a request service with a Tidarr backend) behaves like a movie: no seasons
(`request.invalid-scope`), and no language: the request's language is null, so any copy of the album holds it.
Catodi Music registers its own catalogue hook (`products/music/requests`); `titleId` is then the album's ID.

CRP has kind `track` (`mbid:recording:<uuid>`), which behaves like an album, and kind `artist`
(`mbid:artist:<uuid>`) with `releases`: `all` (default) or `new`. What a target's own search found has its subject
there instead (`tidal:<kind>:<n>`). The library is asked for such an item by name and artist, and for files that came
since the request also by the shorter name a download's tags may have ("… (Deluxe)" as "…"). An artist request:

- `new` ("Always get new albums"): on once the target took it: after `send` it turns `available` at once (`titleId` the
  library's artist, or null), and stays so while the target watches the artist. `cancelRequest` by who asked or a
  manager switches it off (`stop`): the target lets go of the artist first (`withdraw`), and when that fails it stays
  on and the caller gets the error. A target whose `describe` has no `capabilities.withdraw` cannot:
  `request.cannot-stop`. A search hit's `newAlbums` has the request, whether it still waits for a manager, and
  `canStop` for this caller.
  shortcut: an artist taken off the watch list in the download app itself still shows as on; switching it off and on
  again sets it there. Upgrade: ask `status` of these in the sync job.
- `all`: `available` once the target's `status` answers `complete` and `have` finds the artist in the library (the
  sync job); the library having some albums alone never holds it.
- An active request covers the artist at that target for the same wish (`request.already-requested`): new albums can be
  switched on beside a request for every album, and the other way round. For `new`, one that is on counts as active and
  a failed one does not.

## 5. Phases and the sync job

`requests.sync` every 5 minutes (and once at start): for each `processing` request (at most 200 a run, the oldest
poll first) `status` at its target; store `phase`; a target that answers `complete` for the first time gets its
libraries scanned (one queued scan per target per run), with a connected webhook too: a request still processing then
means that none arrived (Tidarr has none, an arr's may point at an old address); the stored phase remembers `complete` so a request
the library never matches is not rescanned every run; `gone` → `fail` with `request.target-gone`; `unreachable` keeps
the last phase and marks the target's health. `approved` requests older than 5 minutes are sent again. Then the
availability check (§6) for every active request.

**Waiting** is the catalogue's word (`expectedPhase`), for the requester's language and so their country: a target
counts from its own dates (Radarr names the cinema date when it knows no other) or, when it may grab before the
release, finds nothing. So for `waiting` and `not-found` the host asks `describe` again (a day's cache): not out yet →
`waiting` until `expected` (null: no date known; a series keeps the target's next episode when that is ahead); out →
the target's own date while it is ahead, else none. The catalogue is down → the last wait stands. A request sent for
something not out yet is `waiting` at once, before the first poll.

Phases are display only (CRP §4): a request stays `processing` through them. `request.phase-changed` is emitted
when the phase kind changes or `pct` crosses a step of 10.

## 6. Availability (language-aware)

A request is **available** when, inside its target's libraries:

- single episodes: every asked episode that has aired (its number at most the season's aired count) is
  there in the request's language, and at least one has aired;
- an artist: see §4a;

- a movie: the movie's item has a present file with a copy in the request's language;
- a series: every season in scope has, in the request's language, every episode that has aired (TMDB air date on
  or before today). A season with no aired episode does not hold it back, but at least one season in scope must have
  aired: a request for seasons that have not aired yet waits.

A request **again** counts only files that arrived or were written after it was made (the catalog hook's `have`
with `since`: a file's `added_at` or `mtime`; Catodi Music: a file of the album's or track's): the old file it was
asked again for never holds it, the newer one does.

Untagged audio counts as the library's content language (packages/lang). The check runs after every placement run
of `video.scan` (which follows every scan, a webhook's folder rescan included: `library.scanned` comes before the new
files are placed, so it would be too early) and every Catodi Music scan, for the requests that library can hold
(their target lands files there or in every library, or they have none); and for every active request in the sync
job. `arrive` sets `title_id` and `available_at`. The
target's `complete` flag is not needed for this: the library is the truth.

## 7. Webhooks and signals

`POST /api/v1/request-targets/{tg}/hooks/{secret}` is a public path (listed with the other public doors): wrong
target, disabled target or secret (constant-time compare) → 404 `request.hook-invalid`; body at most 1 MB; at most
60 deliveries a minute per target (`429`). Catodi hands the delivery to the service's `ingest` with the target's
kind and language (CRP §3); the service reads it with its backend's connector and maps the paths to Catodi's
through its own path map. A path outside every library folder, or a delivery the service could not read, triggers a
scan of the target's libraries instead.
- `file.imported` → `files.rescanFolder(folder of the path)` (a one-folder scan); the availability check runs after
  its placement (§6). `replaces` is treated like `file.deleted` first.
- `file.renamed` → `files.moved(from, to)` (an exact move pair: the `mf_` ID stays), then a one-folder rescan of
  both folders.
- `file.deleted` → a one-folder rescan (the file turns missing under the 30-day grace; nothing is removed here).

W4.2 adds `rescanFolder(path)` and `moved(from, to)` to the `core.files` handle (a named exception to its owner
paths): both queue a scoped `files.scan` job (payload `folders`, and `moves` for a pair), so they run one at a time
with every other scan (the kind's lock), and only under a library folder (core/files spec, "Folder rescans"). The
scanner's matcher places the file from its path; arr folder names match well.

## 7a. Files an admin changed

When an admin renames, moves or deletes a title's files in Catodi (`products/video/cleanup`), the download app behind
the target would miss them and fetch them again. `filesChanged({ kind, subjects, library, folder, to?, gone? })` queues
one `requests.changed` job per enabled target that fills the library: one that lists it, or lists none and asks for its
language (or any language, or is the kind's only one). Each calls the service's `changed` (CRP §3) with the target's
language; a service without `capabilities.changed` is not called.

| What happened | The call |
|---|---|
| Files changed inside the title's folder | `folder { from = to }`, `unwanted` = what is gone and nobody wants again |
| The title's folder was renamed or moved, the same target | `folder { from, to }` |
| The title went to a library another target fills | the old one: `unwanted: {}`; the new one: `folder` there, so it reads it |
| The title has no folder of its own | `unwanted: {}`: the entry cannot follow it |

The job tries for some days (half a minute to an hour apart); a refusal (`invalid`) ends it. `toldOf(kind, library)`
says before a change whether that works: `told`; `cannot` (an older service, or a library without a language between
several targets: the download app may fetch again what it misses); null (nothing downloads for it).

## 8. The catalog hook

Core may not import a product, so the product registers what requests need from the catalogue:
`requests.useCatalog({ search, describe, have, same? })`, called once at start by `video.scan` (W4.2 adds
`products/video/scan/requests.ts`, a named exception):

- `same(a, b)` (music only): whether two subjects of one kind, each with name and artist, are one thing. With it the
  targets' own search goes first (§4).
- `search(q, kind, lang)` → `Requestable[]` (TMDB search through `video.catalog`), or `null` when the catalogue could
  not be asked. `called { name, artist }`: a music hit's bare name, for `same`.
- `describe(subject, lang, found?)` → `{ name, artist?, year, overview, posterUrl, seasons: [{ number, episodes, aired }], alt, waiting? }`
  or null (TMDB, cached a day). `waiting: { expected }`: not to be had at home yet, and from which day (null: not
  known); find passes it on, so the sheet says it before sending. A series that has not started can be asked for whole.
- `have(subject, libraries, since?, found?)` (`since`: only files that arrived or were written since count) → `{ titleId, languages: [{ lang, items, of, seasons: [{ number, items, episodes? }] }] }` (`episodes`: the numbers present) from
  `item_language` and `title_language`, inside those libraries (null: all).

Without a hook (Catodi Music before M6) search, find and create answer `request.no-target`.

## 9. Routes, tools, events, activity

| Route | Tool | Scope | Tier |
|---|---|---|---|
| `searchRequestable`, `findRequestable` | `request_find` | `requests` | – |
| `createRequest` | `request_create` | `requests` | – |
| `listRequests`, `getRequest`, `cancelRequest` (own: pending, or an artist's new albums) | `requests` | `requests` | – |
| `approveRequest`, `declineRequest`, `cancelRequest`, `retryRequest`, `countRequests` | `request_decide` | `requests.manage` | – |
| `listRequestTargets`, `testRequestTarget` (stored target only) | `request_targets` | `admin.read` | – |
| `createRequestTarget`, `updateRequestTarget`, `deleteRequestTarget`, `setRequestTargetSecret`, `connectRequestTargetHook`, `disconnectRequestTargetHook` | `request_targets_manage` | `admin.write` | delete: 1 |

A tool has one scope, so reading and changing targets are two tools. `request_targets_manage` `set-secret` does not take the value: it answers the link to the target's secret page
(`<publicUrl>/admin/requests/targets/{tg}/secret`), like `secret_set`. Managers decide; admins pass every
check. `receiveRequestHook` is public and needs no tool.

- **Who sees what:** everyone gets only their own requests (someone else's is `request.not-found`, 404). Managers
  (`requests.manage`) see all, with `detail.message`; others get `detail.message: null`.
- **Badge:** `countRequests` (managers) for the pending badge; "Recently available" in the app is
  `listRequests?status=available&mine=true` (newest change first, the client shows the last 14 days).
- **Events** (`<resource>.<past tense>`, data `{ status }` or `{ phase }`), each written twice, once for the
  requester and once for audience `managers`: `request.created`, `request.approved`, `request.declined`,
  `request.cancelled`, `request.sent`, `request.failed`, `request.available`, `request.phase-changed`. Target
  changes: `request-target.changed` (audience `everyone`: the request button may come or go).
- **Activity** (no values): `request.created`, `request.approved`, `request.declined`, `request.cancelled`,
  `request.retried`, `request-target.created`, `request-target.updated`, `request-target.deleted`,
  `request-target.secret-set`.
- **No notifications** (D6): no push, mail or outgoing webhook. Clients refetch on the events.
- **No settings.** Targets are data. No quotas (architecture §4): managers approve, `autoApprove` covers trusted
  people.

## 10. Errors

| Code | Status | When |
|---|---|---|
| `request.not-found` | 404 | No such request, or someone else's for a non-manager |
| `request.not-allowed` | 403 | No `request` flag, or a kids profile |
| `request.no-target` | 400 | No enabled target fits the kind and language |
| `request.invalid-scope` | 400 | Seasons on a movie, a season TMDB does not list (`params.season`) |
| `request.not-at-target` | 404 | The target's catalogue does not know the subject |
| `request.already-requested` | 409 | An active request covers it (`params.requestId`) |
| `request.already-available` | 409 | The library has it in that language (`params.titleId`) |
| `request.invalid-state` | 409 | The transition table does not allow it (also a lost race) |
| `request.cannot-stop` | 409 | An artist's new albums at a target that cannot let go of an artist (§4a) |
| `request.target-not-found` | 404 | No such target |
| `request.target-taken` | 409 | Another enabled target has that kind and language, or that name |
| `request.kind-unserved` | 400 | The request service does not serve the target's kind (token page, test) |
| `request.target-unreachable`, `request.target-unauthorized`, `request.target-invalid`, `request.target-internal` | 502 | A call to the service failed (token, test, find), or its backend did |
| `request.target-gone`, `request.target-removed` | – | Failure codes stored on a request |
| `request.target-no-secret` | 409 | The target has no token (new, or its URL changed) |
| `request.hook-invalid` | 404 | Wrong target or hook secret |
| `request.hook-throttled` | 429 | More than 60 deliveries a minute for one target |
| `request.target-limit` | 409 | A 21st target |

## 11. Limits

20 s per call to a service (a search 6 s); at most 10 MB read per answer; no redirects. Sync every 5 minutes, 200 requests a run.
At most 20 targets. Search: 2 to 200 characters, 20 results. Decline reason 500 characters. Seasons 100 per
request. Webhook 1 MB, 60 a minute per target. Secrets never in a URL, log, error or answer (the hook secret only
in `hookUrl`, for admins).

## 12. Provides (`Requests`)

`useCatalog(hook)`,
`recheck(subjects?)` (the availability check; video.scan calls it after placing), `targetsHealth()` (for
`video.health`), `activeFor(subject)` (for the title screen's request state later), `arrived(personId, since)` (the titles a person's requests brought since then, newest first: video's Home arrivals), `toldOf` and
`filesChanged` (§7a).

What a person may do needs no new field on `/me`: `flags.request` and the role say it, and `listRequestTargets`
says which kinds have a request button.

## 13. Tests (acceptance W4.2)

`requests.test.ts` on the test Postgres with fake request services over the real HTTP binding (a fetch that routes
by host to `serveCrp` in front of fake connectors): pairing (a wrong token or a kind the service lacks stores
nothing); the transition table over every (status, action) pair; target choice by language and
profile; already-available and already-requested (movie, series seasons, all seasons); auto-approve sends at once;
a refused submit fails with the code and retry sends again; the sync job's phases and `gone`; cancel and decline
of an unsent request make no call to the target, and of a sent one withdraw only what no other request wants; someone else's request is 404; a kids profile is refused; **a webhook import flips a
request to available and rescans one folder** (a temp media root, the fake's import webhook); a
wrong hook secret is 404; the target secret never appears in a log line, error or response (planted-secret test);
music: the target's search first and the catalogue when it finds nothing or fails, one
album under two IDs requested once, an artist's new albums on and off; **changing a target's URL clears its secret and disables it**, and a following `testRequestTarget {targetId}` sends
nothing to the new URL (409 `request.target-no-secret`; a second fake service records that no call came) until the
secret is set again.
