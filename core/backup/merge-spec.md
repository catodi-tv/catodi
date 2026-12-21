# The user-state merge

`core.backup` (`merge.ts`). The owner, 1 Dec 2026. Brings people's own state from another media server into a Catodi or
Catodi Music that is **already in use**, again and again while both run side by side. The household bundle
([spec.md](spec.md)) is for "export, reset, import" into an empty database; this is not.

An external exporter writes a **user-state file** in Catodi's own model; this page is its whole contract. One file
can feed both servers: Catodi reads `video`, Catodi Music reads `music`, each leaves the other section alone
(`skipped` in the report).

## The file

JSON, UTF-8. Unknown fields are ignored. Times are ISO 8601 with an offset (`2026-10-01T20:00:00Z`).

```json
{
  "format": "catodi-user-state",
  "version": 1,
  "source": "old-server",
  "exportedAt": "2026-12-01T10:00:00Z",
  "people": [
    {
      "key": "7f3a",
      "name": "Anna",
      "email": "anna@example.org",
      "language": "de",
      "video": {
        "plays": [
          {
            "ref": ["tmdb:movie:603", "imdb:tt0133093", "path:/media/films/The Matrix (1999)/The Matrix.mkv"],
            "watched": true,
            "watchedAt": "2026-10-01T22:10:00Z",
            "playCount": 2,
            "positionSeconds": 0,
            "updatedAt": "2026-10-01T22:10:00Z"
          },
          { "ref": ["tvdb:series:81189:s1e2"], "positionSeconds": 1260, "updatedAt": "2026-11-20T21:00:00Z" }
        ],
        "myList": [{ "ref": ["tmdb:tv:1399"], "addedAt": "2026-09-01T12:00:00Z" }],
        "playlists": [
          { "key": "pl-1", "name": "Christmas", "entries": [{ "ref": ["tmdb:movie:771"] }, { "ref": ["tmdb:episode:63056"] }] }
        ]
      },
      "music": {
        "plays": [{ "ref": ["mbid:<recording id>", "path:/music/A/1.flac"], "playCount": 12, "lastPlayedAt": "2026-11-30T08:00:00Z" }],
        "favourites": [{ "kind": "album", "ref": ["mbid:<release id>"], "at": "2026-05-01T09:00:00Z" }],
        "ratings": [{ "kind": "track", "ref": ["mbid:<recording id>"], "rating": 4, "at": "2026-05-01T09:00:00Z" }],
        "follows": [{ "ref": ["mbid:<artist id>", "name:Some Band"], "at": "2026-05-01T09:00:00Z" }],
        "playlists": [{ "key": "pl-9", "name": "Morning", "entries": [{ "ref": ["path:/music/A/1.flac"] }] }]
      }
    }
  ]
}
```

| Field | Rules |
|---|---|
| `format`, `version` | `catodi-user-state`, `1`. Anything else is refused with `state-invalid` and the path of the first problem. |
| `source` | A free name of the other server (1–100 characters). The ledger is per source: two sources never see each other's facts. Keep it the same on every run. |
| `people[].key` | The person's stable ID at the source (1–200 characters). Keep it the same on every run. |
| `name`, `email`, `language` | Name 1–40 characters; e-mail optional; `language` the UI language of a new person (BCP 47 base code, default `en`). |
| `ref` | 1–10 refs for one thing, **strongest first**; the first that names something here wins. The first ref is the fact's key in the ledger, so keep it stable. Refs are case-insensitive except `path:`. |
| `video.plays[]` | One per movie or episode: `watched` (default false), `watchedAt` (the last finish; default `updatedAt` when watched), `playCount` (default 0), `positionSeconds` (resume point; default 0), `updatedAt` (required: when this state last changed, i.e. the last play). |
| `video.myList[]` | Films and shows; `addedAt` optional. An episode or file ref puts its show or film on the list. |
| `video.playlists[]` | `key` (stable at the source), `name` (1–60), ordered `entries` of films and episodes (at most 5,000). |
| `music.plays[]` | Per track: `playCount` (≥ 1) and `lastPlayedAt`. |
| `music.favourites[]` | `kind` `track`, `album` or `artist`; `at` optional (when it became a favourite). |
| `music.ratings[]` | `kind` as above, `rating` 0–5 (the exporter converts its own scale), `at` required. |
| `music.follows[]` | Artists; `at` optional. |
| `music.playlists[]` | As video, entries are tracks; a track may appear more than once. |

Catodi Video has no favourites; an exporter that wants them kept puts them on `myList`.

### Refs

