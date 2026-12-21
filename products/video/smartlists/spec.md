# Smart lists

Part of the `video.lists` module (which needs `video.state` for it): `smartlists.ts` holds the filter check and the
query; there is no module of its own (no routes or tools of its own). **Builder: W4.6.** Contract:
`packages/contract/video/lists.ts` (`SmartFilter`, lists of kind `smart`).

## Rules

- A smart list is a saved filter on a profile: a `list` row with `kind = smart` and `filter` (the `SmartFilter`);
  it has no entries of its own (`list.smart-read-only`).
- Reading its entries runs the filter at read time over the titles the profile may see, as cards, sorted by
  `sort` (`added`, `name`, `year`, `rating`). Every field narrows: `kind`; `langs` (any of them, audio, from
  `title_language`); `genres` (any); `yearFrom`/`yearTo`; `unwatched` (not every item watched, from `play_state`);
  `minRating` (IMDb, video.ratings: titles without a rating drop out); `addedWithinDays`.
- `entries` on a smart list is the count that matches now.
- The query is built from the browse query's pieces in `video.catalog` (no second title query): W4.6 added
  `titleIds(viewer, query)` (every match in order, no paging) and the `genres`, `yearFrom`/`yearTo`, `addedSince`,
  `minRating`, `exclude` and `rating` sort fields of `TitleQuery`. `unwatched` is `exclude` = the titles whose every
  item (extras, virtual and joined episodes left out) has `play_state.watched` for the profile.
- Ratings come from video.ratings' table, joined in `video.catalog`'s query (the same lookup the cards use). A title
  without a rating drops out of `minRating` and sorts last under `rating`.
- A smart entry's `ref` is the title ID and its `addedAt` the list's `updatedAt`.

## Routes and tool

The list routes (`createList` with `kind: smart`, `updateList` with `filter`, `listListEntries`). MCP `lists`
covers them (`create` with a filter, `entries`).

## Errors and limits

`list.invalid-filter` 400 (`yearFrom` after `yearTo`, an unknown genre); limits as lists; at most 200 cards a page.

## Tests (acceptance W4.6)

A smart list over the test library: German films added in the last 30 days; unwatched series; rating at least 7
(with seeded ratings); sorting by each key.
