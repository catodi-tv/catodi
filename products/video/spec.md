# Video product

Catodi's own modules on top of core (architecture §2, §4). `index.ts` exports `VIDEO_MODULES`; `servers/catodi`
appends them to its module list. M2 (library) brought five modules, M3 adds playback, state and reports (wave 3 contract: W3.1), M4 lists,
collections, smart lists, ratings, health, content reports and the guest player (wave 4 contract: W4.1), and
offline downloads (wave 5 contract: W5.1).

| Module | Folder | Builder | Owns | Does |
|---|---|---|---|---|
| `video.catalog` | `catalog/` | W2.5 | every table in `catalog/schema.ts` | TMDB client and refresh, images, the viewer routes over titles, items, copies and versions |
| `video.match` | `match/` | W2.5 | none | path → title and item (parse-name, TMDB, AniList, D15 IDs), identify, fix, refresh routes and tools |
| `video.scan` | `scan/` | W2.5 | none | glue: after `core.files` scans or probes, places unplaced files and keeps the language tables |
| `video.search` | `search/` | W2.6 | its indexes on `alias` and `text_i18n` | the search route and `search_library` |
| `video.screens` | `screens/` | W2.7 | none | home, browse and title screens |
| `video.playback` | `playback/` | W3.4 | `playback_session`, the transcode cache | sessions, `decide()`, HLS origin, direct play, now playing |
| `video.state` | `state/` | W3.5 | `play_state`, `play_event`, `track_memory` | one watch state per item (D5), track memory, next up, the player screen |
| `video.reports` | `reports/` | W3.6 | `report` | playback reports, diagnosis, the self-test matrix |
| `video.lists` | `lists/` | W4.6 | `list`, `list_entry` | My list (titles and not-yet-there subjects), playlists |
| `video.collections` | `collections/` | W4.6 | manual rows in `collection`, `collection_entry` | TMDB and manual collections |
| `video.smartlists` | `smartlists/` | W4.6 | none (smart rows live in `list`) | saved filters read as cards |
| `video.ratings` | `ratings/` | W4.7 | `rating` | IMDb ratings from the daily dataset, also of well-known titles the library lacks |
| `video.discover` | `discover/` | | `discover_ref` | films and series beyond the library: rows, the filtered list, the details page |
| `video.health` | `health/` | W4.8 | none | library health counts and issues, repackaging disc images |
| `video.cleanup` | `cleanup/` | | none | rename, tidy, move, delete and restore files; the trash |
| `video.content-reports` | `reports-content/` | W4.8 | `content_report` | content problems people report, the admin inbox |
| `video.guest` | `guest/` | W4.5 | none | the guest player's calls over core.share links |
| `video.downloads` | `downloads/` | W5.5 | `download`, `download_file` | offline downloads with presets, the prepared MP4s, range serving |
| `video.markers` | `markers/` | W6.11 | `audio_fingerprint`, `marker` | intro and credits from audio fingerprints shared within a season |

```mermaid
flowchart LR
  F[core.files scan + probe] -- onScanned --> S[video.scan]
  S -- unplaced files --> M[video.match]
  M -- Placement --> C[video.catalog]
  C -- setItem / mint --> F
  C --> Q[video.search]
  C --> R[video.screens]
  Q --> R
```

## Rules

- A video module writes only its own tables (only `video.catalog` has any). Inside the product, modules may **read**
  `catalog/schema.ts` tables directly (search needs SQL over them; one product, one schema). Core tables are reached
  only through core handles (`Files`, `Identity`, `Profiles`, `Audit`, `Jobs`).
- Every viewer route resolves the caller once (`identity.requireMe`, then `catalog.viewer(me)`) and filters by the
  person's libraries and the profile's kids limit. A title outside them answers 404, never 403 (no existence leak).
- Every admin route has its MCP tool in the same module; the stubs are listed in `tools/mcp-coverage` `PENDING`
  until built.
- Text, image, copy and subtitle choices come from `packages/lang`; file-name reading from `packages/parse-name`.
  Neither is re-implemented here.
- No settings in M2. `CATODI_TMDB_TOKEN` (D17) is the only new environment variable (video.catalog).

## Stubs

None left: W2.7 built the last stubbed routes and deleted `stub.ts`.
