# IDs

Status: **final**, W0.3 and W1.14 (D15), 2026-11-24. Any change to an output of this spec changes stored IDs, share links and household bundles; until v1 that
means a reset (principle 5), so change it only on purpose. Code: `packages/ids`. Vectors:
`packages/ids/vectors.json`, checked by `packages/ids/ids.test.ts`.

## 1. Shape

Every ID is `<prefix>_<body>`: a two-letter lowercase prefix, an underscore, a lowercase body. IDs are opaque to
clients: they never parse the body, they only compare and pass IDs on. The server may check the shape with
`parseId`.

| Prefix | Thing | Kind |
|---|---|---|
| `ti` | title (movie or series) | catalogue |
| `se` | season | catalogue |
| `it` | item (movie, episode, extra) | catalogue |
| `mf` | media file (version) | catalogue |
| `pe` | cast or crew person | catalogue |
| `co` | collection | catalogue |
| `cp` | copy (item × edition × audio language) | derived |
| `lb` library, `ls` list, `us` user (the core `person` table), `pr` profile, `rq` request, `tg` request target, `jb` job, `ps` playback session, `wk` worker, `sh` share, `rp` playback report, `dv` device (a signed-in session), `iv` invite, `ag` agent token, `ap` approval, `ac` activity entry, `sv` server, `cr` content report, `oc` OAuth client (registered; a metadata-document client is its URL), `dl` download, `mx` music mix, `pc` podcast, `ep` podcast episode (Catodi Music) | | time-ordered |

## 2. Encoding

Bodies use Crockford's base32 alphabet (<https://www.crockford.com/base32.html>), written in lowercase:
`0123456789abcdefghjkmnpqrstvwxyz` (no `i`, `l`, `o`, `u`). Bytes are read big-endian as one number and written
most significant digit first, left-padded with zero bits to a whole number of characters (as ULID does). Only the
lowercase form is canonical; `parseId` rejects anything else.

## 3. Catalogue IDs

Body: the first 10 bytes (80 bits) of SHA-256 over the UTF-8 text `<prefix>:<key>`, encoded as 16 characters.

- The key is the **strongest key known when the thing is first seen**. Keys come in three classes, strongest
  first: external IDs (TMDB, then IMDb or TVDB), then name and year (titles) or season and episode (episodes), then
  `fp_quick` (files, and items nothing else names).
- The ID is **minted once and stored, never recomputed**. When a stronger key turns up later (a title first seen
  by name is matched to TMDB), the ID stays; the new key is added to the append-only `id_key(kind, key, id)` table.
- Before minting, the server looks every known key up in `id_key`, strongest first. A hit returns the old ID, so a
  title that is deleted and comes back (a re-download, a restore, a move to another disk) gets its old ID, its
  watch state and its share links back. **Alias rule:** a hit on a weaker key counts only while that ID has no key
  of a stronger class. So a title or episode first seen unmatched keeps its ID when it is matched later, but an
  episode that TMDB moved never takes over the ID of the matched episode that used to sit at its season and
  episode. Keys that miss are appended; a key another ID already owns stays with that ID. `resolveId` in
  `packages/ids` is this rule.
- Because minting is deterministic, rebuilding a database from the same files and the same metadata gives the same
  IDs, even without `id_key`.
- **Collision:** if the minted ID already belongs to another key in `id_key`, mint again from `<key>#2`, then
  `<key>#3`, and so on. With 80 bits this does not happen in a household, but the rule is fixed so it cannot
  diverge.

## 4. Keys

Keys are plain ASCII text built only by `keys.*` in `packages/ids`. Numbers are decimal without leading zeros.

### 4.1 External IDs

