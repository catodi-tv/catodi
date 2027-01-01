# apps/music: the Catodi Music app

Catodi Music's own app (D8, architecture §13), on the shared `ui-core`, `client` and `i18n` packages, talking to its
own server (`servers/music`). Expo with expo-router; built and checked for the web (`bun run export:web`), phone and
tablet layouts included. Boards: `docs/design/catodi-music/screens`; rules: `docs/design/catodi/system/README.md`
("Catodi Music", "Catodi Music layouts by width", "Contrast theme", "Lyrics and the queue").

## Routes

| Route | Board | What |
|---|---|---|
| `/` | Main, PhoneHome, Home1024 | Greeting; "Lieblingssongs" and "Lieblingsalben" buttons (the two Liked tabs, one tap), on phones "Entdecken" before them; Weiterhören (a cover shelf of up to 20 albums of the recent listens, each once, from `GET /me/history?limit=200`); "Zuletzt gespielt" (the last 4 songs on phones, 6 wider, each once, playable, "Alle zeigen" to `/history`); the Wrapped card in season; "Für dich gemacht" (the day's mixes, `GET /me/mixes`); "Lieblingsalben" (liked albums, `GET /me/favourites/album`, "Alle zeigen"); new releases (the Discover page's first shelf, `GET /me/discover`, "Alle zeigen"); "Neu in der Mediathek" (newest albums no album shelf above shows). All queries run at once; an empty shelf is left out |
| `/library` | Library1900 | Albums (newest first), artists (A–Z), songs (A–Z) or genres at their full length: only what is near the screen is drawn and loaded (`src/longlist.tsx`, 60 at a time). Sorted by a name, the letters jump there at once (`GET /library-index`): a rail beside the list on desktop, on phones a slim one at the edge for a tap or a drag (`LetterColumn`, `LetterRail`, packages/ui-core), shown once the list is at the top. Songs have "Shuffle all" |
| `/genre/[ge]` | (DeskArtist's layout) | A genre tile in the Library opens it (never plays on a click, MUSIC-36): name, counts; play (the genre's radio), shuffle (its songs); Beliebt (most played here), artists, albums 60 at a time (`GET /me/genres/{ge}/screen`, `GET /albums?genre=`) |
| `/liked`, `/history` | (PlaylistDesk's layout) | Liked (MUSIC-37, one name everywhere, MUS-6), from Home, the Library and the desktop sidebar ("Lieblinge"): tabs Songs, Albums (`?tab=albums`) and Artists (`?tab=artists`), and beside the first two the Library's sort button: Recently liked (default), Most played, Newest release, A–Z (`?sort=played|released|title`, the same on both). Songs: the hearted songs (`GET /me/favourites/track?sort=`), play, shuffle, 100 at a time; Albums: the hearted albums as cards (`GET /me/favourites/album?sort=`), 60 at a time; Artists: the followed ones (`GET /me/follows`), then the hearted ones. History: what was played newest first with when (`GET /me/history`) |
| `/search` | DeskSearch | One field; artists, albums, songs from `GET /search`, and the playlists and podcasts the profile sees whose name has every typed word (`src/search.ts` `finds`). All shows the best of each kind; a kind's tab shows every result, more while scrolling |
| `/album/[al]` | DeskAlbum | Cover, kind and year, artists, counts, format; play, shuffle, favourite, more (play next, add to queue, radio); tracks by disc. `?song=<track>` (a shared song's link) marks that song and, on the web, scrolls to it |
| `/artist/[ar]` | DeskArtist | Name, counts; play (their tracks), shuffle, radio, follow, favourite (⋯); popular, then the releases by the server's type (`releaseGroups`: albums with the missing ones, singles and EPs, live, compilations and more), appears on, similar artists (the library's, then those it lacks for who may request: they open the search). The artist's own name is left out of its rows and cards |
| `/discover` | – | Entdecken, beside the video app's: new releases of the artists the person plays and follows (also announced ones), artists they might like ("Like …"), missing albums of their most played artists (who may request), what ListenBrainz made, and the way to the charts. `GET /me/discover` in one answer; an empty page says why |
| `/mix/[mx]` | – | One mix with its generated cover and tracks, or one of ListenBrainz' playlists (`GET /me/for-you`) |
| `/playing` | PhoneNowPlaying, player-v1-spec | Phone: where it plays from (album, playlist, show) and the ⋯; cover (none: the album in type); title (2 lines) and artist; Dislike & skip, Like, + Playlist and the quality; 6px scrubber; shuffle, previous, play, next, repeat (a podcast: speed, −15 s, +30 s, sleep timer); Lyrics (own screen) · output · sleep ("23m") · queue. Desktop: lyrics, queue, credits tabs |
| `/queue` | PhoneQueue | Now, next from you, then the context, then "Similar music" (Keep playing); each row's menu: play next, up, down, remove. The queue's head (page, drawer, sheet) has **Share queue** (MU-6, not on a kids profile; it shares this profile's queue): a panel that makes a 7-day link, shows it with Copy and Stop sharing (`src/sharequeue.tsx`, core's share-link routes) |
| `/g/[token]` | – | A shared queue's guest page (MU-6, products/music/guest/spec.md): no sign-in, no chrome; what the sharer plays (cover, title, artist, album), "Paused by", up next, lyrics, until when; Listen along plays it in sync (`src/guest.ts`) |
| `/settings` | PhoneSettings, DeskSettings | Who is signed in, Playback (levelling off/album/track, gapless, crossfade off/3/6/9/12 s, keep playing similar music: `GET|PATCH /me/music-playback`), ListenBrainz (token) and Last.fm (web sign-in) with scrobbling on/off and what waits, Speakers (name, room, favourite, default, MAC for waking, status in plain words, "Check again", Wake; `src/preferences.tsx`, `src/speakers.ts`), devices, sign out, the theme (web), the way to Admin (admins). Opens from the account picture, at the top right of every main screen |
| `/rooms` | PhoneRooms | Play on: this device and the person's other devices here (tap: playback moves there), then the household's speakers and TVs with what plays there |
| `/requests` | DeskRequests | Your requests and their status; managers: waiting (approve, decline) and everyone's; cancel while pending, switch an artist's new albums off, send failed ones again. Without a request service for music it says so, and an admin gets the way to add one |
| `/playlists`, `/playlist/[ls]` | – | Your and the household's shared playlists ("shared by …" on someone else's, here and in the sidebar), a new plain one; one playlist: play, shuffle, remove a track; its owner's ⋯: rename, Sharing (two switches that say who sees and who changes it: everyone here, others may edit; editing turns sharing on, no sharing ends both), delete. A track's menu "Add to playlist" opens `/playlists?add=<track>` |
| `/charts` | DeskCharts | ListenBrainz' Top 100 (week, month, year, all), only what I have; a missing song's album can be requested |
| `/podcasts`, `/podcast/new`, `/podcast/[pc]` | DeskPodcasts | Your podcasts, subscribe by feed address; first "New episodes" (`/podcast/new`; from 1200 beside the list, which opens on it): the started episodes of every podcast, then the unplayed ones, newest first (`GET /me/episodes`); one podcast: check for new episodes, unsubscribe, episodes (all, unplayed). An episode's row (`src/episodes.tsx`) has the date, two lines of its description, a play button with the time left, and the ⋯: play next, add to queue, mark as played, go to podcast, share |
| `/wrapped` | PhoneWrapped | Your year: hours, songs and artists, per month, the biggest day, the number-one artist, top songs |
| `/admin` | DeskAdmin | Admins: people and invites (`/admin/[us]` one person), request targets (`/admin/requests`), each library's last scan and Scan now, the library's health counts, each opening the list behind it (`/admin/health?kind=`; duplicates can be cleaned there, `src/duplicates.tsx`), the trash (`/admin/trash`: by album, days left, restore, delete for good; "Move to trash" is also in a song's and an album page's ⋯; one dialog, `src/file-change.tsx`), the background tasks: "Coming up" (the next run of each kind with its time) and "Recent" (`splitJobs`), backups; the rest is MCP |
| `/sign-in`, `/connect` | – | Household sign-in (proxy, OIDC), password with TOTP; a native app's server: the invite link or the address typed like a website (packages/account-ui Connect, D28); a Music server the quiet network sweep finds shows as one option under the field |

