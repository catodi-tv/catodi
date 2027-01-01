// video.catalog (spec.md): the catalogue tables, TMDB metadata and images, and the viewer routes over titles, items,
// copies and versions.

import { accessModule } from "@catodi/access";
import type { catalog as contract, screens, videoCommon } from "@catodi/contract";
import { people as peopleRoutes, catalog as routes } from "@catodi/contract";
import { filesModule, type Version } from "@catodi/files";
import { identityModule, type Me } from "@catodi/identity";
import { idPattern } from "@catodi/ids";
import { jobsModule } from "@catodi/jobs";
import { defineEnv, defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule, type Tx } from "@catodi/kernel/events";
import { profilesModule } from "@catodi/profiles";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { type CatalogCore, catalogErrors, createCatalog, DAILY, LANGUAGES, REFRESH } from "./catalog.ts";
import * as schema from "./schema.ts";
import { createTmdb, TMDB_API, TMDB_IMAGES, type Tmdb, tmdbErrors } from "./tmdb.ts";

export { catalogErrors, createCatalog, DAILY, REFRESH, tmdbValue } from "./catalog.ts";
export { dayCache } from "./daycache.ts";
export * from "./schema.ts";
export { createTmdb, TMDB_API, TMDB_IMAGES, type Tmdb, tmdbErrors } from "./tmdb.ts";

export type Card = z.infer<typeof videoCommon.Card>;
export type Image = z.infer<typeof videoCommon.Image>;
export type Title = z.infer<typeof contract.Title>;
export type Item = z.infer<typeof contract.Item>;
/** A copy as the server holds it; its files keep their paths (playback opens them). The routes `seenCopy` it. */
export type Copy = Omit<z.infer<typeof contract.Copy>, "versions"> & { versions: Version[] };

/**
 * A file without its file system details for a non-admin (C1-8: no paths on a viewer's title page): no path, folder or
 * sidecar file name (only the server's playback reads those).
 */
export const seenVersion = (v: Viewer, x: Version) =>
  v.admin ? x : { ...x, path: null, folder: null, streams: x.streams.map(({ sidecar: _, ...s }) => s) };
export const seenCopy = (v: Viewer, c: Copy) => ({ ...c, versions: c.versions.map((x) => seenVersion(v, x)) });
export type Chips = z.infer<typeof screens.Chips>;
export type Person = z.infer<typeof peopleRoutes.Person>;
export type PersonSummary = z.infer<typeof peopleRoutes.PersonSummary>;
export type RelatedCard = z.infer<typeof peopleRoutes.RelatedCard>;
export type LanguageCoverage = z.infer<typeof screens.LanguageCoverage>;

/** Who is looking, resolved once per request from Me and the active profile (spec.md "Viewer"). */
export type Viewer = {
  personId: string;
  /** The active profile, for the episode band on series cards; absent: no watch data (a guest). */
  profileId?: string;
  /** null: every library. */
  libraries: string[] | null;
  /** null: grown-up profile. */
  kidsMaxAge: number | null;
  /** Text and image language order (packages/lang `textLanguages`). */
  textLangs: string[];
  audioLangs: string[];
  /** The profile's chips, or its audio languages when it has none. */
  chips: string[];
  /** Two-letter country for age ratings (the server's, from its public URL's TLD or `en` → US; spec.md). */
  country: string;
  /** Device class for image sizes (core/share, W2.7). */
  device: "phone" | "tablet" | "tv" | "web";
  /** An admin sees a file's path and folder; everyone else gets null (C1-8). */
  admin?: boolean;
};

