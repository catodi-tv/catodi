# Cleaning up the music library

`music.cleanup` (needs `core.db`, `core.events`, `core.audit`, `core.jobs`, `core.files`, `music.scan`, `music.queue`,
`music.rooms`, `music.playlists`, `music.taste`, `music.discover`). Contract: `packages/contract/music/cleanup.ts`. An
admin, or an agent with `admin.write`, moves duplicates, a track or an album to the trash, restores them or deletes them
for good (owner, 1 Jan 2027). How one file changes on disk is core.files'
([spec](../../../core/files/spec.md#trash)); which files are duplicates and which one stays is music.library's
([spec](../library/spec.md#duplicates)); this module makes the plan, carries it out and moves what hung on a file.

## Rules

- **Only when asked.** Nothing here starts by itself. A change is planned first: every file that goes, for a duplicate
  the one that stays, and what stands in the way. Exactly that plan is carried out (`plan` ID); when the files changed
  meanwhile, `files.plan-changed` and the new list. An agent's confirmation is bound to the plan the same way.
- **Never the last one.** Right before a file goes, the job looks at it again by path and size, and at the one that
  stays: known, where it was, whole. If not, both stay (`files.kept-gone`).
- **Never a file that is playing** on any device or speaker (`files.in-use`; the current song counts while it is
  paused, too). The others of the plan go ahead.
- **No music file is overwritten or changed.** Nothing is renamed, no tag is written.
- A folder that is mounted read-only answers `files.read-only`, which says which line of compose.music.yaml to change.

## The changes

| Action | With | Does |
|---|---|---|
| `trash` | `duplicates`: a group's ID, or `all` | One file of each group stays; `keep` names it instead of the rule. `all` takes only groups of the same recording and says how many stay out and why (`left`); a group that differs goes one by one and needs `keep` |
| `trash` | `track`, `album` or `file` | Into the trash for 30 days. One file with a duplicate of the same recording hands over to that one, like a duplicate |
| `restore`, `purge` | `album` or `file` | Back where it was, or deleted for good now |

Lyrics (`.lrc`) with the song's name go along. When a folder's last song left, its cover, `.nfo`, `.cue` and `.log`
files go to the trash with it and the empty folder goes; anything else in it (a PDF, a playlist, photos) and it stays.
An album whose cover went or came back gets the one its folder or songs have now.

## What moves

What hangs on a trashed duplicate goes to the track that stays, in one transaction per file: playlist entries
(a list that held both holds the kept one twice: none gets shorter), likes, dislikes and ratings of every profile
(liked when either was; disliked only when neither was liked; the kept track's own rating first), plays, queues on every
device, listens that still wait for Last.fm or ListenBrainz. The library's keys of the trashed file (`music_key`, and its
path as `file:<path>`) name the kept track, so a changed tag or an imported playlist that lists the trashed path still
finds it. `music_key` and `album.cover_path` are music.scan's tables: written here under the placer's lock.

**A restore** brings the file back as a track of its own, without likes, plays or playlists: what moved stays with the
file that stayed. To swap the two, restore the one and trash the other: everything moves again. A track or album that
was trashed without a duplicate keeps all of it and has it back after a restore.

Not moved: songs downloaded to a device (the server does not know them; the copy there plays until it is removed),
plays a device recorded offline and sends after the trash (the server no longer knows that track), and what a
mix or radio remembers.

## Carrying it out

One job per change (`files.change`), which holds its steps: a server restart goes on where it stopped, and a file that is
done already is done. `startFileChange` answers after 2 s at the latest, with the finished change or the running one;
`listFileChanges` shows the last 20 with their progress. A file that fails is listed with its code (the first 50) and the
next one goes on. A stop leaves done what is done. Afterwards the placer runs (`music.place`): it gives a restored file
its track, sweeps what is empty and reads the playlist files again.

**Activity** `files.changed` (params the action and how many files changed and failed; never a name or path). Events
`library.changed` and `music-library.changed` for the libraries touched.

## Routes and tools

| Route | Tool | Scope | Tier |
|---|---|---|---|
| `planFileChange`, `startFileChange`, `listFileChanges`, `cancelFileChange` | `library_files` (`trash`, `status`, `cancel`) | `admin.write` | `trash` 1 |
| `listTrash` (by album, the next purge first) | `trash` (`list`, `restore`, `purge`) | `admin.write` | `restore` 1, `purge` 2 |

`duplicates` (music.library) lists the groups with the file that stays, `duplicate_resolve` (core.files) keeps both files
of a pair for good.

## In the app

- **Admin → Duplicates** (`/admin/health?kind=duplicate`, `apps/music/src/duplicates.tsx`): each group with its files,
  the one that stays marked (tap another to swap), Move to trash, Keep all; Clean all for every group of the same
  recording. While the folder is read-only it shows the list and what to change, and offers nothing.
- **Admin → Trash** (`/admin/trash`): by album with the days left, its files, Restore and Delete for good.
- **Move to trash** in the ⋯ of an album's page and of a track, for admins.
- One dialog (`apps/music/src/file-change.tsx`) shows the plan, the progress and what failed; it can be closed meanwhile.

## Errors

`files.plan-changed`, `files.nothing-to-do`, `files.kept-gone`, `files.change-failed` (the log has the reason), all 409;
the rest is core.files'.

## Not here

Renaming, moving and tidy names (only Catodi has them), "empty the whole trash", and editing tags.

## Tests

`cleanup.test.ts` on real files in a temp folder with the real scanner, placer and jobs: a group and all of them, what
moves, restore and purge, playing and changed files, read-only, folders and covers. `servers/music/library.test.ts`: a
duplicate to the trash and back over HTTP and `/mcp`.
