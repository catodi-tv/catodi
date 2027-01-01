# Catodi architecture

Aligned with [principles.md](principles.md), which wins on any conflict.

## 1. Shape in one picture

```mermaid
flowchart LR
  subgraph clients
    APP[Expo app<br/>phone, tablet<br/>web<br/>Android TV]
    TV[tv-web<br/>LG webOS<br/>Tizen]
    AG[MCP clients]
  end
  APP & TV & AG -->|REST, SSE, HLS| SRV
  SRV[catodi<br/>core + video<br/>no ffmpeg] --> PG[(Postgres<br/>catodi)]
  W1[worker<br/>same host<br/>shared cache] -->|claim, heartbeat| SRV
  W2[worker<br/>another host] -->|and upload| SRV
  W3[worker<br/>Mac, launchd] --> SRV
  W1 & W2 & W3 -.read-only.-> NAS[(media)]
  ARR[Radarr<br/>Sonarr] <-->|connectors| RQ[requests-arr] <-->|CRP| SRV
  MAPP[Catodi Music<br/>app] --> MSRV[catodi-music<br/>core + music] --> MPG[(Postgres<br/>catodi-music)]
  TID[Tidarr] <--> RQT[requests<br/>-tidarr] <-->|CRP| MSRV
```

**Two servers, two databases, two sign-ins (D13).** Catodi (video, the main app) and Catodi Music are separate
deployments. Each has its own Postgres database, its own accounts, its own
sign-in (proxy SSO, OIDC, password) and its own `/mcp`. There is no cross-product login and no "sign in with
Catodi". What they share is **code**: `core/` is one library that both servers compose, tested once, so a fix lands
in both.

Separately built artifacts, each with its own pipeline, and the images composed from them:

| Artifact | Form | Contains |
|---|---|---|
| core | Bun library bundle, tested once with no product loaded | Core modules, composed by both servers |
| video, music | Bun bundle per product | One product's modules and connectors |
| worker | Bun binary (Linux, darwin-arm64) | The worker supervisor |
| `catodi` | Server image | core + video. **No ffmpeg.** |
| `catodi-music` | Server image (M6) | core + music |
| `catodi-worker` | Image (Linux, amd64 and arm64), tarball + launchd plist (macOS, installed by `deploy/mac-worker.sh`) | worker + pinned ffmpeg (Linux); Homebrew `ffmpeg-full` checked by the self-test (macOS) |
| Clients | Expo builds (Catodi, Catodi Music), `tv-web` packages (.ipk, .wgt) | UI only |

An image job only copies built artifacts together; it never rebuilds or retests them. A household runs `catodi`,
`catodi-worker` and Postgres from one compose file. Extra GPU machines add more `catodi-worker`s. Catodi Music is a
second compose stack with its own Postgres. Nothing else runs: no Redis, no broker, no search engine, no separate
auth server.

### First run (principle 1)

```yaml
# deploy/compose.yaml: the whole install. No .env, nothing to edit.
services:
  catodi:   { image: catodi, ports: ["7787:7787"], volumes: [data:/data, cache:/cache, /path/to/media:/media] }
  catodi-worker:
    image: catodi-worker
    volumes: [cache:/cache, /path/to/media:/media:ro]   # never /data: the keys and backups are there
    # devices: ["/dev/dri:/dev/dri"]   # Intel or AMD GPU: uncomment. NVIDIA: gpus: all
  postgres: { image: pgvector/pgvector:pg17, volumes: [pg:/var/lib/postgresql/data] }
```

**The transcode worker is always its own container (D14)**, also in the simplest install. Only the worker gets the
GPU device mapping; the server has no ffmpeg. There is no embedded-worker image. The only cost is one more service
in the compose file. A worker on the same host writes segments straight into the shared `cache` volume instead of
uploading them.

1. Postgres runs on the compose network only, with `trust` auth; no password to choose. The server finds it at
   `postgres:5432` (override: `DATABASE_URL`).
2. The server creates its schema, generates its own keys (session, token box, VAPID) under `/data`, and prints a
   setup link with a one-time code to the log.
3. The setup page asks for three things: the admin's name, a password or passkey, the language. Folders under
   `/media` are offered as libraries, with the content language guessed from names such as `de/`, `it/`, `en/`.
4. The worker in the same compose file enrols itself with a join token the server writes to the shared
   `cache` volume; nobody types a code. The worker never sees `data`: ffmpeg reads files nobody vetted. Playback works right away (CPU, or the GPU once its line is uncommented).
   TMDB uses Catodi's built-in API key.

Test: the release matrix (§16) installs from this file on a clean machine and reaches "playing" with no other input.

### Household and devices