export type TitleQuery = {
  kind?: "movie" | "series";
  /** Selected chips; empty: no filter. */
  langs: string[];
  library?: string;
  genre?: string;
  /** Smart lists (smartlists/spec.md): any of these genre IDs, years, added since, IMDb rating, titles left out. */
  genres?: string[];
  yearFrom?: number;
  yearTo?: number;
  addedSince?: Date;
  /** Titles without a rating drop out. */
  minRating?: number;
  exclude?: Set<string>;
  /** Also titles whose every file is missing (`available` false): write checks, never browsing (spec.md "Missing"). */
  missing?: boolean;
  /** Only these titles (the profile's watched ones for "Gesehen"). */
  only?: Set<string>;
  /** Titles with a present file that has all of these picture qualities (DeskFilters "Bild"). */
  picture?: ("4k" | "hdr" | "dv")[];
  /** Release years, any of these ranges (DeskFilters "Jahrzehnt"). */
  yearRanges?: [from: number, to: number][];
  sort: "added" | "name" | "year" | "rating";
  /**
   * Sort "rating" only: subtracted from a series' rating for the order (movies and shows in one ranking; the
   * screens' SHOW_RATING_OFFSET). `minRating` and the shown rating stay the real one.
   */
  showOffset?: number;
  /** Titles without a poster go after the others, each part in `sort` order (browse grids: art first). */
  artFirst?: boolean;
  cursor?: string;
  limit: number;
};

/** What a matcher found for a file (video.match), handed to the catalogue to write. */
export type Placement = {
  file: Version;
  /** TMDB movie or show, or null for a title known by name only. */
  tmdb: { kind: "movie" | "tv"; id: number } | null;
  /** Name and year from the path when there is no TMDB match. */
  name: string;
  year: number | null;
  kind: "movie" | "episode" | "extra";
  season: number | null;
  episodes: number[];
  absolute: number | null;
  /** TMDB episode ID of the first episode, when known (D15 key). */
  tmdbEpisode: number | null;
  edition: string | null;
};

