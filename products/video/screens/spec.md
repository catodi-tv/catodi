# Screens

`video.screens` (needs `core.db`, `core.identity`, `core.profiles`, `core.requests`, `video.catalog`, `video.lists`, `video.search`,
`video.state`). Builder: W2.7; Home in sections and the title's box set: W7b.1. Architecture §8, "Screen routes".
Read-only, pre-resolved for the calling profile, composed from the catalogue handle, the profile's watched titles
(smartlists `watchedTitles`: every movie and episode item watched) and the person's arrived requests (core/requests
`arrived`), no queries of their own, at most **30 KB gzipped** each, with an `ETag` (a hash of the body) and `304` on
`If-None-Match`.

A title with every file missing (catalog spec.md "Missing") shows on no screen but its own title screen by ID
(with the missing note): not on Home (continue included; its resume point stays), browse, the New screen's library
tabs or the history; on the TMDB tabs it still counts as in the library (no wish), without its card. On an available
series' title screen, missing episodes and seasons with none present drop out.

| Route | Content |
|---|---|
| `GET /api/v1/screens/home` (`getHomeScreen`) | Sections (design README "Home rhythm" and "Build defaults" 10): `chips`; `continue` (Weiterschauen: video.state next up, one entry per title, up to 20, each with `art` = the episode's still (never the frame at the resume point: blurry, owner 13 Dec), else the title's backdrop, else the poster with `nobd: true`, overviews cut to 200); `hero` (the day's pick, below); `arrivals` (up to 10 titles the caller's requests brought in the last 14 days, newest first); `recent` (20 newest, each with `addedAt` for the client's day marks); `landing` (only when nothing is in progress, so `continue` is empty and no hero is `continue`: the first `recent` title's backdrop and overview, so the TV's stage for the card focus lands on is complete in the first frame; one title read, else null); `tonight` (Für heute Abend, below); `genres` (up to 24 tiles, biggest first: count, unwatched count, the poster of the newest title that has one); `top` (top 10 by IMDb rating in the selected chips, else the profile's audio languages; unrated titles left out; movies and shows rank together, a show by its rating minus `SHOW_RATING_OFFSET` = 0.35 because shows rate higher on IMDb, while cards, the rating filters and every per-kind sort keep the real rating. Where 0.35 comes from: IMDb's public datasets `title.basics` + `title.ratings` of 30 Nov 2026, the 250 best movies and the 250 best series + miniseries (series-level rating) with at least 25,000 votes: movies mean 8.39 / median 8.3, shows 8.74 / 8.7, so +0.35 / +0.4 (0.35 is the unrounded mean difference, 0.347; IMDb ratings move in 0.1 steps, so a half step means a show and a movie never tie on the adjusted score); at 10,000 votes +0.29 / +0.3, top 1000 +0.12 / +0.1; only the constant is in the repo, no IMDb data) of the day's `topMode` (top.ts, the same for everyone, prepared once per date in memory from every rated title, then narrowed to what the viewer sees): all time, one release year (drawn with the last 10 years taking 75 % together, older years 25 %) or this season (released in the last 4 months, both edges in); a film counts by its release date, a show by its last episode aired by today (else its first air date; one aggregate, lookups `releaseDates`); a year or season with fewer than 4 titles gives way to the next drawn year, then all time, and so does a viewer left with fewer than 4; clients title the row `homeTop.<mode>`; `genrePanels` (two of the eight biggest genres, a different pair each day, each a row of up to 20 cards; a panel with fewer than 4 left is dropped); `collections` (up to 20 box sets: two or more visible titles, count, watched count, years, the first 3 posters). `listNextUp` stays for the other clients. |
| `GET /api/v1/screens/player/{it}?copyId=&copyPick=` (`getPlayerScreen`) | Mounted here for the ETag, built by video.state (`state.player`, its spec). |
| `GET /api/v1/screens/browse?kind=&lang=&genre=&sort=&decade=&rating=&picture=&seen=&cursor=` (`getBrowseScreen`) | `chips`, the kind's genres with their title counts and `total` (both in the chips' languages, the TV's genre rail), `matches` (the titles the filters leave, "38 von 412"), 60 cards per page. Filters (W14.5, DeskFilters): `decade` any of `2020,2010,2000,1990,older`; `rating` IMDb at least 6, 7 or 8; `picture` all of `4k,hdr,dv`, judged on present files (3200 wide or 1800 high, HDR10/10+/HLG, Dolby Vision); `seen` `unwatched` or `watched` by the active profile. Cards carry `badges` (4k, then dv or hdr; at most two; none for plain HD). |
| `GET /api/v1/screens/new?tab=` (`getNewScreen`) | "Neu und bald" (DeskNew): tab `episodes` (series with new episodes for the profile), `added` (newest in the library), `trending`, `cinema`, `upcoming` (TMDB's lists, the first page, in the viewer's text language and country). Each entry has the library title (`titleId`, poster) or the TMDB subject and poster URL to wish, a `missingLang` for a title that lacks the viewer's first language ("Auf Deutsch wünschen") and a date. A kids profile and a server without TMDB get no entries for the TMDB tabs; a title in the library is never offered as a wish. The TMDB tabs list only the kinds an enabled request target takes, for everyone (core/requests `wishKinds`; owner: no list of titles nobody can get): `cinema` and `upcoming` are empty without a movie target, `trending` keeps the movies and series that have one. Every answer carries `wish`, those kinds, so the apps hide the tabs and the Home row; the request right only decides the request button. |
| `GET/PUT /api/v1/me/home-rows` | The rows the active profile switched on or off and their order (SettingsHome): `arrivals`, `recent`, `because`, `collections`, `genres`, `trending`, `tonight` (Für heute Abend, the spotlight), `top` (the top 10), each `{ key, on }`. Defaults until changed; `trending` ("Gerade beliebt", asks TMDB) starts off; a stored list is merged with the known rows, so a newer server's row appears at the end (on in its default state). Table `home_rows` (profile, rows as JSON). Continue watching, the hero and the genre panels are not rows of this list. A row switched off is not filled at all (`tonight` null, `top` empty), so its titles stay free for the slots after it (VAPP-23, owner 13 Dec 2026). |
| `GET /api/v1/me/history?cursor=`, `DELETE /api/v1/me/history/{it}` | The finished plays of the active profile, one entry per item, newest first, 50 per page, with the title's card and the episode's season and number; removing deletes the item's play events only (the watched mark and the resume point stay). |
| `GET /api/v1/screens/title/{ti}?season=` (`getTitleScreen`) | The title (text, art, cast with photos), `collection` (the biggest collection it belongs to with two or more visible titles, as a box set, else null), `languages` for the copy switcher (`DE · IT · EN`, with "8 of 24 episodes" coverage), the movie's copies, the seasons, and one season's items (the asked one, else the first regular season): the first 60, overviews cut to 200 characters, with `total`; a longer season (absolute-numbered shows) loads the rest from `listSeasonItems` (mounted here: every episode with full overviews, and `played` for the profile in one query, `playedOf`). `defaults` (`titleDefaults`): what Play starts while no language row is tapped, so the clients show that row as picked: a film's copy and its language (the title's track memory language's copy, else the first), a series' language (the remembered one when an episode has it, else the first with episodes); video.state `remembered`; and a film's `versionId`, the file the profile picked on the page (video.state `pickedVersion`) while a copy still has it present, else null (Automatic). Everything the page's first paint needs comes in this one answer: `playState` (a film's main item: resume point, watched; video.state `get`), `nextUp` (a series' next-up entry: the started episode, else the next one; video.state `nextUp` for the title), `onList` (on the profile's watchlist; video.lists `onWatchlist`), `season.played` (the play state of the shown episodes the profile started or watched: watched, positionMs, durationMs; one query, `playedOf`). Request state joins in M5. |

- `lang` absent: the profile's selected chips; the client sends `lang` when the person changes chips.
- Poster and art URLs are capability URLs `/s/{token}/img/<key>` (core/share: HMAC over path and expiry on a day
  grid, so ETags stay stable within a day and URLs work 24-48 h). At start the module hands the catalogue its signer
  (`signImagesWith`) and serves `/s/{token}/img/…` from `catalog.imageFile` (404 bad token or image, 410 expired).
- Device class (image widths, catalogue rule) comes from the User-Agent: webOS, Tizen and other TVs → `tv`, iPad →
  `tablet`, iPhone, Android phones and the native apps' HTTP stacks → `phone`, else `web` (ponytail: the session's
  device platform once core/identity hands it out).
- Home: every section follows the chips except `continue`, `arrivals` and `collections` (ponytail: box sets ignore
  the chips; filter in the catalogue if people miss it). Genres count titles over both kinds (TMDB shares some genre
  IDs). The day is UTC days since the epoch, so the ETag stays stable within a day. Names are never empty (catalog
  spec "Names").
- **Each title once.** The slots fill in this order and every later one leaves out what an earlier one shows:
  continue, hero, arrivals, recent, tonight, top, genre panels. Genre tiles and box sets are exempt. Rows read enough
  cards ahead that they stay full after the removals.
- **One read of the titles per Home.** Home asks the catalogue through `catalog.shared(viewer)`: its rows share one read
  of the visible titles, their languages and ratings; Continue watching reads its items' details in one go.
- **The hero** is up to 3 titles. Slot 1 is the newest `continue` entry (the next episode for a show) when it was
  watched in the last 3 days (its `at`, against the injected clock) and its title has a backdrop: `reason:
  "continue"` with `resume` (a continue card, with its `art`, so the TV's row can lead with it), and it stays in the
  row as well (V23, owner 1 Dec 2026: the only title shown twice on Home). The other slots,
  or all 3 when no entry qualifies, are the day's discovery picks: titles from the 100 newest (any language) and the
  50 best rated (IMDb 7+), unwatched (not watched in full), with a backdrop, not in `continue`. Tiers, the first with
  any title wins: (1) in the viewer's languages (the chips, else the audio languages) and new (added 30 days or less
  before today) or well rated (7+); (2) in the viewer's languages; (3) any language; (4) the newest `continue` entry
  (older than 3 days or without a backdrop), with `reason: "continue"` and `resume`, which then leaves the row; (5)
  none. Score: rating / 10 plus newness (1 on the day it was added, 0 after 30 days). The 9 best of the tier are
  shuffled by a hash of day, profile and title and the first 3 (2 beside a continue slot 1) shown best score first,
  so the picks stay the same all day and change daily and per profile. `reason` is the kicker: `new`, else `rated`,
  else `unwatched`. Phone and desktop show a continue hero's kicker as "Weiterschauen · S2 · F5 · 38 Min. übrig" and
  its button resumes; the TV has no hero of its own (its stage follows focus), so it puts the entry back at the head
  of its Continue row, where Home lands.
- **Tonight** (Für heute Abend) is the best-rated title left in the viewer's languages that qualifies for the hero's
  tiers 1–2, with `reason` `rated` (7+), else `new`, else `unwatched` ("Weil du … mochtest" waits for taste in M6).
  TV clients skip it.
- **Episode band** (W9.1): every series card on every screen (home, browse, lists, collections, search, person)
  carries `eps` `{ total, watched, new }` for the active profile; films never. The module registers video.state's
  `episodeCounts` with the catalogue at start (`countEpisodesWith`), so each card read costs one grouped query, not
  one per card. The title screen's seasons carry `watched`. Guests (no profile) get the total only; requests (not
  in the library) are no cards and get none. Wide continue cards don't carry it ("S2 · F4" says it is a series).