| Step | How | Never |
|---|---|---|
| Join the household | The admin makes an invite: a link and a QR. It opens the app (or the web) with the server and a one-time token in it. The new person picks a name, language and optional password. | Typing a server address |
| Sign in on a phone or the web | Open the invite or a sign-in link (in the app or a browser) | – |
| Sign in on a TV | The TV finds the server (below) and shows an 8-digit code and a QR. A signed-in phone scans it, or someone types the code at `/link`, or the phone app shows "Approve TV in the living room?". | Typing a password with a remote |
| Find the server | The invite link carries it. Otherwise the person types the address like a website: no scheme or port (https, then http, then http on 7787 or 8097; `packages/account` find-server). The apps may quietly offer a server they find on the network (a sweep of the device's /24 for `GET /api/v1/hello`, which names the product), never announced as a feature (D28). | – |

Every client (Expo app on every platform, tv-web on webOS and Tizen, and later the Catodi Music app) uses the same
`packages/client` sign-in flow, so the steps are identical everywhere. Catodi Music runs the same flow against its
own server, with its own accounts.

## 2. Repo layout

```
catodi/
  core/                 shared library: server modules both servers compose, tested once
    kernel/             module registry, db pool, config, log, errors, ids, event outbox, SSE hub
    identity/ access/ profiles/ settings/ jobs/ audit/ mail/ requests/ share/ mcp/ files/ backup/ i18n/ tokenbox/
                        each module: spec.md (behaviour), code, tests, side by side
  products/
    video/              catalog, scan, match, playback (incl. playback reports), state, discover, downloads, health, reports, smartlists
    music/              Catodi Music modules on core
  servers/
    catodi/             composition root (core + video) + Dockerfile → catodi image
    music/              composition root (core + music) + Dockerfile → catodi-music image (M6)
  workers/transcode/    Bun supervisor, pipeline builder, probe, selftest → worker images + darwin binary
  protocols/            versioned wire protocols: zod + spec text (Apache-2.0)
    request/            Catodi Request Protocol (CRP), with a conformance kit (outside connectors implement it)
    transcode/          worker ↔ server protocol and job spec (internal: zod + snapshot tests, no kit)
  packages/             pure libraries, no I/O, no framework
    contract/           zod schemas + route definitions (core/, video/, music/) → one openapi.json per server
    client/             openapi-fetch wrapper and sign-in flow (shared) + generated types per server
    account/ account-ui/ the account flows both apps share, and their screens (React Native, on ui-core)
    ids/ lang/ parse-name/ playback-decision/ i18n/
    ui-core/            tokens, theme, primitives, Focusable (React Native + RN web)
    ui-tv/              small spatial-focus engine and TV parts for tv-web (Preact)
  apps/
    app/                Catodi: Expo (react-native-tvos), phone, tablet, web, Android TV
    music/              Catodi Music, on the shared ui-core and client packages
    tv-web/             Preact + plain CSS for webOS and Tizen (Catodi)
  tools/                fixtures, fakes (oidc, renderer, tmdb), notices, smoke,
                        screenshots, gen-reference, mcp-coverage, matrix, dev
  matrix/               release test matrix: expected results per backend and client, device-lab scripts
  deploy/               compose.yaml (Catodi household install), compose.music.yaml, compose.dev.yaml,
                        launchd plist
  docs/                 principles, vision, architecture, specs/ (cross-cutting only), design/ui-rules
    reference/          GENERATED: settings.md, env.md, mcp-tools.md, errors.md. Never edited by hand.
  AGENTS.md  CLAUDE.md → AGENTS.md
```

**Import rules:**

| Folder | May import |
|---|---|
| `packages/*` | other pure `packages/*` only; `packages/contract` also `protocols/*` (it carries their shapes) |
| `protocols/*` | `zod` only |
| `core/*` | `packages/*`, `protocols/*`, other core modules through their `provides` handle |
| `products/*` | `core` handles, `packages/*`, `protocols/*`; never another product |
| `servers/*` | core, its own product, `packages/*`, `protocols/*` |
| `workers/transcode` | `protocols/transcode`, `packages/playback-decision`, `packages/ids` |
| `apps/*` | `packages/account` (shared sign-in, two-step, agents, devices, consent, people flows), `packages/account-ui` (their shared screens and session wiring), `packages/client`, `packages/contract` types, `packages/ui-*`, `lang`, `i18n` |

`contract/` (Catodi's own API, changes per version) and `protocols/` (standards other programs implement, with
their own version numbers) are separate on purpose.

## 3. Stack

| Area | Choice | Why |
|---|---|---|
| Runtime | Bun 1.x + Hono 4, TypeScript strict | Bun-only APIs sit behind one adapter, so Node stays an escape hatch. |
| Database | Postgres 17 on `pgvector/pgvector:pg17`, Drizzle `pg-core`, `postgres.js` | Jobs (`SKIP LOCKED`), `tsvector`, `pg_trgm`, ICU collations, pgvector later, in one engine |
| Contract | zod 4 + `@hono/zod-openapi`; `openapi.json` generated **and committed** | One source for validation, docs, client, MCP tool schemas and `docs/reference/`. Contract changes show in review diffs. |
| Client | `openapi-typescript` + `openapi-fetch` (about 6 KB) | Small enough for the C1. No hand-written client. |
| Data fetching | TanStack Query in Expo (persisted cache); plain fetch plus a tiny cache in tv-web | Instant start, light TV |
| Live updates | SSE | Works through Caddy and in Chromium 79. No websocket server. |
| Auth libraries | `oauth4webapi` (OIDC RP), `@simplewebauthn/server`, `Bun.password` (argon2id), own TOTP | Small audited libraries, not a framework |
| Tooling | Biome 2, `bun test`, Playwright + axe | |
| ffmpeg | Upstream static builds, **in the worker only** | Keeps licence and hardware churn out of the server |

## 4. Modules and boundaries

Every module, in core or a product, is declared once:

```ts
export default defineModule({
  id: "core.requests",
  needs: ["core.identity", "core.jobs", "core.audit"],   // events come from kernel
  provides: { requests: RequestsApi },               // typed handle other modules may need
  schema, routes, jobs: { "requests.sync": syncJob },
  settings, events: ["request.*"], activityKinds, mcpTools, i18n,
});
```

At boot, the server's composition root (`servers/catodi` or `servers/music`) sorts the enabled modules by `needs`, fails fast when one is missing, and mounts routes, jobs,
settings and MCP tools.

### Settings (principle 2)

A setting exists only if a real household needs to change it. Everything else is a default in code, or decided by
the server (from the self-test, the hardware, the libraries, the profiles). Each setting is declared once:

```ts
defineSetting({
  key: "backup.folder", schema: z.string(), default: "/data/backups",
  reason: "Backups belong on another disk than the database.",     // required: why a household changes it
  effect: "Where the nightly backup and household bundle are written. Applies at the next run.",
});
```

- `reason` and `effect` are required; the kernel refuses to boot a module with an empty one.
- `tools/gen-reference` writes `docs/reference/settings.md` (and `env.md`, `mcp-tools.md`, `errors.md`) from the
  module registry. CI regenerates it and fails on any diff, like `openapi.json`. So the docs an AI reads are always
  the code's docs.
- The MCP `settings` tool returns the same `reason` and `effect` next to each value.
- Adding a setting is a review question: "Which household needs this, and why can a default not do it?" The answer
  is the `reason`.

**The settings that survive** (Catodi; Catodi Music has its own on its own server):

| Setting | Default | Why it stays |
|---|---|---|
| Libraries: folders and content language | Folders under `/media`, language guessed from the name | Only the household knows where its media is and what language it is in |
| Server name | The host name | Shown when an app finds the server on the network, and on TVs |
| Public URL | Taken from the first admin's browser | Invite, share and QR links must work from outside the home |
| Password sign-in: `everyone`, `admins`, `blocked` | `everyone` | A household behind SSO turns passwords off |
| Proxy SSO: header, shared secret, trusted proxies | Off | Only when a reverse proxy signs people in |
| OIDC provider: issuer, client, allowed and admin groups | Off | Only when the household has an identity provider |
| Mail (SMTP) | Off | Password recovery by e-mail needs it |
| Request targets (one per Radarr, Sonarr, …) | None, so no request button | Only the household knows its arrs |
| Transcode cache size | 5 % of the cache disk | Disks differ; prepared versions and segments must not fill one |
| Backup folder | `/data/backups` | Backups belong on another disk |
| Labs (one flag per experiment) | Off | Experiments stay removable (principle 6) |

Environment, read once at start: `DATABASE_URL` (default `postgres://postgres@postgres/catodi`; `…/catodi-music` for
Music), `CATODI_FFMPEG` (macOS worker only). There is no product switch: each image runs one product.

**Removed, with what replaces them:** request quotas (managers approve; the auto-approve flag covers trusted
people), the bitrate-cap flag (clients adapt to their bandwidth), TOTP policy (TOTP is each person's choice; admins
are prompted to turn it on), worker capacity override (measured throughput), the LGPL worker image, the
embedded-worker image (D14), the product switch (one image per product, D13), HDR switch (self-test result),
metadata languages (from profiles and libraries), trash and missing-file grace (fixed 30 days), event retention
(fixed 48 h), TMDB API key (built in), outgoing webhooks (none at launch, D6).

Profile preferences (languages, subtitles, kids mode) are per person, not admin settings, and are documented the
same way.

### AI first (principle 4)

- **Every admin task has an MCP tool from the day the feature lands.** A module declares `mcpTools` next to its
  routes. `tools/mcp-coverage` fails CI when an admin route has no tool and no written exemption. There is no
  "MCP milestone".
- Tools take their schemas from the contract and their descriptions from the module spec, so they explain
  themselves. Errors carry `code` and `next` (the tool to call next).
- `/mcp` exists from M0 with agent tokens (`ctk_a_`) made on the admin page. OAuth 2.1 for remote clients follows
  in M4; the tools do not wait for it.
- **For agents working on the code:** one `AGENTS.md`; a `spec.md` in every module folder; typed contracts;
  `bun run check:changed` (typecheck, lint and tests of the touched packages only) in under a minute;
  `bun run dev` brings up Postgres, the server in watch mode, a CPU worker, fixtures and fake arrs with one
  command; `docs/reference/` generated; small packages with owner paths.

Rules:

- A module calls another only through its `provides` handle.
- A module writes only its own tables. Each state machine (requests, jobs, transcode attempts, duplicate
  decisions) has one transition table in `packages/contract` and exactly one writer.
- Experiments live in `products/<p>/labs/<x>`, registered behind a labs flag, off by default.
- Each module keeps its behaviour spec in `spec.md` next to its code. Only cross-cutting specs (`ids`, `auth`)
  live in `docs/specs/`.

| Core module | Owns |
|---|---|
| `kernel` | DB pool, config, ID minting, problem+json errors, event outbox, SSE hub, masked JSON log |
| `identity` | persons, linked identities (password, OIDC, passkey, proxy), sessions, devices, device codes, invites, TOTP, the one step-up helper, the one `resolveMe()` |
| `access` | roles, permission flags, agent scopes, `can(me, action, resource)`, last-admin guard |
| `profiles` | profiles per person, kids mode, PIN, language priorities, chips |
| `settings` | namespaced keys, defaults in code, `reason` and `effect` per key, all-or-nothing PATCH, secrets as "set / not set" |
| `jobs` | Postgres queue, schedules, leases, attempts, progress, the worker API |
| `audit` | activity log, typed kinds that never hold values, retention |
| `mail` | SMTP for account recovery, plus the informational mail on a new OIDC link (D6 exception, 28 Nov). No other notifications at launch (D6). |
| `requests` | CRP host: targets, the state machine, phases, inbound signals |
| `share` | guest links, capability-URL signing for `/s/…` streams, art, subtitles |
| `mcp` | streamable-HTTP endpoint, OAuth 2.1 server, consent, tool registry, Tier 1/2 safety |
| `files` | libraries, paths, file identity L0–L2, move reconciliation, missing grace, trash |
| `backup` | nightly `pg_dump` and household bundle (§17), restore (CLI and admin page) |
| `i18n`, `tokenbox` | string bundles, `pickLanguage`; AES-GCM for third-party secrets |

Video modules: `catalog`, `scan`, `match` (including manual identify and field locks), `playback` (including the
admin's now-playing view with stop, and playback reports, §12), `state`, `discover`, `downloads`, `health`,
`reports` (metadata and content problems), `smartlists`. `list` covers My list and playlists.

## 5. Data model

### Title → Item → Version, with Copy derived

The owner's model is Title → Copy (per language or dub) → Version (file). We keep the words, but **Copy is computed,
not stored**: one multi-audio MKV is three copies at once, and a stored Copy row would be wrong for it.

- **Title**: a movie or a series.
- **Item**: what you watch and track. A movie, an episode or an extra. Watch state hangs here.
- **Version**: one physical file (`media_file`), with codecs, HDR and edition.
- **Copy**: item × edition × audio language, computed from the streams. It has a deterministic ID,
  `cp_ = hash(item_id, edition, audio_lang)`, so it is addressable (`/copies/{id}`) and shareable.

```mermaid
erDiagram
  PERSON ||--o{ IDENTITY : "signs in via"
  PERSON ||--o{ SESSION : has
  PERSON ||--o{ PROFILE : has
  PROFILE ||--o{ PLAY_STATE : tracks
  PROFILE ||--o{ LIST : owns
  TITLE ||--o{ SEASON : has
  TITLE ||--o{ ITEM : "movie, episode, extra"
  SEASON ||--o{ ITEM : groups
  ITEM ||--o{ MEDIA_FILE : "versions"
  MEDIA_FILE ||--o{ MEDIA_STREAM : contains
  MEDIA_FILE ||--o{ DERIVED_FILE : "trickplay, fingerprint"
  ITEM }o..o{ COPY : "derived: edition x audio lang"
  PLAY_STATE }o--|| ITEM : on
  TITLE ||--o{ TEXT_I18N : "text per language"
  TITLE ||--o{ TITLE_LANGUAGE : "availability"
  LIBRARY ||--o{ MEDIA_FILE : holds
  REQUEST }o--|| TARGET : "sent to"
  REQUEST }o..o| TITLE : "resolves to"
```

### Tables

| Schema | Tables |
|---|---|
| core | `person`, `identity(kind, issuer, subject, verified_email)`, `passkey`, `session`, `device`, `device_code`, `invite`, `profile`, `role_grant`, `agent_token` (also OAuth grants), `oauth_client`, `totp`, `setting`, `activity`, `job`, `job_attempt`, `worker`, `event`, `share_link`, `library`, `library_path`, `media_file`, `media_stream`, `id_key`, `request`, `request_target`, `duplicate_decision` |
| video | `title`, `season`, `item`, `derived_file`, `external_id`, `text_i18n`, `alias`, `image`, `genre`, `credit`, `person_v`, `collection`, `collection_entry`, `item_language`, `title_language`, `play_state`, `play_event`, `list`, `list_entry`, `track_memory`, `marker`, `report`, `rating`, `discover_ref`, `content_report`, `download`, `download_file` |

Notes:

- Each server has its own database: the core schema plus its product's schema. Catodi Music has its own `person`,
  `session` and every other core table; nothing is shared or merged across the two databases.
- `media_file` belongs to core `files` (identity, paths, trash). Its `item_id` is set by the product's matcher.
  `origin` is `source` or `prepared`; a prepared version has `derived_from` and a spec hash.
- `text_i18n` has one row per owner and language, a `locked[]` field list, and a "checked, none" marker row.
  The owner is polymorphic, with a GC job for orphans.
- `image` carries `lang`; `NULL` means textless.
- `item_language(item, lang, via: tag|library)` and `title_language(title, lang, items)` are kept by the scan.
  They drive chips and cards without a per-query `GROUP BY` or double counting.
- `play_state(profile_id, item_id, position_ms, last_file_id, last_edition, audio_lang, sub_lang, finished_at…)`
  is the **one** watch state across copies, versions and re-encodes (D5).
- `track_memory(profile_id, title_id, audio_lang, sub_lang, sub_mode)` remembers choices per show.
- Language codes are BCP 47 base codes (`ger`, `deu`, `de-DE` → `de`), with a region only where it matters
  (`pt-BR`). `und`, `mul`, `zxx` → `NULL`. `raw_lang` keeps the original tag.

### IDs

| Kind | Format | How |
|---|---|---|
| Catalogue (title, season, item, file, person, collection) | `<prefix>_<16 Crockford base32>` | Minted once from the strongest key: TMDB, then IMDb or TVDB, then `fp_quick`, then normalised name and year. Stored, never recomputed. An append-only `id_key(kind, key, id)` brings a returning thing back under its old ID. Frozen with test vectors in `packages/ids`. |
| Copy | `cp_…` | Deterministic hash of item, edition and audio language |
| Everything else (user, request, job, session…) | `<prefix>_<time-ordered 128 bit>` | Random, sorts by creation |
| Secrets | `ctk_s_` session, `ctk_d_` device, `ctk_a_` agent, `ctk_r_` refresh, `ctk_p_` personal, `ctk_w_` worker | Scannable prefix, only hashes stored |

Prefixes: `ti` title, `se` season, `it` item, `cp` copy, `mf` file, `lb` library, `pe` person, `co` collection,
`ls` list, `us` user (the core `person` table; `pe` is a cast or crew person), `pr` profile, `rq` request, `tg` target, `jb` job, `ps` playback session, `wk` worker,
`sh` share, `rp` playback report, `dv` device (a signed-in session), `iv` invite, `ag` agent token, `ap` approval,
`ac` activity entry, `cr` content report, `oc` OAuth client, `dl` download.

## 6. Multilingual design

All rules live in `packages/lang` as pure, table-tested functions, used by the server and the screen routes.

| Rule | Behaviour |
|---|---|
| Profile languages | Ordered lists: `ui_lang`, `metadata_langs[]`, `audio_langs[]`, `subtitle_langs[]`, `subtitle_mode` (off, auto, always), `use_original_title`, `chips[]`. Picking the app language fills them all; an Advanced screen reorders them. |
| Text | Per field: first `metadata_langs` entry with a value, then the original language, then `en`. Locked or manual fields always win. |
| Images | User language, then textless, then original, then `en`. Backdrops prefer textless. |
| Copy choice | First copy whose audio is in `audio_langs`, in order, then the chips, then the original language |
| Subtitles | Auto turns on the first `subtitle_langs` track when the audio is not the user's language. Forced subtitles always play. |
| Untagged audio | Counts as the library's content language, unless the library is `mul` |
| Unknown language | Always shows under every chip |
| Chips | Content languages plus any language in at least 5 % of titles, at most 8. All on means no filter. |
| Cards | `langs` capped at 3, user's languages first, then `+N` |
| Search | Trigram over every alias (original, translations, alternative titles) plus FTS over overviews with unaccent per-language configs, merged by reciprocal rank fusion, grouped by title. Hits outside the chips come back as "3 results in other languages". pgvector joins as a third list later. |
| Sorting | ICU collation per language at query time |
| Title page | One card with a copy switcher `DE · IT · EN (subtitles)`. A missing language shows dashed, with "Request in Deutsch" when a matching target exists. |
| UI and server strings | en, de, it, fr, es from M0, with the missing-key test. E-mails use the recipient's `ui_lang`. |
| Metadata | One TMDB call per title (`append_to_response=translations,alternative_titles,images,credits,external_ids,release_dates`), one season call per language for episodes, `/changes` for incremental refresh, a token bucket of about 40 requests per second |

## 7. File identity and duplicates

| Layer | Signal | Survives |
|---|---|---|
| L0 | library + relative path + size + mtime | rescans |
| L1 | `(dev, inode)` | moves in one filesystem, hardlinked arr imports |
| L2 | `fp_quick` = SHA-256(size ‖ 1 MiB at start, middle, end) | moves across disks, restores |
| L3 | item match through external IDs | re-encodes, upgrades |
| L4 (later) | perceptual frame hash, a worker job | re-encodes of unmatched files |

- A file that disappears and reappears in the same scan with the same L1 or L2 signal keeps its `mf_` ID.
- A missing file gets `missing_since` and a 30-day grace period (an unmounted NAS).
- Arr Rename and Upgrade signals arrive through CRP and give exact move and replace pairs.

**Duplicate classes** come from a SQL view over the files of one item, not a table:

| Class | Rule | Action |
|---|---|---|
| Hardlink | same `(dev, inode)` | never reported |
| True duplicate | same `fp_quick`, different inode | offer trash |
| Copy | files in two libraries, or disjoint audio language sets | not a duplicate; shown as chips |
| Edition | different edition, or runtime differs by > 3 min | kept |
| Version | same edition, overlapping languages, different encode | keep decision, side by side |
| Possible mismatch | same fingerprint on different items | review queue |

Prepared versions are ignored. `duplicate_decision` records dismissed pairs. Trash goes to
`<library>/.catodi-trash/<mf>/`.

**Changing files.** Catodi never changes a media file by itself, only when an admin or an agent with `admin.write` asks
([cleanup spec](../products/video/cleanup/spec.md)). Rename, Tidy names, Move and Delete each show a list of every file
with its new path first, and carry out exactly that list. A file keeps its `mf_` ID, so its item, watch state, progress,
chapters and pictures stay. Nothing is overwritten; a delete is a move into the trash, where files wait 30 days; deleting
for good earlier takes a person (an agent asks for approval by link). The request service hears of every change (CRP
`filesChanged`), so it neither loses a title nor downloads a deleted one again. A read-only mount keeps working: these
actions then say which line of compose.yaml to change. The worker only ever reads. Catodi Music has the trash part of
this, for duplicates, tracks and albums ([cleanup spec](../products/music/cleanup/spec.md)).

## 8. API conventions

| Topic | Rule |
|---|---|
| Base | `/api/v1/…`. Plural nouns, kebab-case paths, camelCase JSON, opaque prefixed IDs. |
| Times | RFC 3339 UTC strings. Durations are integers with an `Ms` suffix (`positionMs`). |
| Errors | RFC 9457 `application/problem+json` with a stable `code` (`request.already-requested`), `params`, and optional `next`. Clients translate the code; no English reaches de or it. |
| Lists | Cursor pagination `?cursor=&limit=` → `{ items, nextCursor }`. Filters are explicit query parameters. |
| Caching | `ETag` and `If-None-Match` on reads. Writes are last-write-wins; the audit log shows who. |
| Retries | No generic `Idempotency-Key`. Only retries that really happen are made safe, by natural keys: `PUT` for play state (offline queue) and worker uploads, attempts fenced by `attemptId`, a request deduplicated by subject + scope, webhook deliveries carrying their event ID. |
| State changes | Action sub-resources named after the transition table (`/approve`, `/decline`), so audit, events and MCP share the words |
| Auth | Cookie session on web (`SameSite=Lax`, Origin check on writes) or `Authorization: Bearer ctk_…`. Same routes, same `Me`. |
| Media URLs | Signed, short-lived, scoped capability paths `/s/{token}/…`. Session tokens never appear in URLs. |
| Version | Until v1 there is no compatibility promise (principle 5). `GET /api/v1/version` → `{ version, minAppVersion, workerProtocol }`. `minAppVersion` is raised by hand when a change breaks older apps; the app then shows "Update needed" with the update link. No compatibility window, no deprecated routes, no `/api/v2` until after v1. |

**Resource routes (excerpt)**

```
GET    /api/v1/me                                  person, active profile, capabilities
GET    /api/v1/profiles           POST /api/v1/profiles/{pr}/select
GET    /api/v1/titles?kind=movie&lang=de,it&sort=added&cursor=…
GET    /api/v1/titles/{ti}                         text resolved for the caller
GET    /api/v1/titles/{ti}/seasons/{n}/items
GET    /api/v1/items/{it}/copies                   derived copies with their versions
GET    /api/v1/versions/{mf}                       codecs, HDR, streams
PUT    /api/v1/me/play-states/{it}                 { positionMs, versionId, audioLang, subLang }
POST   /api/v1/me/play-states/{it}/mark-watched    (also on titles and seasons)
POST   /api/v1/playback-sessions                   { itemId, copyId?, deviceProfile }
                                                   → { id, mode, reasons[], url: "/s/…/master.m3u8", tracks[] }
PATCH  /api/v1/playback-sessions/{ps}              { positionMs, paused }   heartbeat, feeds worker throttle
DELETE /api/v1/playback-sessions/{ps}
GET    /api/v1/search?q=padrino&scope=library|tmdb
POST   /api/v1/requests                            { subject: "tmdb:movie:238", language: "de", seasons? }
POST   /api/v1/requests/{rq}/approve | decline | cancel | retry
GET    /api/v1/request-targets    POST /api/v1/request-targets/{tg}/test
POST   /api/v1/share-links                         { copyId, days, singleUse }
POST   /api/v1/device-codes
GET    /api/v1/libraries/{lb}/duplicates   POST /api/v1/libraries/{lb}/scans
GET    /api/v1/jobs?state=running          POST /api/v1/jobs/{jb}/run-now
POST   /api/v1/playback-sessions/{ps}/report       { note? }   one tap: send the session's report
GET    /api/v1/playback-reports?state=sent         GET /api/v1/playback-reports/{rp}
GET    /api/v1/hello                               name, server ID and product only, no auth, to find a server
GET    /api/v1/events                              SSE
```

**Screen routes** serve weak TVs and the first paint of every client. They are read-only, compact, pre-resolved
for the calling profile, carry ETags, are at most 30 KB gzipped, and are composed only from the resource services
(no queries of their own):

```
GET /api/v1/screens/home            hero[5], arrivals, recent, genres, top[10], genrePanels[2], collections (box sets)
GET /api/v1/screens/browse?kind=movie&cursor=…
GET /api/v1/screens/title/{ti}      text, art, cast, copies, seasons, box set, next up, request state
GET /api/v1/screens/discover        rows of new, at home, this season, trending, in cinemas, to come (TMDB)
GET /api/v1/screens/player/{it}     tracks with resolved defaults, markers, next item
```

The card is fixed and small: `{ id, name, year, poster: { url, w, h }, langs: ["de","it"], moreLangs, progress?,
availability }`. No stream lists on cards. Poster URLs are capability URLs sized for the device class.

Other surfaces: `/mcp` (agent tokens only, from M0), `/link` (server-rendered, no JS), `/oauth/*`, `/s/*`, and the worker
API under `/api/v1/workers/*` (worker tokens only).

## 9. Events

- **Outbox:** every state change writes an `event(id bigserial, type, subject, audience, data, at)` row in the
  same transaction. The process wakes the SSE hub after commit. (`ponytail:` add `LISTEN/NOTIFY` only if there is
  ever more than one server process.)
- **Names:** `<resource>.<past tense>`: `request.approved`, `request.phase-changed`, `job.progressed`,
  `title.added`, `play-state.updated`, `session.revoked`.
- **Thin payloads:** an ID, the new status, little else. Clients invalidate their query cache and refetch.
- **Stream:** `GET /api/v1/events?topics=requests,jobs,me`. `id:` is the outbox ID; `Last-Event-ID` resumes.
  Rows are kept 48 h; an older cursor gets `event: reset`. Audience is filtered with `access.can()`. An event with
  `data.origin` (the session that caused it) skips that session's streams.
- **Revocation:** the session is re-checked every 60 s and at once on `session.revoked`, then the stream closes.
- **Keep-alive:** a comment every 25 s. TVs subscribe only in the foreground; the C1 home simply polls the screen
  route with its ETag.
- **No notifications at launch (D6).** No push, no in-app centre, no outgoing webhooks. What they would say is
  shown where people look anyway: request status and a "Recently available" row in the app, a badge for managers
  on pending requests, warnings on the admin page and through MCP. One exception (28 Nov 2026): the informational
  mail on a new OIDC link (D6, auth spec §17). Push (browser or native through a relay) can
  come later as one module reading the outbox.
- **One bus:** MCP and audit read the outbox, and so would a later notification module.

## 10. Auth

"Sign-in counts the same everywhere" is a hard rule, written as `docs/specs/auth.md`. Every source goes through
one `resolveMe()`, and there is one step-up helper. Both servers run the same core auth code, each against its own
accounts: a Catodi session or token means nothing to Catodi Music, and the other way round (D13).

| Source | Mechanism | Milestone |
|---|---|---|
| Password | argon2id; throttle per name and IP; never locks an account. Mode `everyone | admins | blocked`. | M1 |
| Proxy SSO | Trusted header plus shared secret (≥ 32 chars, constant-time compare), header strip, trusted-proxy list. Only sign-in paths behind `import sso`. Admins can always sign in this way. | M1 |
| TV device code | RFC 8628 style; 8 digits `1234 5678`, QR to `/link?code=`, 10 minutes, capped per IP or /64 | M1 |
| Invites, first-run setup code | Token in URL fragment; setup code printed to the log | M1 |
| Account recovery | Forgot-password link by e-mail when mail is set up; admin resets password and TOTP. Off when password mode is `blocked`. | M1 (TOTP reset M4) |
| OIDC RP | Auth Code + PKCE S256, `state`, `nonce`. Match: existing `(iss, sub)`, then admin-linked verified e-mail, then auto-create, then deny. Never by username. Allowed and admin groups. | M4 |
| TOTP | RFC 6238, 10 recovery codes. Each person's choice; admins are prompted to turn it on. No policy setting. | M4 |
| Passkeys | WebAuthn, a linked identity like any other | M6 |
| MCP | Agent tokens made on the admin page, scoped and capped by role: M0 (endpoint), M1 (consent page, Tier 1/2). Then Catodi as its own OAuth 2.1 AS for remote clients: CIMD then DCR, PKCE, exact redirects, refresh rotation with reuse revoking the grant. Agent tokens work only on `/mcp`. | M0, M1; OAuth M4 |
| Workers | The device-code flow, issuing a `ctk_w_` token scoped to `/api/v1/workers/*` | M0 (stub), M3 |

- Sessions are opaque, hashed, listed as devices, revocable. A profile switch is a session attribute.
- Roles: `viewer`, `manager`, `admin`, plus flags (request, auto-approve, download, manage collections, library
  set). The role is read fresh on every call.
- Agent scopes: `read`, `watch`, `requests`, `requests.manage`, `admin.read`, `admin.write`, `admin.secrets`,
  capped by role at consent.
- MCP confirmations: Tier 1 = a single-use confirm token
  bound to the exact arguments (bulk and reversible actions); Tier 2 = a human approves on a Catodi page (secrets,
  roles, critical actions). Secrets are typed on a Catodi page, never through the agent.
- Kids profiles filter by age rating per country and are refused on admin and request routes.
- No anonymous user list.

## 11. Request protocol (CRP 2)

CRP lives in `protocols/request/`: a prose spec, zod plus JSON Schema, a conformance suite and a reference fake.
The hosts speak it over HTTP to a request service, which runs the connectors (its own repo, [catodi-requests](https://github.com/catodi-tv/catodi-requests)).

- **Subject:** `tmdb:movie:603`, `tvdb:series:81189`, `mbid:release-group:…`, `imdb:tt0133093`,
  `mbid:recording:…` (track), `mbid:artist:…` and a backend's own `tidal:<album|track|artist>:…`, plus **scope** `{ seasons?, episodes?, releases?: "all" | "new" }`.
  A service lists the scope fields it takes in `describe().scopes`; the host sends no other (spec §2). The language
  is the target's route, and HD or 4K is `quality` on submit, not scope.
- **Connector:** code for a backend kind, inside the request service. **Target:** the host's row for one kind and
  language (the service's address, its token in the token box, the libraries its files land in).
- **Status** (core-owned, one writer): `pending → approved → processing → available`, plus `declined`, `failed`
  (retry → approved), `cancelled`.
- **Phase** (connector-reported, display only): `queued | searching | downloading{pct} | importing |
  waiting{releaseAt} | not-found | stalled{reason}`. Status and phase are separate, which fixes "everything shows
  Processing".

```ts
// POST {service}/crp/v2/{call}, Authorization: Bearer <token>. protocols/request/spec.md §3 is the whole contract.
describe({})                              → { id, name, version, crp: 2, kinds, subjectSchemes, scopes, capabilities: { phases, webhooks, withdraw }, quality4k? }
test({ kind, language? })                 → { app, version }
lookup({ subjects, language? })           → { externalRef }            // not-found: unknown there
submit({ subjects, scope, quality?, language? }) → { externalRef }     // idempotent
status({ externalRef, scope })            → { phase, complete }
ingest({ kind, language?, hook: { body } }) → Signal[]                 // webhooks, paths mapped by the service
withdraw({ externalRef, scope })         → {}                         // a cancelled request: unmonitor, never delete
connectHook({ kind, language?, url }), disconnectHook({ kind, language? }) → {}
type Signal =
  | { type: "file.imported"; path; replaces }
  | { type: "file.renamed"; from: string; to: string }
  | { type: "file.deleted"; path };
```

Rules:

- The core decides; services only answer. Cancel and decline of a sent request only `withdraw` (unmonitor) there.
- Signals feed `files` (move reconciliation, a one-folder rescan); the scanner's matcher places the files.
- Webhook URL per target: `/api/v1/request-targets/{tg}/hooks/{secret}`, listed as a public path.
- No enabled target of a kind hides the request UI for that kind (`GET /api/v1/request-targets` lists none of it).
- Availability is language-aware through `title_language` ("8 of 24 in German → request the rest").
- No quotas: managers approve, and the auto-approve flag covers trusted people (principle 2).
- Tests use the reference fake (`protocols/request/fake.ts`); the connectors and their fake arrs are tested in
  catodi-requests. Tests never touch the real arrs.

## 12. Transcode workers

Separate builds and pipelines. **Bun binary, pull model, declarative specs, segments uploaded to the server.**

```mermaid
sequenceDiagram
  participant P as Player
  participant S as catodi
  participant W as worker
  participant F as ffmpeg
  P->>S: POST /playback-sessions (deviceProfile)
  S->>S: decide() → transcode, JobSpec, write full VOD playlist
  W->>S: POST /workers/{id}/claims (long poll, freeUnits, kinds)
  S-->>W: job + attemptId
  W->>F: spawn argv = buildArgv(backend, spec)
  loop every 2 s
    W->>S: heartbeat (progress) → cancel? throttle? restartAt?
  end
  W->>S: PUT outputs/seg_00042.m4s (fenced by attemptId)
  P->>S: GET /s/…/seg_00042.m4s
  S-->>P: segment (or wait briefly, or restartAt on a far seek)
```

**Protocol** (`protocols/transcode`, version 1):

| Call | Purpose |
|---|---|
| `POST /api/v1/workers` | Register: `{ version, protocol: 1, capabilities }` |
| `POST /api/v1/workers/{wk}/claims` | Long poll (25 s) with `{ freeUnits, kinds[] }` → job + `attemptId`, or 204 |
| `POST /api/v1/jobs/{jb}/attempts/{a}/heartbeat` | Progress → `{ leaseUntil, cancel?, throttle?, restartAt? }` |
| `PUT  /api/v1/jobs/{jb}/attempts/{a}/outputs/{name}` | Upload a segment, init, sprite or fingerprint. Idempotent. |
| `POST …/complete`, `POST …/fail` | `fail` takes `{ code, message, retryable, capture }`; `complete` takes `capture` when the heartbeat asked for it |

- Every call carries the `attemptId`; a stale one gets 409. Leases: 10 s live, 60 s batch.
- Workers never see Postgres. The protocol has one number, matched exactly, raised only by a breaking change. Server
  and worker still build and deploy on their own; until v1 there is no version range (principle 5).
- Job kinds: `live`, `prepare`, `trickplay`, `subtitles` (text tracks to WebVTT ahead of playback), `probe`,
  `fingerprint`, `selftest`. **Probe is a worker job, so the server image has no ffmpeg.** Even a single-box install runs the worker as its own container (D14).
- **Specs say what, workers decide how.** The spec gives codec, size, bitrate, tonemap target, burn-in and audio
  track. The worker's pure `buildArgv(backend, spec)` is the only code that knows `h264_nvenc` from `h264_vaapi`,
  and it is snapshot-tested.
- **Scheduling:** capacity units derived from measured throughput, hard NVENC session cap from the probe. No admin
  override. Live
  jobs preempt batch jobs (SIGSTOP or kill and requeue; batch output is segmented so it resumes).
- **Throttle:** SIGSTOP ffmpeg when N segments ahead of the player, SIGCONT when behind.
- **HLS:** CMAF/fMP4, 6 s segments, keyframes forced at a fixed cadence, closed GOP. A copied video (direct stream)
  is cut at the source's own keyframes instead, one GOP per segment, from a `keyframes` job run after the probe
  (D19). The server writes the full VOD playlist up front, so a seek is a segment request. Audio and video muxed together (webOS needs it). TS segments
  only as a fallback profile.
- **Source input:** a read-only mount with a per-worker path map; without that mount (a worker on another machine), a signed
  HTTP range URL on the server.
- **Same host:** a worker on the server host writes outputs into the shared cache volume instead of uploading.

**Hardware matrix**

| Host | Worker | Backend | Decode | Encode | Tonemap | Role |
|---|---|---|---|---|---|---|
| Main server | `worker-arc` container on `renderD129` (Arc), same host, shared cache | VAAPI baseline, QSV (oneVPL) only where the probe proves it | h264, hevc 10-bit, av1, vp9 | h264, hevc, av1 | `tonemap_vaapi` (HDR10); libplacebo via Vulkan for HLG and DV 5 | Live |
| Main server | `worker-igpu` on `renderD128` | VAAPI | per probe | h264, hevc | as the Arc | Live overflow, trickplay |
| RTX box | `worker-nvenc` | NVDEC + NVENC, `scale_cuda` | h264, hevc 10-bit, av1, vp9 | h264, hevc, av1 | libplacebo (Vulkan) | Live (session cap 8 or 12, from probe) |
| Mac mini M4 | native `darwin-arm64` under launchd | VideoToolbox, `scale_vt` | h264 (not interlaced), hevc, av1, vp9; the rest in software | h264, hevc (no av1) | `scale_vt` (HDR10, HLG); libplacebo over MoltenVK for DV 5 | Batch, prepared versions |
| Every worker | CPU fallback | `zscale` + `tonemap` + libx264 (GPL image) | all | h264 | CPU | Last resort |

- **One worker process per render node.** This avoids the "wrong Intel adapter" bug class by construction.
- **Never** `scale_npp`, libfdk_aac or `--enable-nonfree`.
- **Self-test at runtime, and the same test as a release gate.** At start, after a worker, ffmpeg or driver change, and
  nightly, every worker runs the probe plus the golden set (HDR10 HEVC 4K, DV 8.1 and 5, HLG, AV1 10-bit,
  interlaced H.264, PGS, TrueHD/DTS) and checks codec, colour metadata, duration and SSIM. Results go to the admin
  Playback page. HDR tone-mapping is used only when a Main10 test passed; no switch. Changes apply at runtime. The
  release matrix (§16) runs the same self-test on every real backend and compares it with the expected results, so
  a release cannot ship a regression the self-test would only find later in a home.
- **Packaging:** one Linux image with a pinned BtbN GPL static ffmpeg (libx264 for the CPU fallback) and a source
  link in `THIRD-PARTY-NOTICES.md`; NVIDIA and Intel share it with different device mappings; on ARM it converts on the CPU. No LGPL variant
  (principle 2). macOS: a `bun build --compile` tarball plus launchd plist, using Homebrew's
  `ffmpeg-full` through `CATODI_FFMPEG` (its plain `ffmpeg` lacks `zscale`, which HDR previews and the CPU tone map need)
  and `molten-vk` (Vulkan over Metal, for libplacebo).
- **Risk spike in M0:** 24 h of SIGSTOP/SIGCONT and kill cycles under a compiled Bun binary on launchd. Go is the
  fallback only if that fails.

**Playback decision** (`packages/playback-decision`): a pure `decide(versions, deviceProfile, limits)` →
`{ mode: direct-play | direct-stream | transcode, versionId, reasons[], spec? }`. It runs **within the chosen
copy** across its versions, so language and format stay separate. Reasons are codes
(`audio_codec:truehd_unsupported`) shown in plain words in the player and through MCP `playback_diagnose`.
Device profiles come from runtime probes (Media Capabilities, MSE, ExoPlayer, AVPlayer) plus a static quirks
table per platform and model year from vendor specs.

**Prepared versions:** a `prepare` job writes a TV-safe version (MP4 faststart or fMP4 HLS). For the C1 the
first and cheapest is **audio-only**: copy the video, encode the audio to EAC3. Prepared versions share the LRU
transcode cache, are ignored by duplicate detection and are rebuilt when the source changes.

### Playback reports (principle 3)

Every failed or degraded playback leaves a report. It is the first thing to read when something does not play.

| Part | Content | Source |
|---|---|---|
| Client | app and version, platform, model, OS, model year, network type, bandwidth estimate | Client, at session start |
| Device capabilities | The `deviceProfile` the session was decided on (probes plus quirks table) | Session |
| File | Version and copy IDs, container, every stream (codec, profile, level, bit depth, HDR, language, channels), size, bitrate | Stored probe |
| Decision | `mode`, `reasons[]`, the job spec | `decide()` |
| Worker | ID, host, backend, render node or GPU, driver and ffmpeg versions, last self-test result | Worker registration |
| ffmpeg | The exact argv and exit code; the last 200 lines (at most 64 KB) of stderr | Worker ring buffer, sent with `fail` or on request |
| Timings | Session start → first segment, segment wait times, stalls, seeks, restarts, preemptions, worker throttles | Server and client |
| Player | Error codes and the last 50 player events | Client |
| Note | Optional text from the person | Client |

- **When:** the server opens a draft report for every session. It is kept when the job fails, the player reports an
  error, a stall lasts over 5 s, the mode falls back (direct play → transcode, hardware → CPU), or someone taps
  "Report a problem". Otherwise it is dropped when the session ends cleanly.
- **One tap:** "Report a problem" in the player menu and on every playback error screen, on every client. It sends
  the session's report with an optional note and confirms "Sent to <admin>". It shows on the admin page and through MCP.
- **Worker capture:** the worker keeps a stderr ring buffer per attempt. It sends it with `fail`, and with
  `complete` when the heartbeat answer carried `capture: true` (a stall or a tap happened).
- **Redaction:** through the same masker as the log: no session, device, agent or worker tokens, no `/s/` tokens
  (URLs keep their path shape with `…`), no cookies, no secrets from the token box. People appear by ID and display
  name only. A test feeds a session with planted secrets and checks the stored report.
- **Read:** `GET /api/v1/playback-reports` and `/{rp}` (admin), MCP `playback_reports` (list, get, resolve) and
  `playback_diagnose`. JSON with a stable schema in `packages/contract`.
- **Fix:** `tools/replay-report <rp>` turns a report into a failing `decide()` case and a `buildArgv` snapshot,
  so the fix starts with a test.
- **Retention:** drafts kept by a trigger 30 days, sent reports until resolved plus 30 days, at most 2000 rows. No
  setting.

## 13. Clients and TV performance

| Client | Build | Notes |
|---|---|---|
| Phone, tablet, web, Android TV | `apps/app`: Expo on react-native-tvos, expo-router, TanStack Query | The app "Catodi", video only. |
| LG webOS (C1, Chromium 79), Samsung Tizen | `apps/tv-web`: Preact + plain CSS, built by Bun to **ES2019** (Chromium 79 lacks optional chaining), checked with `es-check es2019` | Packaged inside .ipk and .wgt, so first paint does not wait for the network. Calls only screen routes plus playback sessions. Native `<video>` HLS first; hls.js lazy-loaded only if the probe fails. A ~200-line spatial-focus engine in `ui-tv`. |
| Apple TV, Fire TV | Same `apps/app` code (react-native-tvos targets tvOS; Fire TV takes the Android TV APK) | Not in the release matrix, so not released (principle 4) until the owner adds them to the device lab (D12) |
| Music | `apps/music`: its own app "Catodi Music" (D8), talking to its own server | On the shared `ui-core`, `client` and `i18n` packages |

**Offline downloads** (`downloads`, M4): the server prepares a file with a preset (a `prepare` job), the app
downloads it with range requests and plays it offline with track switching and subtitles. The app opens offline
to its downloads and their detail pages. Play state made offline is queued on the device and sent with the time
it happened; the newer write wins.

**TV budget (CI gate):** at most 120 KB gzipped JS before first paint, first card under 2 s on the C1, no runtime
CSS-in-JS. Measured on the real C1 through ares-cli and CDP at every milestone.

**UX rules carried over:** Atkinson Hyperlegible; amber only for focus, progress and the one primary action; TV
focus is scale + ring + bloom; 22 px minimum text on TV; 96/54 px safe area; hero follows focus; Back at the root
asks before exiting; refresh on foreground; persisted query cache; labels wrap, never truncate; German first.
Accessibility: labels on every control, 44 px touch targets, contrast test on the tokens, reduced motion respected.
TMDB attribution and a third-party licence screen in every client (TMDB terms and store rules require them).
`docs/design/ui-rules.md`, a screenshot baseline at 390, 768, 1024, 1440 px plus TV 1920, and axe on every route
exist **from M0**, before any feature screen.

## 14. Deploy and CI

- **Schema migrations** (D25, 26 Nov 2026; before that: none until v1). The Drizzle schema is the truth; drizzle-kit
  generates the SQL migrations from it, one per branch that changes the schema, and the server applies
  the pending ones at start under an advisory lock. A destructive change (a rename or type change drizzle-kit cannot
  express safely) gets hand-written SQL in the same migration, or, on staging only, the emergency reset
  (`CATODI_RESET_ON_SCHEMA_CHANGE`). Before v1 the history may be squashed into one baseline. Per server a folder
  `servers/<server>/migrations` (shipped in the image, applied at start under the advisory lock; a database the old
  hash method made is adopted by the baseline when its tables match); `bun run migration` generates, `bun run
  migration:check` is a step of `bun run check`. Details: core/kernel spec.
- **Backups:** a nightly core job writes `pg_dump` and the household bundle (§17), never deleting the last or
  newest. Restore is `bun cli.js restore <file>` in the image (core/backup spec); the per-wave smoke imports the latest bundle, which tests it.
- **CI** is GitHub Actions on GitHub's own runners (`.github/workflows`). `tests.yml` checks everything on each push to
  `main` and each pull request; `images.yml` builds the server images of each push to `main` as `:<build>`, the build id
  being the commit's first 12 characters, which the apps' source link opens; `release.yml` publishes a version from a
  tag ([releasing.md](releasing.md)). No self-hosted runner here: a pull request could run its code on it.

## 15. Observability

- JSON logs with request IDs, secret masking and `/s/` token redaction from day one.
- `/metrics` in Prometheus text format: streams, transcodes, queue depth, worker health and self-test results,
  requests by status, job failures, disk free. Open on loopback, key elsewhere.
- Admin: computed warnings (disk low, job failed, scan failed, target down, GPU untested), log viewer, jobs view.
- OpenTelemetry export later, only if a collector actually runs.

## 16. Testing

| Level | What |
|---|---|
| Unit | Next to the code, `bun test`, injected clock, no real sleeps. Pure packages carry most logic: `ids` test vectors, `parse-name` golden corpus, `lang` tables, `decide()` with real device-profile fixtures, `buildArgv` snapshots. |
| Integration | Real Postgres, one schema per test file cloned from a migrated template. Module registry wiring, state machines, ID invariance across rename, move and re-encode. |
| Contract | Committed `openapi.json` diff in review; client regenerated and compiled in the app and tv-web. CRP conformance suite per connector. |
| Fakes | fake arrs, fake Tidarr, fake OIDC provider, fake renderer, CPU fake worker. Never the real arrs. |
| Fixtures | `ffmpeg -f lavfi testsrc2` videos with several audio and subtitle tracks, languages and codecs. No real media in the repo. |
| Smoke (once per wave on `main`; a health check on every staging deploy) | Boot the image on a fresh database and import the latest household bundle; render every route signed in with axe at 4 widths; compare with the screenshot baseline; one keyboard and one D-pad pass. |
| Hardware, at runtime | Worker self-test on every worker (§12) |
| **Release matrix** | Below. Required for every release. |

### Release test matrix (principle 4)

A release candidate is tagged only once the matrix is green for its exact commit (`matrix-report.json`, `tools/matrix`).
The rows run on the maintainers' own machines, started by hand from a private repository, against a throwaway matrix
stack (fresh Postgres, the fixture library, fake arrs), never against the live server, the real arrs or family data.
`release.yml` cannot see that report; it runs the tests on GitHub itself.

| Row | Runner, hardware | What runs | Pass |
|---|---|---|---|
| Install | `gpu-intel` (main server) | `deploy/compose.yaml` (server, worker, Postgres) from scratch, setup by script, import of the latest household bundle | Reaches "playing" with no other input; bundle round-trips |
| Server | any | Full API e2e through `packages/client` and the MCP tools: sign-in paths, scan, match, requests with fake arrs, events | All green |
| NVENC | `gpu-nvenc` (RTX 4070 box) | Worker self-test, golden set, plus 4 parallel live sessions | Matches `matrix/expected.yaml` (each case passes or is the expected "unsupported") |
| QSV/VAAPI | `gpu-intel`: Arc A750 and iGPU, one worker each | Same | Same |
| VideoToolbox | by hand on the Mac mini M4 (launchd) | Same, through the native binary | Same |
| CPU | any | Same, CPU fallback | Same |
| Web | `device-lab` | Playwright, Chromium, Firefox and WebKit | Flows below |
| Android, Android TV | `device-lab`: the household phone and Android TV over adb (emulators as a fallback) | Maestro flows | Flows below |
| iOS, tvOS | `mac-host`: the Mac mini's own macOS, iPhone, iPad and Apple TV simulators driven by an agent over SSH, plus a household iPhone when attached | Maestro flows (iPhone, iPad), a remote-key driver (Apple TV) | Flows below |
| LG webOS | `device-lab`: the real C1 through ares-cli and CDP | Install the .ipk, drive keys, read the video element's state | Flows below, first card under 2 s |
| Samsung Tizen | `device-lab`: Tizen TV emulator (a real TV when the household has one, D12) | Install the .wgt, drive keys | Flows below |

Client flows, the same on every client: find the server and sign in by code; browse home; play a direct-play
fixture and a transcode fixture for 30 s each; seek; switch audio and subtitles; resume on another client in another
language; tap "Report a problem" and read the report back through MCP.

- The worker self-test stays the runtime check in every home. The matrix reuses it on real GPUs before a release.
  Nightly runs on `main` are allowed when the machines are idle; they warn, they do not gate.
- Matrix jobs run in containers capped with `taskset`, with their own worker tokens. A GPU runner waits while a
  family stream uses that GPU.
- A failing row blocks the release. A row can be skipped only by the owner, with the reason written into the release
  notes.

## 17. Household bundle

**The household bundle** is a JSON file keyed by provider IDs: persons and identities (password hashes included,
secrets excluded), profiles and language settings, play state and history, My list, favourites, lists and
playlists, requests with history, targets without secrets, libraries, settings, collections, and the `id_key`
table, so catalogue IDs survive a reset. Titles, files and art are not in it; a rescan rebuilds them under the same
IDs.

- `catodi export` and `catodi import` (with `--dry-run`) read and write it. The nightly backup writes one. Each
  server has its own bundle; Catodi Music's holds its own persons.
- **How family data survives breaking changes before v1** (principle 5, D11): export with the old build, reset the
  database, deploy the new build, import. The importer reads only the current bundle shape. When a change breaks
  the bundle shape, that change brings a small converter for the previous shape, deleted in the next wave. No
  migration chain, no compatibility code in the server.