## Rules

- **Keyboard and media keys** (web, MUSIC-38; `src/keys.ts`, `src/shortcuts.tsx`): Space play/pause, ←/→ 10 s,
  Shift+←/→ or P/N previous/next, Shift+↑/↓ volume (plain ↑/↓ scroll, MUSIC-50), M mute, L like the playing song, ? the overlay. Never with Cmd, Ctrl or
  Alt, never while typing, never while a menu or dialog is open; a slider or tabs keep their arrows. Space is the
  player's (a focused row never restarts), except on a focused switch, checkbox or radio button, which it works. `navigator.mediaSession` carries title, artists, album and cover,
  the playing state, the position and play/pause/seek/next/previous, so OS media keys and the lock screen work.

- **Layout by width** (`src/home.ts` `layoutFor`): below 768 the tab bar (Start · Mediathek · Suche · Playlists)
  with the mini player above it; 768–1023 an 84px icon rail (each name shows on hover); 1024–1199 the rail and a top bar (search with `/`,
  account); from 1200 the 240px sidebar; from 1440 the 360px queue column, which
  stays closed or open as it was left (`loadColumn`, this device) and starts closed while the queue is empty. The
  player bar at every desktop width (88px from 1200, 92px below), down to the screen's edge on an iPad.
- **Player bar and queue** (design `screens/music/player-v1-spec`, `src/bar.ts`): the desktop bar is three columns
  `1fr auto 1fr`, so the transport stays centred; each side's parts are budgeted to fit its share (`barParts`: taste
  row and mute from 1200, volume slider from 1440, ⋯ / lyrics / sleep from 1024, icon-only output at 768). Below 1200 the full player has shuffle, repeat, mute and
  the volume under the title (`BarExtras`), and the scrubber has a row of its own across the whole bar (owner, 1 Jan
  2027: too small to seek on an iPad while browsing). Nothing
  playing: "Nichts läuft" with the last album and a Weiterhören pill. The phone's mini player seeks on its progress line, shows the room and has
  Next. The queue is a sheet on the phone and the column or its drawer on desktop: now playing with its ⋯, a folded
  "Zuletzt gespielt (N)", rows that drag by their grip (touch: the grip, landing on the nearest row, `dropAt`; a mouse: the whole row).
  While a row is dragged the rows between move aside live (`gestures.ts` `rowShift`), so the gap shows where it lands.