- **Weil du … geschaut hast** (`because`, W14.5): one of the profile's last five watched titles (a different one each
  day) and the unwatched titles that share its genres, the most shared first, then the better rated, up to 20; null
  with fewer than 4 left or when the row is off. It fills the slot after the top 10, so each title still shows once.
  `rows` lists the profile's rows that are on, in its order; the client shows only these.
- **Neue Folgen** (the New screen's `episodes` tab): `seriesWithNewEpisodes` (the module's one query of its own)
  finds series whose newest episode file arrived after the profile last played any of their episodes; an episode TMDB
  knew before its file counts from the file (the catalogue moves its `addedAt` when the file comes).
- ETags are hono's `etag` middleware (a hash of the body); the work runs before the hash, so a 304 saves bytes, not
  server time.
- The C1 home polls this route with its ETag; no SSE on TVs.

## Errors

`catalog.not-found` (404) for a title the viewer may not see. Nothing else of its own.

## Limits

30 KB gzipped per screen on the test library (a test checks it); 20 continue, 3 hero, 10 arrivals, 20 recent, 24 genre tiles,
top 10, 2 panels of 20, 20 box sets of 3 posters, 60 per browse page, 60 episodes per title screen.

## Tests

`missing.test.ts`: a film with every file missing leaves the library listing, Home's rows, continue watching and
search and returns with its file, its resume point, title by ID and health entry kept; a series drops a missing
episode and a season with none present, `title_get`'s view keeps them.

