# Share

`@catodi/share`. Builders: W2.7 (signing), **W4.5** (guest links: the `core.share` module, and the guest page).
Architecture §8 "Media URLs": signed, short-lived capability paths `/s/{token}/{path}`; session tokens never appear
in URLs. Contract: `packages/contract/core/share.ts` (links) and `packages/contract/video/guest.ts` (the guest's
calls).

## Rules

- **Key.** 32 random bytes in `$CATODI_DATA/share.key` (mode 600), made at first start when missing; unreadable or
  the wrong size stops the boot. Rotation: delete the file and restart; every URL handed out stops working, which
  clients survive by reloading the screen.
- **Token.** `<exp>.<mac>`: `exp` is the expiry in ms, base 36; `mac` is HMAC-SHA256(key, `exp \n path`) cut to
  16 bytes, base64url (22 characters). The scope is exactly one path: another path, a changed expiry or another key
  does not verify. Only the canonical spelling of the MAC passes.
- **Lifetime.** The expiry sits on a UTC day grid (start of today + 48 h): a URL is the same all day, so a screen's
  ETag stays stable, and it works for 24 to 48 hours.
- **Paths.** Letters, digits and `_ . - /`, no leading slash, no empty, `.` or `..` segment; anything else is not
  signed (throws) and never verifies.
- `verify` answers `ok`, `invalid` or `expired` and never throws. Only someone holding a once-valid URL learns it
  ran out.

## Provides

`shareKey(dataDir)`, `createShare(key, now?)` → `{ url(path, until?), verify(token, path) }`; `until` (ms) cuts the day-grid expiry
shorter (a guest session's URLs). The `core.share` module (`shareModule`) and its handle `Links` (`createLinks`):
`create`, `list`, `revoke`, `check(token, { allowUsed })`, `use(link)`, `id(token)`, `prune`, and `useTarget(hook)`,
which the product calls at start to say what a link shares (core cannot read the catalogue or the queue):
`describe(who, input)` at creation (its name, title and language for the lists; undefined or a throw: not found) and
`playable(personId, link)` on every check. video.guest shares one copy; music.guest (MU-6) the sharer's queue. A
server without a hook shares nothing: creating a link is `share.not-found`, never a crash (it was a 500 on Music).

## Users

video.screens signs catalogue art as `img/<key>` (`catalog.signImagesWith`) and serves `/s/{token}/img/…`: 200 with
the cached file (`private, max-age=86400, immutable`), 404 for a bad token or unknown image, 410 when expired. Plain
statuses with no body: `<img>` never reads one.

## Guest links (M4, W4.5)

A person shares **one copy** (an item in one language, `cp_`) with someone who has no account: a link that plays it
in a browser for some days. On Catodi Music a link shares the sharing profile's **queue** instead (products/music/guest/spec.md):
the input takes no IDs, the row has no copy, item or title (null) and the name `Queue`; everything else below holds.
Every row keeps `profile_id`, the session's profile when it was made (null: the person's first, for an agent or a
session with none selected; no foreign key, core.share does not need core.profiles).

