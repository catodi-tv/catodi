# Lang

`@catodi/lang`: the content-language rules of architecture §6 as pure, table-tested functions, used by the server
(core/files, video modules) and the clients. Builder: W2.2. No I/O and no dependencies; the signatures in `index.ts`
are the contract. UI strings are `packages/i18n`, not this package.

## Codes

- `baseCode(tag)`: BCP 47 base code, lowercase, from ISO 639-1 (`de`), 639-2/B (`ger`), 639-2/T (`deu`), a tag with
  region or script (`de-DE`, `de_CH`, `zh-Hant`) and English or native language names (`German`, `Deutsch`,
  `Italiano`). A region is kept only for `pt-BR` and `es-419`-style tags where it matters (`pt-BR`, `zh-TW`;
  the table lists them: `pt-BR`, `zh-TW`, `zh-HK`, `fr-CA`, `es-419`; `zh-Hant` → `zh-TW`). Withdrawn codes still
  seen in files map too (`iw` → he, `in` → id, `ji` → yi, `scc`, `scr`, `fil` → tl). `und`, `mul`, `zxx`, `unknown`, `undetermined`, empty → null. A tag it does not know →
  null (counted as tagged-but-unknown by `isUntagged` = false). Table: at least the ISO 639-1 languages with a
  639-2 code, plus the native names of en, de, it, fr, es, pt, nl, ja, ru, ko, zh, hi, ta, te, sv, da, no, fi, pl,
  tr, ar, he.
