Catodi is the family's own cinema and record player: a dark, warm room with an old CRT glowing in the corner and a cat who found the warmest spot. Two apps share this system: **Catodi** (films and series) and **Catodi Music**. It runs on phone, tablet, desktop web and TV (Android TV, webOS, Tizen).

## Principles

1. **The room is dark; the content is the light.** Screens are `ink-000`. Posters, backdrops and covers bring the colour. UI chrome stays cream, sand and ink.
2. **Amber is a glow, not a paint.** `glow` marks the ONE primary action on a screen, focus, progress, and what is playing now. If two things are amber, one of them is wrong.
3. **Snappy first.** Every tap answers at once. Motion only on `transform` and `opacity`; nothing waits for an animation. It has to run on a 2021 LG TV.
4. **Words wrap, never truncate.** German is the longest of en/de/it/fr/es. Buttons, chips and titles wrap to a second line; only card titles clamp at two lines, with the full name in `aria-label`.
5. **One title, many languages.** A film is one card whatever the number of copies. Languages show as chips, are switched on the title page, and progress is shared across them.
6. **The cat is rare.** It appears in empty states, "all caught up", offline, the onboarding welcome and the TV screensaver. Never in the player, never as decoration on a busy screen.
7. **Few settings.** Prefer a good default to a switch.

## Voice and copy

- Plain, warm and short. Speak to one person with "you" (de: "du", it: "tu", fr: "tu", es: "tú"): it is a family app.
- Sentence case everywhere ("Continue watching", not "Continue Watching"). Overlines in caps are the only exception and use `overline`.
- Say what happened and what still works: "The server at home isn't answering. Your downloads still play." No "Oops", no jokes, no exclamation marks.
- Name things after what people do: "Request in German", "Sign in on the TV", "Play on Living room". In German, requests are "Wünsche" ("Auf Deutsch wünschen", "Zu entscheiden"). Never technical words in the main flows (no "transcode", "DLNA", "MCP"); those live in Admin.
- No emoji anywhere in the UI.

## Colour

- Grounds: `ink-000` page; `ink-100` sunken (sidebar, tab bar, placeholders); `ink-200` raised (sheets, menus, settings groups); `ink-300` controls on raised. Separate with `line` hairlines, never with borders around every card.
- Text: `cream` primary, `sand` secondary (passes 4.5:1 on all four inks), `dust` tertiary on `ink-000`–`ink-200` only.
- Accent: `glow` (amber) for the primary button, focus, progress, the playing row. Text on it is `on-glow`. Selection backgrounds use `glow-fill` with a glow border or check, never fill alone. `glow-haze` is the CRT bloom behind the logo, the hero play button and the TV focus; never a text ground.
- Status: `available` (green: arrived, done), `requested` (blue: asked for, in progress, not in the library), `danger` (errors). Each always comes with a word or icon. Requested-blue is deliberately not amber, so "on its way" never looks like "yours, active".
- Themes: **Catodi is dark only: Cinema.** Catodi Music also offers **Paper** (light: `glow` becomes a dark amber `#805000` so it passes as text) and **Contrast** (pure black, white text, brighter amber, 3:1 control borders). Same token names in all three. The player is always Cinema.
- Over backdrops, put text on `veil` (a bottom gradient to `ink-000`), never directly on the image.

## Type

- One family: **Atkinson Hyperlegible Next** (Google Fonts), built for legibility, warm rather than techy. **Atkinson Hyperlegible Mono** only for times, codes and technical data (`mono`).
- Phone and web: `display` (72, desktop hero and title pages), `display-sm` (36, the same on phone), `title-1` (32, screen title), `title-2` (22, row heads), `title-3` (17, card and episode titles), `body-lg` (17, overviews), `body` (15, default), `label` (15 bold, buttons and chips), `caption` (13, metadata and tab bar labels; the smallest size on phone), `overline` (12 caps).
- TV (1920×1080): `tv-hero` 72, `tv-title` 36, `tv-body` 26, `tv-label` 24, `tv-caption` 22. Nothing on TV is smaller than 22px.
- Titles are 800 weight with slight negative tracking; body never goes below 400 or above 700.

## Space, shape and layout

- 4px base: `space-1` … `space-16`. Phone gutter `space-4`; desktop gutter `space-12` with content max 1600px; TV safe area `tv-safe-x` × `tv-safe-y` (96 × 54).
- Corners: `radius-xs` chips and badges, `radius-sm` inputs and stills, `radius-md` cards and posters (the "tube" corner of the 4:3 screen in the logo), `radius-lg` sheets and the desktop hero, `radius-pill` buttons and filter chips.
- Every control is at least `touch` (44px) on touch screens; 64px on TV.
- Phone: bottom tab bar (Start · Filme · Serien · Listen · Suchen); Wünsche and the profile sit in the header. Desktop and tablet: a top bar over the hero (`Navigation`). Admin and Settings: a grouped left sidebar. TV: a top menu that hides once focus moves into the rows.

## Light, depth and motion

- Catodi lights things instead of lifting them. Focus on web and phone: a 3px amber outline at 3px offset (the `focus-ring` look, drawn with `outline` so it never touches layout). Focus on TV: `ct-tv-focus` = scale 1.08 + `focus-bloom`; on Android TV the bloom is dropped and the sharp 4px amber ring (`tvFocus` in ui-core) stays.
- Only floating layers (menus, popovers, the mini player) get the `float` shadow. Cards have no shadow.
- Durations: 120ms for hover and press colour, 180ms for focus, 240ms for sheet and page transitions, all `--ease` (`cubic-bezier(.2,.8,.2,1)`). Nothing on web or phone moves or resizes on hover or press (see Interaction states). With `prefers-reduced-motion`, everything switches instantly and skeletons stop breathing.
- The CRT touch, used sparingly: a soft amber haze behind the hero play button and the logo, faint scanlines (opacity `scanline`) only on amber screens in illustrations. Never scanlines over photos or video.

## Interaction states

Every control on web and phone has the same five states, and **they change colour only**. No state changes width, height, padding, border width, font weight, position or `transform`: pressing a button near its edge must still end on the button, so the hit area never moves or shrinks.

