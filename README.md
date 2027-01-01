# Catodi

A self-hosted media server for a household: your films, series and music, at home, on every screen.

Catodi is two products built from one shared core library:

- **Catodi**: films, series and anime.
- **Catodi Music**: your music library, with podcasts and lyrics.

They run as two servers with their own databases and their own sign-ins; what they share is code, so a fix in the
core lands in both. Catodi is written from scratch in TypeScript on Bun, Hono, Drizzle and Postgres. It is not a fork
of anything.

> [!NOTE]
> **Status: public beta.** Catodi runs a real household every day, but breaking changes are still normal and there
> is no upgrade path for old data. Free software under the AGPL ([Licence](#licence)).

![Catodi on the web: Home with the demo library](docs/images/video-home-desktop.webp)

## Features

**Catodi (video)**

- **One watch state in any language.** Start a film in Italian on the phone, finish it in German on the TV. A title
  has languages, a person has language priorities, and the server matches the two.
- **History that survives.** IDs stay the same across renames, moves, upgrades and re-encodes.
- **Playback that just works.** Direct play when the device can, otherwise a transcode worker with the GPU you have
  (Intel VAAPI/QSV, NVIDIA NVENC, Apple VideoToolbox, or the CPU). Every failed or degraded playback leaves
  a redacted report with what is needed to fix it.
- **Skip intro and credits**, found from the audio a season's episodes share, with no web service.
- **Downloads** of a film or a whole season for offline viewing; progress catches up when you're home.
- **Household first.** Joining is an invite link; a TV signs in with a code or a QR and finds the server by itself.
  Profiles, kids mode, share links, requests that show their progress.
- **Requests** through a small, separate request service that speaks Catodi's open request protocol
  (CRP 2, [`protocols/request`](protocols/request/spec.md)).

**Catodi Music**

- Albums, artists, playlists, lyrics (from your files or LRCLIB) and podcasts kept on your server.
- **Mixes made for you** from what you play, next to radio and charts.
- **Every room, every speaker:** the phone finds UPnP/DLNA speakers and TVs on its own network and plays to them.

**For the admin**

- One compose file, no `.env`, nothing to fill in. About a dozen settings, each with a written reason
  ([`docs/reference/settings.md`](docs/reference/settings.md)).
- **Clean up from the app:** tidy names, move or delete films and series, and clear out music that is there
  twice, always with a preview; deleted files wait 30 days in the trash.
- **AI first:** every admin task has an MCP tool at `/mcp`, with agent tokens made on the admin page
  ([`docs/reference/mcp-tools.md`](docs/reference/mcp-tools.md)).
- Five languages in every app: English, German, Italian, French and Spanish.

## Screenshots

| | |
|---|---|
| ![A title page](docs/images/video-title-desktop.webp) | ![The player](docs/images/video-player-desktop.webp) |
| ![Catodi Music: an album playing](docs/images/music-album-desktop.webp) | ![Catodi Music: Home](docs/images/music-home-desktop.webp) |
| ![The TV app at 1080p](docs/images/tv-home.webp) | ![Admin: people](docs/images/admin-desktop.webp) |

<p><img src="docs/images/video-home-phone.webp" alt="Catodi on a phone" width="260"></p>

The screenshots show the demo library only: public-domain films and posters (Les Vampires, 1915; The Great Train
Robbery, 1903; The Four Horsemen of the Apocalypse, 1921; The Arrival of a Train at La Ciotat, 1896; Way Down East,
1920) and Blender Foundation films under CC BY (Sintel, © Blender Foundation, durian.blender.org; Tears of Steel,
(CC) Blender Foundation, mango.blender.org; Sprite Fright, (CC) Blender Foundation, studio.blender.org; Spring,
© Blender Foundation), plus public-domain recordings of Grieg's Peer Gynt Suite No. 1. Film details come from TMDB.
This product uses the TMDB API but is not endorsed or certified by TMDB.

## Quick start

You need a 64-bit machine (Intel, AMD or ARM) or a Mac with an M chip ([what it runs on](https://docs.catodi.tv/compatibility/)), Docker with Compose and a folder of media.

1. Download [`deploy/compose.yaml`](deploy/compose.yaml) and uncomment the media line, pointing it at your folder.
   Catodi changes your files only when you ask, and deleted ones wait 30 days in the trash; with `:ro` at the end of
   the line it can only read them. For a GPU, uncomment the matching block of the worker.
2. `docker compose up -d`
3. The server prints a **setup link** with a one-time code to its log (`docker compose logs catodi`). Open it, then
   answer three questions: your name, a password or passkey, and the language. The folders under `/media` are
   offered as libraries.
4. The worker enrols itself; playback works right away. Invite the rest of the household with an invite link.

Catodi Music is a second stack with its own Postgres: [`deploy/compose.music.yaml`](deploy/compose.music.yaml).

## Apps

| App | Platforms | Folder |
|---|---|---|
| Catodi | iPhone, iPad, Android phones and tablets, Apple TV, Android TV, web | [`apps/app`](apps/app) (Expo) |
| Catodi Music | iPhone, iPad, Android, web | [`apps/music`](apps/music) (Expo) |
| Catodi for TVs | LG webOS, Samsung Tizen, any browser at 1080p | [`apps/tv-web`](apps/tv-web) |

The web apps are served by the servers themselves. The store builds are still in testing.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    APP[Catodi app<br/>phone, tablet<br/>web, TV]
    TV[tv-web<br/>webOS, Tizen]
    AG[MCP clients]
  end
  APP & TV & AG -->|REST, SSE, HLS| SRV[Catodi server<br/>core + video<br/>no ffmpeg]
  SRV --> PG[(Postgres)]
  W[worker<br/>ffmpeg<br/>one per GPU] -->|claims jobs| SRV
  W -.read-only.-> MEDIA[(your media)]
  RQ[request<br/>service] <-->|CRP| SRV
  MAPP[Catodi Music<br/>app] --> MSRV[Music server<br/>core + music] --> MPG[(Postgres)]
```

The server never runs ffmpeg: transcoding happens in worker containers, the only ones that get a GPU, and extra
machines with GPUs simply add workers. There is no Redis, no broker and no search engine. Read more in
[`docs/architecture.md`](docs/architecture.md); the repo layout is in its §2.

| Folder | Holds |
|---|---|
| `core/` | The shared library both servers compose: identity, settings, jobs, backup, … |
| `products/` | The video and music modules |
| `servers/` | The two servers (`catodi`, `music`) |
| `workers/` | The transcode worker |
| `protocols/` | The worker and request protocols |
| `packages/` | Shared client and server packages (contract, client, i18n, UI) |
| `apps/` | The apps |
| `tools/` | Checks, fixtures, end-to-end tests, the dev environment |

## Development

```sh
bun install
bun run dev          # Postgres, the server in watch mode, a CPU worker and fixtures
sh tools/setup-local.sh && sh tools/check/shared-db.sh   # for the tests: ffmpeg in .local/tools, Postgres on :55432
bun run check        # typecheck, lint, tests of every workspace
```

Every module folder has a `spec.md`. How the project is built and the rules for contributors, human or agent, are
in [`AGENTS.md`](AGENTS.md) and [`docs/principles.md`](docs/principles.md).

## Licence

Catodi is free software: AGPL-3.0-or-later for the whole repository ([`LICENSE`](LICENSE)), with one additional
permission so the apps can ship through app stores ([`LICENSE-EXCEPTION.md`](LICENSE-EXCEPTION.md)). Every server and
app links the source code of the running version in Settings. Third-party licences are in
[`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md).

## Links

- Website: [catodi.tv](https://catodi.tv)
- Repository: [github.com/catodi-tv/catodi](https://github.com/catodi-tv/catodi)
