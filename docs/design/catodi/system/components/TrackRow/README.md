# TrackRow
Catodi Music's list row for tracks (album, queue, playlist, search): number or cover, title, artist, time, overflow.

- States never look alike: PLAYING = `glow-fill` + amber title and number; FOCUSED = `focus-ring`; SELECTED (multi-select) = checkbox; DISLIKED = sand regular weight + words; MISSING (not in library) = dashed outline + blue "Not in your library" + Request.
- 56px tall, times in `mono`. Every drag has a tap alternative in the overflow menu.
- Queue editing: a 44px `grip` on each row. Drag to move (`tr dragging` + amber `drop-line`), or tap the grip for a sheet with Als Nächstes spielen, Nach oben, Nach unten, Entfernen. Never drag-only.
