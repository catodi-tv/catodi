# Button
A pill-shaped action: `primary` (amber) for the single main action of a screen, `outline` and default (filled ink-300) for everything else, `ghost` for dismissals.

- Exactly ONE `btn primary` per screen or sheet: Play / Resume, Request, Save. Everything else is outline, filled or ghost.
- Classes: `btn` + `primary | glass | outline | ghost`, `icon` (44×44, needs `aria-label`), `lg` (52px, hero and title page).
- Labels wrap; never truncate (German: "Fortsetzen · 38 min übrig"). Put the leading icon first, 20px.
- States: hover and pressed change the fill only (primary: `glow-hot`, `glow-pressed`; others: 8% / 16% of the label colour); focus is a 3px amber outline. Never scale, shift or change the padding on press.
- Disabled: `aria-disabled="true"` and a reason close by; never just greyed out.
- TV: same shapes at `tv-label` size, min height 64px, focus = `tvfocus` (buttons) or `tvf` (cards).