export type Catalog = {
  viewer(me: Me, device?: Viewer["device"]): Promise<Viewer>;
  /** The languages that matter to this household: its libraries', its people's and their profiles', and English. */
  languages(): Promise<string[]>;
  /** A copy of the viewer for one screen: its reads share one read of the titles, their languages and ratings. */
  shared(viewer: Viewer): Viewer;
  /** By name also where each first letter starts in the whole list (`letters`). */
  cards(
    viewer: Viewer,
    query: TitleQuery,
  ): Promise<{ items: Card[]; nextCursor: string | null; letters?: Record<string, number> }>;
  /** Every title ID the query matches, in its order (no paging): smart lists count and page these. */
  titleIds(viewer: Viewer, query: Omit<TitleQuery, "cursor" | "limit">): Promise<string[]>;
  /** The newest titles in some languages (none: all), with when they were added (Home's recently added). */
  recent(viewer: Viewer, langs: string[], limit: number): Promise<(Card & { addedAt: string })[]>;
  /** Cards for these titles in this order; titles the viewer may not see are left out, missing ones unless asked. */
  cardsOf(viewer: Viewer, titleIds: string[], opts?: { missing?: boolean }): Promise<Card[]>;
  /** `all`: seasons whose files are all missing stay (title_get); else they drop while the title is available. */
  title(viewer: Viewer, id: string, all?: boolean): Promise<Title | undefined>;
  /** The backdrops of these titles that have one, in one read (Home's hero, spotlight and card art). */
  backdrops(viewer: Viewer, titleIds: string[]): Promise<Map<string, Image>>;
  /** `all`: episodes whose files are all missing stay (title_get); else they drop while the title is available. */
  seasonItems(viewer: Viewer, titleId: string, season: number, all?: boolean): Promise<Item[]>;
  copies(viewer: Viewer, itemId: string): Promise<Copy[]>;
  /** These items with their title's name and poster, in this order; items the viewer may not see are left out. */
  items(viewer: Viewer, itemIds: string[]): Promise<{ item: Item; titleName: string; poster: Image | null }[]>;
  version(viewer: Viewer, fileId: string): Promise<Version | undefined>;
  chips(viewer: Viewer): Promise<Chips>;
  /** The genres the viewer has titles in (of one kind, in some languages), by name, with their titles newest first. */
  genres(
    viewer: Viewer,
    query?: { kind?: "movie" | "series"; langs?: string[] },
  ): Promise<{ id: string; name: string; titles: number; titleIds: string[] }[]>;
  /** Collections with at least two visible titles, biggest first; titles in collection order. */
  collections(viewer: Viewer): Promise<{ id: string; name: string; titleIds: string[] }[]>;
  /** A movie's copies (its main item's), best first; empty for a series. */
  movieCopies(viewer: Viewer, titleId: string): Promise<Copy[]>;
  coverage(viewer: Viewer, titleId: string): Promise<LanguageCoverage[]>;
  /** A person with their titles in the library and TMDB's others (spec.md "People"). A `pe_…` the viewer sees no title
   *  of is 404; `tmdb-<n>` answers anyone TMDB knows, except to a kids profile. */
  person(viewer: Viewer, personId: string): Promise<Person>;
  /** TMDB person numbers → `pe_…`, for the people credited in a title the viewer sees. */
  peopleOf(viewer: Viewer, tmdb: number[]): Promise<Map<number, string>>;
  /** People credited in visible titles, by name. */
  people(viewer: Viewer, q: string, limit: number): Promise<PersonSummary[]>;
  /** "Mehr wie das" for a visible title, each card with its reason (spec.md "Related"). */
  related(viewer: Viewer, titleId: string): Promise<RelatedCard[]>;
  /** Writes title, season and item rows for a placed file (minting IDs) and links the file; returns the item. */
  place(tx: Tx, p: Placement): Promise<{ titleId: string; itemId: string }>;
  /** Recomputes item_language and title_language for these items (after a scan, probe or library change). */
  relanguage(itemIds: string[]): Promise<void>;
  /** Queues a metadata refresh of a title (job `catalog.refresh`); returns the job ID. */
  refresh(titleId: string): Promise<string>;
  /** Queues one refresh for each series of the library with an episode that arrived after its last refresh and has no
   *  name or still yet. */
  refreshLate(libraryId: string): Promise<void>;
  /** The TMDB client, null without `CATODI_TMDB_TOKEN`; video.match searches with it. */
  tmdb: Tmdb | null;
  /** TMDB's image host, for admin-only candidate posters. */
  imageBase: string;
  /** Matches a title and locks it (by hand; `lock: false` for the automatic re-match of a name-only title); when
   *  another title has that match, moves the files there and removes this one. Returns the title that holds the
   *  match. Queues a refresh. */
  setMatch(tx: Tx, titleId: string, tmdb: { kind: "movie" | "tv"; id: number }, lock?: boolean): Promise<string>;
  /** Puts one file of a series on episode `number` of season `s` of its title (an episode-level fix). Returns the item. */
  placeEpisode(
    tx: Tx,
    file: { id: string; edition: string | null },
    titleId: string,
    s: number,
    number: number,
  ): Promise<string>;
  /** Writes text fields in one language and locks them; `unlock` gives fields back. Returns the fields written. */
  editText(tx: Tx, titleId: string, edit: z.infer<typeof contract.TitleEdit>): Promise<string[]>;
  /** The cached file for an image key (`w342/abc.jpg`), fetched from TMDB on first use; null for a bad key. */
  imageFile(key: string): Promise<string | null>;
  /** Image URLs are the bare key until core/share signs them (W2.7 calls this once at start). */
  signImagesWith(fn: (key: string) => string): void;
  /** Series cards carry the episode band once video.screens hands over video.state's counts (one query per call). */
  countEpisodesWith(fn: EpisodeCounter): void;
};

export type EpisodeCounter = (
  profileId: string | null,
  titleIds: string[],
) => Promise<Map<string, { eps: z.infer<typeof videoCommon.Episodes> }>>;