| State | What changes | How |
|---|---|---|
| Rest | — | the component's own fill |
| Hover (pointer only, `@media (hover:hover)`) | fill gets 8% of the control's own text colour | `--state-hover`; primary uses `glow-hot` |
| Pressed (`:active`) | fill gets 16% of the text colour | `--state-press`; primary uses `glow-pressed` |
| Focus (`:focus-visible`) | 3px amber outline, 3px offset | `outline`, never `box-shadow` or border, so it never touches layout |
| Disabled (`aria-disabled="true"`) | opacity `disabled`, no hover or press | keep it focusable and say why nearby |

- Selected / on (chip, segment, menu item, tab, checkbox, radio, switch) is also colour only. Checkbox and radio keep the same outer box when on; the switch thumb slides inside a fixed track. Bold text never toggles on selection, and no check icon appears or disappears beside a label (it shifts the layout).
- Cards: hover draws a 2px `sand` outline around the art and underlines the title. No lift.
- Inputs: focus turns the inset border amber at 2px; the box stays the same size because the border is an inset shadow.
- Small visuals, large targets: a 22px checkbox or radio sits in a row or label that is the whole hit area (at least `touch`, 44px). The click target is the row, never the 22px square.
- Touch: pressed shows on touch-down; there is no hover on phones (`hover:hover` keeps sticky hover off).
- Exceptions: TV focus scales the focused card or button (`tvfocus`, `tvf`), because no pointer can miss on a TV. A row being dragged lifts (`tr dragging`). Nothing else uses `transform`.
- For drawing states in boards and previews: `is-hover`, `is-press`, `is-focus`. Not for production.

## Desktop interactions (Catodi)

What a pointer and a keyboard do on desktop and tablet web. "Built" means it exists in the app today (handoff); "proposed" is a design decision the build agent can implement or push back on.

**Poster card (film or series)**
- The whole card (poster, name, meta) is ONE link to the title page, with a real `href`: click opens it, Cmd/Ctrl-click or middle-click opens a new tab. Built: card opens the title page.
- Hover: 2px `sand` outline around the poster, underlined name, and the "more" button (`cmore`, ⋯) fades in at the poster's top right. Nothing moves, grows or expands. No delay, no popover, no auto-playing preview (there are no trailers).
- The "more" button is a sibling of the link, not inside it. It opens the card menu (proposed): "Auf meine Liste" / "Auf meiner Liste", "Hinzufügen zu …" (films), "Auf {{lang}} wünschen" when a language is missing, and "Zur Serie" on episode cards. "Als gesehen markieren" gets a slot once a client builds it (API only today).
- Right-click on a card opens the same menu at the pointer. Shift + right-click keeps the browser's own menu.
- Pending card (requested, not in the library): opens the request status for that title. No play affordance.
- Start / end: a click is a click. Nothing happens on hover alone, and no action depends on how long the pointer rests.

**Continue watching card (16:9)**
- Click plays (proposed): opens the player, which asks "Fortsetzen ab {{time}}" / "Von vorne" / "Zurück" (built in the player). The title page has no resume button, so the card is the fastest way back in.
- The "more" button adds "Zur Titelseite" and "Aus Weiterschauen entfernen" (proposed) on top of the card menu.

**Rows**
- Trackpad and Shift + wheel scroll a row sideways, snapping to cards.
- Arrow buttons sit over the row's left and right edge, appear on row hover and when focus is inside, and page by the visible width. At the start or end the arrow is hidden, not greyed out. They overlay the cards and never push them.
- Keyboard: Tab reaches ONE card per row (roving tabindex), ← / → move within the row, Enter opens, Shift + F10 or the context-menu key opens the card menu, Tab leaves the row.

**Hero**
- Never rotates by itself. ← / → buttons on hover and focus, dots below, ← / → keys when the hero has focus. The play button is the primary; "Details" (glass) opens the title page.

**Title page**
- "Abspielen" is the primary. The language switcher picks the copy; the choice is remembered per title.
- "Auf meine Liste" toggles in place. Its two labels ("Auf meine Liste" / "Auf meiner Liste") sit in one `swap` cell, so the button keeps the width of the longer label and nothing beside it moves. The icon changes from plus to check inside the same 20px box.
- Episode row: click plays the episode when it is available; the row has no hover play icon that appears or disappears. A missing episode row is not clickable and shows "Auf {{lang}} wünschen" when that applies.

**Menus, tooltips, feedback**
- Menus open on click, never on hover. Esc or a click outside closes; focus returns to the button that opened it. ↑ / ↓ move, Enter picks.
- Icon-only buttons show their `aria-label` as a tooltip (`tip`) after 500ms, below the button, never covering it.
- Confirmations ("Zu {{name}} hinzugefügt.") are a toast at the bottom left for 4 s. It overlays the page and never pushes content.

**Grid (Browse, search, lists)**
- Same card and same menu. "Mehr zeigen" loads the next 60 below and keeps the scroll position and focus where they were.

**Touch at tablet widths**
- No hover: the "more" button is hidden; a long press on a card opens the card menu as a bottom sheet.

## Home rhythm (Catodi)

Today Home is up to 12 rows of identical poster cards (Neu hinzugefügt, Filme, Serien, four genres, then one row per collection), and Filme and Serien repeat most of Neu hinzugefügt. After three rows nothing tells them apart. The fix: **every kind of row has its own shape**, rows are grouped under section heads, and a title appears at most once above the collections.

