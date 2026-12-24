# Discover

`video.discover` (needs `core.db`, `core.identity`, `core.access`, `core.requests`, `video.catalog`, `video.screens`):
films and series beyond the library, from TMDB. Contract: `packages/contract/video/discover.ts`.

| Route | Content |
|---|---|
| `GET /api/v1/screens/discover` (`getDiscoverScreen`) | Up to eight rows of at most 20, empty ones left out, and `types`: what can be explored. ETag like every screen |
| `GET /api/v1/discover` (`listDiscover`) | One page of films, series or anime by the filters below, and the type's genres |
| `GET /api/v1/discover/tags?q=` (`searchDiscoverTags`) | TMDB keywords (English) by name |

The MCP tool `discover` (scope `read`) is `listDiscover` for the token's owner, plus `findTags`, and with `details: <subject>` one title's page.

## Who sees what

- Explore rows and lists hold only the kinds an enabled request target takes (core/requests `wishKinds`; owner: no list
  of titles nobody can get). A kids profile and a server without TMDB explore nothing: `types` is empty and only
  `episodes` and `added` show. TMDB is not asked then.
- A title in a library the viewer may not see looks exactly like one the library lacks, also under `hideOwned`.

## Rows

| Key | Titles |
|---|---|
| `episodes` | series with new episodes for the profile (video.state `seriesWithNewEpisodes`) |
| `added` | newest in the library, in the profile's chips |
| `home` | films out at home in the last 90 days, most popular first |
| `anime`, `series` | on air this season, best scored first |
| `trending` | TMDB's films and series of the week, by popularity |
| `cinema` | films that opened in the last 90 days and are not out at home |
| `soon` | films to come, most popular first |

`episodes` and `added` are the library's own titles, with or without a TMDB match, so their cards have no subject.

## Filters

TMDB's `/discover` does the work; `sourcesOf` (lists.ts) is the translation. Release types: 2 and 3 are cinemas, 4 is
digital, 5 is disc. With `region`, TMDB filters by that country's dates and answers the country's first date of the types
asked for, which is what the card's `date` shows.

- **Out at home:** types 4 and 5 in the viewer's country up to today. TMDB knows few home dates of some countries, so the
  list goes on with films out at home in the United States that have no home date in the viewer's country. `homeDate`
  (cards.ts) is the same rule for one film: the country's date, else the United States', else the first anywhere.
- **In cinemas:** types 2 and 3 in the country in the last 90 days, without films already out at home by `homeDate` and
  without old films back in cinemas.
- **Coming soon:** any release in the country from tomorrow on, without films already out there. "Newest" is the nearest
  date first. Series: first aired from tomorrow on.
- **Released:** this month, season or year means the date of the chosen availability (a film out at home this month), a
  decade means the film's own release. Nothing from the future shows unless `soon` asks for it.
- **Season:** the quarter (January, April, July, October). Series and anime count when an episode airs in it, over the
  whole quarter: on its first days hardly any show has aired one yet.
- **Anime:** Japanese-language series with the genre Animation. The type `series` leaves them out, and news and talk shows
  too unless their genre is picked: they top every list.
- **Score:** IMDb's rating, strictly at least the number; a title without one is left out. TMDB is asked for titles from
  1.5 points lower, to read fewer pages for nothing. Of 480 popular titles (December 2026) two were lost by that.
- **Best score:** TMDB's order, with a least number of votes, because three votes make a 10. Released this month or on air
  this season: anime 20, series and films 100; else anime 100, series 200, films 300. In December 2026, 20 votes left 38
  anime of the season; with fewer than 100, local soaps led the series.
- **Newest** needs 5 votes: TMDB gets hundreds of films a day that nobody has seen.

A page of ours reads up to 5 TMDB pages until it has 20 titles, then answers what it has with a `nextCursor`
(`<source>.<TMDB page>`), so it holds 20 to 39 titles, or fewer under a strict filter.

## Cards

`createCards` (cards.ts) turns TMDB hits into cards, for the lists and for a title's similar titles.