`screens.test.ts`: the hero's pick rules, the continue slot 1 (3 days, backdrop, also in the row, the day's picks
beside it stable), each step of its fallback chain, each title once in slot order, the hero
the same all day and changing with the day and the profile, the continue art fallback and `nobd`, "Neue Folgen" (against
the catalogue: an episode file arriving after the last play, also for an episode TMDB knew
before); a home with every section at its limit and a title with a 200-episode season of distinct overviews
and its box set under 30 KB gzipped, which bounds any library; unwatched and watched counts; the daily panel
rotation; panels without the titles above them; 60 per browse page; ETag 304; signed image URLs (200, tampered 404,
expired 410); the episode band per state (not started, started, new, all watched, one episode, guest), films without
it, the title screen's season counts, and 40 series cards costing one count call; against the catalogue on the fake TMDB: every section (arrivals only visible ones, top 10 by rating in
the languages), a kids home without adult titles in any section, the box set on Home and the title screen with its
watched count, browse and title screens with cast photos, and the name fallback: language priority, the original
title (also when TMDB left every translation empty), the English or romanised name for an original in another
script, the file name of an unmatched title with no text left; no
nameless card anywhere. `home.bounded.test.ts`: Home on a generated household library (2000 films, 400 shows with
14 000 episodes, play state): every section filled, the same screen with and without shared reads, fewer than 180
statements, and more Continue watching entries add none.
