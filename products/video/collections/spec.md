# Collections

`video.collections` (needs `core.db`, `core.events`, `core.audit`, `core.identity`, `core.access`, `video.catalog`).
**Builder: W4.6.** Contract: `packages/contract/video/lists.ts` (collections part).

## Rules

- A title with every file missing is hidden from collections and box sets while it is (catalog spec.md
  "Missing"); its entry stays and it can still be added.
- TMDB collections already exist: `video.catalog` writes `collection` and `collection_entry` from the match
  (`co_` from `tmdb:collection:<n>`). They stay read-only here (`collection.read-only`).
- **Manual collections** are household-wide, made by people with the `manageCollections` flag (admins imply it).
  W4.6 adds `source` (`tmdb` | `manual`), `position` on `collection_entry` and `created_by` to the catalog's tables
  (a named exception to its owner paths); `co_` is minted from `manual:<time-ordered body>` (ids spec §4.1).
- Order: TMDB collections by year, then name; manual ones by position (gaps of 1024, as lists).
- A collection is listed only when it has at least one title the caller may see (a TMDB collection: two, since one
  film of a series is nothing to browse; Home's box sets ask the same); `titles` counts those. One
  exception: an **empty** manual collection is listed to people with the flag, so a new one can be filled. `get`
  answers `collection.not-found` for a collection whose titles are all hidden from the caller, and the cards it
  returns are the first 200.
- Every collection, listed or got, carries `posters` (the first three), `yearFrom`/`yearTo` and `watched` for the
  caller's profile: a box set draws from the collection's own answer, never from Home's cache (W14.9).
- A manual collection's name is one `text_i18n` row (`lang` `und`, `name` locked), so it shows in every language.
  Its poster is the first visible title's poster (TMDB collections the same: the matcher stores no collection art).
- The flag is checked in the handle (`By = { actor, manager }`), so routes and MCP refuse the same way.
- `get` also answers what the collection page (DeskCollection) needs: `backdrop` (the first visible title's), the
  year span, `watched` and `watchedIds` for the caller's profile, `start` and `next` (the first film that plays and the
  first unwatched one, with its place among the cards) and, for a TMDB collection, `missing`: TMDB's films of the series
  that are in no entry, with the request subject. The list comes from `collection.parts`, written by the catalogue's
  refresh of any film of the series (TMDB `/collection/{id}`, English names); a TMDB failure there keeps the old list.
- Activity `collection.created`, `collection.updated`, `collection.deleted` (subject `co_`). Event
  `collection.changed` (audience everyone).

## Routes and tool

`listCollections`, `getCollection` (any viewer); `createCollection`, `updateCollection`, `deleteCollection`,
`addCollectionTitle`, `removeCollectionTitle`, `moveCollectionTitle` (the flag). MCP `collections` (scope `read`:
list, get) and `collection_manage` (scope `watch` plus the flag: create, rename, delete (Tier 1), add, remove,
move).

## Errors

`collection.not-found` 404, `collection.read-only` 409, `collection.not-allowed` 403 (no flag),
`collection.too-many` 409 (a limit below), `catalog.not-found` 404 (a title the caller cannot see, or a move to or of
a title not in the collection).

## Limits

500 titles per collection; names 80 characters; 1,000 manual collections.

## Tests (acceptance W4.6)

Make, rename, add, move and delete a manual collection; TMDB collections refuse changes; a person without the flag
is refused; a collection whose titles are all outside the viewer's libraries is not listed.
