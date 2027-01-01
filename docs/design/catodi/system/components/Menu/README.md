# Menu
A floating list of options on `ink-200` with `float` shadow: audio and subtitle menus, sort menus, overflow actions.

- Options are `role="radio"` (single choice) or plain buttons (actions). Selected: `glow-fill` row plus an amber check.
- Section heads in `overline`. Secondary info (5.1, SDH, Forced) right-aligned in `sand`.
- As tall as the window has room for; longer ones scroll and fade out under a small arrow where more rows follow.
- Opens with the focus on the selected row, else the first; ↑ / ↓ move, Esc closes and gives the focus back.
- Phone: becomes a bottom sheet (`radius-lg` top corners). TV: a right-side panel, items 64px tall at `tv-label`.
