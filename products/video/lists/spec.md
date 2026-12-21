# Lists: My list and playlists

`video.lists` (needs `core.db`, `core.events`, `core.identity`, `core.profiles`, `video.catalog`). **Builder: W4.6.**
Architecture §5 (`list`, `list_entry`). Contract: `packages/contract/video/lists.ts`. Smart lists share the `list`
table and the routes but have their own rules ([smartlists/spec.md](../smartlists/spec.md)).

## Rules

- A title or episode whose title has every file missing is hidden from the lists while it is (catalog spec.md
  "Missing"); its entry stays, and adding it (again or for the first time) answers the entry.
- `list(id ls_, profile_id, kind, name, filter jsonb, created_at, updated_at)` and `list_entry(list_id, ref,
  position, name, year, poster_url, added_at)`. Lists belong to a **profile** (kids have their own) and go with it.
- **The watchlist** ("My list") exists once per profile, made on first read; it cannot be renamed or deleted
  (`list.watchlist-fixed`). It holds **titles** (`ti_`) and **subjects** not in the library yet (`tmdb:movie:…`,
  `tmdb:tv:…`; `name`, `year`, `poster_url` are kept from the request catalog hook so the entry shows). A subject
  entry turns into the title's card as soon as a title with that TMDB ID is in a library the profile sees
  (resolved at read time through `external_id`, nothing stored changes); this is "see it flip to available".
  Without the request hook (W4.2) the name, year and poster come from TMDB through `video.catalog` in the viewer's
  text language; with no TMDB token the name is the subject itself. Only `tmdb:movie:…` and `tmdb:tv:…` subjects are
  accepted (`list.wrong-ref` for others).
- A title and its TMDB subject are one entry: adding a subject the library already has (visible to the profile)
  stores the title; adding either form when the other is there answers the existing entry; removing either form
  removes both; the toggle (`getWatchlistEntry`) answers `on` for either form.
- **Playlists** hold **items** (`it_`: movies' items and episodes), in order. An item at most once per playlist.
- Entries are added at the end. Watchlist and playlist entries can be moved; positions are integers with gaps of 1024
  (`position.ts`, shared with collections); a move between neighbours with no gap left renumbers the list in the
  same transaction.
- Adding what is already there answers 200 with the entry, unchanged. Removing what is not there is 204.
- Reads filter by the viewer (libraries, kids limit) like every catalogue read: an entry the profile can no longer
  see is left out (and counted out of `entries`), never deleted, so it comes back if access does.
- Events `list.changed` (audience the person, subject `ls_`). No activity entries (personal data, not admin
  actions).

## Routes and tool

`listLists`, `createList`, `updateList`, `deleteList`, `listListEntries`, `addListEntry`, `removeListEntry`,
`moveListEntry`, and the watchlist toggle `getWatchlistEntry`, `putWatchlistEntry`, `deleteWatchlistEntry` (by
`ref`). All for the session's active profile (`profiles.active`), as video.state.

MCP `lists` (scope `watch`, the token owner's first profile): `lists`, `entries`, `add`, `remove`, `move`,
`create`, `rename`, `delete` over watchlist and playlists (smart lists: [smartlists](../smartlists/spec.md)).
`add`, `remove` and `entries` without `list` work on the watchlist. No Tier: a profile's own lists.

## Errors

`list.not-found` 404 (no such list, or another profile's), `list.watchlist-fixed` 409, `list.smart-read-only` 409,
`list.wrong-ref` 400 (a title on a playlist, an item on the watchlist, a subject on a playlist),
`list.too-many` 409, `catalog.not-found` 404 (a ref the profile cannot see).

## Limits

100 lists per profile; 1,000 entries per list; names 60 characters; pages of at most 200.

## Tests (acceptance W4.6)

CRUD and ordering: create, rename, delete; add twice is one entry; move to the front, between, to the end;
renumbering when the gap runs out; the watchlist is made once and cannot be deleted; a subject entry shows as a card
once a title with that TMDB ID is added (catalogue on the fake TMDB); another profile's list is 404; a kids profile
does not see an entry above its limit.
