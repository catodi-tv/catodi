# Backup and the household bundle

`core.backup` (needs `core.db`, `core.settings`, `core.jobs`). **Builder: W6.8.** Architecture §14 (backups) and §17
(the bundle), decision D11.

## The household bundle

One JSON file with the household's own rows, so family data survives "export, reset, import" before v1
(principle 5). `format` is `catodi-household`; `shape` is a hash of the bundled tables and their columns.

| Table | What travels |
|---|---|
| `person`, `identity`, `role_grant`, `profile` | People with their password hashes, OIDC and proxy links, roles and flags; profiles with PIN hashes and language settings |
| `setting` | Every stored setting except the secret ones (`server.id` included, so TVs know the server again) |
| `library`, `library_path` | Libraries, folders and content language (IDs kept) |
| `id_key` | Every catalogue key and its ID, so the rescan gives titles, items and files their old IDs |
| `duplicate_decision` | "Not a duplicate" answers |
| `request_target`, `request` | Targets **without** the API key and the webhook secret; requests with their status |
| `play_state`, `play_event`, `track_memory`, `version_pick` | The one watch state, the play history, sound and subtitle memory, the picked version of a film |
| `home_rows`, `playback_setting` | Each profile's Home rows; each person's intro, recap, credits and autoplay choices |
| `list`, `list_entry` | My list, playlists, smart lists |
| `collection`, `text_i18n`, `collection_entry` | Manual collections only, with their name row and entries |
| `music_taste`, `music_follow`, `music_playlist`, `music_playlist_item`, `music_play` | Catodi Music, per profile: favourites, ratings and dislikes, followed artists, playlists, the play history ([products/music/admin/spec.md](../../products/music/admin/spec.md)) |
| `state_merge` | The user-state merge's ledger ([merge-spec.md](merge-spec.md)), so a merge run again after the import stays a no-op |

Left out: titles, seasons, items, files, streams and art (the rescan and the enrich rebuild them under the same IDs),
TMDB collections, sessions, playback sessions, devices and profile devices, agent tokens, OAuth clients, invites,
recovery tokens, share links, activity, jobs, workers, reports, content reports, offline downloads, the TOTP secrets,
the targets' secrets and the secret settings. The bundle's `left` counts what stayed behind, so the import report says
who has to do what again.

A bundled table that does not exist on a server is skipped (Catodi Music has no `play_state`).

## Shape

The importer reads only its own shape (architecture §17). When a change adds, removes or retypes a column of a
bundled table, the shape changes and an old bundle is refused with "export it again … or convert it". That change
then brings a small converter for the previous shape, deleted in the next wave.

## Import

- `importBundle` checks the bundle, then writes it in one transaction. A real import needs a database **without
  people**: it never merges two households (that refusal is also the marker that prevents a second run).
- The boot's own `setting` rows (`server.id`) lose against the bundle; every other row is inserted, skipping
  conflicts.
- A column a row leaves out (a bundle written by a tool that does not know a newer column) is left out of the
  INSERT, so it gets the column's default. A NOT NULL column without a default refuses the import (dry run too) with
  the problem code `missing-column`, naming the table and column.
- Request targets come back **off**, without an API key and with a new webhook secret (sealed bound to
  `request_target.hook:<tg>`, as core/requests reads it). The admin enters the key again and turns the target on.
- **Parked rows:** a manual collection's entries point at titles, which only the rescan brings back. Rows whose
  foreign keys find no parent go to `bundle_parked`; the hourly `backup.unpark` job inserts them once the parents
  exist.
- The dry run writes in a savepoint and rolls it back, so its parked count is exact (rows whose parent neither the
  database nor the bundle holds). Into a database that already has people it only reports the refusal.
- The report (also the dry run's): rows per table, the people and how each signs in, who needs an invite, what
  stayed behind, `id_key` conflicts (a scan ran before the import: reset and import first), parked rows, and why a
  real import would refuse.

## CLI (`servers/catodi/cli.ts`)

| Command | Does |
|---|---|
| `bun cli.js export [file\|-]` | Writes the bundle; by default `<backup folder>/catodi-<yyyymmdd-hhmmss>.json`, `-` for stdout |
| `bun cli.js import <file> [--dry-run]` | Imports into a fresh database (creating the schema), or only prints the report |
| `bun cli.js restore <file>` | Puts a `.dump` or a `.json` bundle back in place of the current data (see Restore) |

After an import the running server must restart (it keeps settings in memory).

`import --merge <user-state.json> [--dry-run] [--map /old=/new]…` is something else: it merges people's state from
another server into a database that is in use ([merge-spec.md](merge-spec.md)); no restart needed.

## Nightly backup

`backup.nightly` (queued every 24 h, also `backup_now` and the admin page's "Back up now", which skip the schedule):
writes the bundle, then `pg_dump --format=custom` next to it, both as `catodi-<stamp>.{json,dump}` in `backup.folder`
(written as `.part` and renamed). With `backup.every` = `weekly` the daily run does nothing (`skipped: not-due`) while
the newest dump, by the time in its name, is younger than 6.5 days (a run whose dump failed does not count, so the
next day tries again). Then the newest `backup.keep` (7) of each
kind stay and older ones are deleted; files with other names are never touched. A failed dump keeps the bundle,
deletes nothing and fails the job without a retry (`backup.dump-failed`). The admin pages follow the job (`job.finished`):
the new files show when it ends, or why it failed. The image carries `postgresql17-client`.

## Setting

| Key | Default | Reason |
|---|---|---|
| `backup.folder` | `/data/backups` | Backups belong on another disk than the database. |
| `backup.every` | `daily` | A household that rarely changes anything needs a weekly copy, not 7 a week. |
| `backup.keep` | `7` | Old backups cost disk space; how far back you may want to go is your choice (1 to 60). |

## Routes (W14.8)

`GET /api/v1/backups` (folder, schedule, keep, the files newest first: `bundle` or `dump`, size, time) and
`POST /api/v1/backups` (queues the backup now, 202 `{jobId}`). The schedule and how many to keep are changed through
the settings routes. Restore is not a route (see below).

## Restore

`bun cli.js restore <file>` (both servers) needs the server stopped, so it is a command, not a button; the admin pages
show the three lines to paste (`restoreCommand` in `packages/account`). It creates `<database>_restoring`, reads the
backup into it (`pg_restore` in one transaction, or the bundle import), then renames the current database to
`<database>_before_restore` and the new one into its place in one transaction. A restore that fails drops the new
database and changes nothing. What it replaced stays until the next restore. It refuses while anything is connected
to the database. The database user must be allowed to create databases (the compose files' is).

Secrets in a `.dump` (two-step secrets, tokens of request services) open only with the `tokenbox.key` they were sealed
with, which is next to the backups in `/data`: the docs page copies both to another machine.

## MCP

`backups` (`admin.read`): the folder and the backups in it, newest first. `backup_now` (`admin.write`): queues the
nightly backup now. `state_merge` (`admin.write`, Tier 1): the user-state merge ([merge-spec.md](merge-spec.md)).
