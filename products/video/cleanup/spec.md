# Cleaning up the library

`video.cleanup` (needs `core.db`, `core.events`, `core.audit`, `core.jobs`, `core.files`, `core.requests`,
`video.catalog`, `video.playback`, `video.health`). Contract: `packages/contract/video/cleanup.ts`. An admin, or an agent
with `admin.write`, renames, moves, deletes and restores the files of the library (owner, 31 Dec 2026). How one file
changes on disk is core.files' ([spec](../../../core/files/spec.md#changing-files)); this module knows titles: which files a
change covers, what they will be called, and who has to hear of it.

## Rules

- **Only when asked.** Nothing here starts by itself. A change is planned first: every file with its new path and what
  stands in the way. The app shows the plan and starts exactly that one (`plan` ID); when the files changed meanwhile,
  `files.plan-changed` and the new list. An agent's confirmation is bound to the plan the same way. The plan knows each
  file by path and size, and the job looks again: a better copy imported under the same name since is not touched.
- **What a change covers:** one file, a title, one of its seasons, a title's files in one library, or (Tidy names only) a
  whole library.
- **What stays:** a file keeps its `mf_`, so its item, watch state, progress, chapters, keyframes and preview pictures
  stay; the cached analysis moves with it (`playback.moved`). A title whose files all wait in the trash keeps its row
  (catalog spec, "Orphans"), so a restore brings it back with its watch state.
- **What stands in the way** is said per file, and the others go ahead: watched right now, or a disc image that is being
  repackaged (`files.in-use`); a name that is taken (`files.exists`). Of the whole change: a folder that is read-only
  (`files.read-only`, which says which line of compose.yaml to change), too little space, a target outside the library.
- **A title's folder** is the folder that holds only its files and is named for it, or is called `Any name (Year)` with its year. It goes with the title: renamed,
  moved, or into the trash with what is left in it once the last film left. A title's folder never takes in another
  title's files (`files.exists`): the two would read as one. When its name or place changes, all its files go or none does
  (`files.held`): a series over two folders is half a series to Radarr, Sonarr and people. The job looks at all of them
  once more before the first one goes. shortcut: a disk that fails halfway, or an episode that is replaced while the
  others are on their way, still leaves two folders; tidying again goes on from the old one. Tidy names for one file or
  season therefore keeps the folder and changes the names in it.

## The changes

| Action | Does |
|---|---|
| `trash` | Into the trash, for 30 days (core.files, "Trash"). A season takes its folder along, a title its own, unless something that is not a film's extra lies there |
| `restore`, `purge` | A file, or all of a title's (of one season, of one library): back where it was, or deleted for good now |
| `rename` | With `file` the file's name (its ending stays); with `title` the name of its folder |
| `move` | To a library, by default its folder on the same mount, or a folder in it (`toFolder`). A title goes with its folder; files without one get `Name (Year)` when the title is matched |
| `tidy` | Catodi's own names, below |

A name: at most 200 bytes, none of `/ \ : * ? " < > |` or control characters, no dot first, no dot or space last
(`files.bad-name`): every disk and network share takes it.

## Tidy names

`names.ts`, pure. What already fits stays as it is, so a second run changes nothing.

```text
Film (2019)/Film (2019) - Extended - cd1 [German DL 1080p BluRay]-GROUP.mkv
Series (2012)/Season 01/Series - S01E02-E03 - Episode name [German 1080p WEB]-GROUP.mkv
Series (2012)/Specials/Series - S00E01 - Episode name.mkv
```

- **The name** is the title's in the library's language, else English, else the original one. Only a matched title with a
  year has tidy names: one title without answers `files.unmatched`, a library leaves it out and counts it as `skipped`.
- **A file's name fits** when it starts with any name the title is known by, has spaces between its words, no other
  year, and for an episode says season and episode. So other tools' readable names stay; `film.2019.german.1080p` goes.
- **The words of a release** (`packages/parse-name` `release`) stay in brackets, with its group: they say what the copy
  is, and the request service scores files by them. The file's name and its release folder's are read as one.
- **No word goes missing.** Nothing brings an old name back, so a file whose tidy name would drop a word keeps the old
  one, in the title's folder and its season's: a cut without an edition of its own (`Kinofassung`), two editions, parts
  (`Teil 2`, `1of2`), `CAM`, `MD`, `Subbed`, half episodes (`S01E07a`), a second episode the parser does not read, any
  word it does not know. Only codecs, channels, services and the like may go, other names of the title, and where the
  catalogue has the episode's name, words of its names in any language. So `Fog.German.XYZ` stays when nothing says what
  `XYZ` is. Two halves (`Film.a.avi`, `Film.b.avi`) and a file or folder with a year two or more off the title's stay, too, and a film in a folder `Name (Year)` with any other year: a festival's year, or a wrong match. A release folder that says more than its files keeps its name, too.