- **Gestures** (owner, 5 Dec 2026; `src/gestures.ts`): a sideways swipe on the Now playing cover and on the mini
  player skips (left) or goes back (right), past a quarter of its width or as a flick; the cover or the track follows
  the finger, slides out and the new one slides in (Spotify does both; Apple Music only the mini player, since iOS
  26.1). A queue row swiped left goes, with the same 6 s Undo toast as Dislike & skip; it comes back where it was.
  Clear ("Leeren") empties what comes next at once and offers the same Undo, which puts it back after the current
  item, ahead of anything queued since (`queue.ts` `unclear`, MUS-18).
  A synced lyric line is a button (tap, click or Enter plays from there); the sung line scrolls to the middle in the
  apps as on the web, except for 4 s after the person scrolled the lyrics by hand (`followsLyrics`). The rows a
  dragged row passes stand aside by their measured places, so it crosses the queue's section heads in one step.
- **Sheets** (`src/sheet.tsx`, queue and Wiedergabe auf): open at up to 60 % of the screen, pull up on the handle
  or the list to 90 %, down to 60 % and closed; the drag follows the finger on the UI thread (gesture-handler,
  reanimated) and every release settles on a point (`sheetSnap`), a flick on the next one. Expanded, the list scrolls
  first and pulls the sheet down from its top. A tap on the handle or outside and Back close it.
- **Wiedergabe auf** (`src/playon.tsx`): a sheet on the phone, a popover on desktop. Casting: the speaker's live
  volume (one SOAP call in flight, the newest value next) and the take-back; each speaker row shows "Verbinde…" while
  a switch to it runs (`switching`), and an "Anhängen" pill where someone else plays. A switch asks the server for
  the track's cast URL first (`askFirst`, MUSIC-29): a server out of reach says "Cannot reach your server." and
  nothing switches (the phone or the old speaker plays or stays paused as it was); a newer tap meanwhile wins. A
  Modal is its own window over the shell's toast, so every open one (ui-core `Modal`: sheets, menus, dialogs) shows
  the toast again at its top (`ToastShown`). A browser's row (this one or another) has the computer icon, a phone
  or tablet the device icon. Two devices of one name add when each signed in ("Signed in …", MUS-13; the snapshot's
  `signedInAt`). A line under the list always says which speakers appear: those the household's phones found on their
  network; a browser adds that playing on one starts from the phone app (MUS-18).