export const CATODI_TMDB_TOKEN = defineEnv({
  name: "CATODI_TMDB_TOKEN",
  default: "",
  secret: true,
  reason:
    "Your own TMDB API Read Access Token, in place of the one built into the published image; a server with neither knows titles by file name only.",
  effect: "Matches files to TMDB titles and fetches text, art and ratings (D17). Read once at start.",
});

export const CATODI_TMDB_BASE = defineEnv({
  name: "CATODI_TMDB_BASE",
  default: "",
  reason:
    "Tests only: the built image talks to tools/fake-tmdb instead of TMDB (an image cannot have its fetch patched). " +
    "Never on a household server.",
  effect:
    "An http(s) origin such as http://127.0.0.1:7357 that serves TMDB's API under /3 and its images under /t/p. " +
    "Empty: api.themoviedb.org and image.tmdb.org. Read once at start.",
});

/** The API base and the image base from `CATODI_TMDB_BASE`; TMDB's own hosts when it is empty. */
export function tmdbHosts(base: string | undefined): { api: string; images: string } {
  const b = (base ?? "").trim().replace(/\/+$/, "");
  if (!b) return { api: TMDB_API, images: TMDB_IMAGES };
  if (!/^https?:\/\/[^/]+$/.test(b)) throw new Error(`CATODI_TMDB_BASE must be an http(s) origin, not "${b}"`);
  return { api: b, images: `${b}/t/p` };
}

let core: CatalogCore | undefined;
/** An agent token's owner as a session-less Me (as search_library): their libraries and first profile. */
let agentViewer: ((personId: string) => Promise<Viewer>) | undefined;
const started = () => {
  if (!core) throw new Error("video.catalog has not started");
  return core;
};

const PeopleInput = z.object({
  action: z.enum(["get", "search"]).describe("search: people by name; get: one person."),
  person: z
    .string()
    .regex(new RegExp(`${idPattern("pe").source}|^tmdb-\\d{1,9}$`))
    .optional()
    .describe("get: the person (`pe_…`, or `tmdb-<TMDB's person number>` for someone the library has no title of)."),
  q: z.string().trim().min(1).max(200).optional().describe("search: part of the name."),
  limit: z.int().min(1).max(20).default(10),
});
type PeopleInput = z.infer<typeof PeopleInput>;

const need = <T>(v: T | undefined, field: string): T => {
  if (v === undefined) throw new Problem(kernelErrors.invalidInput, { field });
  return v;
};
const agent = (personId: string) => {
  if (!agentViewer) throw new Error("video.catalog has not started");
  return agentViewer(personId);
};

