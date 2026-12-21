# Hero
A full-bleed backdrop with a left and bottom veil (`veil-left`), an amber overline, the title in display size, one facts line, and one amber button with the glow.

- Consumer provides: backdrop (16:9), title in the viewer's language, facts (year · certification · runtime · genres · IMDb), optional overview (max 2 lines on desktop, hidden on phone), languages.
- Home: up to 5 hero titles from "recently added" with a backdrop; position dots under the buttons. TV: the hero follows the focused card and has no buttons.
- Text always sits on the veil, never directly on the image.

- Anything placed over artwork (hero, player, Now Playing) keeps the Cinema theme (`data-theme="cinema"` on that block), also when the app runs in Paper.
