# tv-web: sign-in (M1), library (M2) and player (M3)

The TV app for LG webOS (C1, Chromium 79) and Samsung Tizen. Behaviour from architecture §1 and §13 and
docs/specs/auth.md §10; code in `src/`.

## Flow

1. **Find the server** (D23, D28): the address that worked last time (`localStorage catodi.server`) is checked and
   the TV goes straight on. When it does not answer (at launch or later), the start screen says so and asks it again
   on its own (`retryWait`, and when the TV comes back online), going on as soon as it answers; typing an address
   stops that. Otherwise the start screen: an empty address field that takes the address like a website,
   no scheme or port (`packages/account/find-server.ts` `addressUrls`: https, then http, then http on 7787; the
   first whose `GET /api/v1/hello` names `catodi` wins; "Nothing answers at …" when none does). Meanwhile a quiet
   sweep (the same `find-server.ts` as the phone apps): the page's own origin when the server serves tv-web over
   http, then the TV's /24 (its address from `discover.ts`, else the common home subnets) on 7787, then, only when
   that found none, on 17787 (D22). Each server found shows above the field as "Server found: <name> · <address>" (C1-17: two servers of one name told apart);
   nothing found, nothing shows. Leaving the screen stops the sweep.
2. **Signed in already?** A token stored for that server's ID (`catodi.token.<id>`) is checked with
   `GET /api/v1/me`. A 401 drops it and goes to the code; any other failure shows "does not answer" with a retry.
3. **TV code** (`signin.ts`): `POST /api/v1/device-codes { device }` with the platform from the user agent (`webos`,
   `tizen`, else `other`) and the name "LG TV", "Samsung TV" or "TV browser". The screen shows the code as
   `1234 5678`, a QR of `verificationUrl` and its address without the query. It polls
   `POST /api/v1/device-codes/poll` every `intervalS`: `pending` waits, a failed poll is retried, `expired` starts
   a new code, `denied` shows a retry, `approved` stores the token. The screen leaving stops the polling. Under the
   code (board TvSignIn): "Choose another server" and the name of the server in use, plain (D28: no hint). It opens the start screen of step 1; Back returns to the code.