| Section (`secthead`) | Row | Shape | Data |
|---|---|---|---|
| Für dich | Weiterschauen | 16:9 cards with progress | next-up API exists (not on Home yet) |
| Für dich | Neu verfügbar | ONE `arrivals` panel with stacked mini posters and a green edge, not a row | built (client-side, last 14 days) |
| Neu in der Mediathek | Neu hinzugefügt | posters split by `daymark` (Heute · Diese Woche · Früher) | built (`added`) |
| – | Für heute Abend | `spot`: one unwatched title, big backdrop, a reason ("weil du … mochtest") | proposal; until "more like this" exists, pick a well-rated unwatched title in the viewer's languages |
| Entdecken | Genres | `genre` tiles, one per genre, coloured ground (`cover-*`), count, links to Browse with the genre filter | built (genres exist; tiles replace the four genre rows) |
| Entdecken | Am besten bewertet | `rank` cards with big outlined numbers, top 10 | proposal, from `imdbRating` |
| Entdecken | One genre in depth | `gpanel` (tinted label block, "214 Titel, 38 ungesehen") leading a poster row; at most two, different genres each visit | built data, new shape |
| Sammlungen | All collections | ONE row of `boxset` cards (fanned posters, count, years, "1 von 3 gesehen") instead of a row per collection | built (collections ≥ 2 titles) |
| – | Mehr | outline buttons: Wünsche, Fernseher anmelden, Wer schaut?, Einstellungen | built |

- **The hero is a pick, not a copy of a row.** Today the server takes up to 5 hero titles from the newest of `recently-added`, so the hero repeats the first cards of the row below, and hero slides 2–5 are almost never seen (the hero never rotates by itself). Instead: slot 1 is the newest Weiterschauen entry (the next episode for a series) when it was watched in the last 3 days and has a backdrop, with its resume point; it then leaves the Weiterschauen row. The other slots (all of them otherwise): 1–3 titles, unwatched, with a backdrop, in the viewer's languages, not in Weiterschauen, scored by newness and rating, and changed once a day. The kicker says why ("Gut bewertet · noch nicht gesehen", "Neu", "Weil du … mochtest"), never the name of a row on the page. Primary button: "Abspielen" (film) or "Weiterschauen" / "S1 · F1 abspielen" (series); "Details zeigen" is the secondary.
- **Each title once per Home.** The server fills slots in this order and leaves a title out of every later slot: Weiterschauen, hero, Neu verfügbar, Neu hinzugefügt, Für heute Abend, Am besten bewertet, genre rows. Genre tiles and box sets don't count (they aren't single titles). Do not just cut the first N cards of Neu hinzugefügt: the row then hides the newest titles.
- **Wide card without a backdrop** (Weiterschauen): the poster sits on `ink-200` inside the 16:9 frame (`art wide nobd` + `inposter`), progress bar as usual. The title is printed once, below the card, never inside an empty frame.
- **Drop the Filme and Serien rows** on Home; the tabs are one click away. If they stay, they must leave out titles already shown in Neu hinzugefügt.
- **Genre colours** are fixed per genre so people learn them: Drama `cover-plum`, Action `cover-rust`, Komödie `cover-ochre`, Thriller `cover-slate`, Abenteuer `cover-teal`, Krimi `cover-wine`, Animation `cover-indigo`, Doku `cover-moss`; other genres cycle through the same eight. Text on them is cream only.
- **Never "Untitled"**: a card without a title in the viewer's language shows the original title, then the file name. The live app shows many "Untitled" cards today.
- **TV**: same order and section heads; genre tiles and box sets are focusable tiles (`tvf`), the spotlight is skipped because the TV hero already does that job.
- Phone: the same sections, rows scroll sideways, the spotlight is a tall card.

## Films and series apart (Catodi)

**Series cards carry an episode band; films don't.** A band at the bottom of a series poster (`eps`) says how many episodes there are and how many you have watched, in bold cream for the number, `sand` for the rest. The line under the title starts with **Serie** in bold (`kind`): "**Serie** · 2 Staffeln". Films keep "2021 · 1 Std. 44 Min.".

| State | Band (de) |
|---|---|
| Not started | **32** Folgen |
| Started | **18** / 32 Folgen (first number = watched) |
| New episodes since you last watched | **● 2 neu** (`available` green, own line), then **14** / 16 Folgen |
| All watched | **32** / 32 Folgen ✓, the card gets `seen` (poster at 55%) |
| One episode | **1** Folge |

- Languages: Folge/Folgen · episode/episodes · episodio/episodi · épisode/épisodes · episodio/episodios; "neu" agrees: neu · new · nuovi · nouveaux · nuevos. Build the strings with ICU plurals, the numbers with `Intl.NumberFormat` (de/it 1.504, en 1,504, fr 1 504 with a narrow space, es 1504 and 12.504).
- The band wraps only between groups (`.g`: "14 / 16", "Folgen"), never inside one, and grows upwards; the ✓ stays with its word. Tested at 1.293 / 1.504 in all five languages on the narrowest desktop card (150px) and on TV.
- No watch data (guest, new profile): only "**32** Folgen". Not in the library (requests): no band.
- New episodes are green, never amber (amber is focus on TV and the primary action elsewhere).
- Wide cards (Weiterschauen) don't get the band: "S2 · F4" already says it is a series.

**Title pages show the poster.** Film and series, desktop and TV: the poster beside the title (desktop 240–260px, TV 240–260px at the left edge), the backdrop behind everything. It confirms you landed on the card you chose. Phone keeps the backdrop alone (too narrow for both).

## Title pages: cast, "Mehr wie das" and nice to haves (Catodi)

Order below the hero on film and series pages: (episodes), Besetzung, Mehr wie das, then the collection the title belongs to. On TV the same rows sit one Down press below the page; the hint "▼ Besetzung, Mehr wie das" says they are there.

- **Besetzung** (CastCard): built as text, up to 20 names. Proposed: draw the photos the contract already carries, and make each person a link to the person page.
- **Mehr wie das**: planned for M6 (pgvector). Until then, fill it from the same collection, the same cast or director, then the same genres, from the library only. Each card says why in one `why` line ("Auch mit Alba Ferri", "Gleiche Regisseurin", "Ähnliche Stimmung"). The last card may be a title that is not in the library, as a `pending` card with "Wünschen" for people who can request.
- **Collection link**: "Teil der Sammlung „…“ · N Titel" under the overview, and a collection card at the end of the page. Collections are built; this only links to them.

Nice to haves, all proposals (drawn ones are on the canvas):

