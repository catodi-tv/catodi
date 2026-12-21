# UI rules

Status: **M0 draft**, 2026-11-24 (W0.7). What a builder follows and what a visual reviewer checks for `apps/app`
(phone, tablet, web, Android TV) and, where it says so, `apps/tv-web`. Follows
[principles](../principles.md) 7 and 8. A screen that needs to break a rule
changes the rule here first, in the same merge. Rule numbers are stable; reviews cite them ("§4.2").

Values live in `packages/ui-core` (`palette.ts`, `tokens.ts`); this file says how to use them.

> **Wave 6 (D20):** the Catodi design system in [catodi/system](catodi/system/README.md) wins where this file
> differs: weights 400/700/800 with slight negative tracking on display titles, the `glass` button over artwork,
> the veils on backdrops, the 4px `space[n]` scale, chips that show state by fill only, and TV focus as scale plus
> `focus-bloom` (web TV apps) or the plain amber ring `tvFocus` (Android TV, DESIGN-8: no blurred glow). The components are in `packages/ui-core` (gallery: `/gallery` in a development build).

## 1. The short version

1. Build screens from `@catodi/ui-core` parts. If a part is missing, add it there, not in the screen.
2. Every number is a token (`space`, `size`, `radius`, `type`, `color`). No hex and no bare `fontSize` in a screen.
3. Amber is spent: focus, progress and the one primary action of a view. Never decoration, headings or icons at
   rest. Selected is cream (a line or fill with a second cue), never amber.
4. Every interactive thing shows focus (keyboard and D-pad) and press; with a fine pointer also hover.
5. Every string in en, de, it, fr, es through `packages/i18n`. German first: it is the longest.
6. Exactly one `h1` per route, in every state. Labels on every control.
7. Fast first: nothing waits for an animation (principle 7).

## 2. Colour and type

- Surfaces step `ink0` (app) → `ink1` (bars) → `ink2` (cards, sheets) → `ink3` (raised, pressed). Never pure black.
- Text is `cream`, then `sand`. `dust` only for disabled or decorative marks, never on TV and never for something
  that can be pressed. Text on amber is always `onAmber`.
- Text reaches 4.5:1 on its surface, state marks and the focus ring 3:1 (`palette.test.ts` checks the tokens).
  Over artwork, text sits on a scrim or a filled chip, never straight on the picture.
- Calm over clever: no backdrop blur, glass or gradient washes. Depth is the four ink steps, a hairline and light
  for focus. The artwork carries the colour.
- One family: **Atkinson Hyperlegible Next** (chosen for low-vision readability; do not swap it), weights 400-700;
  titles 700, tracking 0, never negative. Mono only for codes and timecodes, tabular numerals for numbers.
- Minimum text: 12 px on phone and web, **22 px on TV**. A text role (`type.*`) picks the TV size by itself.

## 3. Layout

- Spacing scale `space.xs` 4, `sm` 8, `md` 12, `lg` 16, `xl` 24, `xxl` 34. Nothing in between.
- Breakpoints by **width and pointer**, never by device name: phone < 768, tablet 768-1023, desktop 1024-1439,
  wide ≥ 1440. A page gutter of 20 / 24 / 32 from phone to desktop; content is centred with a max width.
- TV safe area: 96 px left and right, 54 px top and bottom (`tvSafe`). Only the focus ring may cross it.
- Labels wrap or the container grows; never truncate UI labels and never on TV. Titles may wrap to two lines;
  ellipsis is the last resort, with the full text in the accessibility label.
- No fixed-width buttons or tabs: size from content plus padding. Use start/end, not left/right.

## 4. Focus, hover, press

- **TV focus** is never an outline alone: scale by element width (card 1.08, button 1.06, wide row 1.03), a ring in
  `amberHot`, buttons fill amber. Everything is reachable with up, down, left, right, OK and Back; nothing is
  hover-only or long-press-only.
- 4.1 Opening a screen focuses its primary action (`autoFocus` on `Button`, `hasTVPreferredFocus` underneath).
  Returning to a row restores the last focused item. Back at the root asks before exiting.
- 4.2 **Web keyboard focus** is a 3 px `amberHot` ring, offset 2, on `:focus-visible` only: a mouse click shows
  none.
- 4.3 **Pointer:** touch keeps 44 px targets as real size (no `hitSlop` alone: react-native-web ignores it). Only a
  fine pointer at 1024 px and wider gets dense sizes; dense changes sizes, never what is reachable.
- 4.4 **Press:** scale 0.97. Full-width rows tint instead of scaling.

## 5. Motion (principle 7)

- Motion runs on `transform` and `opacity` only, never on layout properties.
- It never delays input or navigation: the state paints at once; a transition only decorates it.
- It fits the frame budget of the weakest device, the 2021 LG C1. An effect that drops frames there is turned down
  or off for that device class.
- Reduced motion: no scale, no slide; crossfades at most.
- Durations: press 90 ms, focus move 180 ms (`duration`).

## 6. Themes

One dark palette until a light one is designed. The app follows it on every platform; `userInterfaceStyle` is dark.

## 7. The cat (principle 8)

- The cat is the one from the logo (`Mark` in ui-core, from the brand master SVG): solid cream, peeking over the
  CRT. Same look as the logo, never redrawn per screen.
- It is small, brief and never blocks anything. It never appears in the player during playback. It respects
  reduced motion. Fewer good appearances beat many.
- M0 uses it on the hello and not-found screens. Candidate moments (empty rows, all caught up, slow first load,
  playback problem next to "Report a problem", server unreachable, onboarding, TV screensaver) are tried one at a
  time and kept only when they help.

## 8. States and words

- Every list has loading (a skeleton in the final shape), empty, error and content states, and the page header is
  there in each. A spinner only inside a button or for under a second.
- Empty states name the case and offer one action; never "Nothing here" alone.
- Not found is not "something went wrong": it says the thing is gone and offers a way back.
- No developer wording: no paths, env names or raw ids. Errors are translated from their stable `code`.
- Locale formats for numbers, dates and durations; full message strings with placeholders, never glued fragments.
- Language names in pickers are endonyms (Deutsch, Italiano).

## 9. Screenshots and axe

`tools/screenshots.ts` shoots every route of the web export at 390, 768, 1024, 1440 (fine pointer from 1024) and
TV 1920, and runs axe on each. A run is green when axe finds nothing and no page scrolls sideways;
`--compare <baseline>` also fails on a changed shot. The baseline lives in `docs/design/baseline/`; a package that
means to change a screen updates its shots in the same merge.

```sh
bun servers/catodi/main.ts &                      # the API on 7787
(cd apps/app && bun run export:web)               # capped heap: NODE_OPTIONS=--max-old-space-size=3072
bun tools/screenshots.ts .shots --compare docs/design/baseline
```

## 10. Review checklist

- [ ] Nothing wraps badly or is cut at 390 with German labels; no sideways scroll.
- [ ] Only ui-core parts and tokens; no hex or bare sizes in the diff.
- [ ] One amber action per view; selected is cream.
- [ ] Focus, press (and hover with a mouse) on every control; on TV the primary action has focus on open.
- [ ] One `h1`; labels on every control; 44 px touch targets; 22 px text on TV; reduced motion respected.
- [ ] New strings in five languages.
- [ ] axe green; the baseline changed only where the package meant to.
