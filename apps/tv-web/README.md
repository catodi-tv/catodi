# tv-web

The Catodi shell for LG webOS (C1, Chromium 79) and Samsung Tizen: Preact + plain CSS, bundled by Bun into one
classic script, ES2019 only. Today it connects to the typed or remembered server (or one it quietly finds, D28), signs
the TV in by code and QR, lets the person pick a profile, shows home, browse and title pages from the screen
routes, and plays (native HLS first, hls.js only when the probe fails) ([spec.md](spec.md)).

| Command | Does |
|---|---|
| `bun run build` | `dist/web`; fails on syntax or features newer than ES2019 (`es-check --checkFeatures`) or over 120 KB gzipped JS |
| `bun run package:webos` | The build plus `dist/tv.catodi.app_<version>_all.ipk`; needs `ares-package` (`npm i -g @webos-tools/cli`) |
| `bun run package:tizen` | The build plus a signed `dist/Catodi.wgt` (throwaway author certificate); needs the `tizen` CLI: run it in the image of `tizen/Dockerfile` |
| `bun test` | The TV's own address, the code sign-in loop, the device profile, the player's pure parts and the build gate |
| `bun run e2e` | The sign-in in Chromium against a dev server (agent-browser, Postgres, port 7787 free) |
| `bun run e2e:screens` | Home, browse, title and the player in Chromium against a fake server (ffmpeg on PATH); prints the first-card time |
| `bun run e2e:tv-budget` (in `tools/e2e`) | The CI budget: first card under 2 s with the CPU calibrated to the C1 stand-in (10× slower than the reference desktop), against a real server on a generated library |

Rules: no optional chaining, `??` or post-2019 built-ins (Bun does not lower syntax; the build catches them), no
dependency whose dist uses them (that is why `src/api.ts` uses `fetch` with the client's generated types instead of
openapi-fetch). Remote keys go through `@catodi/ui-tv`, strings through `@catodi/i18n`.

CSS: `src/style.css` holds the base (tokens, buttons, cards, rows) and is imported first in `main.tsx`; every screen
imports its own file from its module after it (`menu.css`, `panel.css`, `settings.css`, `home.css`, `title.css`, …).
A new screen puts its styles in a new file beside its module, never in `style.css`. The shell's parts for screen
packages: `Menu` (`menu.tsx`), `Panel` and `PanelRow` (`panel.tsx`, the right-hand `tvpanel`), `Icon` and `Logo`
(`icons.tsx`), `NoArt` (`library.tsx`, the card without artwork), `CardOptions` and `playTitle` (`options.tsx`).