| | What | Why |
|---|---|---|
| Drawn | **Person page**: photo, short bio, "In deiner Mediathek" with roles, "Nicht in der Mediathek" with Wünschen, "Alle abspielen" | Cast becomes a way to browse; missing titles turn into requests |
| Drawn | **Sticky title bar** on long title pages: poster, name, the primary play button, My list, search | Play stays one click away while reading cast and suggestions |
| Drawn | **Quick search** (`/` or Cmd/Ctrl + K): recently watched, recent searches, jump to pages, Enter opens, Cmd/Ctrl + Enter opens a new tab | Fastest way anywhere on desktop |
| Drawn | **Keyboard shortcuts**, listed with `?`: `/` search, `g h` / `g f` / `g s` / `g l` / `g w` go to Home, Films, Series, My list, Wünsche, `m` My list, `p` play, Esc back. Single keys only when no field has focus | Power users stop reaching for the mouse |
| Text | **Back restores the place**: scroll position, the row's horizontal position and the focused card | Browsing → title page → back is the most common loop |
| Text | **"Neue Folgen" badge** on series cards when episodes arrived since you last watched | Tells you a series is worth opening again |
| Text | **Mark watched**: "Als gesehen markieren" for a film, an episode, or "Staffel bis hier" in the card and episode menus (the API exists) | Fixes progress after watching elsewhere |
| Text | **Skip intro / Abspann überspringen** in the player once markers are produced (the rule exists, no markers yet) | Saves time on every episode |
| Text | **Remember the language per title**, and show it on the card meta ("zuletzt auf Italienisch") | Fewer clicks in mixed-language households |

## Build defaults (fix round, Catodi)

Answers to the build agent's open questions. Build with these; the design follows if something changes.

1. **Glass.** Two tokens: `glass-bar` (scrolled header, sticky title bar: `ink-000` at 80%) and `glass-layer` (menus, popovers, dialogs, track menus: `ink-200` at 88%), both with `glass-blur` 20px and saturate 1.2. Text contrast is checked against the solid colour, so the blur is decoration only. **No blur on TV** (2021 LG/Tizen): solid `ink-200`. Also solid in Contrast, with `prefers-reduced-transparency`, and where `backdrop-filter` is missing. Classes: `glass-bar`, `glass-layer`; `menu` is glass by default.
2. **Header after scrolling.** Over the hero it is transparent. Once the hero's bottom passes under it (or after 24px on pages without a hero) it turns `glass-bar` with a 1px `line` underneath, in 180ms, background only. Height, content and positions stay the same: no shrinking, no logo swap, no layout shift. On title pages the sticky title bar takes its place (see DeskFilmSticky).
3. **Sound and subtitle menus with many tracks.** The menu is `glass-layer`, as tall as the window has room for, scrolls inside with sticky group heads (`over`), and fades out under a small arrow where more rows follow. Order and groups:
   - Sound: your profile's languages first (in profile order), then "Weitere Sprachen" A–Z, then "Kommentare" (tracks whose title says commentary) last. Label per handoff: `Deutsch · AC3 · 6 ch · Commentary`; the current track has the check and `glow-fill`.
   - Untertitel: "Aus" first, then your languages, then "Weitere Sprachen". Inside a language: normal, then "nur Schilder" (forced), then "für Hörgeschädigte" (SDH), as the second line of the row, never as separate groups. A forced track in the audio language is noted under "Aus": "Schilder auf Deutsch werden immer gezeigt."
   - From 12 tracks on, a filter field sits on top ("Sprache suchen"), focused on open with a mouse or trackpad, never on touch (it would bring the keyboard up); ↓ leaves it for the list. TV: same groups, 7 rows visible, the list scrolls with focus, no filter field.
4. **Audio offset.** A −/+ stepper with the value between, not a slider: precise, works the same with a remote. Steps of 50 ms, long press repeats, range ±2000 ms, value in `mono` ("+150 ms", "0 ms" = "synchron"). "Zurücksetzen" appears only when it is not 0. It applies to this title on this device and is remembered there.
5. **Progress bar on hover.** The hit area is always 24px tall; inside it the bar is 4px at rest and 8px on hover (visual only, nothing around it moves), with a 16px `glow` thumb. Above the pointer: the time in `mono` 13 on a `glass-layer` pill, and above that a reserved 160×90 slot for the trickplay frame (already built for files over 5 min; without sprites the slot collapses and only the time shows). Buffered part: cream 25%. Later chapters: 2px gaps in the bar.
6. **Resume on desktop.** A `glass-layer` dialog, 480px wide, centred over the page it was opened from, with `veil` behind. Top: the title's backdrop 16:9 with a bottom veil; then the name (with "S2 · F4 · Der Leuchtturm" for episodes) and a 4px progress bar with "noch 38 Min.". Buttons: "Fortsetzen ab 1:14:02" (primary), "Von vorne", "Zurück" (ghost). Enter = Fortsetzen, Esc = Zurück. Cover and title are **not** links (a big click area next to the buttons invites misclicks). When the dialog was opened from anywhere except the title page (Weiterschauen on Home, lists, search), a quiet text link "Zur Titelseite" sits under the buttons, in `sand`, last in the tab order. Opened from the title page, the link is left out: Zurück already goes there.
7. **Edge spacing for Back.** One rule everywhere: the button's outer edge sits on the page gutter. Desktop 48px (`space-12`), tablet 24px (`space-6`) from the left, centred in the 72px top row; phone 16px (`space-4`) below the safe area; TV `tv-safe-x` × `tv-safe-y`. The player uses the same values, so Back never jumps when the page changes.
8. **Download on the title page.** Wherever the device keeps files: phones, tablets and browsers at any width (OPFS), decided by platform, never by width; never on TV (owner, 13 Dec 2026, VAPP-30). Needs the `download` flag. Where the person may download, a fourth button joins the row next to My list, Von vorne and Teilen: "Laden" with the download icon. States in the same button, as wide as its word (while the number counts, as wide as "100 %" needs): idle, a progress ring with % ("Lädt · 42 %"), then a check "Geladen"; tapping a loaded title opens a sheet with the quality and "Download löschen". Quality defaults to "Mittel · 720p" (the app default); a long press or the sheet picks Original, Hoch, Mittel, Niedrig with the size of each. Without the flag the button is absent, not disabled.
9. **Hero dots.** Desktop: arrows on hover and focus, dots clickable (each a 44px target around the small bar). Phone: dots under the buttons, swipe to change, dots not tappable but announced ("Titel 1 von 3"). The phone board had none by mistake; fixed.
10. **Hero when nothing qualifies.** Slot 1 goes to a Weiterschauen entry watched in the last 3 days (rule above) whenever there is one. Otherwise fall back in this order: well-rated unwatched title in your languages → any unwatched title with a backdrop → the newest Weiterschauen title, labelled "Weiterschauen" with "Fortsetzen ab …" (and then left out of the Weiterschauen row) → no hero. Without a hero the page starts with the header and the first section; the header is solid `ink-000`, not glass, and the language chips sit under it.
11. **Playback error screen.** Same pattern as the error state in StatesDesk, inside the player: the last frame dimmed with `veil`, the message and what still works ("Der Fernseher kann diese Datei nicht abspielen. Die italienische Fassung geht."), then the handoff's buttons: "Erneut versuchen" (primary), one per other playable copy ("Deutsch · Extended"), "Problem melden", "Zurück". Under them a "Details" fold-out (closed by default) with the error code and technical lines in `mono`, plus "Details kopieren". Because a report is kept automatically, say so: "Dein Admin sieht den Fehler bereits."

