# Catodi: vision

Draft, 2026-11-23, updated 2026-11-24. Companion documents: [principles.md](principles.md) (wins on any conflict),
[architecture.md](architecture.md).

## What Catodi is

Catodi is a self-hosted media server for a household. It has two products, built from one shared core library:

- **Catodi**: movies, TV and anime, the main app.
- **Catodi Music**: the household's music library, with podcasts and lyrics.

They are two servers with two databases and two sign-ins, and two apps. What
they share is code: a fix in the core lands in both.

Catodi is a rewrite from scratch. It is not a fork of anything. It is free
software under the AGPL.

## For whom

| Who | What they need |
|---|---|
| The family | Open the app, see one card per film in their own language, press Play, and it plays: on a phone, in a browser, on the 2021 LG TV. Progress follows them across devices and languages. |
| The admin (owner) | One compose file: the server, a transcode worker and Postgres. Extra workers on the machines that have the GPUs. About a dozen settings. A playback report for every failure. Every admin task through MCP. |
| Other households, later | Free apps in the stores, a server that works the first time from one compose file, without reading anything. |

## Principles

The ground rules are in [principles.md](principles.md). What they mean for this product:

1. **Lean.** One compose file: the server, one worker container and Postgres. The worker is always its own
   container and the only one with the GPU; the server has no ffmpeg. Extra GPU workers are the only extra service.
   No Redis, no broker, no search engine, no plugin system. A new idea is one module behind a labs flag, and
   removing it means deleting one folder. The stack stays small enough that experiments stay cheap.
2. **Multilingual first.** Language is content. A title has languages, a person has language priorities, and the
   server matches the two. Users never see "one library per language". One watch state covers every language copy.
3. **Identity is permanent.** IDs survive renames, moves, arr upgrades and re-encodes. Lost watch history
   is impossible by design.
4. **Household first.** Joining takes an invite link; a TV signs in with a code or QR and finds the server by
   itself. Profiles, kids mode, requests that tell you "Downloading 40 %", sharing links, everything in your own
   language. Sign-in counts the same everywhere.
5. **Hide what cannot work.** No request target means no request button. No tested GPU means no HDR switch.
6. **Few settings.** The server decides what it can. About a dozen settings for Catodi, each with its reason,
   documented from the code (architecture §4).
7. **Separate builds, shared core.** Core is tested once; each product, the transcode worker and each client build
   and test on their own pipeline. The images (`catodi`, `catodi-music`, `catodi-worker`) only put built pieces
   together.
8. **AI first.** Every admin task has an MCP tool the day it lands. Every failed playback leaves a report an agent
   can read.
9. **Testing phase until v1.** Breaking changes are fine; no compatibility code. Family data survives through an
   export and import, not migrations.
10. **Our own code.** Every line is written fresh or comes from the owner's own code.

## What we deliberately do not build

| Not built | Why |
|---|---|
| Compatibility with other media servers' APIs and clients | Our own model and wire format |
| Plugins | A module registry inside the repo is enough |
| Live TV, books, photos, home videos as a product, folder view, uploads through the app | Not what the household uses |
| Federation, clustering, multiple server replicas | One household, one server per product |
| Cross-product sign-in, "sign in with Catodi" | Two servers with their own accounts; the shared part is code, not logins |
| WebSockets and new transports at launch | REST plus SSE is enough; a different transport can come later as one module |
| SyncPlay and watch-together at launch | After cutover, redesigned clean |
| Surround passthrough, Dolby Vision profile 7 tricks | Opt-in later; they broke TVs before |
| Roku, Xbox | Not for now |
| A settings page per knob | Defaults instead |
| Compatibility with old builds or old data before v1 | Reset and re-import instead |

## What success looks like

- The household uses Catodi every day.
- A film watched in Italian shows as watched in German.
- A renamed or upgraded file keeps its history.
- The C1 shows the first row of cards in under 2 seconds.
- A fresh install reaches "playing" from one compose file (server, worker, Postgres), and a TV signs in without anyone typing an address.
- Each worker (RTX 4070, Arc A750, Intel iGPU, Mac mini M4) shows a green self-test in the admin page.
- Every release has passed the matrix on real GPUs and real devices.
- A playback problem reaches the owner with one tap, with the ffmpeg command and log in it.
- Catodi Music runs on the same core library, with its own server, database and sign-in. A core fix ships in both
  from one release.
