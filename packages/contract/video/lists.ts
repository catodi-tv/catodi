// video.lists, video.collections and video.smartlists (their spec.md files): My list, playlists, smart lists (all
// per profile) and household collections. Wave 4 contract (W4.1); W4.6 mounts the routes.
import { Subject } from "@catodi/request";
import { createRoute, z } from "@hono/zod-openapi";
import { body, cid, id, json, lang, noContent, page, pageQuery, time } from "../core/common.ts";
import { Item } from "./catalog.ts";
import { Card, Image, TitleKind } from "./common.ts";

const tags = ["lists"];

// --- Lists (per profile) ------------------------------------------------------------------------------------------

export const SmartFilter = z
  .object({
    kind: TitleKind.optional(),
    langs: z.array(lang()).max(8).optional().openapi({ description: "Audio languages, any of them." }),
    genres: z.array(z.string().max(40)).max(10).optional().openapi({ description: "Genre IDs as browse lists them." }),
    yearFrom: z.int().min(1870).max(2100).optional(),
    yearTo: z.int().min(1870).max(2100).optional(),
    unwatched: z.boolean().optional().openapi({ description: "Only titles the profile has not finished." }),
    minRating: z.number().min(0).max(10).optional().openapi({ description: "IMDb rating at least this." }),
    addedWithinDays: z.int().min(1).max(3650).optional(),
    sort: z.enum(["added", "name", "year", "rating"]).default("added"),
  })
  .openapi("SmartFilter", { description: "Every field narrows; an empty filter is the whole library." });

export const ListKind = z.enum(["watchlist", "playlist", "smart"]).openapi("ListKind");

export const List = z
  .object({
    id: id("ls"),
    kind: ListKind,
    name: z.string().nullable().openapi({ description: "null for the watchlist: the client calls it My list." }),
    filter: SmartFilter.nullable().openapi({ description: "Smart lists only." }),
    entries: z.int().min(0).openapi({ description: "Smart lists: how many titles match now." }),
    updatedAt: time(),
  })
  .openapi("List");

/** What an entry points at: a title (watchlist, smart), an item (playlist), or a subject not in the library yet. */
export const EntryRef = z
  .union([cid("ti"), cid("it"), Subject])
  .openapi("EntryRef", { example: "ti_vqcpgmb1ewsq2bbd" });

export const ListEntry = z
  .object({
    ref: z.string(),
    addedAt: time(),
    card: Card.nullable().openapi({ description: "A title in the library (watchlist, smart lists)." }),
    item: z
      .object({ item: Item, titleName: z.string(), poster: Image.nullable() })
      .nullable()
      .openapi({ description: "Playlists: the movie or episode." }),
    wanted: z
      .object({ subject: Subject, name: z.string(), year: z.int().nullable(), posterUrl: z.string().nullable() })
      .nullable()
      .openapi({ description: "Watchlist: a title not in the library yet; it turns into a card once it arrives." }),
  })
  .openapi("ListEntry", { description: "Exactly one of card, item and wanted is set." });

const ls = z.object({ ls: id("ls") });
const entry = ls.extend({ ref: z.string().max(80) });

export const listLists = createRoute({
  method: "get",
  path: "/api/v1/me/lists",
  operationId: "listLists",
  tags,
  summary: "The active profile's lists: the watchlist first, then playlists and smart lists by name",
  responses: { 200: json(z.object({ items: z.array(List) }), "Every list (at most 100).") },
});

export const createList = createRoute({
  method: "post",
  path: "/api/v1/me/lists",
  operationId: "createList",
  tags,
  summary: "Make a playlist, or a smart list from a filter",
  request: {
    body: body(
      z.object({
        kind: z.enum(["playlist", "smart"]),
        name: z.string().trim().min(1).max(60),
        filter: SmartFilter.optional().openapi({ description: "Smart lists: required." }),
      }),
    ),
  },
  responses: { 201: json(List, "The list.") },
});