## TV rules (Catodi)

The TV is its own app, not the desktop on a big screen. Built and checked on an LG C1 (webOS 6, Chromium 79), 1920×1080, viewed from the sofa. Every TV screen has a board on the "TV" page of the screens canvas; build from those, not from desktop boards.

**Navigation model**
- **Menu on top**: Start · Filme · Serien · Meine Liste · Sammlungen, then (on Start and Browse) the language toggles `DE IT EN`, search, the profile. The tabs are text toggles (`tvtab`): selected = cream with an amber underline, focused = amber pill with bloom. The language toggles are on/off chips (Chip README: on = cream with a check, off = outline with an empty ring; focus adds ring, bloom and scale and keeps the on/off look; owner, 13 Dec 2026). Same size in every state, so nothing moves.
- **Stage + rows**: the upper half is the *stage*; it always describes what has focus. The lower half holds rows. The focused row sits at a fixed line (≈ 600px from the top); rows above it leave the screen, they never overlap the stage.
  - Title card focused: its backdrop, name, facts, two-line overview, languages.
  - Genre tile focused: the genre colour washes the stage, the genre name huge, "645 Titel · 112 davon ungesehen", three fanned posters.
  - Box set focused: the collection's fanned posters, count, "1 von 3 gesehen", and "Als Nächstes: …".
- **One focus path**: Up/Down moves between the menu, the stage's buttons and the rows; Left/Right moves inside a row. Each row remembers its focused card. Nothing is reachable only by pointer.
- **OK opens, ▶︎ plays.** OK on a card opens its title page (never starts playback; a collection opens the collection). The remote's play key plays at once. Long OK opens the card's options panel.
- **Back**: closes a panel → leaves a row to the menu → on Start asks "Catodi verlassen?" with "Bleiben" focused.

**Focus**
- Exactly one focused thing on screen, always visible: amber ring + `focus-bloom` (Android TV: the ring only, no bloom); cards and photos scale 1.08 on the art only, buttons fill amber.
- **On TV amber means focus.** Buttons at rest are glass or ink; the primary action gets amber only when focused. Never two amber things at once.
- Focus starts on the most likely action: Play on title pages, the first card of the first row on Home, "Bleiben" in the leave dialog, "Abbrechen" in sign-out.

**Panels, not popovers**
- Menus, options and settings open as a **panel from the right** (`tvpanel`, 680px, full height, solid `ink-200`, the rest dimmed). Back closes it; focus stays inside while it is open. Ton and Untertitel are one panel with two tabs.
- Rows in panels (`pr`): 84px, name 26px + one 22px line. Lists scroll with focus and fade at the bottom (`tvfade`); never a browser scroll bar.
- Dialogs are whole screens on the title's backdrop (Weiterschauen, Fehler, Verlassen), not small boxes on black.

**Type and labels**
- Nothing under 22px. Overlines are 22px on TV. Titles 2 lines max, overviews 2–3 lines.
- Track labels are words: "Deutsch / Stereo", "Italiano / 5.1 · Originalsprache", "für Hörgeschädigte", "nur Schilder", "Kommentar der Regisseurin". Language names start with a capital, in the language itself. Codecs and bitrates only under "Details".
- No technical status in the player ("matroska", "converted"); the error screen says what happens and what still works.
- A card without artwork shows a quiet frame with the film glyph; the name is printed once, below.

**What the TV keeps from desktop**: glow focus, sections with overlines, genre colours (tiles, rail dots, stage wash), box sets, round cast photos with roles, "Mehr wie das" with its reason line, the cat (sign-in, leave, screensaver, "Wer schaut?").

**What the TV drops**: filter chips (Browse has a genre **rail** with genre-colour dots and counts, and a "Sortieren" item), hover, tooltips, right-click and ⋯ menus (long OK instead), glass and blur, sticky bars, the spotlight card (the stage does that job), quick search and keyboard shortcuts, requests and downloads (the TV shows request status read-only; "Wünschen geht am Handy"), profile editing, admin.

**Built for Chromium 79 (LG C1, webOS 6)**
- No flex `gap` (use margins: `> * + *`), no `inset` (use top/right/bottom/left), no `aspect-ratio` (fixed sizes or padding-top), no `:is`/`:where`/`:focus-visible`, no `color-mix`, no `backdrop-filter`. Grid `gap` is fine.
- Animate only `transform` and `opacity`, 180ms. The bloom is a box-shadow that switches with the class, never animated.
- Video is a hardware layer: screenshots of the player show black, so design player overlays over a dimmed frame.

**Screens on the TV page**: Start (first screen, focus in a row, on a genre tile, on a box set), Filme/Serien with the genre rail, Meine Liste with the options panel, Sammlungen, one Sammlung, Film, Film one Down press lower (cast, Mehr wie das), Serie, Person, Suche, Player bar, Ton panel with Tonversatz, Untertitel panel, Weiterschauen, Nächste Folge, Wiedergabefehler, Wer schaut?, PIN, Einstellungen, Abmelden, Catodi verlassen?, Anmelden mit Code, Bildschirmschoner.

