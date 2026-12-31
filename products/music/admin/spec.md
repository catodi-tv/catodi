# music.admin

Catodi Music's admin (W7.4, port map rows `admin/`, `activity/logs.ts`, `backup/`, `diagnostics/`, `privacy/`,
`settings/definitions.ts`, `mcp/tools/`). Needs `core.audit` (the admin gate) and `core.identity` (signed-in
person). People, devices, agents, settings, jobs, libraries, backups and request targets are core's admin routes and
MCP tools, mounted by `servers/music` unchanged; this module adds only what Music has and core does not yet.

## Routes (`@catodi/contract/music` `admin`)

| Route | Who | Does | MCP tool |
|---|---|---|---|
| `GET /api/v1/admin/pages?q=` (`listAdminPages`) | admin | The admin pages in their sidebar groups (board DeskAdmin), each with its setting keys and MCP tools. With `q`: only pages whose ID, tool names, setting keys, reasons or effects contain it, and on them only the matching settings. | `admin_pages` |
| `GET /api/v1/logs` (`searchLogs`) | admin | The newest log lines since the start, newest first; `q`, lowest `level`, `source` (`server`, `client`), `limit` ≤ 500 | `server_logs` |
| `POST /api/v1/diagnostics` (`sendDiagnostics`) | signed in | One error from the app's error boundary into the log as `client diagnostics`, with the person's ID and the device (model, OS version); signed paths and query strings scrubbed; body ≤ 16 KB (413), 20 a minute per person (429 `auth.throttled`) | — (not an admin task) |
| `GET /privacy` | anyone | The privacy policy as plain HTML in en, de, it, fr, es (`?lang=`, then Accept-Language, then English); locked-down CSP, no cookie or identity read | — |

## The admin pages

`pages.ts` lists the groups of the DeskAdmin sidebar: **people** (people, sign-in, agents, activity), **library**
(library, scans, enrich, health, lyrics, podcasts), **requests** (requests and Tidarr targets), **system** (server,
mail, backups, scrobbling, shares, logs). A page names the setting areas it edits (`scan` takes `scan.*`) and its
tools. `servers/music/admin.test.ts` fails when a setting or an `admin.*` tool of the running server is on no page,
or a page names a tool that does not exist: a package that adds one adds it to a page in the same commit. Page and
group IDs are translated by the app (wave 8, keys `adminPage.<id>`). Dropped from the board: notifications (D6) and
the trash (Catodi Music changes no file yet).

## Log viewer

`logs.ts` keeps the last 5000 lines in memory (a ring); `servers/music/main.ts` tees the logger's write into
`logBuffer.push`, so lines arrive already masked by core/kernel's log. A restart empties it; nothing is written to
disk. It moves to core with the log viewer of architecture §15.

## Settings (principle 2)

Each music module declares its own settings with `reason` and `effect`; music.admin declares none. Settings
that were considered and where they went:

| Key | Here |
|---|---|
| `auth.proxySecret`, `stream.secret`, `tokens.key` | core (the environment `CATODI_PROXY_SECRET`, `core.share`'s key file, `core.tokenbox`'s key file) |
| `backup.intervalHours`, `backup.keepDays` | dropped: core/backup runs nightly and keeps seven (`backup.folder` only) |
| `activity.keepDays` | dropped: core/audit keeps a fixed time |
| `notify.*` (SMTP, web push, webhooks) | SMTP is core/mail's `mail.*`; push and webhooks dropped (D6) |
| `scan.intervalHours`, `scan.watch`, `loudness.enabled` | W7.1 decides (music.scan); the page `scans` shows `scan.*`, `loudness.*` |
| `enrich.enabled`, `enrich.acoustid`, `enrich.acoustidKey` | W7.1 (music.enrich): the household's "nothing leaves the server" switch |
| `lyrics.lrclib`, `lyrics.translate.*` | W7.1 (music.lyrics) |
| `scrobble.*`, `lastfm.*` | W7.3 (music.discover) |
| `requests.tidarr.url`, `requests.tidarr.apiKey` | a core request target with its secret, not settings |
| `requests.defaultQuality`, `requests.import.*` | W7.3 (music.requests) |
| `podcasts.*` | W7.3 (music.podcasts) |

## Household bundle

Music's bundle is core/backup's (same format, Music's own shape): `RULES` in `core/backup/bundle.ts` hold Music's
tables next to core's: `music_taste` (favourites, ratings, dislikes), `music_follow`, `music_playlist`,
`music_playlist_item`, `music_play` (the play history; its `seq` is each server's own). Tables a server does not have
are skipped, so Catodi's shape does not change. Tracks are not in it: the rescan gives them their old IDs from
`id_key`, and the bundled rows name tracks without a foreign key. `servers/music/bundle.test.ts` runs export → reset
→ import on the server's real schema and fails when a music table with a foreign key to `person` or `profile` is
neither bundled nor listed as left out with a reason. CLI: `servers/music/cli.ts`
(`bun cli.js export [file|-]`, `import <file> [--dry-run]`); the nightly backup writes the bundle and a `pg_dump`.

## music.json (household-export)

The separate household export tool (in `.local/`, outside Catodi's git, because it uses the old server's wire formats) writes `music.json` (format `catodi-music-extra`, version 1): per person the
favourite tracks, albums and artists, played tracks with play count and last play, and playlists, as references
(kind, names, MusicBrainz IDs, path). `extra.ts`:

- `readExtra` refuses another file, another version or a damaged one with the place.
- `matcher` finds a library entry by the reference's own MusicBrainz IDs (track: recording, then track; album:
  release group, then release; artist: artist, then album artist), then by path (tracks), then by its names
  (accents, case and punctuation ignored) when exactly one entry has them.
- `planExtra` finds each person by ID (the household bundle keeps them), else by name ignoring case; favourites once
  per thing; two old copies of a track add up their plays and keep the later last play; playlists keep their
  matched entries in order. Unmatched references are listed with names and path; history and playlists take tracks
  only.
- `extraReportLines` is the report (people, counts, match rate by method, every unmatched reference).

Writing the plan into the favourites, playlists and history needs W7.1's library lookup and W7.3's and W7.2's
tables; it is wired after their merge (`import-music <file> [--dry-run]` in the CLI).
