# Search

`video.search` (needs `core.db`, `core.identity`, `core.access`, `video.catalog`). Builder: W2.6. Architecture §6, "Search".

## Behaviour

- `GET /api/v1/search?q=&kind=&lang=&limit=` (`search`) and the MCP tool `search_library` (scope `read`).
- Two ranked lists over the titles the viewer may see (a title with every file missing is not one: catalog
  spec.md "Missing"):
  1. **Names**: `pg_trgm` word similarity (≥ 0.5, so one-letter typos still hit) of the query against the
     aliases (original, translations, alternatives, file names), best per title, ties by plain similarity.
     **Whose languages count**: TMDB gives a title names in up to 126 languages. A name counts for any of its words
     when it is a file name, the original, in the title's original language, or in a language of this household
     (`catalog.languages`: libraries, people, profiles, English; and the viewer's own). A name in any other language, or
     of an unknown one, counts only as a whole: plain similarity ≥ 0.6, and a one-word query only for a one-word name.
     So "mau" no longer finds 31 films by a Vietnamese "máu", while a full foreign title still finds its film, in the
     last fuzzy tier and without `why` (a name nobody here reads explains nothing).
     `normaliseName` folds accents (NFKD, marks removed), so "ploetzlich" finds "Plötzlich" only through a second
     fold: German transliteration (`ß ss ae oe ue` → `s s a o u`), applied to the query (`fold` in `search.ts`) and
     stored as the generated column `alias.folded` (same rules, in SQL; a test keeps the two equal).
  2. **Overviews**: full-text search (`websearch_to_tsquery`) over the titles' `text_i18n.overview`, each row with
     the configuration of its language: `catodi_de`, `catodi_it`, `catodi_en`, `catodi_fr`, `catodi_es` (the
     language's stemmer behind `unaccent`), `catodi_simple` (unaccent only) for every other language. Ranked by
     `ts_rank`, best per title.
- Each list holds at most 100 titles. Merged by **reciprocal rank fusion** (`score = Σ 1 / (60 + rank)`, k = 60 as
  in the original RRF paper by Cormack, Clarke and Büttcher, 2009), grouped by title, best first; a tie keeps the
  name list's order. `limit` ≤ 50.
- **Real title matches first** (`strongFirst`): among the visible hits of the `kind`, name hits whose word
  similarity is at least 0.75 of the best one come first, by tier (LIB-13): an alias that is the query ("the matrix"
  → The Matrix), then a file name that is the query (an unmatched "Pingu", AND-6), then an alias word starting with it ("matrix" → The Matrix Reloaded), then the same with two
  neighbouring letters swapped ("dnue" → Dune, queries of 4+ letters: trigrams miss such a typo in a short word but
  hit foreign aliases like "Złe dni"; counted as word similarity 1; a swap that folding shortens is none, or "dune"
  finds every name starting with "dun"), then fuzzy matches on a name in the viewer's text
  languages or a file name, then fuzzy matches on any other alias and whole foreign names (these need more than the bare 0.5: half the trigrams of "gomorra" is "Viva,
  Morra, Repita", VAPP-7); the fused order within a tier. Then the titles of the people the query names (below). Then titles found by their overview only ("matrix" in the plot of The Ballad of 1912), at most 6 (`PLOTS`) when a name clearly matched (tiers 0-2), so "friends" is not followed by every plot with friends in it; weaker name-only hits are dropped ("deer" ~ "Der Pate" at 0.5 next to "The Deer Tracker" at 1). With no
  better name hit in view, a loose one is the best there is and stays. Short queries count every prefix hit as 1.
- **People's titles** (VAPP-6): a person in the people row whose name the query reaches into its last word, spaces
  and punctuation ignored (`nameReach` in catalog/people.ts: "hanks", "di caprio", "brad pit", not "tom"), adds
  their visible titles, person by person: crew credits and cast billed in the top 5 first, then by TMDB popularity;
  `why` is `{ kind: "person", text: name }` ("With …"). Then only real title matches (tiers 0-2) stay ahead of them,
  and overview-only hits are left out: the query is a name, not plot words ("caprio" stems to "capr" in Italian).
- Visibility is the catalogue's (`cardsOf`: libraries and the kids rating); `kind` filters by title kind.
- **Chips**: hits whose title has none of the selected languages (and is not language-unknown) are left out of
  `items` and counted in `otherLanguages` with their languages (sorted); without `lang`, nothing is filtered. A title
  whose name or file name is the query is never hidden by a chip (AND-6).
- Queries under 4 characters (after normalising) match the start of any word of an alias instead (whole-name
  prefix first, then shorter names), without typos: half the trigrams of "mau" are any word with "ma". Overviews are
  searched as usual.
- `search_library` sees what the token's owner sees: their libraries and their first profile (an agent has no
  session, so no chosen profile).
- pgvector joins as a third list later (not in M2).
- **Why it matched** (W14.5): each item has `why`, null when the card's own name already says it (LIB-13: its name
  starts a word with the query or a swap of it, or comes within 0.75 of the best name's word similarity; a real name
  equal to the file name replaces the file alias row at refresh, so an exact hit names itself): `{ kind: "title", text }` the
  other name of the title that matched (a German card found by its Italian name; never one in a language nobody here uses), else `{ kind: "overview", text }` a
  snippet of the plot around the words (`ts_headline`, the markers stripped). The client words it ("Auch bekannt als …",
  "Handlung: …").
- `GET /api/v1/search/suggestions?lang=` gives the names of the 8 best-rated titles of the library in the chips'
  languages and the chips themselves (without `lang` the profile's selection, as on Home), for the search box before
  anything is typed: the empty search screen's one answer, so it borrows nothing from Home.
- `GET /api/v1/search` carries `people` too (up to 10, `catalog.people`): the people row comes in the same answer as
  the titles, never late above them.
- The app's search, the TV's, `search_library` and the collection picker all ask this one function. Request search is
  not it: that is TMDB's own search (`video.scan`'s request catalogue).
- People in search (`GET /api/v1/people`, video.catalog) match the name with spaces, punctuation and accents ignored
  ("di caprio" finds DiCaprio, VAPP-7) and rank a name word that starts with the query first, then fame
  in this library (top-billed cast and crew credits), then the number of titles, then the name.
  One or two letters match only a name word's start, like short title queries.

## Owns

Its indexes and extensions only:

- `pg_trgm` and `unaccent`, created by core.db at start (`ensureExtensions`, into `pg_catalog`, so they resolve on any
  `search_path`, a test schema's too).
- In `catalog/schema.ts` (the one exception to "only the catalog edits its schema"): the six text search
  configurations (`ftsConfigs`, a raw statement list core/kernel's DDL runs before the tables), the generated
  `alias.folded` with a GIN trigram index, and one partial expression GIN index per configuration on
  `text_i18n.overview` (`to_tsvector('catodi_de', overview) WHERE lang = 'de'`, …).

## Errors

`server.invalid-input` for an empty or too long query. Nothing else: no hits is an empty list.

## Tests

`search.test.ts`, on a seeded catalogue: "ploetzlich" finds "Plötzlich Papa"; "Il Giardino della Pioggia" is found by "The Garden of
Words"; a German overview word finds its title; RRF puts a title found by both lists first; chips move hits into
`otherLanguages`; kids profiles never see a hidden title; short queries; a typo; "deer" finds The Deer Tracker and an overview hit but not "Der Pate" unless The Deer Tracker is
out of view; an exact name ranks above
name-word and overview-only hits ("papa", "the matrix", "leben"); a person's name ("dicaprio", "di caprio") finds
their titles without loose alias or foreign plot hits; "gomorra" skips a half-trigram foreign alias; one word of a name
in a language nobody here uses finds nothing, the whole name does, and `why` never shows it; a word that is a swap of
another is not padded with its neighbours; plot hits stop at 6 behind a clear name. `servers/catodi/server.test.ts`
calls `search_library` over `/mcp` and the route without a session.