## Catodi Music: build answers (26 Nov 2026)

Answers to the builder's 36 questions, same numbering. Boards on the Music canvas were changed to match where they disagreed.

**App frame**
1. **Wrapped** is a card on Home at every width while it is in season (2), and a row "Dein Jahr in Musik" in the Mediathek list (6) all year, with past years. Not a sidebar entry.
2. The Home card appears the day the year's Wrapped is ready and stays until 31 January.
3. **Radio**: drop the entry for now. Radios start from ⋯ menus and appear as generated covers in "Für dich gemacht" on Home. A Radio page comes back only with a design.
4. **Account menu** on the avatar (label "Konto"): the profile line ("Max hört zu · wechseln", once profiles exist), Einstellungen, Verwaltung (admins), Anderes Gerät anmelden, Abmelden. Desktop: a `menu` popover; phone: a sheet from the avatar in the Start header.
5. **Back**: one rule. From 768 up, the content area has a top row (`mtop`) with back and forward on the left and the avatar on the right; from 1024 to 1199 it also holds the search field. No glass "Zurück" buttons on desktop pages. Phone: a back chevron top left on every page below a tab's root.
6. **Phone extra sections**: (a) a short list at the top of Mediathek, as rows with icons, not outline buttons: Playlists, Podcasts, Downloads, Charts, Wünsche, Dein Jahr in Musik. Four tabs stay.

**Player bar**
7. One bar, two sizes (boards fixed). From 1200: cover, title and artist with a heart · shuffle, previous, play, next, repeat above the scrubber with times · output pill, queue button, volume. 768–1199: cover and title · previous, play, next above a thin scrubber · output pill (icon only at 768) and queue button. 1900 is the same as 1440. The queue button always stays; while the column shows it is pressed and closes it.

**Now playing, lyrics, queue**
8. Desktop and tablet: (a) a full-window Now playing (board NowPlayingDesk): big cover left, Songtext / Warteschlange / Credits tabs right, the player bar stays as the only controls. Esc or the chevron closes.
9. Now playing ⋯: Zur Playlist hinzufügen, Radio starten · Zum Album, Zum Künstler, Credits · Teilen · Gefällt mir nicht (last, after a divider).
10. **Sleep timer**: the moon opens a sheet (phone) or popover (desktop) with 15, 30, 45, 60 Min. and "Ende des Titels". While it runs, the button shows the time left ("23 Min."), and the sheet offers "Timer beenden". The last 20 s fade out.
11. Queue below 1440: (a) the 360px column as a slide-over from the right; Esc or the same button closes it; the page stays.
12. The desktop queue column is editable: grips on hover and focus, the same tap sheet on touch, right-click menu (Als Nächstes, Entfernen, Zum Album), "Leeren" in its header.
13. **History**: no separate view. Scrolling up above "Jetzt" shows "Zuletzt gespielt" (last 50, dimmed, tap plays again). The "Verlauf zeigen" button is gone from the board.
14. Tapping the "Jetzt" row opens Now playing; if Now playing is already open, nothing happens. Pause lives on the play button only.

**Play on and take-over**
15. **Single choice** in v1 (board redrawn): one target at a time, radio rows, no vendor grouping. Several DLNA renderers can't be kept in sync, so multi-room comes back only if sync is solved.
16. **Take-over**: neither button is amber, both are equal (`btn`). Focus starts on "Weiterhören". Esc or close means "Weiterhören" (someone is there and answered); only the 10 s timeout means "Lassen" (nobody is there). The line under the countdown says so.

**Library, search, album, artist, charts**
17. Offline on desktop was a mistake; removed from DeskAlbum. Downloads stay phone and tablet only.
18. **Artist header**: the round artist photo (200px) left of the name when one exists, and fan art as the backdrop if there is some, else the photo blurred and dimmed. A "Folgen" button (not a heart): followed artists feed "Neu von Künstlern, denen du folgst" on Home. Without a photo: initials on `ink-200`, as in CastCard.
19. Artist "Abspielen" plays **Beliebt** (most played here), then continues as artist radio. Without local plays it shuffles the discography. v1 has only "Hier am meisten gehört"; the Community toggle waits for a data source.
20. **Credits** open from all three: track ⋯, a "Credits" line under the album's track list, and Now playing ⋯.
21. Yes: on desktop, hover or focus shows a round play button on the cover (bottom right, 44px); clicking it plays, clicking anywhere else opens the page. Touch has no hover button.
22. Yes: cards get the ⋯ (`cmore`, as in Catodi) and right-click: Abspielen, Zufällig, Als Nächstes, Zur Warteschlange, Radio starten, Zur Playlist hinzufügen.
23. **Track ⋯** order: Als Nächstes spielen, Zur Warteschlange · Zur Playlist hinzufügen, (later) Offline behalten · Radio starten · Zum Album, Zum Künstler, Credits · Teilen · Gefällt mir nicht. "Gefällt mir" is the heart on the row and in the player bar, not a menu item.

**Playlists**
24. (b) A page (board PlaylistsDesk): a cover grid, "Neue Playlist" as the first tile; generated 2×2 covers from the first four albums. The sidebar keeps the list; its "+" opens the same name field inline.

**Podcasts**
25. Listeners never see server storage. The server keeps the latest episodes of subscribed shows on its own and fetches others when played; no "Laden" or "Auf dem Server" for listeners. Storage lives in Verwaltung. "Laden" stays the word for the device.

**Wünsche (requests)**
26. **Wünsche**, as in Catodi: "Meine Wünsche", "Zu entscheiden" (managers), "Alle".
27. One tap is enough. After it, the button turns into the status ("Gewünscht") and a line says "Ein Verwalter gibt das frei." for people without auto-approve. Version, quality and note are gone from the board.
28. A whole artist: (b) a small menu under "Wünschen": "Alle fehlenden Alben (7)" and "Nur neue Alben". Popover on desktop, sheet on phone.
29. Yes: the requester sees the reason in plain words and "Erneut versuchen" (once a day per request). "Andere Version versuchen" is gone with the version choice.