export const updateList = createRoute({
  method: "patch",
  path: "/api/v1/me/lists/{ls}",
  operationId: "updateList",
  tags,
  summary: "Rename a list, or change a smart list's filter",
  request: {
    params: ls,
    body: body(z.object({ name: z.string().trim().min(1).max(60), filter: SmartFilter }).partial()),
  },
  responses: { 200: json(List, "The list after the change.") },
});

export const deleteList = createRoute({
  method: "delete",
  path: "/api/v1/me/lists/{ls}",
  operationId: "deleteList",
  tags,
  summary: "Delete a playlist or smart list (the watchlist stays: list.watchlist-fixed)",
  request: { params: ls },
  responses: noContent("Deleted."),
});

export const listListEntries = createRoute({
  method: "get",
  path: "/api/v1/me/lists/{ls}/entries",
  operationId: "listListEntries",
  tags,
  summary: "A list's entries in order (smart lists: the titles that match now)",
  request: { params: ls, query: pageQuery },
  responses: { 200: json(page(ListEntry), "A page.") },
});

export const addListEntry = createRoute({
  method: "post",
  path: "/api/v1/me/lists/{ls}/entries",
  operationId: "addListEntry",
  tags,
  summary: "Add a title (watchlist), an item (playlist) or a subject not in the library (watchlist) at the end",
  description: "Already there: 200 with the entry, unchanged. Smart lists take no entries (list.smart-read-only).",
  request: { params: ls, body: body(z.object({ ref: EntryRef })) },
  responses: { 200: json(ListEntry, "Already there."), 201: json(ListEntry, "Added.") },
});

export const removeListEntry = createRoute({
  method: "delete",
  path: "/api/v1/me/lists/{ls}/entries/{ref}",
  operationId: "removeListEntry",
  tags,
  summary: "Take an entry off a list (not there: 204 all the same)",
  request: { params: entry },
  responses: noContent("Gone."),
});

export const moveListEntry = createRoute({
  method: "post",
  path: "/api/v1/me/lists/{ls}/entries/{ref}/move",
  operationId: "moveListEntry",
  tags,
  summary: "Move a playlist entry before another one (null: to the end)",
  request: { params: entry, body: body(z.object({ before: z.string().max(80).nullable() })) },
  responses: noContent("Moved."),
});

export const getWatchlistEntry = createRoute({
  method: "get",
  path: "/api/v1/me/watchlist/{ref}",
  operationId: "getWatchlistEntry",
  tags,
  summary: "Whether a title or subject is on the active profile's watchlist (the title page's toggle)",
  request: { params: z.object({ ref: z.string().max(80) }) },
  responses: { 200: json(z.object({ on: z.boolean() }), "On or off.") },
});

export const putWatchlistEntry = createRoute({
  method: "put",
  path: "/api/v1/me/watchlist/{ref}",
  operationId: "putWatchlistEntry",
  tags,
  summary: "Put a title or subject on the watchlist (idempotent)",
  request: { params: z.object({ ref: z.string().max(80) }) },
  responses: noContent("On the list."),
});

export const deleteWatchlistEntry = createRoute({
  method: "delete",
  path: "/api/v1/me/watchlist/{ref}",
  operationId: "deleteWatchlistEntry",
  tags,
  summary: "Take a title or subject off the watchlist (idempotent)",
  request: { params: z.object({ ref: z.string().max(80) }) },
  responses: noContent("Off the list."),
});

// --- Collections (household) --------------------------------------------------------------------------------------

export const Collection = z
  .object({
    id: cid("co"),
    name: z.string(),
    source: z.enum(["tmdb", "manual"]).openapi({ description: "tmdb: made by the matcher, read-only here." }),
    overview: z.string().nullable(),
    poster: Image.nullable(),
    posters: z
      .array(Image)
      .max(3)
      .openapi({ description: "The first posters in collection order (the first is `poster`), for a box set's fan." }),
    titles: z.int().min(0).openapi({ description: "Titles the caller may see." }),
    yearFrom: z.int().nullable(),
    yearTo: z.int().nullable(),
    watched: z
      .int()
      .min(0)
      .openapi({ description: 'Of `titles`, those the profile watched in full (a box set\'s "1 of 3 watched").' }),
  })
  .openapi("Collection");

