# The Catodi app

`apps/app`: Expo on react-native-tvos, one project for phone, tablet, web and Android TV (architecture §13). Builders:
W0.7 (shell), W1.8 (M1 screens), W2.8 (library), W3.7 (player, admin Playback). Behaviour of every sign-in surface is [docs/specs/auth.md](../../docs/specs/auth.md);
UI rules are [docs/design/ui-rules.md](../../docs/design/ui-rules.md). Every call goes through `packages/client`
(`src/api.ts`), every string through `packages/i18n`.

## Screens (M1)

| Route | Who | Does |
|---|---|---|
| `/connect` | native, no server yet | One field: paste an invite, recovery, setup or TV link (the link carries the address), or type the address like a website, no scheme or port (D28). A server the quiet network sweep finds shows as one option under it, "Server found: <name>" with its address. The server is remembered. |
| `/setup` | first run | The setup code from the link's fragment (or typed), then name, password, language and the libraries in the shared picker (`src/picker.ts`, `src/picker-ui.tsx`): the server's suggestions ticked and named in the person's words ("Filme · Deutsch" = `movies-nas/de` + `movies-one18T/de`), every other free folder unticked under its path below `/media`; names are editable and a clash is shown before sending. The cat welcomes. |
| `/join` | anyone with an invite | What the invite joins, then name, language, optional password; signs this device in. |
| `/sign-in` | signed out | Name and password unless the mode is `blocked`; the proxy button when proxy SSO is on (web: one quiet `POST /auth/proxy` on load unless the person signed out on this browser; native: system browser plus PKCE code exchange); forgot password when mail is set up; "Sign in with a code from another device" shows a code and QR a signed-in device approves (on a TV that code is the sign-in). |
| `/recover` | anyone with a recovery link | Signs this device in, optionally with a new password. |
| `/` | signed in | Home (`/screens/home`, README "Home rhythm", W7b.2): the hero, the chips (in the top bar from 1024), then sections, each row its own shape: Für dich (Continue watching, 16:9, a click plays from where it stopped; its menu has Start over; the arrivals of my requests as one panel), Neu in der Mediathek (posters split by Heute · Diese Woche · Früher), Entdecken (genre tiles in fixed colours opening Browse filtered, the top 10 with outlined ranks, two genres in depth with their panel; Für heute Abend and the top 10 are rows Settings → Startseite moves or switches off), Sammlungen (one row of box sets) and Mehr (Wünsche, sign in a TV, profiles, settings). No Filme or Serien rows. Card menus (⋯, right-click, long press): My list, mark watched, and "Zur Serie" on continue cards. The cat with the welcome when nothing is there (admins get a way to the libraries). |
| `/browse/movie`, `/browse/series` | signed in | `/screens/browse`: chips, genre, sort (newest added, name, year, IMDb rating), genre, order and filters in the URL, a grid of cards. On the web and phones the grid has its full height from the start and only the rows near the screen are drawn and loaded (`rowsNear`, 60 cards a request), so scrolling has no end button; more than 60 titles by name also have their letters (`LetterColumn` beside the grid, on phones and tablets the slim `LetterRail` once the list has reached the top): a tap or a drag lands there at once, and it scrolls up from there. A TV adds 60 cards per "Show more" and has no letters yet. |
| `/title/<ti>` | signed in | `/screens/title` (boards DeskFilm, PhoneFilm, DeskSeries, PhoneSeries): the backdrop under the title pages' strong veil (text never on the bare picture), from 768 the top bar with Back, search and the avatar instead of the brand and tabs; poster (from 768), title, facts line (no original title), one amber play button (a movie's resume point from `/me/play-states`, with "Start over" and the time left; a series' next-up episode from `/me/next-up`, else the season's first on disk; under it "Plays in Deutsch" when the LanguageTable has two or more rows here, the row Play starts, as the TV's C1-11), My list (one width for both labels), Download (with the download flag, on every device but a TV; a browser keeps the files in OPFS, VAPP-30), Share (movies) and "More" (mark watched or not watched, Add to, request again, report, Copy link (not on a TV: ATV-22a), admins: identify, refresh); Add to, request again and report open as sheets (a report: tap what is wrong, an optional note, Send); on phone the play button across the width, the time left, one quiet line ("Plays in Deutsch", the Quality pick) and a row of plain icons with short labels (My list, Start over, Share, Download) under it; the overview and "Teil der Sammlung „…“"; under the overline "Audio" the LanguageTable (picked: the tapped row, else the one Play starts, the screen's `defaults`, `shownRow`; a movie's copies and editions with their facts, a series' coverage; a dashed row per language a target serves, which opens the request panel; "Request the rest" for a partial series language; "progress is shared across languages"; under the overline "Subtitles" the copy's subtitle languages as read-only chips smaller than the Audio rows (`@catodi/lang/streams` `subtitleRow`, the TV's too: the screen's languages first, six and then "+N"; "None" as text), no longer in the copy rows' detail; when the copy shown has two or more present files a second LanguageTable under "Version": Automatic, then each file by what differs (`@catodi/lang/streams` `versionOptions`, the TV's too), the pick stored with `PUT /api/v1/me/titles/{ti}/version` and sent with its copy as `version` to the player, which starts with `versionId` and says so when the server fell back (`versionDropped`); under it the file Play opens below the media root, `folder` and `path`, admins only (C1-8)); a series' season tabs and episode rows (a click plays the episode, as the owner kept it (VAPP-37); with a pointer its still shows a play mark on hover or focus; next up, missing faded; a ⋯ menu with "Als gesehen markieren", "Staffel bis hier" and "Über diese Folge": the whole description in a sheet, from `listSeasonItems`, as the row shows three lines (phone: two) of the screen's first 200 characters; a missing episode's row opens that menu; a season over 60 loads the rest from `listSeasonItems`); the cast (photos or initials, as many as fit, "Alle N zeigen"; not links until a person page exists), the collection's box set (phone: a row); the TMDB and IMDb notices. Loading: the backdrop and skeletons where the head will be. Gone: a not-found page. |
| `/search` | signed in | One box (debounced), within the chips; "N results in other languages" searches without them. For people who may request, while a target is enabled, the row "Not in the library" follows (`/requests/search`, TMDB; `RequestableRow`): a card opens `/discover/<subject>`, where it is requested. The library's hits then show two rows and "Show all N", so that row is never far down. |
| `/discover/<subject>` | signed in | A title the library lacks (`tmdb-movie-603`, `subjectPath`; `/screens/subject`), in the title page's frame (`src/titleframe.tsx`: backdrop and veil, bar with Back, poster, head, loading). Name, original name when it differs, tagline, facts (kind, year, length or seasons, certification, the IMDb rating, else TMDB's called TMDB), the dates line (`datesLine` in `src/subject.ts`), then the request where Play would be ("Requests" below) and Trailer: YouTube outside the app, on Android TV its YouTube app, hidden on Apple TV. Overview, genre and tag chips (eight tags, then "Show all N") that open `/discover` filtered, cast and crew to `/person/<id>` (`tmdb-<n>` too), "More like this". The library has it: replaced by `/title/<ti>`. Unknown or not for this profile: a not-found page. `openDiscover` (`src/open-subject.ts`) opens a card on the right one of the two pages. |
| `/discover` | signed in | Discover (`/screens/discover`): poster rows of what is new, out at home, in cinemas and to come, my requests in short, and with `?type=` a filtered list. See [Discover](#discover). |
| `/profiles` | signed in | The picker; shown first after a sign-in when the person has several profiles. A PIN is asked when set. |
| `/approve-tv` | signed in | Scan the waiting device's QR (native, ui-core `QrScan`) or type its 8 digits (a TV, a phone or a browser), see "Sign in *TV* (*platform*) as *you*?", approve or refuse. |
| `/approve/<ap>` | the token's owner | Tier 2 approval page: the server's summary and the agent's name, approve or refuse; a link meant for a person is shown once after Approve. |
| `/settings` | signed in | Name, recovery e-mail, language, the profile's languages (offered: its own, the household's library languages from the chips list, then the five app languages; APP-36), password (when the mode allows it), own devices, own problem reports, licences, sign out. Two-step sign-in, share links and agents are only on their own pages (VAPP-23): the desktop sidebar lists them, and on a phone this page links every settings page the sidebar lists. |
| `/settings/agents` | signed in | The consent page: make an agent token (scopes capped by role, `admin.write` and `admin.secrets` unticked and in red, at most 90 days with them), shown once; list and revoke own tokens. |
| `/settings/secrets/<key>` | admin | The secret page: set or clear one secret setting; never shows the value. |
| `/admin` | admin | People (on a phone two lines each: the name, then role and last seen), invites (link and QR shown once, revoke), adding a person by proxy e-mail when proxy SSO is on. |
| `/admin/users/<us>` | admin | Role, flags, disable, recovery link (shown once), devices, delete (asks again). |
| `/admin/sign-in` | admin | Password mode and proxy SSO (trusted addresses, header); the secret goes to the secret page. |
| `/admin/devices`, `/admin/agents` | admin | Everyone's devices and agent tokens, each revocable. |
| `/admin/libraries` | admin | Each library with its folders (below `/media`) and its running or last scan (polled while it runs, with its progress), Scan now, and its duplicates, and Tidy names for all its files. Add library opens the setup picker (also the empty state's button); Change edits name, content language and folders; Remove asks once and never touches files. |
| `/admin/duplicates/<lb>` | admin | Pairs by class (same file twice, two encodes, same file on two titles); keep both dismisses the pair, Delete moves one of the files to the trash. |
| `/admin/files/<ti>` | admin | "Manage files" of a title's More menu: where its files lie by library, a season picked, 100 rows at a time; Tidy names, Rename folder, Move and Delete for what is shown, or for one file from its menu (all off where the library folder is read-only, which the page explains). Every change opens one sheet (`src/file-change.tsx`): the name or place where one is needed, the plan file by file, then its progress; it goes on when closed, and the page shows what is under way with Stop ([cleanup](../../products/video/cleanup/spec.md)). |
| `/admin/trash` | admin | Deleted files by title, the next one to go for good first; Restore and Delete for good, both ask with the same sheet. |
| `/admin/identify`, `/admin/identify/<ti>` | admin | Titles known by file name only; TMDB candidates for the parsed name and year or a typed one; the pick is locked and every cached screen reloads. |
| `/play/<it>` | signed in | The player (below). `?copy=` opens that copy, `?lang=` the copy in the language picked on the title screen; the title screen sends them only for a language row the person tapped, with `pick=chosen`, and the start then sends `copyPick: "chosen"` (the server remembers the language, video.state "Copy picks"; `rowParams`, `pickedCopy`). Untapped, nothing goes and the server's default copy (the remembered language first) plays; the error screen's other copy is `?copy=…&pick=once` (its own language, this playback only). Later sessions of the same playback (a broken stream, an expired session, a cast) send `once` for a picked copy, and nothing after an in-session sound switch (`keptPick`). |
| `/admin/playback` | admin | Now playing (refreshed every 10 s; stop asks again), problem reports that are not solved, newest first (the same person, file and error once, with a count), or the solved ones. |
| `/admin/jobs` | admin | Tasks in parts (`splitJobs`, packages/account): what runs (Cancel), what comes up with its time and Run now (or how many are in line), and how each kind ended last, failures first. Refreshed every 10 s. |
| `/admin/reports/<rp>` | admin | One report: who, device, decision and reasons, worker, each ffmpeg attempt's argv and stderr tail (redacted by the server), player errors; mark as solved with what was done (the same problem again with it). |
| `/downloads` | signed in, or offline with downloads | This device's downloads (play, remove) and the ones the server still prepares (queued, preparing with progress, failed with the reason, cancel or retry). Without the server the app opens here. `?dl=` is one download's page (from its saved screens) and the offline player (products/video/downloads/spec.md "The app"). |
| `/admin/workers` | admin | Transcode workers waiting to join (name and code; approve when the code matches the worker's log) and the ones that joined (`workerRows`, `src/admin.ts`): Working or Offline (working first), a name in words (where it runs and its graphics chip, never a container's ID), the last self-test with the cases that went other than expected, and revoke (asks again; not the same-host worker). |
| `/admin/health` | admin | Counts with one action each, the files behind them (Forget takes a missing file's entry out, or all of them), free space, libraries and request targets ([health](../../products/video/health/spec.md)). |
| `/admin/backups` | admin | Back up now, how often and how many to keep, and each backup with what it is for and the commands to restore it. |

`src/route.ts` decides where a page belongs (connect, setup, sign-in, picker, or away from the sign-in pages); the
root layout covers the screens while it loads or when the server does not answer. The UI follows the signed-in
person's language, else the device's.

## Person page and quick search (W8.7)

- **Person** (`/person/{pe}`, boards DeskPerson, PhonePerson; `app/person/[pe].tsx`, words in `src/person.ts`): photo
  or initials, what they are known for, the life line and how many of their titles the library has, the bio (folds
  after 320 characters), "Alle N abspielen" (plays them all, newest first, through the player's queue) and Teilen (copies the
  link, or the system share sheet). "In deiner Mediathek": cards with the role ("als Giulia", "Regie"), chips
  Alle · Filme · Serien when both kinds are there. "Nicht in der Mediathek": TMDB's credits, each opening its details page, with
  Wünschen for people who may request (cards on desktop, a list on phone). Reads `GET /api/v1/people/{pe}`.
- **Quick search** (board DeskQuick; `src/quick.ts`, `src/quick-ui.tsx`), desktop web from 768 only, never on TV,
  phones or in the player: `/` or Cmd/Ctrl + K opens the palette: recently watched (Home's `continue`), recent
  searches (kept in this browser, five), and with a query the titles (`/api/v1/search`, every language), people
  (`/api/v1/people?q=`) and matching pages, last the search page with the query. ↑ ↓ pick, Enter opens, Cmd/Ctrl + Enter opens a new tab, Esc closes and
  focus goes back. `?` shows the shortcut sheet; `g h|f|s|l|w` jump to Home, Films, Series, My list, Wünsche; `m` and
  `p` belong to the page (`usePageKeys`; the person page plays with `p`); Esc goes back. Single keys only when no
  field has focus and no menu or dialog is open.

## Discover

`app/discover/index.tsx`, parts in `src/discover-ui.tsx`, rules in `src/discover.ts`. A title's own page is
`/title/<ti>` in the library, else `/discover/<subject>` (`src/open-subject.ts`).

- **Rows** (`getDiscoverScreen`): each a ContentRow of posters. Under a card: the score (★ is IMDb's, TMDB's is named
  "TMDB 7.3") and the date in the rows about a date (New in Catodi, at home, in cinemas, coming soon), else the year;
  new episodes say how many. A date half a year away or more shows as its year. A badge marks what the library has and
  what I asked for; a missing first language has its own line. "See all" opens the list behind the row (`rowList`);
  the library's own two rows and Trending, which mixes the types, have none.
- **Nothing to explore** (`types` empty: a kids profile, no request target, no TMDB): only the library's rows, no type
  switch, no filters; a link to a list shows the rows.
- **Search to request** (`?q=`; for people who may request, while there is something to explore): the field under the
  title finds films and series the library lacks (`/requests/search`, TMDB, up to 40 hits; `useRequestable`, the same as
  Search's "Not in the library"), as a grid in place of the rows or the list; a card opens its page, where it is
  requested. What the library has is only counted: "Already in the library: N" leads to Search with the same words.
- **My requests:** one panel under the head: three (a phone: one) with their state, those under way first and no
  cancelled ones, each a link to its title, and "See all". The rows wait for it, so they never move under a finger.
- **The list** is the same page with the server's filter names in the URL (`type, when, out, score, genre, tag,
  original, hideOwned, sort`, plus `tagName`, the tags' names, as the server has no lookup by id), so a reload, Back and
  links from a title's page keep it. Unknown values are dropped. From the rows a list is a push (Back finds the rows);
  changes in the list replace. The switch "All · Movies · Shows · Anime" leads between them.
- **Filters:** Browse's panel frame (`FilterSheet`; head and foot stay in sight): type, release date, IMDb rating,
  genres; "More filters" has availability (in cinemas only for films), tags with a search, original language and "Hide
  what I have". What can never match is dropped and not offered (`tidy`): no rating, "Best score" or past dates with
  Coming soon, no original language with anime. A focused tag search moves to the panel's top, so its results show. Over
  the rows the panel fills a draft that opens as a list when it closes. Another type drops genres of
  the other kind. Tag chips move only with a new search, so the remote keeps its place.
- **Loading:** two screens of cards at once, and more on scrolling down. The server may answer few or no titles with a
  cursor: the list asks at most 6 pages per visit or scroll (`loadsOn`), then "Show more" goes on. Nothing found: the
  cat with "Clear filters". A failed page stops the loading.
- Home's "Trending" row (off by default; also in Settings → Home) is the `trending` row of the same answer, asked only
  when the row is on; Settings hides it while nothing can be explored.
- **Navigation:** Discover is the fourth tab on phones, where Lists is in the profile menu; from 768 and on a TV the top
  bar has both. Without an enabled target for films or series, and for a kids profile, it would only repeat Home: no tab
  and no "See all" on Home (`useExplores`, `tabsFor`); its address still opens.

## Requests (M4, W4.4)

Logic in `src/requests.ts`, queries and shared parts in `src/requests-ui.tsx`; core/requests spec §9. No push (D6):
open screens poll every 30 s.

- **Request button** only where an enabled target of the kind serves the language (none: no button). On a title
  page the dashed language (or a series' missing episodes in it) gets "Request in …" / "Request the rest in …".
  Kids profiles and people without the request flag never see one. One button per title, whatever the languages:
  a film in its one offered language (no 4K question) is requested with that tap on a title page and in request
  search; on the person page the button always opens the sheet, so
  nothing downloads by a stray tap (owner, 13 Dec 2026); anything with a choice opens the
  **request sheet** (a Dialog for the choices only: the language, the profile's first; a series' scope: every
  season, one season or single episodes where the target takes them; HD or 4K where asked; then Request, which
  stays in reach under the scrolling part). Seasons are one scrolling row of tabs, and a season of more than 50
  episodes shows its chips in parts of 50 (`episodeParts`). What a missing title is shows on its details page
  (`/discover/<subject>`): the hits of request search, "Nicht in der Mediathek", a collection's missing films and a
  list's wanted titles open it, with or without the request right.
- **On the details page** (`SubjectActions`): my requests for the title that are under way (else the last one, when it
  failed or was declined) with their state, and Cancel while one waits, for managers later too (`mayCancel`). Under
  them one amber button for what can still be asked for (`subjectRequests`): "Request", "Request in …" for the one
  language left, "Request more" next to a request for some seasons, "Send again" (`/retry`, while `canRetry`) for one that found nothing or a
  failed one, which the server still counts as active. A series of one season is requested at once where the target takes
  no single episodes. A press within a second of a request does not cancel it. Not `requestable`: no button.
- **Request again** (always possible for what the library has): "More" on a title page and an
  episode's ⋯ menu open a small panel: what is wrong ("broken", and "better quality (4K)" only where the language's
  target has a 4K profile), an optional note, for a series every season or the one shown (an episode: that one, where
  the target takes episodes). It starts with the language where there is a choice (`againLangs`: the one shown, then
  every other with a target); one the library lacks is asked for as a new request, with HD or 4K instead of what is
  wrong. A plain request answered `request.already-available` offers the same panel. Request
  rows say "Asked again: …", and a broken one on its way adds that the download app replaces only with a better release.
- **`/requests`**: find a film or series outside the library (TMDB through the server), request it, and my requests
  with status and phase ("Downloading · 40 %", "Declined: reason"); pending ones can be cancelled. Without an enabled
  target it says that requests are not set up, with the way to add one for an admin and whom to ask for the others.
- **`/requests/queue`** (managers): pending to approve or decline with a reason, failed to retry or cancel, what is on
  its way. The managers' badge ("Requests · 2 waiting") is on the top bar, the profile menu and the queue tab.
- **Arrivals**: one Home panel with my requests that turned available in the last 14 days (the home route's `arrivals`).
- **Admin → Requests**: the targets with health, API key set or not, the webhook address and a test; the API key is
  typed on `/admin/requests/targets/{tg}/secret` only. Adding and changing targets is MCP (`request_targets_manage`).

## Player (M3)

The title screen has Play for each copy of a movie in the picked language and for each episode on disk.
`/play/<it>` reads the player screen; it starts at `start` (the title page's
Play and Start over), else at the resume point, and never asks (owner, 26 Dec 2026). It opens a playback session with this device's profile
(`src/probe.ts`): the web asks the browser (`canPlayType`, `MediaSource.isTypeSupported`, `dynamic-range`); Android asks
its decoders (modules/catodi-keys `codecs`, `MediaCodecList`, ATV-11): per codec the one decoder that takes the most
(4K and 1080p at 24 fps, its profiles, its highest level), HEVC HDR10 and HLG only with a decoder naming the HDR10
profile and a screen that shows them (else the server tone-maps), AC3 and E-AC3 only with a decoder or HDMI
passthrough (`AudioTrack.isDirectPlaybackSupported`); a build without the module sends the vendor format pages'
profile. An iPhone, iPad or Apple TV asks
itself (modules/catodi-keys `decodes`): each H.264 and HEVC level by `AVURLAsset.isPlayableExtendedMIMEType`, HEVC
only with a hardware decoder (`VTIsHardwareDecodeSupported`), 4K only from level 5.0 and a screen longer than 2048 px
(an A10 iPad gets 1080p: it refuses HEVC L153, Mayday; an Apple TV goes by the level alone, its screen is the HDMI
output), the audio codecs it admits, and HDR and Dolby Vision only when `AVPlayer.eligibleForHDRPlayback` says so,
else AVPlayer drops the PQ stream and the server must tone-map. The Apple TV HD admits H.264 only up to level 4.2
and refuses a playlist that declares more (-11848, CoreMedia -15517), so such a file is converted for it. The
server applies the quirks and decides.

- **Picture** (`src/Video.tsx`, `src/Video.web.tsx`): web is a plain `<video>`; HLS goes through hls.js over MSE
  (its own chunk, loaded only then) everywhere but Safari, which plays it natively (AirPlay). W8.3: Chrome's own HLS
  fed a 503 to its demuxer and read each segment in several range requests; hls.js retries a 503 or a slow segment
  with backoff (`hlsConfig`). A fatal error reloads at the position up to four times (1, 2, 4, 8 s, spinner
  meanwhile) before the error screen (`recovery`); back from a hidden tab the player seeks to where it is so Chrome
  decodes the picture again (`refreshOnShow`). The audio offset per title is kept on the device (`audioOffsets`)
  and sent with every session start. Android, Android TV and iOS use
  expo-video (ExoPlayer, AVPlayer) without native controls. AirPlay (D9): iOS shows the system AirPlay button,
  Safari its playback-target picker. AirPlay belongs to the AVPlayer that holds it, so every play screen uses one
  native player (`onePlayer`): the next episode, a fallback stream and the offline player swap its item; left alone it
  pauses and drops its item (Now Playing and the lock screen never offer a session the server already ended; the
  player and its AirPlay route stay) and goes 30 s later unless a play screen opened again. A screen being drawn
  restarts those 30 s, so it never gets a player freed before it takes it. The report notes the route (`route` events:
  `external` for AirPlay, `local`). Web Chromecast waits for M5. On a phone or tablet the video plays on as sound
  (or on the AirPlay TV) with the screen locked or the app in the background, with the system's now-playing card
  (name, episode line, backdrop) and its controls; the heartbeats go on, so the position is saved. A TV stops on Home.
  Picture in picture on phones, tablets and the web (More menu, key P); leaving the app mid-play on iOS or Android
  12+ goes on in picture in picture instead of sound only (paused, the app just goes). Android draws no controls in
  the small window. Not on a TV. A phone (short side under 600 points) stays upright while the player loads and turns to
  landscape once the picture plays (and its page has slid in: iOS drops a push that a turn interrupts), and back to free rotation on close;
  tablets keep free rotation. Phones and tablets play full screen
  (`useFullscreen`): Android hides both system bars (a swipe from the edge shows them for a moment) and draws under
  the camera cutout, again after a rotation, picture in picture and a return from the background; iOS hides the
  status bar and fades the home indicator. Both come back when the player closes.
  The web has one `<video>` for every player too (`src/web-video.ts`): Safari plays sound only on an element a press
  has reached, and a stream takes longer to load than a press counts, so with an element per player the next episode
  and every stream opened again by itself stood still at a picture. Each press on the page reaches the element while
  it is empty (`unlockOnPress`, from the app's start: Play on a title page counts). A start that is refused all the
  same (a page loaded at the player's address) shows Play in the picture's middle and leaves a report with the error
  `play.blocked`.
  In a browser the Full screen button (key F, a double click) puts the whole page full screen. Safari on an iPhone
  cannot do that for a page, only for a video: there the button opens the iPhone's own player (`VideoHandle.fullscreen`),
  with the subtitles handed over as a text track; Done comes back here, paused.
- **Controls**: play/pause, back 10 s, forward 30 s, a position bar (drag or tap; trickplay sprites under the finger
  when the version has them), time, sound and subtitle menus, next episode, "Why it plays this way" (mode and the
  reasons in plain words), "Report a problem". They hide after 4 s of playing untouched; a tap shows them. On TV
  every control is a D-pad button; with the controls hidden OK plays or pauses, left and right (a swipe on the Siri
  Remote) seek 10 s and show them, up and down show them (`tvKey`; the TV bar has no ±10 s buttons, owner 6 Dec).
  A row of presses is one seek once it settles (700 ms, `seekRow` as tv-web's, C1-1), counted from where the last
  seek went until the picture plays past it; any other key makes the row's seek first.
- **Touch gestures** (phone, tablet, web on touch; `src/gestures.ts`, `src/touch-picture.tsx`; TV and the mouse keep
  their presses): a tap (acting after 0.3 s, unless a second follows) closes an open menu, else hides showing controls
  (paused too) or brings them; a double tap on the left or right half jumps 10 s with a ripple, and more taps there within 0.8 s chain (+20, +30 …); a hold plays
  at 2× while held ("2×" badge); a vertical drag on the left third sets the brightness (phones and tablets, through
  `modules/catodi-keys`, given back on leaving), on the right third the player's volume (the web only where the
  browser lets a page set it, not iOS Safari); a swipe down in the middle third closes the player (a drag that starts in the top or bottom 32 dp is the system's, pulling the hidden bars, and does nothing here); pinch out fills
  the screen (crops the edges), pinch in fits, kept for the app's session; the lock button in the head makes every
  touch only offer "Unlock?".
- **Keyboard**: the web player's keys (`playerKey`: Space/K, arrows, M, F, C, `,`/`.`, PgUp/PgDn, Shift + N for the next episode, P, `?`). A phone or
  tablet with a hardware keyboard (an iPad's, a Bluetooth one, Android) gets the same through the local module
  `modules/catodi-keys` (`src/keys.tsx`: an invisible view holds the focus while no menu is open), all but volume,
  mute, fullscreen and picture in picture (`nativeKey`), and a press shows the controls. Not on a TV.
- **Tracks**: a switch posts to `…/tracks` at the current position; a new `url` reloads the stream there (sound,
  image subtitles burned in), else only the subtitle changes. Text subtitles are WebVTT drawn by the player
  (`src/vtt.ts`), the same on every platform. Direct play of a multi-track file picks the track itself where the
  platform can (Safari `audioTracks`, expo-video).
- **Heartbeat** every `heartbeatS`: position, pause, buffering and the player events since the last one (play,
  pause, seek, stall, track, error, ended; at most 50). An error goes with its native domain and code
  (`errorBody`: `MediaError`, `hls.js`, or the native player's as the patched expo-video writes them). Every start's
  device profile names the app's version and exact build (`appBuild`: modules/catodi-keys `build()`, the number
  TestFlight or the store shows; on the web the bundle's commit), so a playback report never needs to ask. `stop:
  "admin"` closes the player with "An admin stopped
  this playback". Leaving the player ends the session. A broken or stalled stream opens a new session at the
  position after 1, 3 and 8 s; the three tries are spent until playback moved 30 s on (`retryBudget`, W14.10).
  A server that cannot be reached (`unreachable`) spends none of them (TV-N14): asked again after 1, 2, 4, 8, then
  every 10 s for 5 minutes (on the web at once on `online`); its error screen offers no other copies. A heartbeat's
  `subtitles` fill text subtitles extracted after the start (TV-N2, PLAY-4).
  A picture that stands still for 25 s while it should play counts as stalled (`stallWatch`), on the web and in the
  native player: only once the stream has played, so a slow start stays the server's to answer, and never while
  paused. Paused means nobody wants it to play (the patched expo-video's `wantsToPlay`: ExoPlayer's `playWhenReady`,
  AVPlayer's `timeControlStatus`), whoever paused it; `isPlaying` is false while it buffers too. A pause ends an
  open stall in the report (`stateEvents`), and Play/Pause during a wait does what its icon says: a stream that becomes ready follows the last
  press since it began to load (`viewerIntent`), else it plays unless it is held.
  Safari's own HLS asks for nothing more, without an error, once a segment's connection broke off right after a jump:
  after 10 s without movement the web player loads the same stream once more at the position (the session and its
  conversion go on); the 25 s watch stays behind it.
  Safari on a Mac whose screen setup cannot show HDR hangs on an HDR playlist without an error, though it says
  `dynamic-range: high`: 10 s with metadata but no picture (`hdrHang`) count as the error `hdr.hang`, and every start
  until the page is loaded again asks for SDR (`sdrOnly`), so the server tone-maps.
  `playback.interrupted` (the conversion's worker restarted or went away) is one too: the player goes on by itself
  from the same budget; only `playback.failed` (the file) shows the error at once.
  "Before the first frame" below is about the stream that failed, not the playback: a stream has shown a picture once
  the player really plays it (`nativeState`), not when it is ready and told to.
  Only a format refusal steps a playback down (`refused`): `media.3`/`media.4` and hls.js refusing the codecs on
  the web, AVFoundation/CoreMedia format and decode codes on iOS ("Cannot Open" is -11828), ExoPlayer 4xxx on
  Android, or its parser crashing on the stream (code 2000 with "Unexpected …Exception"). Network and session errors (hls.js load errors, NSURLErrorDomain, ExoPlayer's other 2xxx, stalls) and a native
  error without a code keep the usual retries and never downgrade the playback (except a transcode, below). A refusal on a file played directly
  after it began streams every later start of that playback: it names no containers (PLAY-6, `startProfile`, the
  TV's twin). A refusal before the first frame of a file or copied stream (AVPlayer refusing a playlist on load)
  converts instead: every later start sends `loadFailed`, so the server transcodes (reason `load-failed`) and never
  hands out the same stream again. A transcode that fails before its first frame for any reason but the network
  (`network`: MEDIA_ERR_NETWORK, hls.js load errors, NSURLErrorDomain, CoreMedia's HTTP codes, ExoPlayer's other 2xxx),
  with or without a native code (an A10 iPad's bare "Cannot Open" on HEVC 4K), asks once more for the safest
  conversion: H.264 up to 1080p with AAC; after that the usual retries (`fallbackAfter`). A codec ExoPlayer's
  renderer failed on (`refusedCodec`: "MediaCodecAudioRenderer error … audio/ac3") is left out of the profile of every
  later start of that playback, so the server converts it (ATV-15; never H.264 or AAC). An end the player reports more
  than a minute before the item's (`endedEarly`, ATV-12) is no end: it is reported and recovered as the error
  `player.ended`, a refusal. A Quality or sound switch while paused stays paused (ATV-10). The player error's text
  carries the native domain and code, the CoreMedia code under it and AVPlayer's last error-log entry (patched
  expo-video, built from source: package.json `expo.autolinking.buildFromSource`, else Expo links its precompiled
  module without the patch; `tools/patch-check.ts` fails on that), so the report says why.
- **End**: the account's playback settings (W14.2, Settings → Playback, the TV's twin; shared logic in
  `@catodi/client/playback`): at an intro, recap or credits marker a button, an automatic skip (once; a seek back
  in is the person's own) or nothing, "auto except episode 1" by the episode's number; the up-next card at the
  credits (else 25 s before the end) counts down the setting's seconds (off: it waits for a press); after the
  setting's number of episodes in a row without a tap, click, pointer move or key, "Schaust du noch?" waits for
  an answer instead of starting the next. Without a next item the player goes back. Leaving the player refreshes
  the screens (Home's Continue watching, the title page) once the session's end saved the position (APP-9).
- **Play queue** (APP-4): `?queue=ti_a,ti_b` carries the titles that follow. After the item: its next episode
  (the queue waits behind the series), else the queue's first title with something to play (`playTarget`: a film's
  first copy, a series' next-up), with the same card ("Als Nächstes"), countdown and still-watching rule. A
  collection's "Alle der Reihe nach" and "Weiter mit Teil N" queue the parts after it; a person's "Alle abspielen"
  the titles in the list's order. What follows on (the countdown, Next, still watching's go on) starts at its resume
  point (owner 13 Dec, ATV-21) and carries this playback's Quality pick (owner, 13 Dec).
- **Errors**: a refused session shows the server's reasons in plain words; a player error is sent with a heartbeat
  (it keeps the report) and shows Try again, Report a problem and Back. "Your admin already sees the error." shows only
  when a report reached the server (an accepted error heartbeat, or a refusal the server keeps a report of:
  `reportKeptBy` in packages/client/playback, the same on tv-web); otherwise "Try again in a moment.". The report takes an optional note and
  says which admins got it. The cat never appears in the player (principle 8).

### The design (W6.3: boards DeskPlayer, PhonePlayer, TvPlayer)

- **Layout** (`playerLayout` in `src/player.ts`): `compact` below 768 wide or 500 high (phones either way): back,
  title and sound, subtitles and More (why it plays this way, report) up top as icons, back 10 s, a big cream
  play/pause and forward 30 s in the middle, the Scrubber with elapsed and remaining time below, then the bar: Sound,
  Subtitles, Next episode, Episodes, Quality, More and (web) full screen, all icons; Sound and Subtitles show their
  words when each has 150 px for them. Menus are bottom sheets. `wide` (desktop, TV builds): back with its word, the title and its line (season and episode, the copy's
  language), full screen; at the foot the Scrubber, then play/pause, ±10 s (not on TV builds: the remote's left and
  right seek, owner 6 Dec), the time in mono, Sound, Subtitles,
  Next episode, Episodes, More (why it plays this way, report, picture in picture) and full screen; menus float above the right end (TV: a right-side panel). A slot for
  the cast button (W6.12) sits before Sound. The amber is the Scrubber and the one primary button; play/pause is cream.
- **Quality badge (owner, 7 Dec):** in both layouts (TV builds too) a bar button before More shows the picture that
  plays now as 4K, FHD, HD or SD (`resolutionBadge` in `@catodi/lang/streams`, from the session's picture size, so it
  follows a step-down), as tv-web's; its name for screen readers is "Quality: Full HD". A tap opens the Quality menu.
  Before the first frame it says the quality asked for, or "Auto"; playing without a picture size it says the cap in
  force, or "Auto" (`qualityBadge` in `@catodi/lang/streams`). There is no gear (owner, 7 Dec): the badge is always
  text and the button grows to fit it. It is the only way into Quality: the More
  menu has no Quality row any more. The Quality menu's rows are Auto ("Auto (FHD)" naming what it picked), the file's
  own class as "Original (FHD)" only when the file plays untouched, and the steps as badges (4K, FHD, HD, SD;
  `playerRes*`): a converted file's own class is a step too ("4K") when the device decodes that class (owner,
  7 Dec), the same names as the pickers before the picture. A pick while playing is the device's kept Quality choice (`qualityPref`, W12.0).
- **Menus** are the ui-core Menu (`menuitemradio` rows, "Deutsch, AC3 · 6 ch"), with "Gemerkt für <title>." under
  the sound and subtitle choices (track memory is per title; a guest has none). An opened menu takes the focus on its
  chosen row (one with a filter field on the field, with a mouse only, and ↓ goes on to the list); Escape or a tap on
  the picture closes it. They are as tall as the page lets them be over the bar. The Scrubber takes ←/→ (10 s) and Shift (60 s).
- **Skip** (`activeMarker`): while the position is inside a marker of the session (intro, recap, credits, preview;
  W6.11 makes them) a glass "Skip intro" button sits bottom right, even with the controls hidden, until 2 s before
  the marker's end. No markers, no button. "Skip credits" starts the next episode when one follows (`skipsToNext`); a
  film's and the last episode's jump past the credits. With the controls up it stands above them, however many rows
  the bar takes.
- **From the start** (`offersStart`): a playback that resumed offers it for its first 30 s whenever the controls show:
  in the bar after the time, on an upright phone under the bar, sideways where Skip sits (Skip goes first). It plays
  from 0 and the controls go, so a TV's remote is back on the picture.
- **Next episode**: a card with the still, "S1 · E2", the name and length, "Play in 10 s" (amber, filling as it
  counts down; "Next episode" when autoplay is off) and "Watch the credits".

### The fix round (W8.4: README "Build defaults" 3–7 and 11)

- **Track menus** (`trackGroups`, `forcedIn` in `src/player.ts`): the profile's languages first in its order (from
  `GET /api/v1/profiles`; subtitles: its subtitle languages, then its sound ones), then "Weitere Sprachen" A–Z,
  unknown last; sound tracks whose title says commentary last under "Kommentare". A row is the language's name with
  codec, channels and the track title as its detail ("Originalsprache" first on the title's original language);
  signs only and SDH are a second line under the language, never groups of their own. Subtitles start with "Aus",
  which says "Schilder auf Deutsch werden immer gezeigt." when a forced track in the playing sound's language exists.
  Under them "In another file" lists the copy's other files' subtitles this file lacks (`otherFileSubtitles` in
  `@catodi/client/playback`, PLAY-11; not for a guest); a pick starts a new session on that file at the position (it
  may convert), and every later start of the playback keeps that file. The Subtitles button shows when either exists.
  ui-core's Menu: `glass-layer`, as tall as the page has room for, sticky heads, a fade where more follow, a filter field ("Sprache suchen") from 12
  rows; on TV builds seven rows and no filter.
- **Audio offset**: under the sound choices a −/+ Stepper (50 ms, long press repeats, ±2000 ms, "synchron" at 0,
  "Zurücksetzen" when not 0). A change is kept for the title on this device at once (`audioOffsets`) and sent as
  `…/tracks { audioOffsetMs }` once the steps settle (700 ms): a new stream at the position. A guest has none.
- **Scrubber**: ui-core's, so the bar thickens and the time shows over the pointer on hover, with the trickplay frame
  above it when the version has sprites (`trickFrame`); dragging shows the same. Until a sheet loaded, the time
  alone (ui-core `sheetLoader`, never an empty frame). A session that started before the sprites were made gets them
  from a heartbeat answer (`withTrickplay`).
- **Veils**: the top and bottom veils are drawn three times over a tall box, so the title line and the foot's buttons
  hold 4.5:1 over a white frame (wave 7b's contrast finding).
- **Back** sits at the app's one place (`backPlace`): on the page's left edge (desktop 48px, tablet 24px), centred in the 72px top row; a phone (also in
  landscape) 16px inside the safe area, icon only; TV the safe area.
- **Back from the player:** Play past the title page (Home's Continue and hero, a list's Play) puts the title page under the player, an
  episode's show on its season (`playOverTitle`), with `from=title`: closing the player lands there, the next Back
  where Play was pressed (browser history too). A collection's or person's queue keeps its own page under it.
- **Error screen**: ui-core's PlaybackError over the last frame dimmed with the veil: the message and its reasons
  ("Another language or version may play." when one is left), Try again (primary, at the position), one button per
  other copy not refused on this device, Report a problem (opens the note sheet), Back; "Your admin already sees the
  error."; a closed Details fold-out with the code, the lines, the mode and the session id, and "Copy details" where
  the browser has a clipboard. An admin stop shows its sentence and Back only.

### Season tabs

ui-core's `Tabs` (title page, the player's episode panel, the request sheet) are one row that scrolls sideways however
many seasons there are: it opens with the shown season in view and fades out at an end where more follow; with a mouse
arrows page it; on Android TV the remote's focus scrolls it.

### Episodes in the player (PG-9) and the long-pause rewind (TV-3)

An episode's control bar has an Episodes button (`src/player-episodes.tsx`, not for a guest): a panel (the phone's
bottom sheet) with the season tabs and the title page's `EpisodeRow`s, every episode of the season (watched state,
progress, the one playing marked "Playing now", where the list opens); a tap plays another episode in place (`router.replace`, from its resume point), the one
playing closes the panel. A resume after a pause of a minute or more steps back 5 s (10 min or more: 10 s), in the
streaming and the offline player alike (`resumeRewind` in `@catodi/client/playback`; no setting); a jump made while
paused is where it goes on.

### Play on TV (products/video/remote/spec.md)

While one of the account's TVs is on, the title page's header and the player (phone: the glass bar; desktop: More)
show "Play on TV". The sheet lists the TVs; a pick plays what the Play button would (a picked film copy goes along)
and opens the remote (`/remote/[dv]`): −30/−10/+10/+30 s, play/pause, stop, the TV's position, read every second.
From the player the remote replaces it, so this device stops. The Android TV build holds the long poll itself
(`RemoteListener` in the shell) and opens `/play/[it]`.

## Household (M4)

- **Title:** the IMDb rating with its votes (and IMDb's notice), "Add to My list" / "On My list", "Add to" a
  playlist (the movie's copy, else the title), "Share with a guest" for a movie (1, 7 or 30 days, play once; the link
  and a QR code), and "Report a problem" in a title page's "More" (a sheet: a problem kind and a note). Cards show `★ 7.8`.
- **Lists** (`/lists`, a tab from 768, in the profile menu on a phone): My list first, then playlists and smart lists; a new playlist or a smart list
  from a few filters (kind, minimum rating, unwatched, sort; the form takes the focus and closes on Cancel or Escape, as "New collection" does). `/lists/<ls>`: the entries 200 at a time ("Show
  more"), Play, move up, remove; wanted titles show their name and year and open their details page. Edit beside the caption: the name, a smart
  list's rules (filter fields set elsewhere stay) and Delete.
- **Collections** (`/collections`, `/collections/<co>`; "See all" on Home's and the Lists page's row): TMDB and
  manual ones; "New collection" on top (the manage-collections flag); a manual one is named, filled from
  search and emptied again.
- **Settings:** my content reports with their state and the admin's resolution; `/settings/shares` lists my share
  links and revokes one.
- **Admin:** Health (counts per library, missing, unmatched and unreadable files), Trash (restore) and Content
  reports (resolve as fixed or won't fix, with a note).

## Sessions

Web: the session cookie of the page's own origin; the app never sees a token. Native: the token from the sign-in body
in SecureStore, sent as `Authorization: Bearer`; the server address is kept there too, and a new server forgets the
old session. Tokens from links (invite, recovery, setup code) are read once from the URL fragment and cleared from
the address bar.

## Query cache

TanStack Query (`src/query.tsx`, `src/screens.ts`). Keys start with server, person and profile, so a profile never
sees another's answers. Screen and search answers are persisted (web: localStorage; native: one file in the cache
folder via expo-file-system), at most a day old because their art URLs expire after 24-48 h; the home paints from
there and refetches after 30 s or when the app returns to the foreground (native: AppState; web: visibility).
Signing out clears the cache. The chips a person taps hold for the session and the profile; untouched, the screens
send no `lang` and the server uses the profile's. The tapped languages also come first in the request sheets
(`sheetLang`) and are offered on a title that lacks them. Exactly one tapped language that the app speaks is the
app's language too while it lasts (`chipStore.language`; owner, 29 Dec 2026): the app sends it as
`X-Catodi-Language`, so names and texts follow, and the saved language stays; a language set in Settings wins until
the next tap. In Settings, leaving one language under "Languages shown" of the profile in use saves it as the
person's language. Admin pages still use `useLoad` and are never persisted.

## Loading, errors and live refresh

- Reads (GET) fail as `timeout` after 20 s (`timed` in packages/account; the TV's long poll has none); a refetch
  keeps the shown answer (`placeholderData`, and `useLoad` keeps its data on a failed reload).
- A failed load shows `Failed` (`src/ui.tsx`): the translated message and an outline "Try again", never a stuck
  skeleton or an empty page. When nothing answered, too slowly, or a gateway sent 502-504 (`passing`), it also tries
  again every 10 s and when the browser is back online, and says so. The "Cannot reach your server" cover does the
  same (`SessionProvider`, both apps). A browser without a network counts the same: its requests fail at once
  (`networkMode: "always"`, both apps) instead of waiting behind placeholders for the network. A page of the web app
  whose code did not load (pages load on their first visit; no network, or the server was updated since) says the same
  inside the shell (`PageGuard`, both apps) and loads the app again once the server answers.
- When the server drops out while the screens show what they loaded (since its last answer a query that keeps its
  data failed that way: `droppedOut`), a small banner over the toasts says "Offline — showing what
  was loaded." and those screens' `Failed` stays away (a page that has nothing to show keeps its `Failed` and gets no
  banner); a browser that loses its network asks at once, so the banner comes straight away; the screens on show try again every 10 s and when the browser is
  back online, and the banner goes with the first answer.
- The web page loads a card's picture once it is within about one screen of the view, down the page and along its row
  (`CardImage`, packages/ui-core/content.tsx); one that failed without a network loads again when it is back. Phone and
  TV apps mount only the rows and cards near the screen (`listWindow`), so their pictures need nothing of their own.
- My list flips at once and back with the reason when refused; a device's default profile likewise. Marking watched
  lands at once too (`markWatched`): the film's state, the episode rows, the seasons' counts and the next-up it
  finished on the title page, and the Continue cards on Home, all back as they were with the reason when refused; the
  title page sends one mark at a time. A card's pressed state lights it like hover, so a tap answers in its frame.
- From the tap until the first frame the player shows the title's backdrop dimmed and "Starting…" ("Preparing the
  stream…" while the server converts); a start without an answer after 30 s is the error screen (`timeout`).
- **Quality before the picture (owner, 6 Dec; 7 Dec):** the title page has a "Quality: Auto" button beside Play (a
  tile on the phone, `src/quality-pick.tsx`). Its menu: Auto, the file's own class, then the lower classes, as the
  badge names them (4K, FHD, HD, SD; `qualityChoices` in `@catodi/lang/streams`; a series' or unknown file offers all
  four). Before a session nobody knows whether the file plays untouched, so the file's class is named plainly ("4K",
  not "Original (4K)"); classes above what this device decodes (its profile's largest H.264/HEVC/AV1 frame,
  `decodeCeiling`: 1080 on an A10 iPad) are left out. It shows the device's kept choice (`qualityPref`, read again each time the page shows, ATV-13) and a pick there is for this one playback
  only: it goes to the player (`quality` route parameter) and never changes the kept choice. While the picture loads
  the player's usual bar is up and its Quality badge (above) says the quality asked for, or "Auto"; there is no button
  in the middle of the picture. Its menu offers the same rows; a pick there is for this playback too: it drops the
  start under way (`startTurns` in `@catodi/client/playback`: a late answer's session is ended as it arrives, so no
  transcode runs on for nobody), ends a session that has no frame yet, and starts again at the same position. The
  playback's quality goes with every start of it (recoveries, a reopened session, a step-down) as
  `deviceProfile.maxHeight`; the next playback starts from the kept choice again (`playbackQuality` in `@catodi/client/playback`).
- Live refresh (`src/live.ts`, the event stream of `packages/account-ui/events.ts`): request events mark the request
  lists stale, `title.*`, `library.changed` and `collection.changed` the screens, at most one refetch per 3 s.
  `play-state.updated` (the person's own progress on another device, at most one per item per 30 s while it plays;
  never this device's own) marks the screens (Continue watching, the title page's resume point), season episode
  rows, next up and history stale.

## Native only

Coded behind platform checks, loaded lazily, with `.web` twins (`src/native-modules.web.ts`, ui-core's
`qr-scan.web.tsx`) so the web bundle leaves them out; the code using them is packages/account-ui's, shared with Catodi
Music: the device's own address for the network sweep (expo-network; Wi-Fi or Ethernet only), the camera QR scanner for approving a TV (expo-camera, ui-core
`QrScan`; the camera, a portrait screen and Wi-Fi are optional features, so a TV without them installs the app: `plugins/camera-optional.js`),
SecureStore, the proxy sign-in through the system browser with PKCE (expo-web-browser, expo-crypto, redirect
`catodi://auth`). None of them runs in the automated checks.

Android reopens the last page after it ended the app in the background (AND-12, decision 31), never after a swipe
from Recents, Back or a fresh install: the app keeps the page it shows (`last-page.json`, ui-core `useLastPage`; not
the player, whose title page comes back, nor a guest's share page), and `plugins/last-page.js` deletes it on every
start Android does not restore. Catodi Music does the same with the same plugin.

## Android TV

- **The stage (APP-10):** the TV boards are drawn for 1920 x 1080, while a 1080p Android TV runs at 320 dpi (960 dp
  wide; 213 dpi gives 1440). On a TV, ui-core scales `Dimensions` to a 1920 wide stage (so `useWindowDimensions` and
  `PixelRatio` report the stage) and `Stage` draws the root, and every `Modal` (its own window), scaled to the real
  window. tvOS and a TV at 160 dpi are already 1920 wide: no scale.
- **Focus (APP-11):** a Button with `autoFocus` (Home: the hero's Play) asks for the focus again once its frame is on
  screen, so a cold start with a saved session lands on it too; Up from the hero reaches the top bar.
- **Focus stays in the row (Android TV, 23 Dec 2026):** Left and Right do nothing where nothing sits straight across
  (`plugins/row-focus.js`): Android's own search took the nearest view of another row, e.g. the logo from a genre
  panel. `/requests` has two columns, each a focus guide, so Left and Right change the column at any height. A button
  that turns disabled under the remote (a request being sent) keeps the focus (`Focusable`). The scrubber gives its
  focus back when the controls hide, so the arrows between the buttons never seek.
- **One colour for the remote (23 Dec 2026):** an amber fill is the button OK presses, on TV nothing else is amber-filled
  (`tvLit`); cards and list rows take an amber ring. Cream is what is chosen now: the tab shown, a season, an option.
  A main button at rest is glass, brighter than the ones beside it. No text is smaller than 22px (ui-core `type`),
  pages use the whole width between the safe edges (`maxContent`), and a page opens with the remote on the shown
  item (settings menu, Discover's type, the profile in use).
- **Skip and next episode take the remote:** Skip intro or credits and the next-episode card get the focus when they
  appear over the bare picture, so one OK is enough; with the controls open the focus stays where it is.
- **Home (APP-16):** the hero runs edge to edge on the 1920 stage, and the top bar turns glass as soon as the page
  moves (a D-pad step down leaves the hero's title under it).
- **Back (phones, tablets and TVs):** Back follows the history: player → title → search hits (kept in `?q=`) → …;
  an open sheet or menu closes first. With nothing under the page (a tab switch keeps only the new tab; a deep link
  or notification opens its page alone), Android's Back and the Apple TV's Menu go to Home from every page of the
  app; on Home, the open pages (sign-in and the like) and a guest link they leave the app (`backHome`). On-screen
  Back goes back too, and only to a fixed page on a freshly opened link (`backOr`). The web matches: leaving Home
  for a tab pushes, other tab switches replace (`webTab`), and a tab opened directly gets Home under it
  (`src/home-boot.ts`).
- **Back (APP-12):** in the player, Back closes an open menu (Sound, Subtitles, Quality, More) and stays; with none
  open it leaves the player. Started without the title page under it (`from` is not `title`: a collection, a person's
  list, Play on TV, a queue's next title), Back (the Back button, Android's Back, the swipe down) puts the playing
  title's page in the player's place (an episode's: its series, on its season; `titleBack`, C1-18, owner 13 Dec), so
  the next Back goes on to where playback started. Home already puts the title page under the player (`playOver`);
  the next episode keeps `from=title` while it stays in that title.
- **Sign-in by code (APP-16):** the code and the address to type on the left, the QR of the approval page with the
  code on the right (as on tv-web). The address is the server's public URL, else the one the TV reached it at; setup
  from the server's own machine (`127.0.0.1`, `::1`, `localhost`, `0.0.0.0`) does not become the public URL.
- **Old, slow TVs:** no large SVG on a page (react-native-svg paints each into a bitmap on the CPU, at 3840 x 2160 on
  the stage): the veils over backdrops and under the player's controls are view backgrounds, which the GPU draws.
  Card pictures do not fade in on a TV, and a row mounts one screen of cards each side (`listWindow`). Home walked with
  the D-pad on the emulator (22 Dec 2026, `jank.ts` counters): late frames 92 % → 7 %, render thread 9.4 → 1.0 s,
  memory 270 → 222 MB. No slow TV measured yet.
  **One ground per page:** only the Stack's `contentStyle` paints `ink-000`; the shell, the frames and the pages paint
  none (nine full screens of it per frame before), and each ramp of a veil is only as large as it shows. Look with
  `adb shell setprop debug.hwui.overdraw show` before adding a full-screen fill: empty parts of a page are blue.
  Tried without a gain: the React Compiler, inline requires, rounding pictures instead of clipping cards.
- Checked on the Android TV emulator at its real density with `tools/emu-tour` (`bun tools/emu-tour/tour.ts tv`).

## Native builds (W7.8)

`android/` and `ios/` are generated by `expo prebuild --clean` from `app.config.ts` on every build and never
committed (`.gitignore`). The icons and the Android TV banner are PNGs in `assets/`, rendered from the design logos
by `tools/app-icons.sh` (librsvg in a throwaway container; run it again when a logo changes; it also renders the webOS, Tizen and Music icons).

| Build | How | Result |
|---|---|---|
| Phone APK | `sh scripts/android.sh phone` in `reactnativecommunity/react-native-android:v22.0` | `dist/native/catodi-phone.apk`, arm64-v8a, release build signed with the template's debug key, or with the key in `ANDROID_UPLOAD_*` when set |
| Android TV APK | `sh scripts/android.sh tv` (`EXPO_TV=1`: `@react-native-tvos/config-tv` adds the leanback launcher entry, the banner, and touchscreen/leanback as not required) | `dist/native/catodi-tv.apk`, armeabi-v7a and arm64-v8a (many TV devices run a 32-bit userland); the script fails when `aapt2 dump badging` shows no leanback launcher entry, or one in the phone APK |
| iOS | `sh scripts/ios.sh` on macOS with Xcode and CocoaPods (the Mac mini) | `dist/native/Catodi.app`, an unsigned Release simulator build for the ios matrix row; on Linux it only generates `ios/` |

Both APKs carry the package `tv.catodi.app`, so one device holds one of them. The APKs people
download are built and signed on GitHub (`.github/workflows/release.yml`), with their own key, not Google Play's: a
phone that has one must uninstall it before it can install the other. `native.test.ts`
runs the real prebuild and checks the manifests and the iOS project.

Measured on 25 Nov 2026 in a 6 GB container (cold Gradle, both APKs): 11 minutes, anonymous memory peak 4.5 GB.
An x86 TV build (`ABIS=x86`) ran on the Android TV emulator (API 34, KVM in a throwaway container): it installs,
shows up in the leanback launcher, opens `/connect` and takes D-pad focus. No real phone, TV or iPhone yet.

## Tests

- `bun test` (`src/library.test.ts`): chip toggling (never none on), language names, art URLs, resolution and version
  facts, which queries are persisted, the throttled persister and a broken slot.
- `bun run e2e:library` (`e2e/library.ts`, after `bun run export:web`): a throwaway server reading the test library in
  place (never writing it; skipped without it), six language libraries, scans and matching (TMDB with
  `CATODI_TMDB_TOKEN`, else file names), then home, a chip, browse, a film, a show, search, admin libraries with a
  scan, duplicates, identify and a gone title, each shot at five widths with axe. The shots are not committed: with a
  token they hold TMDB artwork, and the admin shots the machine's paths.

- `bun test` (`src/player.test.ts`): the web probe over Chromium's and Firefox's answers and the native profiles
  (each parsed by the contract's schema), WebVTT parsing, times, trickplay frames, the event log, the copy to
  open.
- `bun run e2e:player` (`e2e/player.ts`, after `bun run export:web`; needs ffmpeg): a throwaway server with a
  same-host CPU worker over generated 30 s fixtures: an MP4 plays directly, a Matroska film as a direct stream, the
  sound switches to German (a new stream), English subtitles are drawn, Italian image subtitles are burned in (a
  transcode), a problem is reported with a note and shows on the admin Playback page and its report page, and an
  episode's end offers the next one. Every state is shot at five widths with axe. Native builds wait for devices.
- `bun test` (`src/household.test.ts`): rating formatting, move-up targets, list entry labels, the smart filter, file
  sizes. `bun run e2e:household` (`e2e/household.ts`, after `bun run export:web`; needs ffmpeg): a throwaway server and
  CPU worker over generated clips: a rated film onto My list, a share link revoked later, a content report resolved by
  the admin, a playlist, a smart list by rating, a manual collection, health with an unreadable file and a trashed
  version restored; every screen shot at five widths with axe.
- `bun test` (`src/requests.test.ts`): who may request and manage, subjects, the target for a language, status and
  phase lines, "Recently available".
- `bun run e2e:requests` (`e2e/requests.ts`, after `bun run export:web`; needs ffmpeg): fake TMDB and an in-process
  CRP connector (never a real arr): an admin sets a target's key and tests it, a viewer requests a title's missing
  language and a film from search, the manager's badge and queue decline one with a reason and approve the other, the
  phase shows, the copy lands and the home gets the arrivals panel. Every screen at five widths with axe.
- `bun test` (`src/logic.test.ts`): link parsing, TV codes, typed addresses, error codes to keys, device names,
  the route guard, PKCE against RFC 7636 appendix B, agent scopes by role.
- `bun run e2e` (`e2e/web.ts`, after `bun run export:web`): a throwaway server on its own Postgres schema
  (`e2e/serve.ts`) and every M1 web flow in Chromium through agent-browser: setup, admin shell, invite, consent page,
  an agent's Tier 2 call approved on the approval page, joining by invite, approving a TV code that the TV then
  collects, the profile picker, a recovery link, not found. Each screen is shot at 390, 768, 1024, 1440 and 1920 px
  with axe; the shots are the baseline in `docs/design/baseline/`.
