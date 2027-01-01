# Catalog

`video.catalog` (needs `core.db`, `core.events`, `core.jobs`, `core.audit`, `core.identity`, `core.profiles`,
`core.files`). Builder: W2.5. The catalogue model of architecture §5: Title → Item → Version, with Copy derived.

## Owns

`title`, `season`, `item`, `external_id`, `text_i18n`, `alias`, `image`, `genre`, `person_v`, `credit`,
`collection`, `collection_entry`, `item_language`, `title_language` (`schema.ts`). Versions and streams are core
files (`media_file`, `media_stream`), reached through the `Files` handle.

- **Title**: a movie or a series. **Item**: a movie, an episode or an extra; watch state (M3) hangs here.
  **Version**: one file. **Copy**: item × edition × audio language, computed, ID `copyId(item, edition, lang)`
  (ids §7).
- IDs are minted through `files.mint` with the keys of ids §4: a title from `tmdb:movie:<n>` / `tmdb:tv:<n>`, then
  IMDb, TVDB, then `name:<normalised>:<year>`; a movie's item from the same key as its title; a season from
  `<ti>:s<n>`; an episode from `tmdb:episode:<n>` when matched, else `<ti>:s<n>:e<m>`; an extra or an unnumbered
  episode from its file's `fp:` key. When a stronger key turns up later, it is appended (alias rule), the ID stays.
- `text_i18n`: one row per owner and language with `name`, `sortName`, `overview`, `tagline`, `locked[]` and
  `checked`. A row with every field null is the marker "TMDB was asked and has nothing in this language".
- `alias`: every name of a title, normalised with `normaliseName` (packages/ids): the original title, every
  translation's title, TMDB's alternative titles (`lang`: what most people of their country read, `languageOfCountry`), and the parsed name of each file (`kind: file`) so a title is
  found by its folder name too.