**Wrapped**
30. Phone: a six-page story. 1 Dein Jahr (hours, big number) · 2 Pro Monat (on the board) · 3 Dein Künstler Nr. 1 (photo) · 4 Deine Top 5 (playable) · 5 Neu entdeckt (artists first heard this year) · 6 Dein Jahr auf einer Karte (shareable) with "Als Playlist speichern" (top 50). Desktop and tablet: the same sections as one scrolling page. The year picker and the full top songs list live on the "Dein Jahr in Musik" page behind the story.

**Settings and admin**
31. Abmelden: both, at the bottom of Einstellungen and in the account menu. Once profiles exist, the profile card replaces "Angemeldet als"; until then "Angemeldet als Max" stays at the top without a button.
32. "Farbe vom Cover" is not a setting (few settings): the player always tints towards the cover in Cinema and Paper, never in Contrast. Removed from the board.
33. Admin: (b) only the built pages plus the note. The note is the first block on Verwaltung: "Den Rest erledigt dein Assistent", with three example sentences to ask.
34. Scan settings are fixed defaults: folders are always watched (with a daily full scan as a safety net), loudness is always measured. The board shows status only ("Ordner werden beobachtet · letzter Scan 14:02").
35. Account screens: shared boards for both apps (sign-in, consent, agent approval, recover). OAuth consent first, because it carries the risk. Until then both apps keep the generic card on the system's tokens.

**Boards**
36. Yes. Drawn now: PlaylistsDesk, PlaylistDesk, MixDesk, PodcastShowDesk, NowPlayingDesk, PlayOnDesk, Home768 (the tablet frame). Since then also drawn: phone and tablet versions of Search, Album, Artist, Charts, Podcasts and Wünsche; desktop Wrapped; the track menu and the add-to-playlist picker; the sleep timer; empty states (Music canvas, pages "small" and "extra").

## Account screens (both apps)

One set of layouts for Catodi and Catodi Music, with the right mark and wordmark (screens canvas, page "account").

- **OAuth consent (proposal, W5.4):** only "Mediathek und deine Einstellungen sehen" starts ticked. Rights the person doesn't have are hidden, not greyed out. The two red rights (`admin.write`, `admin.secrets`) sit in their own red-outlined group, are never preselected, and when ticked: the tick turns `danger`, 365 Tage is disabled (90 at most) and the six-digit authenticator code appears. Verbinden stays disabled until the code is complete.
- **Agent approval:** says in plain words what will happen, including what does *not* happen ("Die Dateien auf der Festplatte bleiben"). One-time, expires after 10 minutes, needs the code. Ablehnen and Erlauben are the same size; Erlauben is primary. On desktop, a QR code opens the same question on the phone.
- **Recovery link:** signs in this device; a new password is optional. An old link shows "Dieser Link ist unbekannt, benutzt oder abgelaufen." plus "Neuen Link anfordern".

## Visual round fixes (27 Nov 2026)

Rules drawn from the visual round of the staging apps. They apply to video web, TV and Music.

- **Focus follows the shape.** The focus ring uses the element's own radius plus 3px, with a 3px offset. Never a square box around a rounded thing, never a glow that spills (T15, M21, V26). On the web, hover is a colour change only; the amber ring means keyboard focus and nothing else (M22). Hover and focus never show at the same time.
- **One line, then "…".** Card titles, queue rows, cast names and episode titles are one line with an ellipsis. Never clipped mid-letter, never wrapping into the next element (T11, T13, M5). Exception: the player's own title may take two lines on phone.
- **One way to say time.** Remaining time reads "noch 38 Min." under an hour and "noch 1 Std. 5 Min." from an hour on (never "65 min"), rounded the same everywhere at the same moment (T16). Clock times follow the language: 22:25 in German and Italian, 10:25 PM in English.
- **Unnamed episodes** read "Folge 1", never "1. 1" (T12). Episode rows show the number once: "1 · Pilot" (V24).
- **Popovers sit at their button.** Menus, the sleep timer, the output picker and the track menu open anchored to the control that opened them and flip to stay on screen (M8, M23, V32). Tooltips flip inside the viewport, disappear when focus moves, and never show on touch (M20, V12).
- **Nothing moves on hover.** The volume slider is always visible next to the speaker (V10). See also Interaction states.
- **Seeking always answers.** Every seek shows where you are going: on the web and TV scrubber the target time (and the preview frame if there is one), with the controls hidden a "−10 s → 1:13:52" pill. During the seek the last frame stays on screen with a small spinner; never a full-screen "Lädt…" (T1, T2, T5, V9). Boards: TvSeek, TvSeekHint, DeskPlayerScrub.
- **Touch:** the first tap on video only shows the controls (V3). On an upright phone, the title gets its own row of two lines; the top row holds only Back and one icon (V2, PhonePlayerTall).
- **Width:** content stops at 1600 px and centres at 1900; header and body share the same edges (V8). Below 1200 px the film page has no third column (V1, DeskFilm1024).
- **An empty thing explains itself.** An empty season, collection, queue or search always gets one sentence saying why, plus at most one action (V5, M10, DeskSeasonEmpty).
- **Music queue with nothing playing (M1):** the bar stays, reading "Gerade läuft nichts" (DeskEmpty). The queue column opens and closes with the queue button and Esc at every width, the button shows a pressed state, and the column starts closed until something has been played.
- **Later ideas** came in as our own drawings, not copies: DeskNew, DeskFilters, DeskCollection, SettingsHome, SettingsPlayback, DeskPlayerMore, TvStillWatching. We keep our missing-art style (ink-100 with the title in cream), not stripes.

## Imagery

- Posters 2:3, backdrops and stills 16:9, music covers 1:1; all with `radius-md` (stills and small covers `radius-sm`).
- Missing artwork: `ink-100` with the title set in `title-3` cream; never a grey box, never a fake illustration.
- Hero backdrops: full bleed, a `veil` gradient from bottom-left so text always meets 4.5:1.

## Iconography