- **Numbers are the file's own**, never the catalogue's: a file that is numbered another way keeps its match. Three
  digits stay three. A file numbered only through the whole series (`Show - 0416`) keeps its name.
- **Folders:** a film and a series each get one of their own. An ID tag in the old name stays. Seasons go into a folder
  each, written as the ones there (`Staffel 01`), else `Season 01`; season 0 into `Specials`. Extras keep their names and
  folders. A folder above the file that fits the title already is the one, also when something else lies in it: never
  a second one inside.
- **Left alone:** a disc copied as folders (`VIDEO_TS`, `BDMV`), whose files are found by place and name, with the
  folder it lies in. A film in a folder below its title's (`CD1`, `Extended`, `3D`) keeps that folder and its name.
- **Every new name must read back** as what the old one said (`parse`: season, episodes, edition, languages, part), or
  the file keeps its name. The corpus test holds all of parse-name's cases to that. Two copies that would get one name:
  the first has it, the other keeps its own (one out of a release folder stays in there).

## Carrying it out

One job per change (`files.change`), which holds its steps: a server restart goes on where it stopped, and a file that is
done already is done. `startFileChange` answers after 2 s at the latest, with the finished change or the running one;
`listFileChanges` shows the last 20 with their progress. A file that fails is listed with its code (the first 50) and
the next one goes on. A stop leaves done what is done; a tidy goes on from the old folder when asked again. A copy to
another disk waits while anyone plays, and a folder on its way to its new name waits for a file someone just started, as every file does after a restart.

After a title's files: what their folders still hold (`files.clear`), the catalogue's languages and availability
(`relanguage`), and the request service. A restored file whose title went away meanwhile is placed anew by a scan.

**The request service** (`requests.filesChanged`, [core.requests §7a](../../../core/requests/spec.md)) hears of every
change of a title with a public ID, so that Radarr or Sonarr neither lose it nor download it again: its folder before and
after, and what is gone. After a delete it stops looking for the film, the season or the episodes, unless the person
ticked "Keep looking for it" (`keepWanted`). A restore does not make it wanted again. The plan's `service` says how that
goes: `told`, `cannot` (an older service, which may download again what it misses), or null (nothing downloads for it).

**Activity** `files.changed` (subject the file, title or library; params the action and how many files changed and
failed; never a name or path). Event `library.changed` for the libraries touched.

## Routes and tools

| Route | Tool | Scope | Tier |
|---|---|---|---|
| `getTitleFiles`, `planFileChange`, `startFileChange`, `listFileChanges`, `cancelFileChange` | `library_files` (`look`, `trash`, `rename`, `tidy`, `move`, `status`, `cancel`) | `admin.write` | every change 1 |
| `listTrashTitles`, `listTrash` (core.files') | `trash` (`list`, `restore`, `purge`) | `admin.write` | `restore` 1, `purge` 2 |

`getTitleFiles` lists by the episode in a file's name, not the one it is placed on: TMDB renumbers seasons, and the file
keeps both its episode and its old name. `dryRun` shows 50 files at a time (`cursor`). A wrong match and details are `title_identify` and `title_fix`, a better
copy is `request_create`; the app has all of them in the title's More menu.

## In the app

- **Manage files** (`/admin/files/<ti>`, from a title's More menu): where its files lie, narrowed by library and season,
  with Tidy names, Rename folder, Move and Delete, and the same for one file from its menu.
- **Trash** (`/admin/trash`): by title, the next one to go first, with Restore and Delete for good.
- **Libraries**: Tidy names for a whole library. **Duplicates** and **Health**: Delete a file, and move the disc image to
  the trash once its film was repackaged.
- One sheet (`apps/app/src/file-change.tsx`) shows the plan, the progress and what failed; it can be closed meanwhile.

## Errors

`files.plan-changed`, `files.held`, `files.nothing-to-do`, `files.unmatched` (next: `title_identify`), `files.no-own-folder`,
`files.change-failed` (the log has the reason), all 409; the rest is core.files'.

## Not here

- Catodi Music has the trash only ([its spec](../../music/cleanup/spec.md)).
- No "empty the whole trash", and no editing of tags inside files.

## Tests

`cleanup.test.ts` on real files in a temp folder with the real catalogue, scanner and jobs: each action, what stays,
what the request service is told, a stopped server, read-only, links, paths out of the library. `names.test.ts`: the
scheme, and every parse-name case read back.