- `share_link(id sh_, copy_id, item_id, title_id, name, lang, person_id, single_use, expires_at, used_at,
  created_at)` in the `core.share` module (needs `core.db`, `core.events`, `core.identity`, `core.access`,
  `core.audit`, `core.settings`). `name` (title, plus `S01E02` for an episode) and `lang` (the copy's audio) are
  kept from creation, so the lists need no catalogue read. The input names the item too (`itemId`, `copyId`): a
  copy ID is a hash and cannot be looked up alone. A person's
  links go with the person (cascade). Revoking deletes the row.
- **The link** is `<publicUrl>/g/<sh_ id>.<mac>`: `mac` = HMAC-SHA256(share key, `guest\n<sh_ id>`) cut to 16
  bytes, base64url (22 characters). Nothing secret is stored; the URL is derived again on every read, and only the
  canonical spelling verifies (as for `/s/`). The guest page and its calls take this token; it is not a session
  token and opens nothing else.
- **Who:** any signed-in person on a non-kids profile of an unlocked account, for a copy they can play (their libraries and kids limit:
  else `catalog.not-found`). `days` 1 to 30 (default 7), `singleUse` (default off). At most 20 active links per
  person (`share.too-many`). The owner or an admin revokes.
- **Checks on every guest call:** a wrong mac, a revoked or deleted link, or a copy that no longer exists →
  `404 share.not-found`; past `expires_at` → `410 share.expired`; a single-use link already used → `410 share.used`.
  The sharer being disabled or losing the library counts as revoked.
- **Guest calls** are limited to 60 a minute per link (in memory, per process): `429 share.slow-down`. Only a token
  whose MAC holds is counted (`links.id`), so random tokens can neither fill the count nor reset a real link's.
- **Single use:** the first `startGuestPlayback` sets `used_at` in one conditional update; that session (and its
  restarts on seek or track switch) keeps working until it ends or the link runs out; a second start is
  `share.used`.
- **Expiry and revoke stop playback:** the guest heartbeat answers `stop: revoked | expired`, and the session ends.
  Capability URLs handed out for the session live at most until the link's expiry (the playback module signs them
  with that cap).
- Activity `share-link.created`, `share-link.revoked` (subject `sh_`, no values). Events `share-link.changed`
  (audience the owner). Expired links are deleted by the daily `share.prune` job a day after they run out.

## Guest page (W4.5)

`/g/{token}` is a page of the web app (`apps/app`, route `g/[token]`, no sign-in, no app chrome, `noindex`). It
calls `getGuestShare`, then `startGuestPlayback` with the browser's device profile, and plays with the existing web
player (W3.7) over the guest routes: heartbeat, track switch, end. It shows the title, the sharer's name, the
expiry, and a clear message for `share.not-found`, `share.expired` and `share.used`. No "report a problem" button
(a guest has no account; the session's playback report is still kept by the usual rules).

The guest calls are served by `products/video/guest/` (W4.5; `video.guest`, needs `core.share` and
`video.playback`): a guest session is an ordinary `video.playback` session whose `Caller` is the sharer with no
profile (no play state, no track memory), the link (`sh_`) as its device and the link's expiry as `until`. The
session row keeps `until`; every capability URL of the session is signed to expire then, and a guest's direct-play
file closes with the session (no 6-hour grace). Now playing shows it as "Guest of <sharer>". The guest's calls
name the link, so one link cannot steer another link's session. A second start racing the first on a single-use
link loses after its session was made and is closed again. Kids limits do not
apply to the guest beyond the sharer's own check at creation.

| Route | Tool | Scope | Tier |
|---|---|---|---|
| `createShareLink`, `listShareLinks`, `revokeShareLink` (own) | `share_links` | `watch` | – |
| `listShareLinks?all=true`, `revokeShareLink` (someone else's) | `shares_admin` | `admin.write` | revoke: 1 |
| `getGuestShare`, `startGuestPlayback`, `guestHeartbeat`, `guestSwitchTracks`, `endGuestPlayback` | – (public) | – | – |

Errors: `share.not-found` 404, `share.expired` 410, `share.used` 410, `share.too-many` 409, `share.not-allowed` 403
(kids profile), `auth.account-locked` 403 (a locked, shared account makes no link; it may revoke), `share.slow-down` 429. Limits: 20 active links per person; 30 days at most; guest calls 60 a minute per link.

Acceptance (roadmap W4.5): expired and revoked links are refused (injected clock); a single-use link plays once; no
session token in any URL the guest page or its answers contain (a test scans them for `ctk_`); a guest session
writes no play state.

## Tests

`share.test.ts`: round trip and day-grid stability; expiry; tampered, foreign-key and malformed tokens; path rules;
key file mode 600 and reuse. `links.test.ts`: link URL and MAC, expiry on an injected clock, wrong and foreign
tokens, revoke (owner, admin, someone else), sharer disabled or losing the copy, single use, kids and the 20-link
limit, paging, prune. `products/video/guest/guest.test.ts`: the acceptance below through real playback sessions.
