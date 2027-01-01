# Match

`video.match` (needs `core.audit`, `core.identity`, `core.jobs`, `core.files`, `video.catalog`). Builder: W2.5. From a file's path to
an item, and the admin's identify and fix. Writes nothing itself: it decides, `video.catalog` writes (`place`).

## Pipeline (`place(file, library)`)

1. **Parse** the path relative to its library folder with `packages/parse-name` `parse` (folder names count: an
   arr folder `Title (Year) [tmdbid-603]` or `[tvdbid-…]` wins over the file name for title, year and IDs).
2. **Title**:
   - an ID in the path: `tmdbid` directly; `imdbid` or `tvdbid` through TMDB `GET /3/find/{id}?external_source=…`;
   - else a title already placed under the same parsed name (`alias` kind `file`; series by name, movies also by
     year ±1): siblings in one show folder, and the same movie in another language library, join it without a search;
   - a sibling placed before by name only searches again (cached), so a title TMDB learns later is found (the
     title placed by name is matched by "Re-match");
   - else TMDB **search** (W10.6, staging's Health page): see "Search". No accepted candidate: the file lands on a
     title known by name (`name:<n>:<year>` key, `matched: false`).
   - a title with `matchLocked` is never changed by this step.
3. **Item**: a movie's item; an episode by season and episode from the parse; an absolute number (anime, `0576`)
   wins over the file's `SxxEyy` (Sonarr writes TVDB's seasons, which are not TMDB's) and is mapped to TMDB season,
   episode and episode ID — first through TMDB's "Absolute" episode group (type 2, "No Specials" preferred), else
   through AniList (public GraphQL, `https://graphql.anilist.co`, no key; D17): the episode counts of the anime's TV
   entries along SEQUEL relations, used when they line up with TMDB's regular seasons, else TMDB's own season
   lengths; the episode is the n-th of that TMDB season (TMDB numbers some anime on across seasons). Grand Voyage `0576`
   is `S14E576` on TMDB;
   A season TMDB does not have, past its last regular season (TheTVDB splits GO GO GHOST into 12 + 12, TMDB keeps 24
   in season 1), is counted on into TMDB's seasons: the episodes before it come from AniList's season lengths when
   AniList knows that season, else from the show's own files of the earlier seasons (the highest episode in each; all
   of them needed), and the number is then mapped like an absolute one (`S02E07` → `S01E19`). Nothing knows: the file
   stays at the season it names.
   `Season 0` / specials stay season 0. A file with several episodes (`S01E01E02`, `E01-E03`) is placed on its first;
   the others get `joinedTo`. Unknown position: an extra (`fp:` key).
4. **Edition** from the parse (`Director's Cut`, `Extended`, `Theatrical`, `IMAX`, `Remastered`, `3D`…), trimmed;
   a part (`cd1`, `part2`) is the edition `Part n`, so two halves of one film are never counted as duplicates.
5. `catalog.place(tx, placement)` writes rows and calls `files.setItem`; the title's refresh is queued when new.

The parse result and the decision are logged at debug with the `mf_` ID; never the full path at info (personal
names live in paths).

## Re-match

`rematch(library)`, run by every `video.place` (after each scan, hourly at the latest, and for every library at a
server start with `CATODI_TMDB_TOKEN`): every title of the library known by name only and without `matchLocked` gets
step 2 again with one of its files (IDs, a matched sibling, search). A hit of the same kind matches it like identify
(`catalog.setMatch`: the title keeps its ID, or its files move to the title that already has the match), without the
lock and without an activity. Bound: each title at most once a day (ponytail: kept in the process, so a restart
retries all, which is what a token set after the first scan needs); without a token nothing runs. A TMDB failure stops
the round and the title is tried on the next run. The demo case: scanned without the token, the admin sets it and
restarts, the titles get matched and their art.

## Identify and fix

- `GET /api/v1/unmatched-titles` (`listUnmatchedTitles`): titles without a TMDB match, newest first, with one of
  their files and the parsed name and year.
- `GET /api/v1/titles/{ti}/candidates?q=&year=` (`findMatchCandidates`): up to 20 TMDB results for the title's kind
  (or both kinds when q is given), scored 0–1 by name similarity (trigram on normalised names) and year distance;
  `inLibrary` names a title that already has the match.
- `POST /api/v1/titles/{ti}/identify` (`identifyTitle`): matches the title to a TMDB movie or show and sets
  `matchLocked`. If another title already has that match, every file of this title moves there (their items are
  re-placed) and this title is removed; the answer is the surviving title. What every
  profile watched, chose and listed goes along in the same transaction, for the film and by season and number for
  episodes (state spec "Merged titles"); so do its places in collections made by hand. Activity `title.identified`
  (params: `tmdb`, the number only). Queues a refresh.
- `PATCH /api/v1/titles/{ti}` (`editTitle`): writes the given text fields for one language and adds them to that
  row's `locked`; `unlock` removes fields from `locked` (the next refresh fills them). Activity `title.edited`
  (params: `lang`, the field names; never the text).
