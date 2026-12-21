# packages/account-ui

The account screens and their wiring, one implementation for Catodi (`apps/app`) and Catodi Music (`apps/music`).
The flows themselves (calls, step-up rules, links, the device-code loop) are `packages/account`; this package draws
them in React Native on `packages/ui-core`. Behaviour of every sign-in surface: [docs/specs/auth.md](../../docs/specs/auth.md).

## Wiring

- **`configureAccount`** (`config.ts`), once, in each app's `src/api.ts`: the product (`catodi` or `catodi-music`:
  SecureStore key prefix, which servers a hello may name (the ports a typed host without one tries come from
  `SWEEP_PORTS[product]` in `packages/account` find-server: 7787 then 17787, or 8097), the
  app link `<product>://auth` browser sign-ins come back to), the app's version, the router, whether a sign-in
  checks for the profile picker, and the native modules (SecureStore, expo-localization, expo-network for the
  device's own address, expo-web-browser, expo-crypto) required lazily by the app, so this package bundles none and
  the web build leaves them out (`src/native-modules.web.ts`). Music adds its logo row (`Brand`) from its root layout.
- **UI-free entry points** for plain bun tests: `@catodi/account-ui/config`, `/server`, `/native`, `/i18n`.
- `native.ts` `sweepNetwork`: the quiet sweep of the device's /24 (packages/account `find-server.ts`, shared with
  tv-web) on Wi-Fi or Ethernet only, stopped when the screen leaves; only servers whose hello names this product.
- `server.ts`: the server address and session (web: the page's origin and cookie; native: SecureStore and
  `Authorization: Bearer`), `api()`, `account`, `deviceInput`. A call the server answers `401 auth.sign-in-required`
  (the session was revoked: signed out from another device, removed by an admin) makes the session forget it and
  read Me again, so the app goes to sign-in (`watched`, also wrapping Music's own routes). `session.tsx`: methods and Me; a sign-out drops
  Me at once, also when the server does not answer. `i18n.ts`: the
  language (the person's, the device's choice, the device's), `t`, `when`. `hooks.tsx`: `useLoad`, `useAction`,
  `useStepUp`, `takeFragment`. `look.tsx`: the onboarding frame (Frame, Panel, H1, Brand, OrLine, LanguageField).

## Screens

Each app's route file reads its parameters and mounts the screen.

| Screen | Route | Notes |
|---|---|---|
| `SignInScreen`, `SignIn` | `/sign-in` | Password, proxy, OIDC (native through the system browser), "Sign in with a code from another device", natively "Use an invite link" (to `/connect`); a TV shows the code at once, `?with=code` (deep link, below) too; a screen 1024 wide or more (desk, a tablet in landscape too) shows the code card beside the form instead of the link, polling only while it is drawn. `SignIn again` is the form over a page for the link step-up. Natively, while a field is focused, the page scrolls just enough to keep "Sign in" whole above the keyboard (IOS-6, `Frame keep`); closing the keyboard moves nothing. |
| `CodeSignIn` | inside `/sign-in` | Code sign-in, the waiting side: code, typed address and QR of `/approve-tv?code=` (the approve-the-TV QR); polls with `codeSignIn`. |
| `ApproveCode` | `/approve-tv` | Code sign-in, the approving side: scan the QR (native phones, ui-core `QrScan`) or type the 8 digits. |
| `Connect` | `/connect` | Native (D28): one field for a pasted invite, recovery, setup or TV link (with or without its scheme) or the server's address typed like a website (`readField`: https, then http, then http on the product's ports, 7787 then 17787 or 8097; a link pasted without its scheme tries https only, except on a private IPv4 or localhost; the best-ranked candidate whose hello names the product wins). A server the quiet sweep finds shows under the field as one option, "Server found: <name>" with its address under it (C1-17); nothing found, nothing shows; no searching row or hints. No QR scanning here. `?link=<link>` is the deep link below. A TV centres it at TV width and type. |
| `Join`, `Recover` | `/join`, `/recover` | Invite and recovery links. In a phone's browser the invite also offers "Open in the app" (`<product>://connect?link=…`, below). |
| `Setup` | `/setup` | First run; the product passes how it offers its first libraries (`Libraries`). |
| `ConsentPage` | `/oauth/consent` | OAuth consent; the sign-in first when signed out. |
| `Approve` | `/approve/<ap>` | Tier 2 approvals; `OnceLink` for a link shown once. |
| `NewAgent`, `AgentList` | settings, admin | Agent tokens; a new one is shown once with Copy (`copyText`: also on plain http, where `navigator.clipboard` is missing), this server's `/mcp` address and a ready MCP config (`mcpSetup`). |
| `useSecurity` | settings | Two-step and the OIDC link; each app draws it. |
| `DeleteAccount`, `canDeleteAccount` | settings, last section | Delete account (APP-54): the warning (this server only, cannot be undone), the link step-up (code field, or `SignIn again` over the page), then signed out to the start screen. Each app draws the section around it; hidden for a locked account and on a kids profile. |

## Deep links

Two app links are product features in both apps (`catodi://…`, `catodi-music://…`), for a link in a mail or chat, a
QR on another screen, or automation such as the simulator tour. Anyone can send one, so they stay harmless:

- **`<product>://connect?link=<server link>`** points the app at a server. Only an absolute http or https link
  without a user or password counts (`handedLink`, packages/account); anything else (a bare host, another scheme)
  shows "not a link or an address". On first run (no server yet) it is used as if pasted: an invite, recovery or
  setup link goes on to its page, any other link to that server's sign-in. A device that already has a server only
  gets the field filled: switching servers ends the session, so the person presses Continue.
- **`<product>://sign-in?with=code`** opens the code view of the sign-in (what a TV shows at once). It signs nobody
  in: someone signed in still approves the code on another device.
