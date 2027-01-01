# music.podcasts

Podcasts per profile (W7.3): the server fetches every feed, cover and episode, keeps the
episodes on the data volume under a cap, and stores resume points per profile.

- `music_podcast` (one row per feed URL, shared by its subscribers), `music_podcast_subscription(profile, podcast)`,
  `music_episode` (`ep_`, unique per podcast and guid; state remote, queued, downloading, stored, failed, evicted),
  `music_episode_progress(profile, episode, position_ms, completed, updated_at)`.
- **Fetching** (`fetch.ts`, a reviewed guard): http(s) only, no credentials, every address of a name and
  every redirect hop (at most 10: podcast hosts chain trackers) checked against loopback, private, link-local, CGNAT, multicast and v4-in-v6
  addresses, the socket connects to the address that was checked (no rebinding), size and time limits. Of a redirect or an
  error page only the status and headers are read, never the body. The feed
  parser is linear on hostile input and refuses doctypes.
- Subscribing reads the feed (`podcast.feed-unusable` with the reason), stores the cover by its bytes, and keeps the latest
  3 episodes on the server on its own (`KEEP_LATEST`; build answer 25: no listener asks for it, storage shows only in Verwaltung). The last one out removes the feed and its files. A feed explicit as a whole, and explicit episodes,
  are hidden from kids profiles (`podcast.explicit`).
- Jobs: `music.podcasts.refresh` every 6 h (an unchanged feed is one 304; the newest 3 episodes that were never fetched download; an
  episode takes its feed's current audio address, for a show that moved or signs its links, and one already stored is
  not fetched again) and
  `music.podcasts.download`. A stored file's type comes from its bytes (mp3, aac, m4a, ogg, opus), not the feed. A
  stored row whose file is gone turns `evicted` and can be downloaded again. A download first claims the row
  (`downloading`), so a second one of the same episode does nothing; at start, rows left `downloading` turn `failed`.
- **Off switch** (setting `podcasts.enabled`, default on, ADMIN-26): off, subscribe, refresh and download (routes
  and `music_podcasts`) answer 403 `podcast.off`, the refresh and download jobs and a play's on-the-spot fetch
  fetch nothing, and `GET /api/v1/me/podcasts` says `enabled: false`, so the Music app leaves Podcasts out of its
  navigation and the page shows a note instead of the feed field. Stored episodes stay and still play.
- **Resume**: the later `updatedAt` wins, never one from the future.
- **Cap** (setting `podcasts.capMb`, default 5000): the oldest played episodes go first, then the oldest untouched;
  one someone is in the middle of never.
- **Playing** (W12.3): music.stream plays `ep_` ids like tracks: `playable(ids, viewer|null, fetch)` is its episode source (`useEpisodes`).
  A play (`POST /music/streams`) fetches a not-yet-stored episode on the spot (waiting for a running download of it),
  which then stays under the cap like the newest ones; lists, queue and rooms never fetch. A kids profile gets no
  explicit episode. `POST /api/v1/me/episodes/lookup` gives the player's queue items of the profile's shows, stored or
  not: a queued episode that was never fetched must survive a reload and another device.
  Covers: `artUrl` on a podcast, a signed `/s/…/pcart/<pc>`. The Music app saves the place every 10 s, on pause and at
  the end (`completed`), resumes from it, and sends no listen for an episode. `cover(id)` serves the file.

- **Latest** (`GET /api/v1/me/episodes`, the tool's `latest`): every show in one list: the unfinished episodes the
  profile started, last heard first, then the unplayed ones, newest first.

Routes under `/api/v1/me/podcasts` and `/api/v1/me/episodes/{ep}/…`; admin `GET /api/v1/admin/podcasts`
(`music_podcast_storage`, `admin.read`). MCP `music_podcasts` (`watch`). Tests: `podcasts.test.ts` (fake feed host).
