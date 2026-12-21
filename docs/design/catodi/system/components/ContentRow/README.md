# ContentRow
A titled, horizontally scrolling row of cards for Home: Continue watching, Recently added, Recently available, My list, collections.

- Consumer provides: title, optional "see all" link, cards. Continue watching uses 16:9 backdrop cards with "N min left"; others use posters.
- Gaps: `space-5` between cards on desktop, `space-3` on phone, `space-8` on TV. `space-12` between rows (desktop), `space-8` (phone), `space-16` (TV).
- Phone: rows scroll with snap; desktop: arrow buttons overlay the row edges, appear on hover and with keyboard focus, page by the visible width and hide (not grey out) at the start or end; one card per row is in the tab order, ← / → move inside the row; TV: D-pad, focused card stays in the second slot.
- Hide a row that is empty; never show a row of skeletons longer than the load.