- Line icons on a 24px grid, 2px stroke, round caps and joins, `currentColor`, drawn in the Lucide style; playback icons (play, pause, next) are filled. Icon-only buttons always have an `aria-label`.
- Icons sit at 20px in UI text, 24px in the player and 32px on TV.
- No emoji. The cat is the only illustration.
- Download is `i-download` (arrow onto a line), never a chevron.

## Logos

- Use the files in the Logos asset group; never redraw the marks. Catodi: cat behind a 4:3 CRT. Catodi Music: the same cat behind a vinyl record.
- Wordmark is live type: "Cat" in `glow`, "odi" in `cream`, Atkinson 800; Catodi Music adds "Music" in 400 `sand`.
- See the Logo component for sizes, light and mono versions.

## Layout direction: "Late show"

The chosen direction: the backdrop is the room. Home and title pages open on a full-bleed backdrop with a left and bottom veil, a big title, one facts line and one amber button with a soft glow; rows rise out of the dark below. Screens for every flow are on the "Catodi screens" canvas.

## Components

**One stylesheet for both apps: `components/bundle.css`, on top of `tokens.css`.** Every colour, font and shadow in it is a token variable; the screens on the "Catodi screens" and "Catodi Music screens" canvases load exactly these two files, so the system and the screens cannot drift. To mirror it in React Native, read the class rules as component specs. `components/placeholder-art.css` holds the stand-in posters used in previews and mockups only; the apps show real artwork.

Classes are short and unprefixed: layout helpers (`row`, `col`, `g8`…`g64`, `grow`), type (`display`, `display-sm`, `t1`–`t3`, `body-lg`, `cap`, `over`, `mono`, `tv-*`), colour helpers (`sand`, `dust`, `glow`, `req`, `ok`, `danger`), icons (`i i-play` …, mask icons painted in `currentColor`) and the components below. Wrap a screen in `scr` (plus `phone`, `desk` or `tv`); Paper is `data-theme="paper"` on the root.

- **Actions**: Button (`btn` + `primary | glass | outline | ghost`, `icon`, `lg`, `hero-glow`).
- **Navigation**: Navigation (`topnav`, `tabbar`, admin `side`; Music `mside`, `mqueue`, `pbar`).
- **Selection**: Chip (`chip`, `lang`, `badge`), LanguageTable (`ltab`, `lrow`, `radio`), CopySwitcher (`seg`), Switch (`switch`, `box`).
- **Content**: Hero (`backdrop` + `veil-left`), PosterCard (`card`, `art poster|wide`, `prog`, `pending`, `why`, `eps`, `seen`, `kind`), CastCard (`cast`, `ph`), Home rows (`secthead`, `daymark`, `arrivals`, `spot`, `genre`, `gpanel`, `rank`, `boxset`), ContentRow (`rowhead`, `track`), EpisodeRow (`ep`, `still`), EmptyState (`empty`), Skeleton (`skel`).
- **Player**: Scrubber (`scrub`), Menu (`menu`, `mi`), TvFocus (`tvfocus` for buttons, `tvf` for cards).
- **Forms**: Input (`field`, `input`, `hint`, `err`).
- **Requests**: RequestStatus (`status`, `steps`).
- **Music**: TrackRow (`tr` + `playing | disliked | missing`), PlayerBar (`mini`, `pbar`, `out`), OutputPicker, GeneratedCover (`cover gen gen-*`).

### Catodi Music layouts by width

- Below 768: bottom tab bar (Start · Mediathek · Suche · Playlists; Settings opens from the account picture, Downloads sits in the library), mini player above it.
- 768–1023: an 84px icon rail (`mrail`, every icon with an `aria-label`), no top bar.
- 1024–1199: rail plus a top bar (`mtop`: back, forward, search with the `/` shortcut, account).
- 1200 and up: the 240px labelled sidebar (`mside`: Start, Mediathek, Suche · Entdecken: Charts, Podcasts, Wünsche · Playlists with "+"); the content keeps a slim top row with back, forward and the account avatar. From 1440 the 360px queue column (`mqueue`) sits beside the content. The 88px player bar (`pbar`) runs along the bottom at every width from 768 (see build answer 7).

### Contrast theme

`data-theme="contrast"` on the root: pure black, white text, brighter amber, and every surface (groups, sheets, menus, inputs, chips, secondary buttons, the mini player, tab bar, sidebar, player bar) gets a 1.5px `line` border that meets 3:1, because shade alone does not separate surfaces there.

### Lyrics and the queue

- Lyrics (`lyric`): the current line in cream, the next lines in `dust`, sung lines in `sand`; the translation sits under each line in `body` size. The source (LRCLIB, the translation service) is named once under the scrubber.
- Queue editing: every row has a drag handle (`grip`, 44px). Tapping the handle opens the same moves as a sheet: Als Nächstes spielen, Nach oben, Nach unten, Entfernen. While dragging, the row lifts (`tr dragging`) and an amber `drop-line` shows where it lands.

## Decisions to settle with the product

- **Hero rotation:** the hero never rotates by itself (motion budget, TV, reduced motion). Desktop and phone change it by swipe or arrow keys, with the dots as position; TV follows focus.
- **Duplicates and trash:** shown in Admin because they exist today (move to the library's trash folder, purge after 30 days). If the product decides Catodi never touches media files, drop both entries; nothing else depends on them.
- **Not built yet but drawn:** profile editor ("Profile verwalten"), per-profile language settings in Settings, grouped admin sidebar, Weiterschauen row on Home, TV search, TV screensaver, phone keyboard for TV search. Treat these as proposals until a spec exists.

## Catodi Music

Same room, record on. Everything above applies; in addition:

- The cover is the only picture and is always square. The player may tint `ink-000`/`ink-200` towards the cover's hue at fixed lightness (L* 10 / 14) so text contrast never changes.
- The output (where it plays) is always one tap away, next to play. Focused, selected and playing never look alike: focus = ring, selected = check, playing = `glow-fill` + amber title.
- Nothing hides: disliked tracks are sand with words, offline-missing ones dashed, albums not in the library dashed with a blue Request.
- Desktop layout: sidebar (240) + content + queue column (360) + full-width player bar (88), on one 8px grid.
