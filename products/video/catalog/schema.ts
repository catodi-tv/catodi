// The video catalogue (architecture §5, catalog/spec.md): titles, seasons, items and what describes them. video.catalog
// is the only writer; the other video modules read these tables (products/video/spec.md). Files and their streams
// live in core/files (`media_file.item_id` points here). Watch state, lists, markers and reports come with M3+.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const titleKind = pgEnum("title_kind", ["movie", "series"]);
export const itemKind = pgEnum("item_kind", ["movie", "episode", "extra"]);

export const title = pgTable(
  "title",
  {
    /** `ti_…`, minted through core/files `mint` (docs/specs/ids.md). */
    id: text().primaryKey(),
    kind: titleKind().notNull(),
    originalLanguage: text("original_language"),
    originalName: text("original_name"),
    year: smallint(),
    /** Movies: release date; series: first air date. */
    released: date(),
    /** TMDB genre IDs; names in `genre`. */
    genreIds: jsonb("genre_ids").$type<number[]>().notNull().default([]),
    /** Age rating per country from TMDB, e.g. `{ "DE": "12", "US": "PG-13" }` (packages/lang reads it for kids mode). */
    ratings: jsonb().$type<Record<string, string>>().notNull().default({}),
    popularity: real(),
    /** Set by a manual identify: automatic matching never moves this title again. */
    matchLocked: timestamp("match_locked", { withTimezone: true }),
    /** First file placed. */
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
    /** Last metadata fetch; null: never matched or never fetched. */
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }),
    /** Libraries holding any of its versions, present or missing; kept by `relanguage` (visibility without joins). */
    libraries: jsonb().$type<string[]>().notNull().default([]),
    /** Some version is on disk; false: every file is missing (within the 30-day grace). */
    available: boolean().notNull().default(true),
  },
  (t) => [index("title_added").on(t.addedAt)],
);

export const season = pgTable(
  "season",
  {
    /** `se_…` from `<title id>:s<n>`. */
    id: text().primaryKey(),
    titleId: text("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    /** 0 holds the specials. */
    number: smallint().notNull(),
    airDate: date("air_date"),
    episodeCount: smallint("episode_count"),
  },
  (t) => [uniqueIndex("season_title_number").on(t.titleId, t.number)],
);

export const item = pgTable(
  "item",
  {
    /** `it_…`: a movie shares its title's key; a matched episode is `tmdb:episode:<n>` (D15). */
    id: text().primaryKey(),
    titleId: text("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    seasonId: text("season_id").references(() => season.id, { onDelete: "set null" }),
    kind: itemKind().notNull(),
    /** Episode number within its season. */
    number: smallint(),
    /** Absolute episode number (anime), from the file name or AniList. */
    absolute: smallint(),
    airDate: date("air_date"),
    runtimeMs: integer("runtime_ms"),
    /** A later episode of a multi-episode file: the item whose files also hold this one. */
    joinedTo: text("joined_to"),
    /** Known from TMDB but no file holds it (shown greyed in a season list). */
    virtual: timestamp({ withTimezone: true }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("item_title").on(t.titleId), index("item_season").on(t.seasonId, t.number)],
);

export const externalSource = pgEnum("external_source", ["tmdb", "imdb", "tvdb", "anilist"]);

/** External IDs of titles, seasons, items, people and collections. */
export const externalId = pgTable(
  "external_id",
  {
    owner: text().notNull(),
    source: externalSource().notNull(),
    value: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.source] }), index("external_id_value").on(t.source, t.value)],
);

/**
 * video.search's full-text configurations (search/spec.md): each language's stemmer behind `unaccent`, so "Väter"
 * and "Vater" meet. Languages without one use `simple`. Owned by video.search, declared here because the overview
 * indexes below need them (the one exception to "only the catalog edits its schema").
 */
export const FTS_LANGS = { de: "german", it: "italian", en: "english", fr: "french", es: "spanish" } as const;
/** The configuration for an overview in this language. */
export const ftsConfig = (l: string) => `catodi_${l in FTS_LANGS ? l : "simple"}`;
/** One raw statement list (core/kernel ddl runs it before the tables). */
export const ftsConfigs = sql.raw(
  [...Object.entries(FTS_LANGS), ["simple", "simple"]]
    .flatMap(([l, dict]) => [
      `CREATE TEXT SEARCH CONFIGURATION "catodi_${l}" (COPY = pg_catalog.${dict})`,
      `ALTER TEXT SEARCH CONFIGURATION "catodi_${l}" ALTER MAPPING FOR hword, hword_part, word WITH unaccent, ${l === "simple" ? "simple" : `${dict}_stem`}`,
    ])
    .join(";\n"),
);

const ftsIndexes = (overview: AnyPgColumn, lang: AnyPgColumn) => [
  ...Object.keys(FTS_LANGS).map((l) =>
    index(`text_i18n_fts_${l}`)
      .using("gin", sql`to_tsvector('${sql.raw(ftsConfig(l))}', ${overview})`)
      .where(sql`${lang} = '${sql.raw(l)}'`),
  ),
  index("text_i18n_fts_simple")
    .using("gin", sql`to_tsvector('catodi_simple', ${overview})`)
    .where(
      sql`${lang} not in (${sql.raw(
        Object.keys(FTS_LANGS)
          .map((l) => `'${l}'`)
          .join(", "),
      )})`,
    ),
];

/**
 * Text per owner and language (architecture §5). A row whose fields are all null with `checked` set is the
 * "checked, TMDB has none" marker. `locked` lists the fields a person set by hand; refreshes leave them alone.
 */