export const CollectionDetail = Collection.extend({
  backdrop: Image.nullable().openapi({ description: "The first visible title's backdrop." }),
  watchedIds: z.array(cid("ti")).openapi({ description: "Which of the cards those are." }),
  missing: z.array(z.object({ subject: Subject, name: z.string(), year: z.int().nullable() })).openapi({
    description: "TMDB collections: films of the series the library does not have, for the request button.",
  }),
  start: z
    .object({ titleId: cid("ti"), itemId: cid("it") })
    .nullable()
    .openapi({ description: "The first film that plays." }),
  next: z
    .object({ titleId: cid("ti"), itemId: cid("it"), part: z.int().min(1) })
    .nullable()
    .openapi({ description: "The first unwatched film that plays and its place (1-based) among the cards." }),
}).openapi("CollectionDetail");

const co = z.object({ co: cid("co") });

export const listCollections = createRoute({
  method: "get",
  path: "/api/v1/collections",
  operationId: "listCollections",
  tags,
  summary: "Collections with at least one title the caller may see, by name",
  request: { query: pageQuery },
  responses: { 200: json(page(Collection), "A page.") },
});

export const getCollection = createRoute({
  method: "get",
  path: "/api/v1/collections/{co}",
  operationId: "getCollection",
  tags,
  summary: "A collection and its titles (TMDB ones by year, manual ones in their order)",
  request: { params: co },
  responses: {
    200: json(z.object({ collection: CollectionDetail, cards: z.array(Card).max(200) }), "The collection."),
  },
});

export const createCollection = createRoute({
  method: "post",
  path: "/api/v1/collections",
  operationId: "createCollection",
  tags,
  summary: "Make a manual collection (people with the manage-collections flag)",
  request: { body: body(z.object({ name: z.string().trim().min(1).max(80) })) },
  responses: { 201: json(Collection, "The collection.") },
});

export const updateCollection = createRoute({
  method: "patch",
  path: "/api/v1/collections/{co}",
  operationId: "updateCollection",
  tags,
  summary: "Rename a manual collection",
  request: { params: co, body: body(z.object({ name: z.string().trim().min(1).max(80) })) },
  responses: { 200: json(Collection, "After the change.") },
});

export const deleteCollection = createRoute({
  method: "delete",
  path: "/api/v1/collections/{co}",
  operationId: "deleteCollection",
  tags,
  summary: "Delete a manual collection (its titles stay)",
  request: { params: co },
  responses: noContent("Deleted."),
});

export const addCollectionTitle = createRoute({
  method: "post",
  path: "/api/v1/collections/{co}/titles",
  operationId: "addCollectionTitle",
  tags,
  summary: "Add a title to a manual collection, at the end (already there: unchanged)",
  request: { params: co, body: body(z.object({ titleId: cid("ti") })) },
  responses: noContent("In the collection."),
});

export const removeCollectionTitle = createRoute({
  method: "delete",
  path: "/api/v1/collections/{co}/titles/{ti}",
  operationId: "removeCollectionTitle",
  tags,
  summary: "Take a title out of a manual collection",
  request: { params: co.extend({ ti: cid("ti") }) },
  responses: noContent("Out."),
});

export const moveCollectionTitle = createRoute({
  method: "post",
  path: "/api/v1/collections/{co}/titles/{ti}/move",
  operationId: "moveCollectionTitle",
  tags,
  summary: "Move a title before another one in a manual collection (null: to the end)",
  request: { params: co.extend({ ti: cid("ti") }), body: body(z.object({ before: cid("ti").nullable() })) },
  responses: noContent("Moved."),
});
