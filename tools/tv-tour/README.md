# TV tour

Walks tv-web through every screen with remote keys, saves one shot per screen and checks each one: the focused
element is visible and inside the safe area (96 × 54, 8 px slack for the focus scale-up), no two lines of text
overlap, no text under 22 px. Shots and a `report.md` (screen, status, findings, shot) go to `$SHOTS`.

Screens, in order: sign-in code, the exit question from the code, "Choose another server" (D22), Home, Home rows, a genre tile and a box set on Home's stage (each checks that the focused row's cards start on
the 640 px line), Home menu (Up lands on the open tab, Up there does nothing, Down goes back to the card), Movies, a film, its
second screen (cast, More like this), a person, the player bar (playback starts at the resume point the title page names), the Magic Remote (a twitch leaves the picture alone, a real move brings the bar up
unfocused and it hides after 3 s, a click on the picture pauses and plays, one press as click and OK in either order toggles once; the cues clear a loaded preview frame, also with a cue on screen and the pointer on the scrubber), OK on a peek after a row of Lefts (the
row's seek first, then the pause), Up from a peek then OK on the preview, a preview that jumps when the bar goes, the audio menu, the subtitle menu,
the cues following the bar under a panel, a ±10 s button adding to a row of Lefts and Back on a pending row
(the row's target is the last heartbeat, no seek on the way out), Series, a series, an episode's options (held OK: the whole description, the season marked up to it), a playback error (the copy that failed is not offered), My list, a card's options (held OK), Collections, a collection (OK opens it, the next part first), a genre chosen in the Movies rail, the order panel,
Search with the on-screen keyboard, a person from its people row (Back lands on them again), the avatar's panel, Settings, the sign-out question (never confirmed), "Who is
watching?" (the fake turns a second profile on), the PIN pad, the exit question (Back on a card goes to the menu
first), the screensaver (the page's clock is moved on 4 minutes, `window.catodiSkew`; the key that wakes the TV gives the focus back to the card that had it). A step's `after` closes what
it opened once its shot is taken.

| Command | Does |
|---|---|
| `bun tools/tv-tour/tour.ts` | Local: Chromium at 1920×1080 against the fake server (`apps/tv-web/e2e-fake.ts`). First proves the checks on a planted page (focus in the overscan band, overlapping text, 14 px text), then tours; exits 1 on any finding, failed or skipped step. Under 2 minutes plus the tv-web build. Needs agent-browser, Chromium and ffmpeg on PATH; `E2E_NO_BUILD=1` reuses `apps/tv-web/dist`; `TOUR_SESSION=<name>` gives a parallel run (another worktree) its own browser |
| `bun tools/tv-tour/tour.ts --fullhd` | The local tour in the 1280×720 window LG gives an app on its Full HD models: the page zooms itself (`fitScreen`), boxes are still read in 1920×1080 pixels |
| `bun tools/tv-tour/tour.ts --c1` | The real LG C1 through the webOS inspector. Reports findings and exits 0; a screen the server's data cannot show (an episode that plays, no collections) is skipped |
| `bun test` (here) | The checks against planted snapshots (`checks.test.ts`) |

A finding that is known and owned elsewhere goes into the step's `allow` list in `tour.ts`, with its reason; the local run stays green so CI catches the next new one.

## On the C1

It needs the TV in Developer Mode, paired with ares-cli
(device name `tv` below) and the Catodi app (`tv.catodi.app`) installed and signed in to a test server, never to the
household's real one: playing writes resume points.

1. Open the app on the TV: `ares-launch -d tv tv.catodi.app`.
2. Start the inspector and forward it to this machine: `ares-inspect -d tv tv.catodi.app -P 9334` (keep it running).
   `curl http://localhost:9334/json` lists the app's page.
3. Run `SHOTS=.artifacts/tv-c1-tour bun tools/tv-tour/tour.ts --c1` (`CDP=http://host:port` if the inspector is
   elsewhere). The tour reloads the app once (the clock patch has to be in before the app's scripts; the sign-in is
   kept). If the TV shows a sign-in code, approve it on a phone within 5 minutes.
4. Read `report.md`. Video is a hardware layer on webOS: the player shots are black where the picture is.

Keys go in as trusted `Input.dispatchKeyEvent`s with the remote's codes (Back is 461, OK sends its char event), 400 ms
apart on the C1. Expect about 5 minutes for the whole tour.