- `PUT /api/v1/versions/{mf}/episode { season, episode }` (`fixEpisode`): an episode-level fix. One file of a series
  moves to that season and episode of its title (a file on the wrong number, or an extra nothing numbered); the item
  is made when TMDB has no such episode. Scans keep it (a placed file is not placed again). Activity `episode.fixed`
  (params: season and episode). `match.not-an-episode` for a movie's file.
- `POST /api/v1/titles/{ti}/refresh` (`refreshTitle`): queues `catalog.refresh`; answers its job ID. Activity
  `title.refresh-requested`.

| Route | Tool | Scope | Tier |
|---|---|---|---|
| `listUnmatchedTitles`, `findMatchCandidates`, `identifyTitle` | `title_identify` | `admin.write` | – |
| `editTitle`, `refreshTitle`, `fixEpisode` | `title_fix` | `admin.write` | – |

## Errors

| Code | Status | When |
|---|---|---|
| `catalog.not-found` | 404 | No such title |
| `match.kind-mismatch` | 400 | Identify a series as a movie or the other way round |
| `match.not-an-episode` | 400 | `fixEpisode` on a movie's file |
| `match.no-token` | 409 | Candidates or identify without `CATODI_TMDB_TOKEN`; `next`: none (the admin sets the env) |
| `catalog.tmdb-unavailable` | 502 | TMDB failed |

## Search

- **Queries**, in order (`queries(name)`): the parsed name; the part after its last ` - ` (`Blue - Going Blue`);
  number words as digits (`Ein Einhalb Schneider` → `1½ Schneider`, `Four` → `4`); without `movie`/`film`/`the movie`
  (`Ember Movie - Fade to Grey`); without bare numbers (`410 to Mesa` → `to Mesa`); the first three words of a name
  of five or more. Each in the library's language, then `en`; the plain name also with the year (`year` /
  `first_air_date_year`), because a common name (`Beacon`) drowns on TMDB's first page of 20. One query's answers in
  both languages are weighed together: a folder often has the film's English name (`Night Call`) where the library's
  language calls it otherwise (`Bis zum Ufer`), and TMDB shows that name only to who asks in English.
- **Accepted** when the hit's year is within ±1 and its title or original title, or the part before its subtitle
  (`Snow Lanterns – Ain't No Cloud…`), has the same `titleKey` as the name or its part after ` - `. The key is
  normalised, number words as digits (en, de, it, fr, es, 1 to 10), `½`/`einhalb` as `half`, `ß` as `ss`, `movie`/`film` left
  out, spaces removed (`4:10` ↔ `410`). Among several: the whole title before its main part, then the name as
  written (`Nine` before `9`), then the most votes on TMDB, where the exact year counts twenty times (TMDB often
  dates a film a year after its folder), then the most popular.
- Else the **alternative titles and translations** of the five most popular hits within ±1 year (one details call
  each, cached): `The Hidden Garden of Mirelle` → `Mirelle`, `Pocket Giants 3` → `Pocket Giants & Monsters`.
- Else the alternative titles of the hits of **exactly** the year past those five (at most five more calls), accepted
  when only one of them has the name (a franchise's other films crowd the first five: `Star Harbor 3D Paper Kite Chase`
  → `Star Harbor 3D: Kamidako Chase`).
- Else the **one** hit of exactly the year whose name is similar (trigram similarity ≥ 0.75; ponytail: tune on real
  misses): `Star Harbor Pilot's Compass on the Island of Silent Birds` → `…in the Silent Bird Island`.
- Films inside a show's `Movies/` folder are read on their own (parse-name) and match as films of the franchise.

## Limits

20 candidates; ±1 year; search in at most two languages per file; AniList at most 1 request per second (its
documented 90/min).

## Tests

`match.test.ts` against the fake TMDB and AniList (`tools/fake-tmdb`): arr folder IDs win; a sibling episode joins its show without a search;
`Grand Voyage` `0576` lands on the right TMDB episode via AniList; multi-episode files; a name-only title matched later
keeps its ID (alias rule); identify into an existing title merges; name-only titles from a token-less scan are matched
by the next place run, a locked one stays; a locked match survives rescans; edit locks and
unlock gives back. Opt-in real run over the test library (`real.test.ts`, `CATODI_REAL_TMDB=1`; the token is read from the secrets file,
never printed) prints the match rate: 40 of 41 titles on 24 Nov 2026, the long anime's `0576` on TMDB episode 1192402.

`seasons.test.ts`: a season TMDB lacks, counted on by AniList and by the show's own files; an unknown later season
stays; the episode-level fix holds across a rescan.

`names.test.ts`: the name shapes that stayed unmatched on staging's Health page (26 Nov), with invented titles, match
their fake TMDB answers (made-up names and ids), and near misses (another year, another number) stay unmatched.

TMDB and AniList answers are cached in the process for 10 minutes (ponytail), so a show's 200 files ask once.
