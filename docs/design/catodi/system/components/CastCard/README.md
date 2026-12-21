# CastCard
A person in the cast row of a film or series: round photo, name, role. Links to the person page.

- Consumer provides: photo url (or none), name, character or job ("Regie", "Idee"), and for series the episode count when it is not every episode ("Liv · 12 Folgen").
- No photo: the initials in `sand` on `ink-200`. Never a grey silhouette.
- Order: TMDB credit order, at most 20 (handoff). The row shows what fits, then "Alle 20 zeigen". Crew (direction, writing) comes after the cast once the contract exposes it; today it only has `cast`.
- Sizes: desktop 120px, phone 96px (row scrolls sideways), TV 180px. Name wraps to two lines.
- States: hover = 2px `sand` outline around the photo, like PosterCard; TV focus = `tvf` (scale and bloom on the photo only).
- Built today: names and characters as text. Photos are in the contract but not drawn; the person page is a proposal.
