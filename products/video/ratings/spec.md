# Ratings

`video.ratings` (needs `core.db`, `core.jobs`, `video.catalog`). **Builder: W4.7.** Contract: `Rating` and
`imdbRating` on `Card` and `Title` (`packages/contract/video/common.ts`, `catalog.ts`).

## Source

IMDb's non-commercial datasets (described at <https://developer.imdb.com/non-commercial-datasets/>), file
`title.ratings.tsv.gz` from <https://datasets.imdbws.com/>: tab-separated, header `tconst averageRating numVotes`,
gzip, refreshed daily by IMDb. "Personal and non-commercial use", subject to IMDb's terms (the page links its help
article "Can I use IMDb data in my software?"); a household server is personal use. The attribution that article
asks for, **"Information courtesy of IMDb (https://www.imdb.com). Used with permission."**, is shown wherever ratings
show (title page footer, the app's About screen). The wording was confirmed against the article (24 Nov 2026,
on the owner's behalf). The datasets are for personal, non-commercial use only: if Catodi is ever sold or hosted for
others, the ratings need a licensed source or are switched off.

## Rules

- `rating(imdb_id primary key, value numeric(3,1), votes int, updated_at)`. Only rows whose `tconst` is an IMDb ID
  the catalogue knows (`external_id`, source `imdb`, titles only) are kept; the file is streamed and filtered, never
  stored whole.
- Job `ratings.import` daily (and once a day after start when the newest row is older than 24 h): download with
  `If-Modified-Since`, gunzip as a stream, upsert the known rows in batches of 1,000, delete rows for IDs the
  catalogue no longer has. A failed download keeps yesterday's ratings and fails the job (`ratings.download-failed`,
  visible in jobs and library health). No setting, no key.
- Titles get `imdbRating` (`{ value, votes }` or null) and cards `imdbRating` (the value or null) by a join in
  `video.catalog`'s title and card reads (W4.7 adds the join there, a named exception, and makes both fields
  required in the contract). Smart lists sort and filter by it.
- Ratings of fewer than 10 votes are null (noise): such rows are not kept.

## As built (W4.7)

- `If-Modified-Since` is the newest row's `updated_at` (no other state); an empty table always downloads.
- After a full import every row this import did not write (`updated_at` older than its start) is deleted: IDs the
  catalogue dropped, IDs that left the file and ratings that fell under 10 votes.
- The daily schedule is core/jobs' `everyMs`: the scheduler queues the job at once when its last scheduled run is
  more than a day old, which covers "once after start".
- `video.catalog` joins `rating` through `external_id` (source `imdb`) in its card and title reads (`ratingsOf` in
  catalog.ts); the title screen passes the title's rating through.
- No routes and no MCP tool: the job shows in the jobs tools; library health (W4.8) reads its failure.
- `CATODI_REAL_IMDB=1 bun test ratings` imports the real file, filtered to the test titles (about 1 s here).

## Limits

The file is about 8 MB compressed; the import runs in under a minute on the household box and holds at most the
known IDs in memory (a `Set`, about 50,000).

## Tests (acceptance W4.7)

Import of a generated dataset slice (a few hundred rows, gzipped, served by a local `Bun.serve`): only known IDs
kept, an unchanged file (304) changes nothing, a failed download keeps the old rows, fewer than 10 votes is null;
the rating shows on the title screen and on cards.
