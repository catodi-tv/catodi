# Scrubber
The player's seek bar: amber played part, a 16px thumb, a hover/drag position with a 16:9 thumbnail and its time above.

- Times in `mono`; remaining time with a minus.
- Keyboard: ←/→ 10 s, Shift 60 s. TV: left/right on the focused bar seeks with growing steps; thumbnails appear while held.
- The player is always dark: it keeps the Cinema theme (`data-theme="cinema"`) even when the app runs in Paper.
- `role="slider"` with `aria-valuetext` in words.
