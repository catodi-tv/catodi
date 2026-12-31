# Parse-name

`@catodi/parse-name`: what a file's path says. Builder: W2.3. Pure, no I/O; may import `@catodi/lang` for
language words. Written from scratch from public naming documentation only: the Radarr and
Sonarr naming-token docs, the Plex and Kodi naming guides. **Never** another parser's or media server's code or tests.

## `parse(relativePath)`

Input: the path relative to its library folder, `/`-separated (folders count). Output: `Parsed` (`index.ts`).

- **Folders first.** Walking up from the file: `Season N`, `Season 0N`, `Staffel N`, `Stagione N`, `Saison N`,
  `Temporada N`, `Series N` give the season; `Specials`, `OVA`, `OAD` give season 0; Plex's extras folders make an
  extra; other folders (release folders like `Show.S03E01.German.DL-GRP/`) are skipped. The first folder that looks
  like a title (`Name (Year)`, `Name (Year) [tmdbid-…]`, `[imdbid-tt…]`, `[tvdbid-…]`, Plex's `{tmdb-…}`, or a name
  with only an ID tag) gives `title` (as written, `Show Name (US)` included), `year` and `ids`. The file name fills
  what the folders leave open. A file with no title folder is read on its own.
- **A film inside a show** (`Show (2004)/Movies/Show Movie - Name (2008).mkv`: an unknown folder in between, no episode
  number, a year in the file) is read on its own, without the show's IDs.
- **Episodes,** anywhere in the name: `S01E02`, `s1e2`, `S01EP02`, `S01 E02`, `S2026E25`, `S08E05a`, `S01E02v2`,
  multi `S01E02E03`, ranges `S01E02-E04` and `S10e17-18` (at most 50 wide, else the first), `1x02`, `1x02-03`.
  Show-only forms count only before the first release tag or year, and only in a season folder, a `[tvdbid-…]` folder
  or a file with no title folder: `Ep.04`, `Ep_04`, `Episode 4`, `E04`, ` - 04`, `Name-04`, `_-_04_`, zero-padded
  `0576`. In a season folder these are the episode within the season; elsewhere they are absolute numbers
  (`Tatort.E1323`, `Show - 576`). Sonarr's `S19E91 - 0870 - Title`: the 3–4 digit number right after the marker is the
  absolute number too. A file in a season folder without any number is still `kind: episode` with no episodes
  (unnumbered specials); it does not count as parsed fully.
- **Episode title:** what follows the marker (and the absolute number, and a `v2`) up to the first release tag, with
  dots to spaces and a leading ` - ` dropped (`Pilot - Questione di Chimica`).
- **Movies:** everything else, unless an extras rule matches.
- **Extras:** a Plex extras folder (`Extras`, `Featurettes`, `Behind The Scenes`, `Deleted Scenes`, `Interviews`,
  `Scenes`, `Shorts`, `Trailers`, `Other`, `Samples`), a suffix `-trailer`, `-featurette`, `-behindthescenes`,
  `-deleted`, `-interview`, `-scene`, `-short`, `-other`, `-sample`, a scene `sample` word, or, in a name without an
  episode number, `EXTRAS`, `Menu`, `NCOP`, `NCED` after the title (`Movie.2010.EXTRAS.1080p`). `Movie (2001) + EXTRAS`
  is the film itself.
- **Title cleaning:** a leading `[Group]` dropped; dots and underscores to spaces (not in `5.1`); cut at the first year (1888 to 2099:
  the first films are 1890s; not the first word: `1917`, `2001.Odyssee…` keep it), episode marker, bracket, or release tag (resolution, source,
  codec, audio, `PROPER`, `MULTi`, `DL`…); a word dash-joined to a tag is a tag (`x264-GROUP`, `tvs-xyz-dd51-dl`). Two
  years in a row: the first is the title's (`Paper.Planet.2049.2017`). A language word cuts only when a tag, another
  language or a year follows it (`The.Italian.Garden.2003` keeps `Italian`).
- **Edition:** `Extended` (also `Extended Cut/Edition/Version`), `Director's Cut` (`Directors.Cut`), `Final Cut`,
  `Theatrical`, `Unrated`, `Uncut`, `Remastered`, `IMAX`, `Special Edition`, `Ultimate Edition`, the first one named;
  Plex's `{edition-…}` wins, verbatim.