| Ref | Names |
|---|---|
| `tmdb:movie:<n>`, `tmdb:tv:<n>`, `tvdb:series:<n>`, `tvdb:movie:<n>`, `imdb:tt<n>` | A film or show (the catalogue's `id_key` first, then the IDs the enrich stored). In `plays` and playlists a film ref means its one item; a show ref alone names no episode. |
| `<film or show ref>:s<season>e<episode>` | An episode by season and number, e.g. `tvdb:series:81189:s1e2`, `tmdb:tv:1399:s1e1`. Specials are season 0. |
| `tmdb:episode:<n>` | An episode by TMDB's own episode ID. |
| `mbid:<id>` | Music: a recording (track), a release (album) or an artist, by `kind`; MusicBrainz IDs from the tags. |
| `name:<name>` | Music artists only: counts when exactly one artist has that name. |
| `path:<absolute path>` | The file as the source sees it: a film or episode, a track, or (albums) a track of the album. The admin maps the source's folders to this server's with `--map /old=/new` (MCP `pathMap`); the longest matching prefix wins. |

## Running it

- CLI, both servers: `bun cli.js import --merge <file> [--dry-run] [--map /old/folder=/new/folder]…` (repeat `--map`).
  The server may keep running.
- MCP `state_merge` (`admin.write`, Tier 1): `{ state: <the file>, pathMap?: [{ from, to }] }`. The confirmation
  carries the dry-run report; `dryRun: true` only previews.
- The **dry run** does everything in one transaction and rolls it back, so its report is exact. A real run is one
  transaction too (all or nothing); one merge at a time (an advisory lock).

The report: per person how they were found and their `us_` ID; `needSignIn` (people of the file with no way to sign
in); per kind (`video.play`, `video.myList`, `video.playlist`, `video.entry`, `music.play`, `music.favourite`,
`music.rating`, `music.follow`, `music.playlist`, `music.entry`) the counts `new` (written: new or changed at the
source), `unchanged` (as last run), `catodiNewer` (Catodi already holds it or a newer change, nothing written) and
`unresolved` (waiting for its title or track).

## Rules

1. **Additive only.** A merge never unwatches, unfavourites, takes something off My list, deletes a playlist or a
   playlist entry, or lowers a play count. Something removed at the source stays as it is here.
2. **The ledger** (`state_merge`): one row per fact, keyed by (`source`, person key, kind, item key) with a hash of the
   fact, what it became here (`target`) and the fact itself. A fact whose hash is unchanged is skipped, so the same
   file twice changes nothing. Set-like facts (My list, playlist entries, favourites, follows, the playlists
   themselves) are written **once**: once in, the ledger never writes them again, so a removal, rename or reorder
   made here stays. The ledger travels in the household bundle; a bundle without it (written before it existed) imports as if it were empty.
3. **People.** A previous run's mapping first (by person key; a person deleted here since is `removed` and their
   facts are left out). Else by e-mail, case-insensitive, against the person's recovery e-mail and their sign-in
   e-mails (proxy, OIDC). Else by exact name, case-insensitive: names are unique in a household, so the same name is
   the same person (a different person needs a different name at the source or here first). Else the person is
   **created** without a password, as a viewer with every library, with their first profile. A created person whose
   file entry has an e-mail gets it linked as their proxy e-mail, in the same transaction (owner, 15 Dec 2026): the
   file's e-mail is enough, so a family-proxy household signs them in at once, even with passwords blocked. It is
   normalised as an admin-linked proxy e-mail (plain ASCII, lower-cased); one that is not plain ASCII is not linked.
   It cannot belong to someone else: a person who already holds it was matched by e-mail above. Only people this
   merge creates get one; a matched person's sign-ins are never touched. Nothing is mailed. A created person without
   an e-mail has no way to sign in: the report lists them under `needSignIn` (a dry run reports the same) and the
   admin gives each a sign-in link (Admin → People, MCP `user_recovery_link`: a one-time link that signs them in and
   lets them set a password). An invite cannot be used: it always makes a new person. In an OIDC household the admin
   links their e-mail instead (`user_manage`).
4. **Whose profile.** Everything goes to the person's first profile (the one a session without a choice uses).
5. **Watch state** (`video.play`, one `play_state` per profile and item):
   - **Position:** the newer one by time wins (`updatedAt` against Catodi's `updated_at`); Catodi's newer progress
     stays. A source position under 60 s is no resume (stored as 0) and never wipes one here, as video.state's own
     rule.
   - **Watched:** a merge may set it, never clears it; the later finish date stays (`finished_at`).
     When Catodi has unfinished progress **made after** the source's finish (someone is watching it again here),
     the item stays unwatched with its resume, because a watched item offers no resume; the finish date and the
     plays are still recorded.
   - **Play count:** the first time the source's count is added to Catodi's (plays on two servers are different
     plays); later runs add only the increase since the last run.
   - **History:** one `play_event` at the source's last finish, unless one with that time exists or it is older
     than history keeps (2 years). No per-play rows.
6. **My list** holds films and shows. A film or show not in the library yet goes in as its TMDB subject
   (`tmdb:movie:<n>`, `tmdb:tv:<n>`), exactly as Catodi's own My list keeps one (it turns into the title once that
   arrives); without a TMDB ref it waits as unresolved. A subject shows its TMDB name, year and poster in the
   person's language (video.lists' describe, which the server hands core.backup with `useDescribe`); without TMDB, or
   when TMDB fails, it shows its ref. A title or subject My list holds in either form, or a full list (1000), takes
   nothing.
7. **Playlists** are created on the first run (named as at the source, owned by the first profile); later runs
   append entries not yet imported, at the end, in source order. A playlist deleted here stays deleted.
8. **Music** (as music.taste's offline rule): a favourite goes in unless it is one already or the profile changed
   favourite/dislike here after the source's `at`; a rating goes in when its `at` is newer than this profile's last
   rating of it. Follows go in once. **Listens:** a source count of n becomes n listens at `lastPlayedAt`, full
   length and completed, with IDs `import:<fact>:<1…n>`, so a higher count later adds only the new ones. They count
   for history, charts and mixes like any listen, but never for the year review and never go to the scrobbler (they
   were heard elsewhere).
9. **Unresolved** facts (the title, episode or track is not scanned or identified yet) wait in the ledger with
   `target` null. The hourly `backup.unpark` job retries them (so they go in after the scan and the enrich), and so
   does every later run.

## Not done

No activity entries for created people or merged facts (personal data, as video.lists; the CLI has no admin). Live
clients are not told (no `play-state.updated` events): they show the merged state on their next read.