- `image`: TMDB file path, size, `lang` (null = textless), rank. Served at the TMDB width that fits, never resized
  (poster 342; backdrop 780 on phones and on Home's continue cards, else 1280; still 300; logo 300; profile 185). An `Image.url` is the cache key
  `w342/abc.jpg` until core/share signs it: W2.7 calls `signImagesWith(key → /s/{token}/…)` once at start. The file
  is fetched from TMDB's image host on first use into `$CATODI_DATA/images/<key>` (`imageFile(key)`); a key outside
  the width list or with a path in it is refused.
- `title.libraries` and `title.available`: the libraries holding any of its versions and whether one is on disk, kept
  by `place` and `relanguage`, so visibility and the `missing` card need no join with core's files.
- `item_language(item, lang, via)` and `title_language(title, lang, items)`: kept by `relanguage` from the item's
  versions (packages/lang `itemLanguages`: tagged audio, plus the library's language for untagged audio). A title's
  row counts items with that language; series count episodes, movies count 1.
- `title.ratings`: TMDB release dates (movies) or content ratings (series) as `{ country: rating }`.
- `matchLocked` on a title: a person identified it; automatic matching and refreshes never change its match.

## Metadata (TMDB, D17)

- Bearer token from `CATODI_TMDB_TOKEN` (optional env). The published image has a built-in one (build arg of the same
  name, from GitHub's `TMDB_TOKEN` secret); the household's own wins. No token: matching is by name only, no art, and
  the admin page warns `catalog.no-metadata`.
- **One call per title**: `GET /3/movie/{id}` or `/3/tv/{id}` with `append_to_response=translations,
  alternative_titles,images,credits,external_ids,release_dates` (`content_ratings` for tv) and
  `include_image_language=<langs>,null`. Series: one `GET /3/tv/{id}/season/{n}` per season with files, per
  language that has no translation in the season payload (architecture §6). Docs: developer.themoviedb.org.
- Languages fetched (`languages()`): every library's, every person's and every profile's audio languages
  (core.profiles `textLanguages`), `en`, and the title's original one, so each person reads stories, taglines and genres
  in their own language even when no library has it. Recomputed at each refresh. TMDB sends a title's translations all
  at once (a regional one such as pt-BR apart from pt), so a language costs storage, plus one season call per season.
- **A new language** (job `catalog.languages`, every 15 min, one query when there is nothing to do): a person, profile
  or library brings a language that titles fetched earlier lack (no `text_i18n` row for it). They get it newest first,
  one title after another: one call per title and one per season with files, in the new language only (about 3 000
  calls, 10 to 15 minutes, for 2 000 titles with 14 000 episodes). Episode names and stories come with the season call;
  without a translation the text rule's next language stays. What TMDB lacks is marked as asked, so nothing is asked
  twice; a restart goes on where it stopped; three failures in a row end the run until its retry. The 14-day round
  (`refreshedAt`) is not moved, and no `title.updated` is sent per title. From then on a refresh asks one more call per
  season for it. A language that leaves keeps what was stored.
- **Rate**: a token bucket of 40 requests per second (TMDB's documented soft limit is ~50); a 429 waits its
  `Retry-After`. A failed call retries the job (core/jobs backoff); the title keeps its old data.
- **Refresh**: job `catalog.refresh` (payload `{ titleId }`, dedupe key the title, two at once). New matched titles
  are refreshed at once. A series whose files arrive later is refreshed again: each `video.place` run ends with
  `refreshLate(library)`, which queues one refresh per series that has an episode file newer (`item.addedAt`) than
  the start of its last refresh (`title.refreshedAt`) and without a name or a still. So many new seasons are one job, a
  file placed during a refresh is caught by the next run (after each probe batch and hourly scan), and an episode or
  show TMDB does not have is asked for once per arrival. Job `catalog.daily` queues refreshes for titles in `/3/movie/changes` and `/3/tv/changes`
  since yesterday and for a 14th of the titles older than 14 days (so each comes round every 14 days), fetches the
  genre names (`/3/genre/{movie,tv}/list` per language), then removes orphans. Before all that it recomputes the
  libraries of titles that name a library that is gone (a removal whose `video.place` never ran). Locked fields and `matchLocked`
  matches stay.
- Genres (names in every household language): one set for films and series (VAPP-1). TMDB's merged series genres are stored as the film genres they
  merge (`filmGenres` in tmdb.ts): Action & Adventure → Action, Adventure; Sci-Fi & Fantasy → Science Fiction,
  Fantasy; War & Politics → War; Kids → Family. Migration 0021 re-mapped stored titles and smart lists.
- Series: every TMDB season gets a row; seasons with files get one season call per language and an item per TMDB
  episode (`virtual` while no file holds it; its `addedAt` moves to when the file comes, for Home's "Neue Folgen").
  An item placed by position that no TMDB episode claims yet becomes that
  episode; otherwise the D15 key decides. TMDB's made-up names for missing translations (`Folge 5`) are dropped.
- Orphans: titles with no version (present, missing or in the trash) for a day, and no watch state (M3), are deleted by
  `catalog.daily`; `text_i18n`, `image` and `external_id` rows of a gone owner too. `id_key` keeps their IDs.

## People

- **Crew in enrich**: a title refresh writes its cast (top 20; a series' over all its seasons from TMDB's
  `aggregate_credits`, each person's role of most episodes) and its crew as `credit` rows with our own role words:
  `director` (TMDB job Director), `writer` (Screenplay, Writer) and, for series, `creator` (TMDB's `created_by`).
  Other crew jobs are dropped. `person_v.tmdb` holds TMDB's person ID. `Title.crew` lists directors, creators, then
  writers, each in TMDB's order (≤ 20).
- **Person** (`people.ts`): `GET /3/person/{id}?append_to_response=combined_credits,translations`, cached on the
  person row (`details`, `fetched_at`) like titles: fetched on the first view and again when older than 14 days; a
  failed fetch keeps the cached details (log `catalog.person-fetch`). Combined credits merge cast and crew per title;
  adult titles and crew jobs outside the three above are dropped. The bio is the first of the viewer's text languages
  TMDB has, else English.
- **In the library**: the person's `credit` rows plus TMDB's combined credits that match a title the catalogue has
  (by `external_id` tmdb), cards the viewer may see, newest first, each with the character, jobs and episode count.
  "Alle abspielen" plays them in this order. A person with no title the viewer may see is `404 catalog.not-found`.
- **Without a library title** (`tmdb-<n>`, TMDB's person number): the same page from TMDB alone, kept in memory for a
  day (`dayCache`, ≤ 200), nothing stored. When the viewer sees a title of that person it is the library's page (`id`
  stays as asked). `404` for a number TMDB does not know and on a kids profile, `502 catalog.tmdb-unavailable` when
  TMDB is down. `peopleOf` gives the `pe_…` of TMDB numbers, only for people credited in a title the viewer sees.
- **Not in the library**: TMDB's credits no title of the household holds, without appearances as themselves
  (cast as "Self", "Himself", "Guest": talk shows, documentaries), guest roles (cast in a series for at most two
  episodes) last, otherwise best known (TMDB popularity) first, ≤ 50,
  each with its request subject (`tmdb:movie:<n>`, `tmdb:tv:<n>`), TMDB's English name and poster. Empty on a kids
  profile: there is no age rating to check them against. Titles the household has in a library the viewer cannot
  see appear in neither list.
- **Search**: people credited in visible titles whose name contains the query (case-insensitive), names starting
  with it first, then by how many titles; for the quick search (W8.7).

## Related ("Mehr wie das")

From the library only, for a visible title, ≤ 20 cards, each title once with the first reason that finds it, in
this order: the same collection (TMDB or manual, in collection order; reason: its name), shared cast (its top 5
billed only, in titles sharing a genre with it when it has any, VAPP-8; titles
sharing more of the cast first, then the best billed shared person; reason: that person), the same director, the
same creator, then shared genres (more shared genres first, the same kind, then TMDB popularity; reason: the first
shared genre's name in the viewer's language). Suggestions outside the library come with M6 (pgvector).

## Missing (owner, 7 Dec 2026)

A title whose versions are all missing (`title.available = false`, within core/files' 30-day grace; extras do not
count, only the film or an episode) is hidden from browsing until a file comes back; its rows, IDs, watch state, lists and ratings stay and return with the file.
`cards`, `titleIds`, `recent`, `genres`, `chips`, `cardsOf`, `collections`, people search, a person's page and
Related leave it out (`cardsOf` and `collections` in SQL); so do every Home row, browse, Discover's own rows, search, lists, smart lists and box sets built on them. `TitleQuery.missing` keeps such titles for write checks
(adding one to a list or collection), and `cardsOf(…, { missing: true })` for the admin's Identify list. Unchanged: `title` and `seasonItems` by ID (the title page with its missing
note), `items` (share links, remote, watch state), Discover's "in the library" (a title still counts while missing: it
is coming back), admin health, identify and duplicates.

Within an available series an episode whose files are all missing (a non-virtual item with no present version)
drops out of `seasonItems`, and a season with such episodes and none present drops out of `title().seasons`. TMDB's
virtual episodes (never on disk) stay greyed as before. `all: true` (the `title_get` tool) keeps everything.

## Viewer

`viewer(me)` builds what every read needs, once per request: the person's libraries (null = all), the active
profile's kids limit, text languages (`packages/lang` `textLanguages(person.language, profile)`), audio languages,
chips, the active profile's ID (`profileId`, for the episode band; absent on a guest's viewer), the country for ratings and the device class (from the session's device platform). Country: the first of
the person's language region, else `DE` for de, `IT` for it, `FR` for fr, `ES` for es, `US` for en (a fixed table in
packages/lang; no setting).

A title is visible when one of its items has a version in a visible library, and, on a kids profile, its rating for
the country allows the kids age (`packages/lang` `allowedForKids`; an unrated title is hidden from kids).

## Names

A title's name is resolved once, here, for every read (cards, title, items, the name sort): a manual (locked) name,
else the first of the viewer's text languages that has one, else the original title (TMDB's), else the name its
files gave it at scan time (the `file` alias). An original in another script than Latin (a Japanese-only name), for a
viewer who does not read its language, gives way to a Latin one when the title has it: TMDB's English name, else a
romanised alternative title, else any Latin translation. No read returns a title without a name. The other text fields keep
the packages/lang text rule (text languages, original language, en).

## Routes

| Route | Answer |
|---|---|
| `GET /api/v1/titles` (`listTitles`) | Cards, filtered by `kind`, `lang` (chips; a title matches when it has any selected language or is language-unknown), `library`, `genre`; sorted by `added` (newest first), `name` (ICU collation of the text language, sort name first), `year` (newest first) or `rating` (IMDb, best first). Cursor pages, `limit` ≤ 200. |
| `GET /api/v1/titles/{ti}` (`getTitle`) | The title with text resolved per field (packages/lang text rule), images (image rule), cast (top 20 by order), seasons. |
| `GET /api/v1/titles/{ti}/seasons/{n}/items` (`listSeasonItems`) | Episodes by number, with TMDB episodes no file holds marked `available: false`, and `played`: the profile's play states, as in the title screen's `season.played`. Served by video.screens (it knows the profile), with an ETag. |
| `GET /api/v1/items/{it}/copies` (`listCopies`) | Copies (edition × audio language) with their versions, best first per packages/lang copy rule. A version's `path` and `folder` are null and its streams carry no `sidecar` for a non-admin (C1-8: no file system details on a viewer's screen; the title screen too); playback reads the server's own copy. |
| `GET /api/v1/versions/{mf}` (`getMediaVersion`) | One version with streams, if its item is visible; `path` and `folder` for admins only. |
| `GET /api/v1/titles/{ti}/related` (`listRelatedTitles`) | "Mehr wie das" (above). |
| `GET /api/v1/people/{pe}` (`getPerson`) | A person (above): `pe_…` or `tmdb-<n>`. |
| `GET /api/v1/people?q=` (`searchPeople`) | People by name, ≤ 20. |

MCP tools (scope `read`, as the token's owner sees the library): `people` (`search`, `get`) and `related_titles`.

All need a session; a title, item or version the viewer may not see is `404 catalog.not-found`.

## Provides (`Catalog`, see `index.ts`)

Read side for screens and search: `viewer`, `cards`, `recent` (cards with `addedAt`), `cardsOf`, `title`, `backdrops` (the titles that have one, one read: Home's hero and continue art), `seasonItems`, `copies`, `items` (items by ID with their title's name and poster, for video.state), `version`,
`person`, `people`, `related`, `languages` (the household's, for search), `chips`, `genres` (of one kind or both, optionally in some languages, with their titles newest first), `collections` (two or more visible titles; manual ones in their position
order), `titleIds` (every title a browse or smart-list query matches, in order; smartlists/spec.md), `movieCopies`, `coverage`,
`imageFile`, `signImagesWith`, `countEpisodesWith` (video.screens hands over video.state's `episodeCounts` at
start; from then every card read gives its series cards `eps`, the episode band, for the viewer's `profileId`, in one
grouped query per read; absent in tests that do not register it). Write side for video.match and video.scan:
`place(tx, placement)`, `relanguage(items)`, `refresh(ti)`, `refreshLate(lb)`, `setMatch(tx, ti, tmdb, lock = true)` (`lock: false` for the automatic re-match), `editText(tx, ti, edit)`, and
the `tmdb` client. A titles's TMDB match is the `external_id` row `tmdb` = `movie:<n>` or `tv:<n>` (episodes: the
bare number); `place` looks it up before minting, so a title keeps its ID across matches.

## Events and activities

Events (audience `everyone`, filtered by library access when delivered): `title.added`, `title.updated`,
`title.removed` (subject the `ti_`). Activities: none here (admin actions are match's).

## Errors

| Code | Status | When |
|---|---|---|
| `catalog.not-found` | 404 | No such title, item or version, or not visible to the caller |
| `catalog.no-metadata` | – (admin warning) | No TMDB token |
| `catalog.tmdb-unavailable` | 502 | TMDB failed during a request that needs it (candidates, identify) |

## Limits

Cards ≤ 200 per page; cast ≤ 20; crew ≤ 20; related ≤ 20; a person's other credits ≤ 50; images: the 5 best per kind and language kept; a title's text in at most the
fetched languages; 40 TMDB requests per second; refresh every 14 days.

Cards are filtered and sorted in memory over the visible titles (ponytail: fine for household libraries; SQL with
keyset cursors past ~20k titles); the cursor is an offset.

## Tests

`late.test.ts`: seasons that arrive after the last refresh (one job per title, no repeat without TMDB data, a season
placed during a refresh).
`languages.test.ts`: a person's new language reaches the titles fetched before it once, seasons only in that language;
nothing is asked when nobody is new; TMDB down stops the run and the next one goes on.
`people.test.ts`: crew in enrich, the person route (details, bio language, roles, request subjects, the 14-day
cache and a failed refetch, visibility and kids), people search and the related order with its reasons.
`catalog.test.ts`, `../match/match.test.ts` (wiring in `testkit.ts`) against `tools/fake-tmdb` (written from the
public API docs): a movie and a series fetched with translations,
images and ratings; text resolution per profile; locked fields survive a refresh; copies of a multi-audio file
(three copies, one version); visibility by library and kids rating; orphan GC; `relanguage` counts; ID stability
when a name-only title is matched later (alias rule).
