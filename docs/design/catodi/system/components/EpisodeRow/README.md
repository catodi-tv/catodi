# EpisodeRow
One episode in a season list: 16:9 still with progress, a kicker (number and state), `{number}. {name}`, runtime and audio languages, optional overview.

- Next up (`ep next`): `glow-fill` background and amber kicker "ALS NÄCHSTES". Only one per list.
- Not in the library (faded `still`): faded still, "Nicht in der Mediathek", no play action; a click opens its menu.
- Overview: three lines, two on a phone; the menu's "Über diese Folge" shows all of it.
- Phone: still 128 px wide. TV: horizontal row of 16:9 cards instead.
- A click plays the episode. With a pointer, hover or focus shows a play mark (cream dot, ink play glyph, 44 px) on the still, faded in by opacity; never on a missing episode or on TV.
