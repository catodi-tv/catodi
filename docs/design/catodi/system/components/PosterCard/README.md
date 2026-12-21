# PosterCard
The title card: 2:3 poster, name, year, language chips (max 3, then +N), progress if started and availability. Nothing technical.

- Consumer provides: poster url (or none), title in the viewer's language, year or "Serie · N Staffeln", languages, progress 0–1, availability state.
- Progress sits INSIDE the poster as an amber bar on a dark track; the card never grows for it.
- Not yet available (requested, coming): `card pending`, a hairline outline frame with the title set in type and a blue badge. Feels like a promise, not an error.
- Markup on desktop: `<div class="card"><a class="cl" href>art, name, meta</a><button class="cmore" aria-label="Mehr zu {{title}}" aria-haspopup="menu"></button></div>`. One link, never a button inside the link.
- Hover / pointer: 2px `sand` outline around the art (3px offset), an underlined title, and the `cmore` button fades in. No lift, no scale, no expansion. Right-click opens the same menu. See "Desktop interactions" in the main README. TV focus: `tvfocus` (buttons) or `tvf` (cards) on the ART only (scale 1.08 + ring + bloom), never around the text. Phone press: no lift, just navigate.
- Sizes: phone 120px wide (3 columns at 390), desktop 176px, TV 240px. Title wraps to 2 lines, then clamps with the full name in `aria-label`.
- Series: an episode band inside the poster (`eps`: "**18** / 32 Folgen", new episodes in green on their own line) and "**Serie** · 2 Staffeln" as the meta line. A fully watched series adds `seen` to the card. Films have no band. See "Films and series apart" in the main README.