- A title in the library shows as there (name, poster, `missingLang` when no copy has the viewer's first language).
- `score`: IMDb's, else TMDB's with 20 votes or more, else null.
- TMDB answers the original name when it has none in the viewer's language. For a script the viewer cannot read the card
  takes the English name.

## Titles Catodi remembers

TMDB's lists carry no IMDb ID, no English name and no dates by country. refs.ts asks for them title by title and keeps
them in `discover_ref`: 8 at once under the client's 40 requests a second, at most 400 waiting. A page waits for them 3 s
at most (6 s with a score filter) and then shows TMDB's score until the next visit. Rows older than 3 days are read again
behind the answer, rows not listed for 90 days go. After a failure TMDB is left alone for a minute.

## Details (`subject.ts`)

`GET /api/v1/screens/subject?subject=tmdb:movie:<n>|tmdb:tv:<n>` (`getSubjectScreen`): the details page of a title the
library may lack, from one TMDB call (`movieDetails`, `showDetails`). What TMDB says is kept in memory per subject,
country and text languages for a day (`dayCache`, ≤ 300); what the library and IMDb add is read on every call. ETag
as every screen.

- **Text**: the name by the catalogue's rule (`titleText`); overview and tagline in the viewer's text languages, then
  English, then the original. Genres and similar titles come in the viewer's first text language, tags in English.
  Genre and tag IDs are TMDB's own for the kind, as the list's filters take them.
- **Certification**: the viewer's country only, a film's cinema release first (`movieRatings`, as in the catalogue).
- **Trailer**: the newest official YouTube trailer in the viewer's first text language, else in English, else none.
- **People**: 20 cast (a series' over all seasons), 12 crew (directors, creators, writers). `id` is `pe_…` when the
  viewer sees a title of that person in the library, else `tmdb-<n>`; both open `getPerson`.
- **Scores**: `imdb` from video.ratings' table by the title's IMDb ID, null when that does not hold it; `tmdb` when
  anyone voted.
- **Similar**: TMDB's recommendations as cards (`cards.ts`), ≤ 20; without a target for the kind only the library's own.
- **Status**: films by the viewer's dates (`released`, `upcoming`); series `running`, `ended` or `upcoming`.
- **Access**: `titleId` only for an available title the viewer sees; a title hidden from them looks like one the
  library lacks. A kids profile gets `404 catalog.not-found` for everything its library does not show, and never
  `requestable`.
- **MCP**: the tool `discover` with `details: <subject>` answers the same page, as the token's owner sees it.
- **Errors**: `404 catalog.not-found` for a subject TMDB does not know or that is no film or series,
  `502 catalog.tmdb-unavailable` when TMDB is down or has no token; a failure is never kept.

### Dates (`dates.ts`)

One rule for the page and for a request that waits (`video.scan` hands `filmWaits` to core/requests).

- `home`: the earlier of TMDB's digital and disc release in the viewer's country; without one `homeDate`'s other
  country (`cards.ts`), named in `homeCountry`.
- `cinema`: the country's first cinema release, else TMDB's main date; null for a film that goes straight to homes.
- A film **waits** until `home` while that is ahead, unless it has been out at home somewhere for 90 days (a late
  reissue). Without any home date it waits with no date, until 90 days after the cinema date (Radarr counts the same).
  A cinema date is never given as the day a request is expected.

## Speed and failures

- TMDB's answers are kept in memory, 500 of them, shared by everyone with the same language and country: 3 hours, then
  once more while a new one is fetched, and past a day only when TMDB fails. What depends on the viewer is worked out per
  request.
- An answer is waited for 5 s at most; after a failure the next try comes 30 s later. Without any answer the screen leaves
  the row out, and `listDiscover` says `catalog.tmdb-unavailable`.
- Measured against TMDB (December 2026): the very first screen about 3.4 s, one whose titles
  are known about 10 ms.

## Tests

`lists.test.ts`, on the fake TMDB's invented titles (tools/fake-tmdb `lists.ts`): the season's days, filters in TMDB's
terms, the home date rule, every row, a hidden library, `missingLang`, the strict score with pages filled, paging without
repeats, a country without home dates, kids and no target without a TMDB call, kept answers while TMDB is down, and a TMDB
that never answers.

`subject.test.ts` (languages, dates, trailer, people, access, kids, no target, cache and errors, the person page
without a library title), `dates.test.ts`.