- `languageOfCountry(country)`: the language most people of an ISO 3166-1 country read (`AT` → `de`, `BR` → `pt`; from
  the runtime's likely subtags), for a title TMDB knows by country only; null without one.
- `isUntagged(tag)`: absent, `und`, `mul`, `zxx`, `unknown`, `undetermined` (any case).
- `languageOfName(folderName)`: the core/files folder rule (spec there), moved here with its table. W2.2 moves it and
  core/files imports it (the one edit W2.2 makes outside its folder).

## Rules

| Function | Rule |
|---|---|
| `textLanguages(personLang, profileAudio)` | The person's language, then the profile's audio languages, deduplicated. This is the "metadata languages" list (architecture §6); there is no separate setting. |
| `pickText(rows, langs, original)` | Per field (`name`, `sortName`, `overview`, `tagline`): a locked value in any row (the newest lock if two: callers pass rows oldest first, so the last lock wins), then the first language of `langs` with a non-empty value, then the original language, then `en`. `sortName` falls back to `name` of the same language. `lang` in the answer is the language `name` came from. |
| `pickImage(images, kind, langs, original)` | Posters and logos: the first of `langs` with an image, then textless (`lang` null), then original, then `en`, then any; best (lowest) `rank` within a language, TMDB's vote order. Backdrops and stills: textless first, then the poster order. |
| `itemLanguages(audio, libraryLang)` | Every tagged audio language (`via: tag`), plus `libraryLang` (`via: library`) when an audio track is untagged or there is no audio, unless the library is mixed (null). Duplicates collapse, `tag` wins. Empty: the item is language-unknown and shows under every chip. |
| `orderCopies(copies, audioLangs, chips, original)` | Copies whose audio is in `audioLangs`, in that order; then in `chips`; then the original language; then the rest by code. Within a language, no edition before editions. |
| `pickSubtitle(subs, audioLang, prefs)` | Mode `off`: none. `forced`: only a forced track in the audio language. `foreign`: when `audioLang` is not one of `prefs.audioLanguages`, the first `subtitleLanguages` track (non-forced, non-SDH before SDH); else the forced track in the audio language. `always`: the first `subtitleLanguages` track. Empty `subtitleLanguages` (every new profile) fall back to `audioLanguages`. A forced track in the audio language always wins over nothing. Untagged audio counts as the library language (callers pass it resolved). |
| `chips(titleCounts, total, contentLangs)` | Every content language with at least one title, plus every other language in ≥ 5 % of titles; ordered by title count, then code; at most 8. |
| `cardLangs(langs, userLangs)` | The user's languages first (in their order), then the rest by code; the first 3, and `moreLangs` = the rest's count. |
| `collation(lang)` | `<lang>-x-icu` for a code Postgres ICU knows (the list in `tables.ts`, read from `pg_collation` on Postgres 17), else `und-x-icu`; a regional code collates by its base. |
| `ratingCountry(personLang)` | The region of the person's language tag, else de → DE, it → IT, fr → FR, es → ES, en → US, else US. |
| `ratingAge(country, rating)` | Minimum age of a rating in a country (table below). The rating is upper-cased, spaces and a board prefix (`FSK`, `BBFC`, `ab`) removed. Unknown country or rating → null. |
| `allowedForKids(ratings, country, maxAge)` | The country's rating age ≤ `maxAge`; without one, the US rating, then GB; no rating at all → false. |
| `resolutionBadge(width, height)` (`streams.ts`) | The player's Quality badge for the picture that plays: `4K`, `FHD`, `HD`, `SD` by `qualityClass` (2160, 1080, 720, below), so by both sides: width ≥ 3200 or height ≥ 1800 is 4K, ≥ 1700 or ≥ 1000 FHD, ≥ 1200 or ≥ 700 HD (3840 × 1606 → 4K, 1920 × 800 → FHD, 1280 × 536 → HD); null without a size. A token, not text: the apps label it through i18n (`playerRes*`). |
| `trackNotes(tracks)` (`streams.ts`) | Per track the notes that tell it apart beside its language: `signs` (forced), `hearing` (flag or SDH/CC/HoH in the title), `commentary` (title), and `image` on every picture subtitle (PGS, VobSub), alone or with the others (C1-6); then a number for twins nothing else tells apart ("English 2"). |
| `qualityChoices(width, height)` (`streams.ts`) | The Quality picks before a picture plays: the file's own class first (`original`, its cap is `qualityClass`), then the lower caps 2160, 1080, 720, 480 whose badge differs from it; without a size all four, none original. |

## Ratings

The minimum age each class means, from the boards' public descriptions of their classes. Where a class admits younger
viewers with an adult (BBFC 12A, the Italian 14+ and 18+ with a parent, MPA PG-13 and R) it counts at its stated age.
"PG" style classes without an age (BBFC PG, MPA PG, TV-PG) count as 8, the age BBFC names for PG.

| Country | Classes → age | Source |
|---|---|---|
| DE, CH | 0, 6, 12, 16, 18 | FSK, Freiwillige Selbstkontrolle der Filmwirtschaft (fsk.de, "Altersfreigaben"); CH follows the FSK classes as the spec says |
| AT | 0, 6, 10, 12, 14, 16, 18 | JMK, Jugendmedienkommission of the Austrian education ministry (bmbwf.gv.at), which adds 10 and 14 to the FSK ages |
| IT | T 0, 6+, 14+, 18+; the older VM14 14, VM18 18 | Ministero della Cultura, Direzione Generale Cinema, film classification under D.Lgs. 203/2017 (cinema.cultura.gov.it); AGCOM for the same marks on TV (agcom.it) |
| FR | U / TP 0, 10, 12, 16, 18 | CNC visa d'exploitation classes (cnc.fr: tous publics, -12, -16, -18); 10 is the Arcom (ex-CSA) TV class (arcom.fr) |
| ES | A / TP / APTA 0, 7, 12, 16, 18, X 18 | ICAA, Instituto de la Cinematografía y de las Artes Audiovisuales (cultura.gob.es, "calificación por edades") |
| GB | U 0, UC 0, PG 8, 12A 12, 12 12, 15, 18, R18 18 | BBFC rating guide (bbfc.co.uk/about-classification) |
| US | G 0, PG 8, PG-13 13, R 17, NC-17 18 | MPA film ratings (motionpictures.org/film-ratings) |
| US TV | TV-Y 0, TV-Y7 7, TV-G 0, TV-PG 8, TV-14 14, TV-MA 17 | TV Parental Guidelines Monitoring Board (tvguidelines.org) |

## Limits

Pure and synchronous; tables are constants in the package (a few KB, also shipped to tv-web only if it imports
them: it should not, the screens are pre-resolved).

## Tests

A table test per function, including: `ger`/`deu`/`de-DE`/`German`/`Deutsch` → `de`; `und`/`mul`/`zxx` → null;
untagged audio in a `de` library → `de` via library, in a mixed library → unknown; text falls back per field; a
locked field wins over a better language; forced subtitles; the 5 % chip cut and the cap of 8; cards `+N`; FSK 12 on
a 12 kids profile allowed, on 6 not; unrated hidden. Closes the W1.5 gap (kids filter by country rating).