4. **Profile picker** (`profiles.tsx`, boards TvProfiles and TvPin): after sign-in the UI switches to the person's
   language. `GET /api/v1/profiles`; with more than one profile, "Who is watching?" (also at every start, and from
   "Switch profile" in the avatar's panel, which reads the profiles again; Back returns home). Round avatars of
   200px in the household's colours (`tone`), PIN, kids and this-TV's-default under the name, "Remember on this
   device" (D20) and "Profiles are added and changed on a phone or in a browser." A profile with a PIN shows the
   keypad (1–9, Delete, 0, Back; the remote's number keys too); the PIN goes once 4 digits rest 1.2 s, or at 6;
   `POST /api/v1/profiles/{pr}/select { pin? }`. A wrong PIN says so and clears the dots; `profiles.pin-throttled`
   says to wait. With one profile, home comes straight away.
5. **Library** (`library.tsx`) and **Player** (`player.tsx`), below.

## Shell (W9.2)

- **Menu** (`menu.tsx`, board TvHome): the cat and wordmark, Start · Filme · Serien · Meine Liste · Sammlungen
  (`tvtab`: selected cream with an amber underline, focused an amber pill, same padding in every state), then on
  Start and Browse the language toggles (the screen's chips, `?lang=` as before; `Toggle` chips, below) and a hairline, the search icon
  and the profile avatar, always (one profile too). With six to eight languages the toggles drop their check discs, so
  search and the avatar stay on screen. Fixed on the safe area's top line; on every screen but Start a
  solid band to 140px lies behind it, and a focused element that would sit under it is scrolled below it. Start,
  Browse, My list, Collections, Person and Settings show it; title pages, search, a collection and the player do
  not. A tab replaces whatever is above Start, so Back from any tab lands on Start. Up from the page lands on the open
  tab (none open, as in Settings: the nearest entry), Up in the menu does nothing, Down goes back to the control Up
  left.
- **Full HD models** (owner, 21 Dec 2026): LG gives an app there a 1280×720 window. Every screen stays drawn for
  1920×1080 and `fitScreen` (`@catodi/ui-tv`) zooms the page to fit; code that measures uses `rectOf`, `toPage` and
  `toWindow`, never `getBoundingClientRect` or `innerHeight` alone. `package:webos` makes both packages (`dist/` for
  Ultra HD, `dist/fullhd/`), which differ only in appinfo.json's `resolution`.
- **Magic Remote wheel** (`main.tsx`): Up and Down, at most one step per 90 ms, so every screen and open panel moves
  with the focus as with the D-pad; on the bare picture of the player it does nothing.
- **On/off chips** (`Toggle` in `menu.tsx`, class `tvchip`; owner, 13 Dec 2026): the menu's language toggles, the title
  page's Audio and Version chips and Settings' languages. On: cream fill, ink text, a check in an ink disc; off: an
  outline and an empty ring; the same size either way. Focus adds the amber ring, bloom and scale on top and never
  replaces the on/off look, so a focused chip still says whether it is on.
- **Panel** (`panel.tsx`, `tvpanel`): 680px from the right, full height, solid ink-200, the page dimmed. Focus
  starts on its first row (or `data-primary`), stays inside (`main.tsx` moves within `trapRoot()`), Back closes it
  before anything else sees the key, and focus returns to where it was. Rows (`PanelRow`) are 84px; the list scrolls
  with focus in an overflow-hidden box and fades at the bottom (`tvfade`), never a scroll bar. W9.3–W9.5 reuse it. A
  long description on top (`text`) shows six lines; Up from the rows reaches it and Up and Down read on.
- **Cards** (`options.tsx`): every card carries `data-ti` (a continue card also `data-it`). OK opens it, ▶︎ (or
  play/pause) plays at once (a film's first copy, a series' next-up or first available episode; the title page when
  nothing plays), a held OK (500 ms) opens its options panel with the whole description: Play, Go to the title page,
  Add to / Remove from My list. Held on an episode of the title page (`heldOn`, `marks`; the app's episode menu):
  Play, Start over, Mark as watched or not watched, Mark the season up to here as watched; held on the page's Play:
  what the page has no button for (a film watched or not, My list). The page reads itself again when the panel closes;
  Back from what one of its rows opened lands on the card it was held on.
  A held OK repeats only on a `data-repeat` control (search's Delete, the audio offset). A card without artwork is a quiet frame with the film glyph; the name is printed once, below. Play past the
  title page (a continue card's OK, ▶︎, the panel's Play) puts the title page under the player, an episode's show on
  its season (`playViews`): Back from the player lands there, the next Back where Play was pressed. On that title
  page itself the player alone; a row's or collection's "Play all" queue keeps its own page under it.
- **Avatar panel**: Switch profile, Settings, Sign out.
- **Settings** (`settings.tsx`, boards TvSettings and TvSignOut): a rail (Languages, Switch profile, About this TV,
  Sign out; focus shows its section). Languages edits the profile's shown languages (`PATCH /api/v1/profiles/{pr}
  { chips }`, never none) and reads sound and subtitles (changed on a phone or in a browser: the TV drops profile
  editing). About names the server, its address, this TV and the app version. Sign out asks "Sign out this TV?" with
  Cancel focused; Sign out calls `POST /api/v1/auth/sign-out`, forgets the token and shows a new code. Back inside a
  section returns focus to its rail item; Back on the rail closes Settings (C1-16; a sign-out opened from the avatar
  closes at once, like its Cancel).
- **Leaving** (`leave.tsx`, board TvLeave): Back at Start first moves focus from the rows to Start in the menu;
  Back in the menu asks "Leave Catodi?" on a whole screen with the cat, "Stay" focused; Back stays too. The first
  screens before Home (the start screen, the code, "Who is watching?" at a start) ask the same on Back (`app.tsx`); an
  address typed so far is kept. LG's guide asks for this on webOS 6 and newer.

The server answers these routes, the playback sessions and the `/s/` capability URLs and discovery with `Access-Control-Allow-Origin: *` and no credentials
(`servers/catodi/app.ts`), because the packaged app runs from `file://` and sends a bearer token, never a cookie.

## Library

Reads only the screen routes (products/video/screens/spec.md), with the session as a bearer token:

- **Home** (`/api/v1/screens/home`, board TvHome, W6.1): the menu (Shell, above), a fixed stage at the top whose backdrop, overline, name, facts and overview follow the focused
  card (no carousel on TV, D20: a hero title shows its backdrop and kicker, a continue card its 16:9 art; any other
  card shows its text on plain ink and, once focus rests on it 350 ms, its own title screen's backdrop and overview,
  kept in the screen cache so OK then opens the title at once; never another title's art). The stage text starts at
  the board's 250 px and gives way upward to a long name, always ending 24 px above the rows. The language toggles sit
  in the menu (TvHome). Everything comes from the one home screen; each title shows once, as the server sends it.
  The rows, in the app's order (`tvSections`, `homeSections` in @catodi/client): **Continue watching** under "Für
  dich" (16:9 cards of 400 with the amber progress, from the screen's `continue`, with a continue hero leading it
  again in the art a continue card gets: still, backdrop, else the poster inside the frame; an episode whose file gave
  only its number says "S2 · E4" alone; the row says what OK and a held OK do; OK plays the item; long OK
  adds "Start over" (with a position), "Mark as watched" for that item and "Remove from Continue watching", as the app's card menu), then the rows the
  profile switched on in its order (`home.rows`, SettingsHome): the arrivals panel (each arrived title a button), Neu
  in der Mediathek (day marks), Weil du … geschaut hast (`because`), genre tiles, Sammlungen (box sets) and Gerade
  beliebt (trending, read from `/api/v1/screens/discover` only when the row is on; a title the library lacks
  only shows, its stage says to request it in the app; the server lists only the kinds an enabled request target
  takes, so the row is gone without one). The day's picks (the hero elsewhere) are a row of their own
  ("Highlights") just ahead of Neu in der Mediathek (after Continue watching when that row is off); Für heute Abend
  (`tonight`) is a row of its one card; Entdecken heads the top 10 with ranks and the genre panels leading their rows
  (a panel of series opens Series, `panelKind`). Cards show year · ★ rating and the 4K/HDR/DV badges, as in the app.
  No spotlight, no Mehr (the bar has the ways on). A tile, panel or box set puts its name and count on the stage.
  Lands on the first continue card, else the first pick, else the first recently added card (whose stage is complete
  in the first frame from Home's `landing`). Nothing at all: the app's welcome ("Welcome, name") and its text, which
  names the language toggles when they narrow Home. Polls the home screen (with its ETag) every 60 s while shown, and
  when the app comes back to the foreground or a card's options close; no SSE on TVs.
  The first frame mounts Continue watching and the first two rows of eight cards (what shows under the stage); the
  rest mounts right after it, once. The rows are one memoised tree, so a focus that moves the stage re-renders only
  the stage (W7.6). The rows box scrolls itself (W8b.3): a focused card always shows whole (one line of name and
  facts under it), and its row from the section head, the row's head or its cards, whichever is the first that keeps
  the card whole, so no head or card is ever cut half way under the stage; Up and Down first bring the next row to
  the top of the box, so the move finds it even when it had scrolled away.
- **Browse** (`/api/v1/screens/browse?kind=`): the language toggles in the menu, genres (All first), a grid of cards (one line of name, cut with an ellipsis, so the second row stays inside the safe area, C1-14). The next page loads when
  focus is within 12 cards of the end (`cursor`), once per cursor. Only the rows within three of the focused one are
  mounted (`grid.ts`); the others are spacers of the measured row height, so a long browse costs the same per key
  (W7.6).
- **Search** (`/api/v1/search`, board TvSearch; `search.tsx`): the on-screen keyboard left, the hits right, after
  typing settles 200 ms; the server's short-query rules (one or two letters match a word's start) as on web and phone.
  People come in the same answer and draw in the same paint: one row above the titles, at most 6 (they fit beside
  the keyboard), each a round photo or the initials in the same circle, the name and "3 titles"; only people credited
  in a title the profile can see; no row and no header when nobody matches; people without titles show alone (no
  "nothing found"). OK opens the person; Back returns to search with the text, the hits and focus on that person.
- **Title** (`/api/v1/screens/title/{ti}?season=`, boards TvFilm, TvSeries and TvFilmMore; `titleview.tsx`): no
  top menu (Back returns). Two screens of 1080px. The first: the backdrop under a veil strong enough for bright and
  busy art, name, facts (year · certification · runtime for movies · genres · IMDb), overview (three lines), a
  series' coverage line (left out when it would only name the one language every episode is in), "Watched" for a watched film, the request status, one play button and My list with their icons, "Plays in Deutsch" under them when there is a language choice (C1-11: a pick says what it changes), the progress; at the
  bottom a movie's labelled rows (owner, 13 Dec 2026: say what each row is): **Audio** (the copies and editions as
  `Toggle` chips, focusable: OK picks the copy Play and "Von vorn" open, sent as `copyPick: "chosen"` as in the app; a
  missing language is quiet text, requesting is in the app), **Subtitles** (the copy's subtitle languages as read-only chips
  smaller and quieter than Audio's, never focused, the screen's languages first, six and then "+N", `subtitleChips`;
  "None" as text) and, when the copy has two or more present files,
  **Version** (`versionChoices` over `@catodi/lang/streams` `versionOptions`: Automatic, then each file by what differs,
  "4K HDR10 · Dolby TrueHD 7.1", "1080p · DTS 5.1"; on is the file picked here, else the screen's
  `defaults.versionId`, else Automatic; a pick is stored with `PUT /api/v1/me/titles/{ti}/version` and Play and "Von
  vorn" send it as `versionId` with its copy; the player says so when the server fell back, `versionDropped`), then
  the file Play opens, below the media root (`folder` and `path` of the picked file, else the copy's first,
  `movies/it/Rocky V (1990)/Rocky V.mkv`; admins only, C1-8); a fixed 200 px label column, 24 px of air above the hint; or a series'
  **Audio** row when it has two languages or one not every episode is in (`seriesLangRow`; every chip in the same
  form, "Italiano: 234 of 234 episodes", C1-12), whose pick plays the episodes in that language (`lang`: the player
  starts the episode's copy in it as a pick), then its season tabs (one row that slides like a row of cards, cut at the screen's edges when more follow,
  back on the season shown whenever focus leaves it) and a row of 16:9 episode cards (progress on next-up, a missing one's picture
  faded; only the cards within eight of the focused one are mounted; past the screen's 60 episodes the rest is read
  from `/api/v1/titles/{ti}/seasons/{n}/items` when focus nears the end, and until then it says how many more; it opens on the
  next episode when that is in the season shown, without taking focus from Play, and Down from the tabs lands there or on the card left last, `rowStart`), then the hint "▼ Besetzung, Teil der Sammlung „…“" with "Hold OK: more" at the right. One Down
  press below: the second screen over the dimmed backdrop, the title line with "▲ Zurück zum Abspielen", the cast
  (round photo or initials) and the collection's box set (OK opens the collection), the TMDB and IMDb notices. The
  page scrolls so the screen with the focus fills the TV (`showScreen`): its top, else the bottom of a long first
  screen or the top of a row of the second, never by the focused card's own height (one-line names there; the cast and
  "More like this" fit one screen). The buttons use the whole line beside the poster. Play is "Resume at …" with a progress bar when the movie's
  play state (the screen's `playState`) has a point, and for a series "Continue S2 · E4" from the screen's `nextUp`, else the
  season's first episode on disk. Both extras are best effort: when they fail the page still plays.
- **TV pass (W9.5; boards TvFilm, TvSeries):** the poster sits at the left edge beside the text (260 × 390 for a film,
  240 × 360 for a series; a quiet frame with the film glyph when there is none, so an unmatched film is never a
  black page). A series' facts start with "**Serie** · 3 Staffeln" (`seriesKind`); its season tabs are `tvtab`s
  that say how much the profile watched ("Staffel 2 · 3/10", "Staffel 1 ✓", `seasonTab`). A film's Audio chips are
  `Toggle`s, the one Play opens on (the screen's `defaults`, the remembered language first; `playLang`; a series' episode lines judge "only in" by it too). Language names come from `@catodi/lang/streams` `languageName`
  (Chromium 79 has no `Intl.DisplayNames`). With a resume point "Von vorn" joins Play. Down from the buttons lands on
  the languages, else the season shown, Down from the languages and Up from the episodes on the season shown, and from the first screen's last row on the second screen's first row. An episode without a
  still shows the quiet frame, its name once below.
- **Long names**: a word longer than its line breaks (`overflow-wrap`), and every name has a line limit with an
  ellipsis, so no text leaves its box or pushes a row off the screen.
- **Chips** toggle in their order; the last one off turns all on again. The selection is sent as `?lang=` and kept
  until the app closes (the server does not store it).
- **Cache** (`screens.ts`): the last body and ETag of up to 24 screen paths. A screen paints the kept body at once,
  then revalidates with `If-None-Match`; a 304 keeps it. While another season, genre or chip loads, the old body
  stays so focus keeps its place. The server exposes the `ETag` header to other origins for this.
- **Focus**: every row, the chips and the episode list are `data-focus-group`s that remember their last card
  (`@catodi/ui-tv`), so up and down return to where you were; between two rows of cards (Home, the title page, a
  collection) Up and Down always land in the adjacent row, on the card nearest across (`pickRow`, clamped to its cards).
  **Left and Right stay in their line** (owner, 1 Jan 2027): only a control at the same height takes them, at a line's
  end nothing happens; areas that stand side by side (`data-focus-side`: the genre rail and the grid, Settings' rail
  and its pane, search's keyboard and the hits) are reached from each other's edge whatever the height, and Up and Down
  never cross between them. Wrapped buttons and chips are walked line by line. **Focus is never lost**: when its
  control went away for a moment (the screensaver, a row sorted anew after the player) it goes back to it, else to the
  screen's first (`refocus`, `focusFirst`). OK opens a card. **Back** closes a panel, pops the
  view and lands on the card you left; at Start it goes to the menu, then asks (Shell, above). Leave calls Tizen's
  `exit()`, else `window.close()` (webOS, with `disableBackHistoryAPI`).
- **Loading and errors** (`library.tsx`): a screen with nothing kept for it yet shows quiet blocks in its shape
  (`Skeleton`: Home's stage and a row, a page of cards, a title page), fading in only after 300 ms and breathing on
  opacity; once the answer is there focus lands as before, unless the person moved along the menu meanwhile (focus
  stays there). A screen that could not load says what happened with Try again focused (`Failed`); when the server
  did not answer (or answered 5xx) it also says it tries again on its own, after 3, 6, 12, then every 30 s and at
  once when the TV comes back online (`retriesItself`, `retryWait` in `screens.ts`); a refusal (4xx) waits for the
  person. A screen read that has not answered after 20 s fails as `timeout` (the apps' limit) and is retried the same way. A failed search shows the error with Try again. OK pressed gives the focused control a small push until the
  key comes up (`.pressed`, `main.tsx`), so a press shows in the next frame even when its screen takes a while.
- **Request status** (W4.4, `src/requests.ts`): a title page shows the person's own latest request for it
  ("Request: Downloading · 40 % (EN)"); requesting happens in the app. `/api/v1/requests` is on the TV's routes,
  read only.
- Art URLs (`/s/…`) are server paths; the app prefixes the server's address (it runs from file://).

### My list and collections (M4)

The menu has My list and Collections. My list is the watchlist's titles as cards; titles not in the library yet
are one plain line ("Not in the library yet: …"). Collections is a grid of collections; OK opens one's titles. One
that was started offers "Continue with part N" first (the server's `next`, queued on to the end) beside "Play from part
1"; watched parts are dimmed and say "Watched ✓". The
title page has "Add to My list" / "On My list" and shows the IMDb rating with its notice. These read
`/api/v1/me/lists`, `…/entries`, `/api/v1/collections` and `/api/v1/me/watchlist/{ref}` through the screen cache. When
a revalidated screen drops the focused card (a title taken off My list), focus goes back to the screen's first one.

### Person (W8.7)

A cast card on the title page's second screen, or a person in search's people row, opens the person (`src/person.tsx`, `GET /api/v1/people/{pe}` through
the screen cache): the round photo or initials, name, what they are known for and the life line, the bio clamped to
four lines, their titles in the library as cards with the role under each (the first takes focus), then up to 12 of
the titles the library lacks as plain lines (no requests on the TV).

## Player

`player.tsx` (pure parts in `play.ts` and `profile.ts`), full screen over the library; Back closes it and lands on
the control that opened it.

1. **Player screen** `GET /api/v1/screens/player/{it}` (through the screen cache): copies, default subtitle, resume,
   next episode. It starts at the resume point without asking (owner, 26 Dec 2026), else at 0; "Start over" is on the
   title page and in a continue card's options (`from: 0`).
2. **Device profile** (`profile.ts`), probed at Play time: platform and model year from the user agent (webOS by its
   Chromium major, LG's web-engine table; Tizen by its version, Samsung's table), containers and HLS by
   `canPlayType`, codecs by `canPlayType` or `MediaSource.isTypeSupported` on RFC 6381 strings (H.264 High 5.1, HEVC
   Main and Main 10 at 5.1, VP9, AV1, Dolby Vision 5 and 8 by `dvh1`/`dvhe`; AAC, AC-3, E-AC-3, DTS, TrueHD, FLAC,
   Opus, MP3). HDR10 and HLG: the `dynamic-range: high` query, or on a TV a 10-bit HEVC decoder (both vendors' UHD
   specs). Interlaced only on TVs. No quirks here: the server applies the quirks table. It names the bundle's
   version and commit (`appVersion`, `appBuild`: build.ts stamps the image build's `CATODI_BUILD`, `dev` outside
   it), so every playback report names the exact build.
3. **Session** `POST /api/v1/playback-sessions { itemId, copyId?, copyPick?, subtitle, startMs, deviceProfile }`
   (`copyPick`): the first start names no copy (the server's default, the remembered language first); a copy picked
   in the Audio menu sends `copyPick: "chosen"` (the server remembers its language); the error screen's other copy
   `once` (its own language, this playback only). A retry, an expired session or a broken stream opens the same copy
   again: a picked one with `once`, a default one or one after an in-session sound switch with `copyId` only
   (`keptPick`). A refusal
   shows the code's text; `playback.unsupported` adds each reason in plain words.
4. **Playing:** direct play and native HLS go into `<video src>` (seeking to `startMs` on metadata); without native
   HLS the player loads `hls.js` (hls.js's light build, copied beside `main.js` by the build and loaded as a classic
   script only then, outside the first-paint budget) with `startPosition`. `<video crossorigin>`, so text subtitles
   load as a `<track>` from file://.
5. **Heartbeat** `PATCH …/{ps}` every `heartbeatS`: position, paused, buffering and the events since the last one
   (play, pause, seek, stall, stall-end, track, error, ended; at most 50; a pause ends an open stall, so the paused time
   never counts as one). `stop: "admin"` or `playback.stopped`
   closes playback with "An admin stopped this playback". A media error or a fatal hls.js error sends a heartbeat
   with `error` at once (the server keeps the report; @catodi/client/playback `errorBody` adds `domain` and `nativeCode`: `MediaError`
   and its code, or `hls.js` and its details) and shows the error with Back and "Report a problem".
   `DELETE …/{ps}` when the player closes. A broken or stalled stream (25 s without movement) opens a new session at
   the position after 1, 3 and 8 s; the three tries are spent until playback moved 30 s on, so a stream that never
   plays ends on the error screen instead of a new session every 40 s (`retryBudget`, W14.10). A server that cannot be reached (offline, no answer, a proxy's 502-504: `unreachable`)
   spends none of them (TV-N14): the player asks again after 1, 2, 4, 8, then every 10 s for 5 minutes ("Reconnecting…"),
   at once on `online`, and a playback that gave up on it goes on by itself when `online` comes; its error screen
   offers no other copies. Any other error screen offers the copies that did not fail in this playback (`broken`). A heartbeat's `subtitles` fill text subtitles extracted after the start (TV-N2). `playback.interrupted`
   (the conversion's worker restarted or went away, not the file) is such a broken stream too: a new session at the
   position with the same copy and pick, from the same budget; spent, it shows the conversion's sentence. Only
   `playback.failed` (the file) shows the error screen at once. Only a format refusal steps a playback down (play.ts `refused`: `media.3`/`media.4`, hls.js
   refusing the codecs); network and session errors (hls.js load errors and timeouts, stalls, a bare `media`) keep
   the usual retries. A refusal on a file that played directly (the TV said it could and cannot) makes that new
   session and every later one of this playback name no containers, so the server streams the file instead of
   handing out the same one again (PLAY-6, play.ts `startProfile`). A refusal before the first frame of a file or
   copied stream sends `loadFailed` instead, so the server converts (reason `load-failed`, `fallbackAfter` in @catodi/client/playback, shared with the app);
   a transcode that fails before its first frame for any reason but the network (play.ts `network`) asks once more
   for H.264 up to 1080p with AAC, then keeps the usual retries.
6. **OSD:** the title, a progress bar (transform only), time, how it plays (direct, repackaged, converted, with the
   first reason in plain words), and Play/Pause, Audio (the version's audio tracks, then the other copies' languages:
   a copy switch ends the session and starts a new one at the same position), Subtitles (Off and the tracks; a text
   track switch keeps the stream, an image one gets a new `url` from `POST …/tracks`), Report a problem, Next episode.
   No ±10 s buttons: the remote's left and right seek (owner, 6 Dec). The chapter buttons (with more than one chapter)
   carry their own chapter mark (a bookmark with an arrow, mirrored for back); the skip icon means only the next
   episode. When the buttons are wider than the screen (German, with an intro, chapters and a next episode) they slide
   like a row of cards. Quality shows the picture that plays now as a badge, 4K, FHD, HD or SD (`resolutionBadge` in
   `@catodi/lang/streams`, from the session's picture size, so it follows a step-down), named in full for screen
   readers ("Quality: Full HD"). Its panel's rows name the classes the same way (owner, 7 Dec): "Auto (FHD)", the
   file's own as "Original (FHD)" only when it plays untouched, the steps 4K, FHD, HD, SD (`playerRes*`; a converted
   file's own class is a step when the TV decodes it), as the pickers before the picture. Without a picture size the
   badge says the cap in force or "Auto", never a gear (`qualityBadge`).
   **Quality before the picture (owner, 6 Dec; 7 Dec):** the title page has "Quality: Auto" beside Play; it opens a
   panel of Auto, the file's own class named plainly ("4K": whether it plays untouched is known only once it plays) and
   the lower classes (4K, FHD, HD, SD; `qualityChoices` in `@catodi/lang/streams`; all four when the size is unknown,
   as for a series), none above what the TV decodes (`decodeCeiling` of its profile). It shows the TV's kept choice
   (`tvQuality`) and a pick there is for this one playback only: the player gets it and the kept choice stays. While
   the picture loads the start screen has the bar at its foot (the track, Play, Audio and Subtitles greyed, the
   Quality badge where it always is, saying the quality asked for or "Auto"); the badge takes the focus, so OK opens
   the same panel and Back or Stop still close the player. There is no button in the middle. A pick there is for this
   playback too: it drops the start under way (`startTurns` in `@catodi/client/playback`: a late answer's session is
   ended at once), ends a session without a frame yet and starts again at the same position. The playback's quality
   goes with every start of it (recoveries, reopened sessions); a pick while playing sets the kept choice (W12.0).
   The next playback starts from the kept choice again, except the next episode or queue title that follows on
   (autoplay, Next episode): it carries this playback's pick (owner, 13 Dec; `playbackQuality().carried()`).
   It hides 5 s after the last key while playing. Hidden: left and right seek 10 s, the hint (TvSeekHint) adds a row
   of presses ("−30 s") and shows the target at once; the narrow bar (the peek: feedback only, no focus ring, no knob,
   no "OK jumps there") shows the new time, and the picture makes the row's one seek once the presses settle (700 ms,
   `seekRow` in `@catodi/client/playback`; C1-1: at 400 ms a steady row was 49 seeks). Until the picture plays past a
   seek's target the next row, the clock, the heartbeat and "Loading from …" count from that target, not from the
   position a reloading conversion reports. The ring stays from a seek until the picture can play (`canplay`,
   `playing`), not only until `seeked` (C1-2), and gives way to the seek's pill while that shows (C1-7). OK on a hidden or peeking bar makes a pending seek first, then pauses (or plays) and shows the
   paused bar with Play focused (the scrubber keeps no ring); Up or Down puts focus on the scrubber. OK alone
   toggles, again and again (owner, 5 Dec): OK on the shown bar presses the focused control in its keydown (Play
   plays or pauses, another control the user moved to does its own thing), never left to the browser's default
   click, which a Magic Remote press may not make; with nothing focused it plays or pauses and focuses Play (`barKey`). Every relative
   seek counts from the position on screen: rewind and forward pressed before a row settled add to it (`keepsSeekRow`).
   Back or Stop while a row is pending closes the player with the row's target as the resume point (a last heartbeat
   before the session ends) and no seek on the way out (owner, 27 Nov). **Magic Remote** (owner, 27 Nov): a real move (24 px within
   300 ms, `pointerWake`; less is a twitch) brings the whole bar up with nothing focused, no preview and no pause; it
   hides 3 s after the last move unless paused or the pointer rests on the bar's foot. The preview follows the
   pointer only over the scrubber; a click there seeks, a click on the bare picture plays or pauses like OK, a click
   never moves focus. One press can arrive as a click and an OK keydown in either order: the first acts, the other
   within 500 ms is the same press (`pressGuard`); the one click an OK keydown makes on the focused button is that same press too (told apart by its target, not by `detail`). Any key is D-pad mode again (on the pointer's bar it acts as on a peek). A session that started
   before the file's sprites were made gets them in a heartbeat answer; until a sheet loaded, the preview is the time
   alone. On the focused bar
   (TvSeek) left and right move a preview only (trickplay frame, time above the knob, the way from now), the film
   plays on; OK jumps, and so do the bar hiding, Up, Down and the media keys (owner, 1 Jan 2027: a seek made was lost when
   the bar hid); only Back lets it go, held keys grow 10 s, 30 s, 1 min. The pointer's own preview never jumps.
   **From the start** stands beside Play while the picture is within 30 s of the resume point it went on from (one of
   30 s or more; `offersStart`, the app's twin): it plays from 0 and goes. A seek or stall keeps the last picture and
   shows a small ring, never "Loading…" over it. The account's playback settings (W14.2, also in Settings →
   Playback): a marker's button, an automatic skip or nothing; the next card's countdown (0 waits for OK); after
   N episodes ended without a key, "Schaust du noch?" (TvStillWatching) waits for an answer, and the screensaver
   comes after 5 minutes. A collection's "Play from part 1" queues the other titles (APP-4, the app's twin,
   `@catodi/client/playback`): at the end the next episode, else the queue's next title ("Up next") follows by the
   same card and countdown. Media
   keys anywhere: play, pause, play/pause, stop (closes), rewind 10 s, fast-forward 30 s (Tizen registers them).
   Back closes a menu, else the player: started anywhere but the playing title's own page (Home, Search, a row, a
   queue's next title), the player gives way to that title's page (an episode's: its series, on its season; play.ts
   `playerBack`, C1-18, owner 13 Dec), and Back there goes on to where playback started, focus and place kept; from
   the title page it returns there. The player draws text cues itself (the track is `hidden`, `cuechange` gives
   the lines, `cueLines`; C1-3: the C1's Chromium 79 draws no `::cue` box), each line on its own box (or a dark edge),
   on the safe area's bottom (C1-4). They sit 16 px above the bar's foot and the preview exactly while those show
   (`subLift`, measured again when a preview's frame loads; an open panel has no say of its own), and with a panel open
   a long cue keeps to the picture left of it (`.player.side`). Events after Back carry where it left (C1-13).
   **Start and waits:** from OK to the first frame (and while a broken stream opens a new session) the start screen
   shows: the title's backdrop under the veil (kept screens paint it in the first frame), the name, the episode, a
   moving line (transform only) and "Starting…" or "Reconnecting…"; after 8 s it says it takes longer and that Back
   returns; the top title and the bottom controls stay hidden until the first frame, Back still leaves. A refused
   autoplay ends it on the paused bar. A seek or stall still loading after 1.5 s (when the seek
   hint has gone) adds "Loading from 1:02:10…" under the ring (TV-28).
7. **Report a problem:** `POST …/{ps}/report {}`; "Sent to Max" from `sentTo`, or `report.gone` says to play it
   again first. One tap, no note (typing on a remote is slow).
8. **Next episode:** at the end, with `next`, a 10 s countdown with "Next episode" and Cancel; the countdown or OK
   plays it (a new player) at its resume point (owner, 13 Dec, ATV-21), Cancel or Back closes. The card has the focus
   the moment it shows, whatever the bar was doing (`barFocus`), and shows the episode's still, else its title's
   backdrop or poster (a collection's film). "Skip credits" on the closing credits of an episode with another after it
   starts that one at once (owner, 1 Jan 2027; `skipsToNext`), and this one counts as watched; after a film or the last
   episode it jumps past the credits.
9. **Design (W6.3, TvPlayer):** the OSD is a full-screen layer on two veils, the title and its line (S1 · E2, the
   copy) at the top, Scrubber, time and controls at the foot. Audio and Subtitles open a right-side panel (rows of at
   least 72px, the chosen one glow-fill with a check, "Gemerkt für <title>." under them; up and down move). While a
   marker runs (`activeMarker` in `play.ts`), "Skip intro" (or recap, credits, preview) leads the controls; with the
   OSD hidden it sits bottom right and OK presses it. The next-episode card shows the still, S · E, the name, the
   length, Next episode and Cancel, and a line filling over the countdown.
10. **Fix round (W8.4):** the menus group like the app's (`trackGroups` in `play.ts`, the twin of the app's): the
   profile's languages (from `/api/v1/me` and `/api/v1/profiles`) first, then "Weitere Sprachen" by code, commentary
   sound last; signs only and SDH are a second line; "Aus" names forced signs in the sound's language. Seven rows
   show, the list scrolls with focus, the heads stick, no filter. The Sound menu ends with the audio offset stepper
   (−/+ 50 ms, ±2000, reset), kept per title on the TV (`tvOffsets`, localStorage), sent with every session start
   and, once the steps settle, as `…/tracks { audioOffsetMs }`. The error screen sits on the veil: the message, Try again, the other
   copies, Report a problem, Back, "Your admin already sees the error." and a Details toggle with the code.
11. **TV pass (W9.5; boards TvPlayerBar, TvAudio, TvSubs, TvError, TvPlayer):** no technical status in the
   bar: the title and "Deutsch · Untertitel aus" (`playerCaption`) with the clock at the top; the position, "endet um
   22:25" and the time left over the bar; a round Play/Pause, Ton, Untertitel, Next episode and, on the right, Report
   a problem, each with its icon. Ton and Untertitel are one right-hand panel (`panel.tsx`, focus trapped, Back
   closes, never a scroll bar) with the two as tabs: rows say it in words ("Deutsch" over "Stereo" or "5.1 ·
   Originalsprache", a commentary its own title, "nur Schilder", "für Hörgeschädigte"); the other copies follow; the
   subtitles of the copy's other files that this one lacks follow under "In another file" (PLAY-11: a pick plays that
   file from here, as apps/app); the
   offset stepper sits under a line inside the Ton tab. Codecs, the mode and the refusal's reasons are only under the
   error's Details. The error is a whole screen on the title's backdrop (read from the title
   screen through the cache); it says what happened in plain words and what
   still works ("Deutsch abspielen"), Try again, Report a problem, Details, and "Back goes to the title page". The
   title page's "Von vorn" opens the player with `from: 0`, which starts over. The C1 can drop the
   seek made on `playing` as well: the first six `timeupdate`s seek to the start again (`startGuard().tick`); the
   heartbeat reports the saved point until playback got there.

**Sound tracks stay a server matter (C1-2, measured on the C1, 28 Nov 2026).** A directly played file plays its
default track; any other sound comes as a direct stream with only that track (decide.ts reason `audio-track`). The
C1's `<video>` has `audioTracks` and takes `enabled` flips without an error, but the switch is not reliable enough to
build on: the sound runs in the TV's own pipeline, so WebAudio (`createMediaElementSource`, `captureStream`) hears
silence and `webkitAudioDecodedByteCount` stays 0; luna `com.webos.media` gives a dev app no pipeline state. Seen
through test files whose second track starts at 15 s (the clock jumps there once that track really plays): in MP4,
AAC switched within 1–2 s, before play only after a few hundred ms of the old track; AC-3 and E-AC-3 kept playing
the old track for 5–8 s after the first switch and switched only after a seek; switching back did not take; DTS in
MP4 hung the page. In MKV nothing shows which track plays (gaps do not move the clock), so no switch there can be
confirmed. TrueHD and ALAC tracks are left out of `audioTracks` altogether.

### Episodes in the player (TV-2) and the long-pause rewind (TV-3)

Down from the controls of an episode opens the season's episodes as a row under them (the title page's
`EpisodeCard`: still, progress, "Watched", the one playing marked "Playing now" and focused); Left and Right move,
OK plays another episode (the player's `next`, from its resume point), Up or Back
gives the bar back with Play focused. The bar stays up while the row is open, on a taller, darker veil. The season comes from the title screen
(`?season=`) through the screen cache. A resume after a pause of a minute or more steps back a few seconds
(`resumeRewind` in `@catodi/client/playback`); a jump made while paused is where it goes on.

### Play on TV (products/video/remote/spec.md)

While signed in with a profile, the library holds the remote long poll (`remote.ts`, the shared loop in
`@catodi/client/remote`). A phone's `play` opens the player over whatever shows (a playing title is replaced, no
confirm step) at the profile's resume point, in the phone's copy when it sent one, and the
toast says "Started from <phone>" once the picture runs. Pause, resume, seek and stop reach the open player as a
`catodi-remote` event; stop leaves it like Back. Once a phone sent anything, the player reports its state every 2 s
and "nothing" when it closes; a TV nobody steers sends no reports. A wait answered with `stale` (the person's play
progress changed on another device) dispatches `catodi-stale`; every open screen (`useScreen`) revalidates as on
foreground, so Home's Continue watching and the title page's resume point catch up (a 304 when nothing changed).

## Timing

`window.catodiFirstRender` and `window.catodiFirstCard` (ms from navigation start) are read over CDP: in Chromium by
`bun run e2e:screens` and by the budget run `tools/e2e/tv-budget.ts` (CI: the CPU calibrated to the C1 stand-in, 10× slower than the reference desktop, against a
real server on a generated library, why and the numbers in tools/e2e/spec.md), and on the C1 through ares-inspect.
Budget: first card under 2 s on the C1 (architecture §13). Measured on the C1 against staging (28 Nov, a reload with
the stored sign-in): first card 660–1040 ms, most of it the server's `screens/home` answer (200–660 ms); the
calibration loop there takes 2150–2230 ms (the budget run's 500 ms stand-in is kinder than the C1 for that loop, but
its first card is in the same range as the TV's, so the stand-in stays).

A launch with a stored sign-in sends `/me`, `/profiles` and `/profiles/device-defaults` together with `hello` (the
token is kept per server ID, the last server's ID beside its address) and uses them once hello names the same server:
one round trip before home instead of three. The server answers tv-web's preflights with `Access-Control-Max-Age:
7200` (Chromium's cap), so each URL is preflighted once per two hours, not on every call.

Keys (C1, key to the next frame): Home 102 → 61 ms median once only the focused element animates (a card easing
back after losing focus made Chromium 79 assume overlap for everything painted after it, ~200 layers per key); the
browse grid moves its window in the frame after the key, so the focus never waits for two rows of posters to mount.
Frames and layers while the D-pad walks Home: `tools/e2e/tv-frames.ts` (a GPU Chromium at the C1 stand-in's CPU
speed: rAF frame times, LayerTree, raster and paint time). Measured 29 Nov (ar-perf): the rail's one will-change layer
(1920 × 1986, 3.8 MP) costs raster 506 ms and paint 674 ms over 48 keys; a layer per row cut the largest layer to
2.1 MP but painted more (785 ms) and missed more frames, and no will-change rastered more (714 ms), so the rail keeps
its layer.

## Rules

ES2019 only and at most 120 KB gzipped JS before first paint (the build fails otherwise). Only English is in
`main.js` (about 46 KB gzipped): the build turns the other languages' modules into empty objects and writes each as
`lang-<l>.js`, a classic script that fills it; `src/lang.ts` loads the TV's language before the first render and the
person's after sign-in, English when a file is missing. The fonts are files beside `main.css` (Bun's CSS bundler
would inline them as base64). Images: `loading="lazy"` and `decoding="async"` on cards and stills. `hls.js` (about 119 KB
gzipped) is a separate file loaded only by the player, checked for ES2019 syntax (its UMD wrapper names
`globalThis` behind a `typeof` guard, so the feature check is skipped for it). Strings come from `@catodi/i18n`; clocks and ratings are written
in that language too (`appLanguage`), not the TV's own. Focus moves
with the remote's arrows (`@catodi/ui-tv`); every screen focuses its first control. CSS: `src/style.css` is the base
(tokens, buttons, cards, rows) and is imported first; each screen imports its own file after it (`menu.css`,
`panel.css`, `settings.css`, `signin.css`, `profiles.css`, `home.css`, `title.css`, `person.css`, `search.css`,
`player.css`, `screensaver.css`). A new screen adds its own file beside its module. The build refuses CSS Chromium
79 cannot read (`css79.ts`: flex `gap`, `aspect-ratio`, `:is()`/`:where()`, `:focus-visible`, `color-mix()`,
`backdrop-filter`, single-axis transforms; `inset` is expanded).

## Tizen package (W7.7)

`bun run package:tizen` stages `dist/tizen` (the build, `tizen/config.xml`, the icon, and Samsung's
`$WEBAPIS/webapis/webapis.js` loaded before `main.js`, for `webapis.network.getIp`) and signs it into
`dist/Catodi.wgt` with Samsung's `tizen` CLI, in the image of `tizen/Dockerfile` (Tizen Studio web CLI, pinned
installer from download.tizen.org). Signing uses a throwaway author certificate made per run (random password, never
kept) and Tizen Studio's public default distributor; the script fails when the `.wgt` lacks `author-signature.xml`
or `signature1.xml` (the CLI packs unsigned with only a warning). `config.xml`: package `CatodiTv01`, profile
`tv-samsung`, Tizen 4.0 (2018) or later, privileges `internet`, `tv.inputdevice` (media keys) and Samsung's
`network.public` (own IP), `access origin="*"` (the server is found at runtime), no pointer.
Keys (Samsung's remote guide): arrows, Enter and Back (10009) arrive unasked; the six media keys only after
`tizen.tvinputdevice.registerKey` (the player registers them). A retail TV installs only with a Samsung-issued
distributor certificate tied to its DUID, which needs a Samsung account (pending, owner).

Emulator (tried 25 Nov 2026): Samsung's `TV-SAMSUNG-Public-Emulator` (Tizen 10.0, from the Tizen Studio package
manager, 3 GB) boots headless in a container with `--device /dev/kvm`, Xvfb, Mesa (llvmpipe), the xcb and
`libsdl1.2debian` libraries, and `-device vigs,backend=gl,wsi=vigs_wsi` in the VM's `vm_launch.conf` (the
software backend lacks `vigs_wsi`, which the tuner device needs). `sdb devices` lists it. It refuses our `.wgt`:
"Invalid certificate chain with certificate in signature" with every public Tizen distributor in the SDK, so the
emulator also needs the Samsung certificate. Once it exists: `tizen install -n Catodi.wgt -s emulator-26101`, then
drive keys over the web inspector (pending, owner).

## Tests

`bun test`: the TV's own address (the sweep and typed addresses are tested in packages/account), the code loop (pending, failed poll, expired, denied, leaving), the device and code
formatting, the screen cache (ETag, 304, size), paths, chips, the device profile probe (C1-like, Tizen, desktop),
the player's pure parts (hls.js choice, event log, clock, labels, reasons), the Tizen key map, `config.xml`, the
`webapis.js` injection and the signing profile (`tizen/tizen.test.ts`), and the build gate (hls.js a separate
file, not in `main.js`; the other languages and the fonts beside it, not inside), the language loading and English
fallback, and the browse window (clamps, partial rows, when the centre moves). `bun run e2e`: the sign-in in
Chromium against `servers/catodi/main.ts` up to the (empty) home, cross-origin (needs agent-browser, Postgres and
port 7787). `bun run e2e:screens`: the library in Chromium against a fake server with generated cards: first card
timing (also with the CPU slowed 4×), D-pad along and between rows, remembered focus, title and seasons, Back onto
the same card, browse paging through its window of rows and genres, chips, the ETag 304 and Back at the root; then the player on a 30 s HLS
stream ffmpeg makes (fMP4, 6 s, muxed): resume at 0:05 over native HLS, heartbeats with the position and events,
the subtitle menu turning a WebVTT track on, Report a problem, Back ending the session; and the same stream through
hls.js with native HLS hidden from the probe (hls.js not loaded before); then My list (cards, a wanted title, the
title page's toggle taking a title off) and collections (grid, one collection, Back onto it). Needs ffmpeg on PATH. On the C1: pending.