- **3D:** `3D`, `SBS`, `HSBS`, `H-SBS`, `Half-SBS`, `OU`, `HOU`, `Half-OU` → `threeD`; a last `-GROUP` never counts.
- **Languages:** names and three-letter codes after the title and episode title (`German`, `GER`, `iTALiAN`, `ITA`,
  `Ita-Eng`, `Hindi+Tamil`, `LATINO`, `CASTELLANO`, `TRUEFRENCH`, lists like `(English, German Dubs)`), in order, no
  repeats. `MULTi`, `DL`, `Dual Audio`, `ML` add none. Subtitle languages are left out: everything after `Sub`, `Subs`,
  `Subtitle(s)`, `MultiSub`, `PGS` up to the next release tag or closing parenthesis, and a language dash-joined to a
  sub word (`Eng-Sub`). Two-letter codes and three-letter codes that are everyday words (`may`, `dan`, `fin`, `nor`,
  `chi`, `per`) are not read in file names.
- **Parts:** `cd1`, `dvd1`, `disc2`, `disk2`, `part3`, `pt1` written as one word → `part` (`Part.1` of a title is not).
- `.iso` and other containers are read the same way; a doubled extension (`.mp4.mp4`) is dropped twice.

## `parseSidecar(rest)`

`rest` is the sidecar's name after the video's base name, without the extension (`.ita.forced`, `.eng.0`,
`.en.sdh`, `.German`, `.default`). Dot-, dash-, underscore- or space-separated tokens: a language name or a two- or
three-letter code read by `packages/lang`'s `baseCode`, as embedded tracks are (`nob` → `nb`, `pt-BR` stays
`pt-BR`), `forced` / `foreign`, `sdh` / `cc` / `hi` (hearing impaired), `default`; a bare number is an index and
ignored. Unknown tokens and `und` are ignored; the first language wins; no language → null.

The language words (release words such as `iTALiAN`, `LATINO`, `VFF`, and names) live in `index.ts`; codes the
table lacks come from `baseCode`. The file-name reader still uses only the table.

## `release(...names)`

What names say about one copy, for the tidy names of `products/video/cleanup`: the file's first, then its folders'.

- `words`: languages and `DL`, 3D, resolution, HDR, source, `Remux`, `Proper` or `Repack`, then the subtitle list as
  written (`Sub Ita Eng`), in that order; `group`: the release group. A download app rates a file by these, so they
  stay in its name. A word that says more than its language stays as written (`TRUEFRENCH`).
- `title`, `episode`: the words in the title's place and in the episode title's.
- `rest`: every other word, so that a caller sees what a new name would drop: editions, parts, `Subbed`, `CAM`,
  `s01e07a`, unknown ones, and where two names disagree the later one's (`720p` in a `1080p` folder).

Codecs, channels and streaming services are left out: the probe knows them.

## Corpus

`parse.corpus.tsv`: one row per path with the expected fields. 886 rows are synthetic paths (relative to `movies/` or
`tv/`) with the shapes of a real household library: one or two per show and file-name shape, a spread of films, and
every edition, 3D, part, extra, `.iso`, special, multi-episode, absolute and subtitle-list case; titles, episode
titles, release groups, IDs and hashes are invented, the words the parser reads (tags, languages, editions, episode
markers, folder names) kept. 43 more are hand-written edge cases (library-root files, ID folders, Plex editions and
extras, season folder names, ranges, sidecar forms). `bun test` runs it. `bun report.ts [list] [--misses]` (default list: `$CATODI_TEST_MEDIA/library-paths.txt`, else `test-media` beside the repo) reports how many paths parse fully (a title and a year
for films, a season with an episode or an absolute number for episodes); the test skips its 99.5 % gate when
`test-media` is missing. Each new failure in production becomes a row, its title and group invented.

Over all 16,394 paths of a real household library (24 Nov 2026): 16,373 parse fully (99.87 %). The 21 misses: 13
unnumbered specials and OADs (their names carry no number) and 8 files named `tvs-xyz-…-x264-101.mkv`, where `101` is
season 1 episode 1 written after the release tags.

## Errors

None: `parse` never throws. A path it cannot read is a movie with the cleaned file name as title and no year.

## Limits

One path ≤ 4096 characters; linear time; no regex with nested quantifiers (no catastrophic backtracking).