| Key | Used for |
|---|---|
| `tmdb:movie:<n>`, `tmdb:tv:<n>`, `tmdb:person:<n>`, `tmdb:collection:<n>` | titles, a movie's item, people, collections |
| `tmdb:episode:<n>` (TMDB's own episode ID) | a matched episode's item |
| `imdb:<tt…>` or `imdb:<nm…>`, lowercased | titles, people |
| `tvdb:series:<n>`, `tvdb:movie:<n>`, `tvdb:person:<n>` | titles, people |

A movie's title and its one item use the same key; the prefix keeps the IDs apart.

A manual collection (video.collections, M4) has no external ID: it is minted once from `manual:<the time-ordered ID
body of the moment it was made>` (26 characters, §5) and stored like any other.

### 4.2 Files

`fp:<fp_quick>`, where `fp_quick` is the 64-character lowercase hex SHA-256 of the file size and 1 MiB at the
start, middle and end (architecture §7). Two byte-identical files are a true duplicate: the second one gets its ID
through the collision rule (§3).

### 4.3 Name and year

`name:<normalised name>` or `name:<normalised name>:<year>`. Normalising: Unicode NFKD, remove every combining mark
(`\p{M}`), lowercase, replace every run of characters that are not letters or digits (`\p{L}`, `\p{N}`) with one
space, trim. A name that is empty after normalising is refused.

### 4.4 Children

| Key | Prefix | Used for |
|---|---|---|
| `<title id>:s<season>` | `se` | season (specials are season 0) |
| `<title id>:s<season>:e<episode>` | `it` | unmatched episode; a file with several episodes uses its first |

A matched episode is keyed by `tmdb:episode:<n>`, so its ID and watch state survive TMDB moving it to another season
(common with anime). An unmatched episode uses title, season and episode, and keeps that ID when it is matched later
(alias rule, §3). An extra or an episode the scan cannot number uses `fp:` of its file. Absolute-numbered shows are mapped to
seasons and episodes by the matcher before minting; their keys follow the table above.

## 5. Time-ordered IDs

Body: a ULID (<https://github.com/ulid/spec>) in lowercase: 48 bits of Unix time in milliseconds, then 80 random
bits from a cryptographic source, 26 characters. IDs sort by creation time. Within one process, IDs made in
the same millisecond count up (ULID's monotonic rule: the random part of the previous ID plus one), so they sort in
the order they were made; across processes two IDs of one millisecond sort at random. IDs are not secrets: anything
a link must not let others guess carries a MAC or a token (§6).

## 6. Secrets

`ctk_<kind>_<43 characters>`: 32 random bytes as base64url without padding. Kinds: `s` session, `d` device, `a`
agent, `r` refresh, `p` personal, `w` worker. The fixed prefix makes leaked tokens easy to find with secret
scanners and lets the log mask them anywhere (core/kernel). Only `hashSecret(token)`, the lowercase hex SHA-256 of
the whole token, is stored; the token is shown once.

## 7. Copy IDs

A copy is computed, never stored (architecture §5). Its ID is recomputed from:

`cp_` + 16 characters, the first 80 bits of SHA-256 over `cp:<item id>:<edition>:<audio language>`, where the
edition is trimmed and lowercased (empty when there is none) and the audio language is the trimmed, lowercased
BCP 47 code from `packages/lang` (empty when unknown).

So the same item, edition and language always give the same copy ID, across rescans, re-encodes and new versions.

## 8. Test vectors

The full list is `packages/ids/vectors.json`. A selection:

| Prefix | Key | ID |
|---|---|---|
| `ti` | `tmdb:movie:238` | `ti_vqcpgmb1ewsq2bbd` |
| `it` | `tmdb:movie:238` | `it_xk3hgb4fe1ryfpyp` |
| `ti` | `tmdb:tv:1399` | `ti_8ceaenqvxmetpy28` |
| `se` | `ti_8ceaenqvxmetpy28:s1` | `se_43gcbw8xe4z14j2q` |
| `it` | `ti_8ceaenqvxmetpy28:s1:e1` | `it_ymdkd13y0vx9657d` |
| `it` | `tmdb:episode:63056` | `it_57sb378ytdkvjz60` |
| `it` | `tmdb:movie:238#2` (collision) | `it_w6hg5svkz8s5a64h` |
| `ti` | `name:il padrino parte ii:1974` (from "Il Padrino – Parte II", 1974) | `ti_cj1y7sk957jff8yb` |
| `mf` | `fp:` + 64 × `0` | `mf_5vsyf9485m92keng` |

| Copy of `it_xk3hgb4fe1ryfpyp` | ID |
|---|---|
| no edition, `de` | `cp_t9mmmcycxpb2pka3` |
| `Director's Cut`, `en` (also ` director's cut `, `EN`) | `cp_r6aenv7tnrqbd45e` |
| no edition, unknown language | `cp_g4v8fc6h9km0a1kx` |

| Time (ms) | Random bytes | ID |
|---|---|---|
| 1469918176385 | all `0x00` | `jb_01aryz6s410000000000000000` (time part as in the ULID spec's example) |
| 1764000000000 | all `0x5a` | `sv_01kav9ft00b9d5mpjtb9d5mpjt` (every time prefix has a vector with this body) |

## 9. Decisions (D15)

- Catalogue IDs stay at 80 bits (16 characters): short share links, and collisions are practically impossible at
  household scale.
- A movie's item shares its title's key; the prefix keeps the IDs apart.
- Episodes are keyed by their TMDB episode ID when matched, by title, season and episode otherwise (§4.4).
- The server ID is a time-ordered `sv` ID, made on first start and kept in the `server.id` setting. An ID from
  before this rule (no prefix) is replaced on start; testing phase, no compatibility (principle 5).