export const catalogModule = defineModule<OpenAPIHono, Catalog>({
  id: "video.catalog",
  needs: [
    "core.db",
    "core.events",
    "core.jobs",
    "core.audit",
    "core.identity",
    "core.access",
    "core.profiles",
    "core.files",
  ],
  schema,
  env: [CATODI_TMDB_TOKEN, CATODI_TMDB_BASE],
  errors: [...Object.values(catalogErrors), ...Object.values(tmdbErrors)],
  jobs: {
    [REFRESH]: {
      concurrency: 2,
      run: (payload) => started().refreshNow((payload as { titleId: string }).titleId),
    },
    [DAILY]: { everyMs: 24 * 3600_000, run: () => started().daily() },
    [LANGUAGES]: { everyMs: 15 * 60_000, run: (_, ctx) => started().newLanguages(ctx) },
  },
  start: (ctx) => {
    const token = ctx.env.CATODI_TMDB_TOKEN ?? "";
    const hosts = tmdbHosts(ctx.env.CATODI_TMDB_BASE);
    if (hosts.api !== TMDB_API)
      ctx.log("warn", `catalog.test-tmdb: TMDB is ${hosts.api} (CATODI_TMDB_BASE, tests only)`);
    if (!token)
      ctx.log("warn", "catalog.no-metadata: CATODI_TMDB_TOKEN is not set; titles are known by file name only");
    core = createCatalog({
      db: ctx.need(dbModule),
      files: ctx.need(filesModule),
      jobs: ctx.need(jobsModule),
      events: ctx.need(eventsModule),
      profiles: ctx.need(profilesModule),
      tmdb: token ? createTmdb({ token, base: hosts.api }) : null,
      imageBase: hosts.images,
      dataDir: ctx.env.CATODI_DATA ?? "/data",
      log: ctx.log,
    });
    const catalog = core;
    agentViewer = async (personId) => {
      const identity = ctx.need(identityModule);
      const [person, row] = await Promise.all([identity.person(personId), ctx.need(accessModule).get(personId)]);
      if (!person) throw new Problem(kernelErrors.notFound);
      return catalog.viewer({ ...row, person, profile: null, deviceId: "" } as unknown as Me);
    };
    return core;
  },
  routes: (app, ctx) => {
    const viewer = async (c: { req: { raw: Request } }) =>
      started().viewer(await ctx.need(identityModule).requireMe(c.req.raw));
    const found = <T>(x: T | undefined): T => {
      if (x === undefined) throw new Problem(catalogErrors.notFound);
      return x;
    };
    app.openapi(routes.listTitles, async (c) => {
      const q = c.req.valid("query");
      const page = await started().cards(await viewer(c), {
        kind: q.kind,
        langs: q.lang ? q.lang.split(",") : [],
        library: q.library,
        genre: q.genre,
        sort: q.sort,
        cursor: q.cursor,
        limit: q.limit,
      });
      return c.json(page, 200);
    });
    app.openapi(routes.getTitle, async (c) =>
      c.json(found(await started().title(await viewer(c), c.req.valid("param").ti)), 200),
    );
    app.openapi(routes.listCopies, async (c) => {
      const v = await viewer(c);
      const items = await started().copies(v, c.req.valid("param").it);
      return c.json({ items: items.map((x) => seenCopy(v, x)) }, 200);
    });
    app.openapi(routes.getVersion, async (c) => {
      const v = await viewer(c);
      return c.json(seenVersion(v, found(await started().version(v, c.req.valid("param").mf))), 200);
    });
    app.openapi(peopleRoutes.getPerson, async (c) =>
      c.json(await started().person(await viewer(c), c.req.valid("param").pe), 200),
    );
    app.openapi(peopleRoutes.searchPeople, async (c) => {
      const q = c.req.valid("query");
      return c.json({ items: await started().people(await viewer(c), q.q, q.limit) }, 200);
    });
    app.openapi(peopleRoutes.listRelated, async (c) =>
      c.json({ items: await started().related(await viewer(c), c.req.valid("param").ti) }, 200),
    );
  },
  mcpTools: [
    {
      name: "people",
      description:
        "Cast and crew as the token's owner sees them. search: people credited in the library by name. get: one person with photo, bio, their titles in the library with roles, and TMDB titles the household lacks with their request subject for request_create. Person IDs from search or a title's credits.",
      scope: "read",
      input: PeopleInput,
      run: async (input: PeopleInput, tctx) => {
        const v = await agent(tctx.person);
        if (input.action === "search") return { items: await started().people(v, need(input.q, "q"), input.limit) };
        return started().person(v, need(input.person, "person"));
      },
    },
    {
      name: "related_titles",
      description:
        '"Mehr wie das" for a title: up to 20 titles from the library like it (same collection, cast, director or creator, then genre), each with its reason. Sees what the token\'s owner sees. Title IDs come from search_library.',
      scope: "read",
      input: z.object({
        title: z.string().regex(idPattern("ti")).describe("A title (`ti_…`)."),
      }),
      run: async (input: { title: string }, tctx) => ({
        items: await started().related(await agent(tctx.person), input.title),
      }),
    },
  ],
});