- **Each title once on Home**: `homeRows` leaves out of "Neu" what Weiterhören, "Deine Alben" and the new releases show, never just
  its first cards; "Deine Alben" stays whole (the person's own shelf).
  Mixes are not single titles and do not count.
- **Open or play: one rule** (design CoverCard, QuickTile; desktop card). A card or tile (album,
  artist, mix, playlist, Home's Weiterhören, search's top result) is one real link to its page; only its round amber
  play button plays (desktop: shown on hover or focus, the card's second Tab stop; touch: none, the page plays). A
  track row has no page: with a mouse a double-click or its play button (over the number or cover on hover and focus)
  plays it, one click only selects; a tap, Enter, Space or a screen reader plays at once (`rowPress` in
  `src/browse.ts`). A genre tile has no page either: it plays a radio and shows its play icon at rest. An album's
  artists (cards, the top result, the album header) are links of their own beside the card's link, never inside it;
  on touch a byline's names reach 44px through `hitSlop` (an invisible frame on the web) without moving anything,
  never into a neighbouring name (`touchSlop` in `src/browse.ts`).
- **Navigation:** the four tabs (phones: the fourth is Playlists) or the sidebar's first four; then Discover, Charts, Podcasts,
  Requests and Your year (`MORE` in `src/shell.tsx`) in the sidebar and rail, and as buttons on the phone's Mediathek
  page. Discover is also a button on the phone's Home and on its Search before anything is typed.
- **Back** follows the history (album → "go to album" → Back finds the first album: `go` pushes); lyrics, sheets
  and menus close first. Leaving Home for a tab pushes, other tab switches replace (`tabMove`), so Back on a tab lands
  on Home. With nothing under the page (a deep link, a notification), Android's Back goes Home from every page but
  Home and the open pages (`backHome`), which leave the app; on-screen Back goes back, to a fixed page only on a
  freshly opened link (`backOr`). The web matches; a tab opened directly gets Home under it (`src/home-boot.ts`).
- **The queue is on the server** (`src/sync.ts`, products/music/queue): on start the app loads the profile's queue
  (each profile has its own; a kids profile never sees the grown-up's; rooms and take-overs compare owners with the
  snapshot's `profileId`) without playing (a new device opens where the last one left it); the next song goes up as
  `setCurrent`, repeat as `setModes`, any other local change as one `replace` op (`opsFor`), one after the other; another device's change arrives as `music-queue.changed` on the event stream
  (`packages/account-ui/events.ts`, web only) and the queue is rebuilt from the snapshot, item keys kept so a playing item keeps
  playing. Presence every 30 s. Starting playback here (the audio element's `play` event) takes it over (`queue/take-over`); the active device reports where
  it is on play, pause, a track change, when the sound starts (`playing`), after a seek (`seeked`) and every 10 s; another device taking over pauses this one; remote `play`,
  `pause`, `next`, `previous` and `seek` commands are obeyed. The output chip names the device that plays and opens `/rooms`. While another
  device that is here plays, the bar shows its state and its place moving (MUS-16); pause and seek go to
  it as remote commands, ▶ on a paused one carries on here from its place. Next and Previous (the bar and the lock
  screen) go to the other device whenever it is the output and here, playing or paused (`sync.ts` `skipsThere`); one
  that left presence is the output no more. When the app starts (a cold start, a reload, a sign-in) this device is
  the output ("This phone", "This browser") instead of following another device that already plays (AND-13, `sync.ts`
  `freshAfter`): nothing is sent there, it plays on undisturbed and Play on still lists it, so one tap there makes it
  the output again. That lasts until this device plays (it takes over as before) or the person picks another device. Before the element holds the current item, the active
  device reports the place it opens at, not 0 (MUS-1). A stream whose element fails twice is probed: no answer, a 5xx
  or a timeout waits and asks again (never a skip); only a stream that answers is the file's fault (MUS-12).
- **Take-over question** (`src/takeover.tsx`, board PhoneTakeover): when someone asks to play on a speaker where your
  music plays, a sheet names them and counts down; no answer lets them (the server's rule), "Weiterhören" refuses.
- **Requests** (core's routes through the typed client): search's "Nicht in der Mediathek" section finds
  albums, songs or artists (one kind at a time) for people who may request, from the request service's own search or
  else MusicBrainz, with covers the app loads from there (Tidal, Cover Art Archive). The last hits stay, dimmed, while
  the next words' are on their way. What is asked for already says so. An artist's button opens a menu: every album, or
  **"Neue Alben immer holen"**, which its own page has as a switch under the buttons (`NewAlbums` in
  `src/requests.tsx`, its place kept from the start). It flips at once and goes back with the reason when refused; who
  may not switch it off, and a download app that cannot, is said in words. `/requests` shows it as "An" with "Ausschalten".
  Offered only where the artist target lists the scope `releases`. Request buttons and the missing lists (an artist's missing albums, an album's missing
  tracks, the charts' "Request album") show only with the request right, on a grown-up profile, and with an enabled
  request target of that kind (`GET /api/v1/request-targets`, `useMayRequest` in `src/shell.tsx`); without one they
  could only fail with `request.no-target`. Search's "Nicht in der Mediathek" offers only the kinds with a target.
  The Requests entry stays for managers and admins (they decide); for anyone else it hides once the targets name no
  music kind.
- **Whole lists** (`src/lists.ts`): Play, Shuffle and a pressed row of a long list (library, playlist, genre, liked,
  history, search) queue all of it, up to 5000 songs, not only the loaded rows. Play and a row start at once with what
  is loaded and the rest joins around it (`restOf`, `queue.ts` `grow`); Shuffle draws from the whole list on the
  server (`…/ids?shuffle=true`), of a longer one a random 5000. An artist's Shuffle is all of their own songs. The
  rest are songs known by ID only (`bare`): the player looks them up 50 songs before they play, the queue's rows when
  they show (100 at a time, "Show more"); a speaker gets its next song looked up.
- **Sharing a page** (`shareLink` in `src/ui.tsx`): the apps open the phone's share sheet, the web copies the link. A
  song leads to its album with the song marked, an episode to its podcast (`sharePath`). Opened signed out, the link comes
  back after the sign-in (`keepReturn`).
- **Keep playing** (`src/similar.ts`; the switch in Settings → Playback, on by default): when the last song but one of
  the queue starts, 25 similar songs (`POST /me/radio`) go behind it, and more each time they are nearly used up, so a
  gapless or crossfaded handover and a speaker told its next song early go over without a pause. The seed is the album
  or artist that plays to its end, else the last song of the person's own queue; a song this queue has or had does not
  come again. They have the origin `autoplay`: always last, under their own heading ("Similar music"), not mixed by
  shuffle; a row dragged across the heading changes sides. Only the device that plays asks, from its element's or its
  speaker's own events (no render needed with the screen off). Not with repeat (turning it on takes the coming ones
  out), around a podcast, with the sleep timer on the end of the track or album, or after Clear (also from another
  device). Out of reach: asked again every 10 s while the last songs play; nothing similar: the queue just ends. A radio
  goes on from its own seed the same way, without a heading and whatever the switch says.
- **Player** (`src/player.tsx`, `src/queue.ts`): one queue per person; items queued by the person play right after
  the current one, before the rest of the context. An episode played from a list goes in after the current song and
  starts, the rest follows it (`playNow`); an album or playlist replaces the queue. **Shuffle on** (owner, 28 Nov 2026): the current track stays
  first, then what the person queued ("play next", "add to queue", in their order), then a random order of every
  track of the context (album, playlist, list) not heard in this play session: also the ones before the start track,
  skipped by starting mid-list (start at 3 of 5, shuffle: 3, then 1, 2, 4, 5 in any order). Heard means counted as a
  listen (`isListen`: ended, or left after 10 s; on a speaker, the renderer moved on by itself); the mark travels
  with the queue item to the server (`heard`), so another device's shuffle leaves it out too. Heard items move
  behind the current one, where back still reaches them. **Shuffle off** (owner, 29 Nov 2026): the context's plain
  order from the track playing now to the end of the context, heard tracks included; nothing before the current
  track comes back (start at 3, shuffle, 1 plays next, off: 1, 2, 3, 4, 5). Queued items stay right after the
  current one. Back after 3 s restarts the track. Repeat off, all, one. One audio element fed signed stream URLs
  (`POST /music/streams`; a transcode seeks with `?t=`): an `<audio>` on the web, `src/native-audio.ts` in the apps
  (expo-audio, the same element calls; play in the background with the screen off, the track with its cover on the
  lock screen and in the media notification, play/pause, seek and next/previous there; next/previous come from
  `patches/expo-audio@58.0.12.patch`, read in `src/native-audio.ts`). A second element (web) or player (apps) loads the next track for gapless and crossfade (`src/gapless.ts`; products/music/stream spec). The apps are full devices like a browser: presence, the server's queue, playback reports,
  take-over and remote commands, with the event stream read over XHR (`packages/account-ui/events.ts`, framing in `sse.ts` there). A track that ends, or is left after 10 s, is sent as a listen
  (`PUT /music/plays/{id}`) with the time really heard; listens feed history, Wrapped and the mixes.
- **Themes** (`src/theme.ts`): Cinema (default), Paper, Contrast, values from `tokens.json` (the test checks them).
  `src/theme-boot.ts` writes the chosen theme into ui-core's colour table before any ui-core style is made (the entry
  `index.ts` imports it first); a change reloads the page. Web only; stored per device.
- Focused, selected and playing never look alike: focus is the ring, playing is `glow-fill` with an amber title (the
  eq bars only while it sounds).
- Words come from `packages/i18n` (`music*` keys). Downloads are phone and tablet only (designer default; not built
  yet). Casting (`src/cast.ts`, standard UPnP AV through packages/upnp) moves the
  queue to a speaker this device found on its own network. Never through the server (D29): the server may be remote, the speakers are only reachable from the device. Finding speakers (MUSIC-5, `src/lan.ts` `findSpeakers`):
  on Android the app's own Expo module `modules/catodi-ssdp` (Kotlin, no dependency) sends a standard SSDP M-SEARCH
  for `urn:schemas-upnp-org:device:MediaRenderer:1` on the Wi-Fi or Ethernet network (never a VPN or mobile data,
  multicast lock only while it runs) and returns the raw replies; `parseSsdp` keeps private senders whose description
  is on their own address, each one is described, asked what it plays (`GetProtocolInfo`) and reported to the server
  (`PUT /renderers/{udn}`). It runs when Play on opens and on "Check again" (shown on a phone even with no speaker
  yet). Casting stays on the phone's own network: the server never reaches a speaker (it is often far away). The
  web has no search: speakers phones reported are listed, not selectable. iPhone and iPad cast with AirPlay only
  (D33): the module is Android-only, so iOS sends no M-SEARCH, asks for no multicast entitlement, and its Play on
  sheet lists the person's devices and one AirPlay row (`playerAirPlay`, "Speakers and TVs nearby" `musicAirPlaySub`)
  that opens the system AirPlay picker; the output chip is the only way in (no separate AirPlay button), and
  Settings has no Speakers section there. The row is an invisible picker as big as the row with the label and a
  visible picker glyph (amber while AirPlay is on) over it, touches passing through; a tap that misses the picker's
  own button is passed on to it (`sendActions(.touchUpInside)`), so the whole row opens the picker.
  `modules/catodi-airplay` (Swift, no dependency) is the AVRoutePickerView, audio
  routes first, the same view the video app takes from expo-video; it routes the app's audio session, which
  expo-audio sets to `.playback` (AirPlay allowed), so lock screen and Now Playing controls stay. Android keeps only
  the UPnP picker. Tests: `src/lan.test.ts`, and over real multicast in the speaker lab (`tools/fake-renderer/lab.sh
  find-app`, `CATODI_LAB=1`). Cast transcodes (levelling, another codec) seek and resume by a new `?t=` URL
  (`startAt`, MUSIC-4). The bar shows the room, pause, seek and volume go to the
  speaker, "this device" takes playback back. Transport commands (load, play, pause, seek, the next track)
  reach the speaker one at a time, in order; volume goes on its own. A burst of next taps or queue changes loads only
  the newest track, and taking playback back drops the commands still waiting. A speaker counts as out of reach only
  after its state reads failed 3 times in a row and for 30 s: one slow reply or a phone waking from sleep is not
  the end of the cast. The sleep timer stops the speaker too: at zero it is paused (no fade, on `castTimers`), and at the
  end of the track or album it gets no next track and stops there, the next item waiting paused (`stopsHere`).
  Out of reach is no take-back either (SONOS-9): the speaker may play on while this phone is off
  its Wi-Fi, so the phone stays quiet, the cast and its lock screen card stay, and the player's banner says
  "{room} is not answering" with one tap to carry on here (from where the speaker would be by now). The cast keeps
  reading it; once it answers, the banner goes and it is driven as before. Picking a speaker that does not answer its
  first read says so in the sheet within the read's 5 s timeout and changes nothing here (SONOS-7); a hand-over that
  fails later loads this device's stream again at its place. The cast URL is on the server's LAN address when the app
  reached the server on a private address (SONOS-11), else on its public URL. While casting the quality badge shows
  what the speaker gets (format and rate from the cast URL's answer, SONOS-6), "Play without a pause" applies at once
  (off takes back the next track handed over, SONOS-5), the speaker's volume is read every 3 s so a change on the
  speaker shows in the slider and the system panel (SONOS-4; only a level that moved is passed on), and Previous's restart is a track tap, so a second quick
  Previous goes to the track before (SONOS-3). The lock screen, the notification and what the speaker shows (its DIDL)
  name a track's main and featured artists, each once (`trackArtists` in `src/credits.ts`, as everywhere, SONOS-1). Picking a room where someone else plays asks them first (take-over).
  On Android a cast runs the cast service (`modules/catodi-cast`, `src/cast-remote.ts`): a connectedDevice
  foreground service with a wake and a Wi-Fi lock and a headless JS task, so the queue goes on with the screen off.
  The cast's polls, waits, SOAP timeouts and volume poll run on the module's `sleep` (a main-looper Handler,
  `castTimers`), not on React Native's timers: those fire on screen frames, which stop with the screen off even while
  the headless task runs (19 Dec 2026: the speaker played the one next track it had and stopped). A global 1 s timer
  that fires over 20 s late while casting sends "JS timers stalled N s while casting (state)" to the server log.
  After a gapless advance the session hands the speaker the track after it itself, not only after the player's
  render (none may run with the screen off). The locks are held only while the speaker plays and 30 s after (a pause, the queue's end,
  a play pressed while paused). The next-track hand-over lives in the app's process, so when Android ends it or it
  crashes, the next start sends the server log why (Android 11+'s exit reason, its status or signal, whether the
  device reports low-memory kills at all: without that a memory kill reads "signaled, signal 9"; a crash's stack;
  every crash, and any exit that ended a cast: one while the cast service ran. An app swiped away and cleared later is
  no cast that ended). Its media session is the lock screen's and the notification's while casting (track,
  play, pause, next, previous, the position after a track change or a seek) and a remote volume: the volume keys
  move the speaker one step a press, a drag on the system panel sets only its newest value, and the panel shows the
  speaker's volume, also after a change in the app. Taking playback back, or a speaker switch that fails, ends it
  and gives the keys and the lock screen back to the phone. One service for the whole cast (19 Dec 2026: casting
  stopped when the app was in the background before the phone was locked): a switch to another speaker or a reattach
  hands it over to the new remote (`handOver`) instead of stopping it and starting it again, as Android 12+ refuses a
  start from the background and the process is then frozen like any cached app; a launch reattaches only while no
  cast runs; and a start the system refused goes to the server log ("cast service did not start", with the app's
  state) instead of being swallowed.
- **Loading, errors, pending** (`src/ui.tsx`): a page waits under skeletons shaped like it (`DetailSkeleton`,
  `ListSkeleton`); a refetch keeps what is shown (search and charts dim the last answer). A read that fails with
  nothing to show is `Failed`: the translated reason, Retry (busy while it asks), and for an unreachable server (no
  answer, a 502–504, or a read past 20 s: `timeout`; account's `passing`) the dim cat and "trying again by itself": every query asks
  again every 15 s while its server is out of reach (`retryWhileDown`), so the page comes back by itself. Actions
  that write (requests, playlist edits, subscribe, scan, follow, settings) run one at a time (`useOnce`: the button
  greys, a double tap sends nothing twice); follow, the playback settings, a playlist's removed or moved row and the
  hearts show at once and go back with a toast when refused. `music-library.changed` (a scan placed tracks) refetches
  Home, the Library and the open album, artist and genre pages; Admin follows `library.scanned` too.
- **Tap to sound** (`src/player.tsx` `buffering`): from a tap until the sound starts (the stream on its way, the
  buffer filling, a stall) the play button shows a spinner after 150 ms; ▶ again then cancels the start. A track
  that cannot play (its stream refused, the element cannot load or decode it) says why and the next one starts by
  itself, unless the server is out of reach or three failed in a row (`skipsFailed`); an element error first gets
  one fresh stream URL from the same place (a signed URL expires after a long pause). On a speaker nothing flips
  ahead of it (owner, 5 Dec 2026). A cast has ONE state (`src/cast-state.ts`, a pure reducer; `cast.ts` feeds it,
  the player only reads it): the play/pause state the speaker confirmed, the item and place, and the tap still
  waiting. Play, pause, next, previous, a seek or another track make it pending (the spinner) over the last confirmed
  state until a fresh read of the speaker shows the change (read every 250 ms while it waits), then the new state:
  idle → spinner → confirmed, never a flip ahead or back. A read begun before the newest command went out or was
  answered is stale and dropped; "transitioning" keeps what is shown. Play, pause and seeks meanwhile do nothing, but
  next and previous add up while the speaker is on its way to another track (3 quick taps = 3 tracks on; only the
  newest is loaded, and the spinner stays until the speaker shows that one). A read still showing an earlier track is
  no "moved on by itself". A refused command, or none shown within 8 s of its answer, goes back to the speaker's real
  state with "{room} did not answer. Try again.", or with the server's reason when the server gave no cast URL
  (a track change while it is out of reach). A hand-over whose load failed half-way stops that speaker before this
  device carries on. The lock screen, the rooms report and the guests' playback report
  (`PUT /queue/playback`) show only the speaker's state, and remote play/pause commands reach the speaker.
  **Resume of a transcode** (levelling or another codec, no byte ranges): the speaker gets the track again from where
  it was paused (`?t=`) instead of a plain Play: the real Sonos Move loses such a stream while paused and took Play
  for the end of the track, starting the next one. A track that ends the queue on a speaker waits at its start, as
  on this device (never at a transcode's `?t=`), and Play starts it from 0. **Hand-overs keep the state**: moving to a speaker (or from one
  speaker to another) carries the item, the place and play/pause (paused stays paused: loaded without Play, its place
  kept by the cast and played from there, as a Sonos keeps no Seek while stopped; a stream on its way to play counts as playing, the stale "play when ready" flag does not);
  "this device" carries on from the speaker's item and place, playing only if it played (or a play was on its way).
  **An app restart keeps the cast** (5 Dec 2026): when the app starts again (an update, the OS ending it) while it
  cast, it finds the speaker it cast the profile's queue to in the server's rooms (`castOnLaunch`: same profile, this
  device as controller; a report lives 2 min), searches the network for it, reads it once (`reattach`) and, when it
  still holds an item of the queue, shows its own state (playing or paused, item, place) and drives it. Nothing is
  sent to it but the next track for gapless; a speaker playing something else is left alone. With no room for this
  device (dead longer than 2 min), any speaker the search finds that holds an item of the queue is taken on the same
  way, except one another controller reports (`reattachCast`). A speaker picked while this runs wins: picked again,
  nothing is stopped; a take-back or another speaker stops the reattached one. **Picking a speaker that already holds
  the current item** (the one cast to, or one a launch is still reading) keeps its real state, playing at its place or
  paused (`pickSpeaker`): read once, nothing sent and no cast URL asked, so it works with the server down. Only while it
  plays or pauses it (`holding`) and this device does not play itself: a speaker a take-back left STOPPED on the old
  track gets this device's item and place like any other (SONOS-8). **A cold start of the
  apps never sounds by itself**: only a browser reload resumes (M18), as the snapshot's "playing" may be a speaker's.
  Tests: `src/cast-state.test.ts`, `src/cast.test.ts` (fake renderer, incl. a Sonos that loses paused transcodes),
  and against a real speaker: `e2e/cast-real.ts` (staging's cast URLs as the Test account, host network).
- **Dislike & skip** (Now playing) marks the track disliked, skips at once and offers Undo for 6 s, which takes the
  mark back and returns to the track where it was. A disliked row keeps its number and artist, says "Wird
  übersprungen", and its taste column shows the dislike, which one tap takes back.
- A speaker that stops answering while it plays leaves a banner on Now playing ("Wohnzimmer nicht erreichbar · Weiter
  auf diesem Handy") until closed or the next cast.
- **Settings** also lists the person's AI agent tokens (revoke) and edits name and language.
- An album page lists the tracks MusicBrainz knows for it that the library lacks as dashed rows with "Wünschen"
  (`GET /api/v1/music/albums/{al}/missing-tracks`).
- One person at a time: when the person, their profile or the server is left (`nextTurn` in `src/route.ts`), the
  player and the query cache start afresh. The sound stops, a speaker still on this cast's queue stops (one that
  plays something else by now is left alone, `leave` in `src/cast.ts`), and nothing of the old queue is sent; it stays
  that person's on the server, and what waits in the outbox stays theirs. A server that is away for a while, or the same person's session read again,
  changes nothing: the music plays on.
- Android reopens the last page after it ended the app in the background, never after a swipe from Recents, Back or
  a fresh install (AND-12, the video app's `plugins/last-page.js` and ui-core `useLastPage`).

## Checks

`bun test src` (queue, sync, rooms, admin words, Wrapped numbers, home, themes, routes), `tsc --noEmit`, `bun run export:web`, and the design run
`bun e2e/design.ts <out>`: a throwaway Music server with the generated fixture library, every route at 390 and 1440
beside its board, Paper and Contrast, axe and sideways scrolling (`findings.md`). The server serves the export
itself (`servers/music/web.ts`).

Android (MUSIC-7): `sh scripts/android.sh` builds `dist/native/catodi-music.apk` in the Android SDK image (debug key,
arm64; `ABIS=x86_64`), `sh ../../tools/emu-tour/build-apks.sh music` does it for the emulator in a throwaway container,
and `bun ../../tools/emu-tour/tour.ts music` starts it on the phone emulator against `tools/emu-tour/music-server.ts`
(fixture library, account Anna): connect over plain http, sign in, Home, Library, Search, Play on. `native.test.ts`
checks the prebuilt project: cleartext, the launcher entry, no location or microphone, the SSDP module linked
(Android only), the AirPlay module linked (iOS).

By hand, two browsers signed in as the same person: change the queue on one, the other follows; with A playing, start
B: A stops and B keeps playing (the take-over fires only on the audio element's own `play` event, never on the
`playing` state, which lags a pause and would grab the role straight back).
