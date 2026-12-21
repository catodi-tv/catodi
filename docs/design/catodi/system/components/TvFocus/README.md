# TvFocus
The 10-foot focus state: `tvfocus` (buttons) or `tvf` (cards) = scale 1.08 + `focus-bloom` (4px amber ring + warm haze). One focused element on screen, always visible. Android TV (ui-core `tvFocus`) draws the ring only, with no blur or haze.

- Animate only transform and opacity (180ms). The bloom is a box-shadow that does not animate: it switches with the class, so 2021 LG/Tizen browsers stay smooth.
- Respect the TV safe area (`tv-safe-x`, `tv-safe-y`); a scaled card must stay inside it.
- TV only. Never on desktop or phone hover or press: scaling under a pointer moves the hit area (see Interaction states).
