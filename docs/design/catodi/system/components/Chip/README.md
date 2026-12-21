# Chip
Three kinds: filter chips (`chip`, toggles), language chips (`lang`, read-only labels on cards) and badges (`badge`, status).

- Filter chip: a `<button aria-pressed>`; selected = cream fill on ink text with a check in an ink disc, NOT amber (amber means "the one action" and focus); unselected = no fill, a `line` outline and an empty ring.
- Language chip: two-letter ISO code in caps; the viewer's own language gets `lang mine`. Max three, then `lang more` "+N".
- Badges: `new` (green text), `reqd` (blue text), `count` (amber, for the approval queue). Always a word, never colour alone.
- Toggles (owner, 13 Dec 2026) show their state by fill, outline and the disc: the disc is there in both states (a check when on, an empty ring when off), so nothing changes width. Focus is drawn on top (the ring; on TV ring, bloom and scale) and never replaces the on/off look: a focused chip still reads on or off from 3 m. On TV the language toggles, the title page's Audio and Version chips and Settings' languages are these chips; the menu's tabs and season tabs stay text toggles (cream text plus a fixed 3px amber underline).
