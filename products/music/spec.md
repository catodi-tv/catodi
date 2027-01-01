# Music product

Catodi Music's own modules on top of core (architecture §2, §4; D13, D21). `index.ts` exports `MUSIC_MODULES`;
`servers/music` appends them to its module list. One folder per
module.

| Module | Folder | Builder | Does |
|---|---|---|---|
| `music.library` | `library/` | W7.1 | the library reads (albums, artists, tracks, genres, search, credits), cover art, library health |
| `music.scan` | `scan/` | W7.1 | music tags, MusicBrainz IDs, credits and loudness on top of `core.files`' scan; the one writer of the library tables |
| `music.enrich` | `enrich/` | W7.1 | MusicBrainz, Wikipedia and AcoustID enrichment, genres for songs without one, edition grouping |
| `music.lyrics` | `lyrics/` | W7.1 | sidecar, tag and LRCLIB lyrics |
| `music.stream` | `stream/` | W7.2 | signed audio streams (`core.share`), the in-server audio transcode (D21) |
| `music.queue` | `queue/` | W7.2 | the play queue and play state |
| `music.rooms` | `rooms/` | W7.2 | renderers, rooms, cast over UPnP/DLNA |
| `music.sync` | `sync/` | W7.2 | the offline outbox, sync across devices |
| `music.cleanup` | `cleanup/` | – | duplicates, tracks and albums to the trash, restore, delete for good |
| `music.playlists` | `playlists/` | W7.3 | plain and smart playlists |
| `music.taste` | `taste/` | W7.3 | favourites, ratings, dislikes, the autoplay rule |
| `music.discover` | `discover/` | W7.3 | history, for-you mixes, radio, charts, wrapped, Last.fm and ListenBrainz |
| `music.podcasts` | `podcasts/` | W7.3 | podcast feeds, episodes, resume points |
| `music.requests` | `requests/` | W7.3 | music requests through `core.requests` (MusicBrainz search, import after download); Tidarr runs in the request service (catodi-requests) |
| `music.admin` | `admin/` | W7.4 | the music settings, admin routes, the music household bundle, admin MCP tools |
| `music.guest` | `guest/` | MU-6 | the shared queue: core.share's hook for queue links, the guests' public calls |

## Rules for the builders

- Each module owns its folder: `index.ts` (the `defineModule`), `schema.ts` (its tables, Drizzle `pg-core`), its
  `spec.md` and tests. A module writes only its own tables and calls another only through its `provides` handle.
- **Table names:** Music has its own database (`catodi-music`), but core's tables live in it too, so a music table
  never takes a core name (`library`, `media_file`, `person`, `setting`, `job`, `activity`, …). The registry
  catches duplicate schema *exports*; a clashing SQL name only shows at boot, so keep the export and SQL names alike.
- **Contract:** routes and schemas go into `packages/contract/music/<area>.ts` (W7.1 `library.ts`, W7.2
  `playback.ts`, W7.3 `personal.ts`, W7.4 `admin.ts`), imported as `@catodi/contract/music`.
- `index.ts` here and `package.json` already list every module and the usual core dependencies; add a dependency
  only when a module needs one that is missing.