export const textI18n = pgTable(
  "text_i18n",
  {
    /** `ti_`, `se_`, `it_`, `co_` or `pe_`. Polymorphic: a GC job drops rows whose owner is gone. */
    owner: text().notNull(),
    lang: text().notNull(),
    name: text(),
    sortName: text("sort_name"),
    overview: text(),
    tagline: text(),
    locked: jsonb().$type<("name" | "sortName" | "overview" | "tagline")[]>().notNull().default([]),
    checked: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.lang] }), ...ftsIndexes(t.overview, t.lang)],
);

export const aliasKind = pgEnum("alias_kind", ["original", "translation", "alternative", "file"]);

/** Every name a title is known by, for search (trigram) and matching. */
export const alias = pgTable(
  "alias",
  {
    titleId: text("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    /** null: no language (an alternative title TMDB gives per country only, or a file name). */
    lang: text(),
    kind: aliasKind().notNull(),
    name: text().notNull(),
    /** packages/ids `normaliseName`: the search and match form. */
    normalised: text().notNull(),
    /** `normalised` with German transliteration folded (video.search `fold`), the trigram search form. */
    folded: text().generatedAlwaysAs(
      sql`replace(replace(replace(replace(replace("normalised", 'ß', 's'), 'ss', 's'), 'ae', 'a'), 'oe', 'o'), 'ue', 'u')`,
    ),
  },
  (t) => [
    primaryKey({ columns: [t.titleId, t.normalised] }),
    index("alias_trgm").using("gin", t.folded.op("gin_trgm_ops")),
  ],
);

export const imageKind = pgEnum("image_kind", ["poster", "backdrop", "logo", "still", "profile"]);

export const image = pgTable(
  "image",
  {
    owner: text().notNull(),
    kind: imageKind().notNull(),
    /** null: textless (architecture §5). */
    lang: text(),
    /** TMDB file path, e.g. `/abc.jpg`; the cached and sized files are derived from it. */
    path: text().notNull(),
    width: smallint().notNull(),
    height: smallint().notNull(),
    /** TMDB's vote order, best first. */
    rank: smallint().notNull(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.kind, t.path] })],
);

/** TMDB genres with their names per language. */
export const genre = pgTable("genre", {
  id: integer().primaryKey(),
  names: jsonb().$type<Record<string, string>>().notNull(),
});

/** A person's TMDB details as people.ts caches them (spec.md "People"). Credits merge cast and crew per title. */
export type PersonDetails = {
  birthday: string | null;
  deathday: string | null;
  place: string | null;
  department: string | null;
  /** Biography per language; TMDB's main one under `en`. */
  bio: Record<string, string>;
  credits: {
    kind: "movie" | "tv";
    tmdb: number;
    name: string;
    year: number | null;
    poster: string | null;
    character: string | null;
    jobs: ("director" | "writer" | "creator")[];
    episodes: number | null;
    popularity: number;
  }[];
};

/** Cast and crew (`pe_…`). */
export const personV = pgTable("person_v", {
  id: text().primaryKey(),
  name: text().notNull(),
  /** TMDB's person ID, written with every credit. */
  tmdb: integer(),
  /** Cached TMDB details: fetched on the first person view, again when older than 14 days. */
  details: jsonb().$type<PersonDetails>(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }),
});

export const credit = pgTable(
  "credit",
  {
    titleId: text("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    personId: text("person_id")
      .notNull()
      .references(() => personV.id, { onDelete: "cascade" }),
    /** `cast`, `director`, `writer` or `creator`. */
    role: text().notNull(),
    character: text(),
    order: smallint().notNull(),
  },
  (t) => [primaryKey({ columns: [t.titleId, t.personId, t.role] })],
);

export const collectionSource = pgEnum("collection_source", ["tmdb", "manual"]);

/** Manual collections (video.collections, W4.6) add `source`, `created_by` and entry `position` (collections/spec.md). */
export const collection = pgTable("collection", {
  /** `co_…` from `tmdb:collection:<n>`, or `manual:<time-ordered body>` (ids §4.1). */
  id: text().primaryKey(),
  source: collectionSource().notNull().default("tmdb"),
  /** Manual ones: the `us_…` who made it. */
  createdBy: text("created_by"),
  /** TMDB ones: every film of the series as TMDB lists it, so the page can offer the ones the library lacks. */
  parts: jsonb().$type<{ tmdb: number; name: string; year: number | null }[]>(),
});

export const collectionEntry = pgTable(
  "collection_entry",
  {
    collectionId: text("collection_id")
      .notNull()
      .references(() => collection.id, { onDelete: "cascade" }),
    titleId: text("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    /** TMDB ones: the release year. */
    order: smallint().notNull(),
    /** Manual ones: the order people gave, gaps of 1024 (lists/spec.md). */
    position: integer(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.titleId] })],
);

export const languageVia = pgEnum("language_via", ["tag", "library"]);

/** Audio languages per item, kept by the scan (architecture §5): chips and cards read these, never the streams. */
export const itemLanguage = pgTable(
  "item_language",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => item.id, { onDelete: "cascade" }),
    lang: text().notNull(),
    via: languageVia().notNull(),
  },
  (t) => [primaryKey({ columns: [t.itemId, t.lang] })],
);

/** Per title and language: how many of its items have it. One row per pair; no GROUP BY at query time. */
export const titleLanguage = pgTable(
  "title_language",
  {
    titleId: text("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    lang: text().notNull(),
    items: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.titleId, t.lang] }), index("title_language_lang").on(t.lang, t.titleId)],
);
