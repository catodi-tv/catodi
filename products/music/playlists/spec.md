# music.playlists

Plain and smart playlists per profile, shared with the household or collaborative (W7.3).

- `music_playlist(id ls_, owner_id → profile, name, description, kind plain|smart, rules jsonb, shared, collaborative,
  created_at, updated_at)`, `music_playlist_item(id (made by the client), playlist_id, track_id, position, added_by →
  profile set null, added_at)`. Track IDs are no foreign keys: a file that comes back is back in the list.
- Visible: the profile's own and every shared one. Name, sharing, rules and delete stay with the owner
  (`playlist.not-owner`). Collaborative implies shared; unsharing ends collaboration. `canEdit`: plain and (owner or
  collaborative). Rules only on smart, tracks and collaboration only on plain (`playlist.invalid`).
- **Edits** are list operations on item IDs (`add` after an item, at the start with `afterId: null`, at the end
  without; `remove`; `move`), applied under a row lock, so two editors converge and an op sent twice changes nothing.
  Only tracks the editor may see are added; an item ID another playlist uses is not taken. At most 5000 items
  (`playlist.full`). A track may be in a list twice: the edit answers `repeats` (added items whose track the list
  already had) and the app says "Already in …: added again". The app moves rows by grip, Alt+Up/Down or Move up/down
  in the row's menu, each as one `move` op naming the entry.
- **Smart rules** (flat; `match` all or any): genre is / is not, year, plays (the opener's listens), rating (an unrated
  track only matches `lte`), added in the last N days or not, favourite. Sort by added, plays, rating, title, year or
  random (stable per playlist version: a seeded shuffle), `limit` up to 1000. Evaluated in memory over the track facts
  for whoever opens it, then the autoplay rule (dislikes, kids). The facts come from
  music.taste's shared copy, likes from the database each time, and listens only when a rule or the sort counts them.
- Kids profiles see a shared playlist without its explicit tracks.
- **Imported** (`m3u.ts`, MUSIC-51): every `.m3u` / `.m3u8` file in a music library (Tidarr writes
  `m3u/playlist/<title>.m3u` with entries like `../../Artist/Album/01. Title.flac`) is a playlist of kind `imported`:
  no owner (`owner_id` null), `library_id` and `source_path` (unique) name its file. Named by `#PLAYLIST:`, else the
  file name. UTF-8 (a BOM dropped), else read as Latin-1 (Windows-1252). Each entry resolves against the file's folder
  (absolute paths and `file://` URLs too; `\` read as `/`), must lie in one of the library's folders and matches a
  present track by its file's path; the order is the file's, a repeat stays. Streams (`http:` …), entries outside the
  library and paths without a track are skipped and kept in `skipped` as written: library health's `playlist-entry`
  (counts and issues: the file, then its entries), not an error. At most 5000 entries are read.
- The job `music.playlist-import` (dedupe: the library) runs 30 s after a place run (music.scan's `onPlaced`): it walks
  the library's folders for playlist files (core.files' `walk`), writes a playlist only when its name, tracks or
  skips changed (item IDs `<ls>-<position>`), keeps its `ls_` while the file stays, and deletes the playlists whose
  file is gone, except under a library folder that is empty or missing (an unmounted disk). Track IDs survive as the
  scan keeps them.
- An imported playlist is seen by every profile whose person may see its library (core.access), kids without explicit
  tracks, as albums are. It is read-only for everyone: update, delete and edit answer `playlist.read-only` (403, also
  the MCP tool). `create` with `from: ls_…` (plain only) starts a playlist of one's own with what that playlist holds
  for the profile now: the app's "Duplicate to my playlists" in the playlist's ⋯.

Routes under `/api/v1/me/playlists` (list, create, preview, get, update, delete, items, edit, and `{ls}/ids`: all its
tracks the profile may play, by ID, for the play queue). MCP `music_playlists`
(`watch`). Tests: `playlists.test.ts`, `import.test.ts` (generated FLACs and playlist files).
