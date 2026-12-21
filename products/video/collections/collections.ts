// video.collections (spec.md): household collections. TMDB ones come from the matcher and are read-only here; manual
// ones are made by people with the manage-collections flag. Both live in video.catalog's tables.
import { type Audit, defineActivity } from "@catodi/audit";
import type { lists as contract } from "@catodi/contract";
import type { Files } from "@catodi/files";
import { newId } from "@catodi/ids";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import * as lang from "@catodi/lang";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { type Card, type Catalog, catalogErrors, type Viewer } from "../catalog/index.ts";
import { collection, collectionEntry, externalId, textI18n, title } from "../catalog/schema.ts";
import { endOf, reposition } from "../lists/position.ts";
import { watchedTitles } from "../smartlists/smartlists.ts";

/** Posters in a box set's fan. */
const FAN = 3;

export type Collection = z.infer<typeof contract.Collection>;
export type CollectionDetail = z.infer<typeof contract.CollectionDetail>;

export const MAX_TITLES = 500;
export const MAX_MANUAL = 1000;
const CARDS = 200;
/** A manual name is stored once, language unknown, and locked so it wins in every language (packages/lang pickText). */
const NAME_LANG = "und";

export const collectionErrors = {
  notFound: defineError({ code: "collection.not-found", status: 404, title: "There is no such collection." }),
  readOnly: defineError({
    code: "collection.read-only",
    status: 409,
    title: "This collection comes from TMDB and cannot be changed.",
  }),
  notAllowed: defineError({
    code: "collection.not-allowed",
    status: 403,
    title: "You may not change collections: an admin can allow it.",
  }),
  tooMany: defineError({ code: "collection.too-many", status: 409, title: "This is more than a collection may hold." }),
};

export const collectionActivity = {
  created: defineActivity("collection.created", z.object({})),
  updated: defineActivity("collection.updated", z.object({})),
  deleted: defineActivity("collection.deleted", z.object({})),
};

export type CollectionsDeps = {
  db: Db;
  events: Pick<Events, "emit">;
  audit: Pick<Audit, "record">;
  catalog: Pick<Catalog, "titleIds" | "cardsOf" | "backdrops" | "movieCopies">;
  files: Pick<Files, "mint">;
  now?: () => number;
};

/** Who changes a collection: the `us_…` or `ag_…` for the activity log, and whether they hold the flag. */
export type By = { actor: string; manager: boolean };

type Entry = { collectionId: string; titleId: string; order: number; position: number | null };

export function createCollections(deps: CollectionsDeps) {
  const d = deps.db.db;
  const { catalog } = deps;
  const now = deps.now ?? Date.now;

  async function row(co: string) {
    const [r] = await d.select().from(collection).where(eq(collection.id, co));
    if (!r) throw new Problem(collectionErrors.notFound);
    return r;
  }

  async function manual(by: By, co: string) {
    if (!by.manager) throw new Problem(collectionErrors.notAllowed);
    const r = await row(co);
    if (r.source !== "manual") throw new Problem(collectionErrors.readOnly);
    return r;
  }

  async function changed(tx: Tx, actor: string, co: string, kind: keyof typeof collectionActivity) {
    await deps.audit.record(tx, { kind: collectionActivity[kind], actor, subject: co, params: {} });
    await deps.events.emit(tx, { type: "collection.changed", subject: co, audience: "everyone", data: {} });
  }

  /** `missing`: also titles whose files are all missing (managing them stays possible; showing them waits). */
  const visibleTitles = async (v: Viewer, missing = false) =>
    new Set(await catalog.titleIds(v, { langs: [], sort: "added", missing }));

  /** TMDB entries by year; manual ones by position. */
  const byOrder = (a: Entry, b: Entry) =>
    (a.position ?? 0) - (b.position ?? 0) || a.order - b.order || a.titleId.localeCompare(b.titleId);

  async function describe(
    v: Viewer,
    rows: { id: string; source: "tmdb" | "manual" }[],
    seen: Set<string>,
    watched: Set<string>,
    /** false: no posters (agents): the fan's cards are most of the cost on a big library. */
    posters = true,
  ): Promise<{ out: Collection; titles: string[] }[]> {
    const ids = rows.map((r) => r.id);
    if (!ids.length) return [];
    const [entries, texts] = await Promise.all([
      d.select().from(collectionEntry).where(inArray(collectionEntry.collectionId, ids)),
      d.select().from(textI18n).where(inArray(textI18n.owner, ids)),
    ]);
    const byCollection = Map.groupBy(
      entries.filter((e) => seen.has(e.titleId)),
      (e) => e.collectionId,
    );
    const textsOf = Map.groupBy(texts, (x) => x.owner);
    const titles = new Map(ids.map((id) => [id, (byCollection.get(id) ?? []).toSorted(byOrder).map((e) => e.titleId)]));
    // Cards only for the fan's first FAN posters; the years from the title rows (a card per title of every
    // collection cost seven queries over thousands of titles on a big library). A box set draws from this answer
    // alone (W14.9, no Home cache borrowed).
    const every = [...new Set([...titles.values()].flat())];
    const [fan, yearRows] = await Promise.all([
      posters ? catalog.cardsOf(v, [...new Set([...titles.values()].flatMap((t) => t.slice(0, FAN)))]) : [],
      every.length ? d.select({ id: title.id, year: title.year }).from(title).where(inArray(title.id, every)) : [],
    ]);
    const cards = new Map(fan.map((c) => [c.id, c]));
    const year = new Map(yearRows.map((r) => [r.id, r.year]));
    return rows.map((r) => {
      const own = textsOf.get(r.id) ?? [];
      const t = lang.pickText(own, v.textLangs, null);
      const list = titles.get(r.id) ?? [];
      const years = list.flatMap((id) => year.get(id) ?? []);
      const poster = (id: string | undefined) => (id ? (cards.get(id)?.poster ?? null) : null);
      return {
        titles: list,
        out: {
          id: r.id,
          name: t.name ?? own.find((x) => x.name)?.name ?? "",
          source: r.source,
          overview: t.overview,
          poster: poster(list[0]),
          posters: list.slice(0, FAN).flatMap((id) => poster(id) ?? []),
          titles: list.length,
          yearFrom: years.length ? Math.min(...years) : null,
          yearTo: years.length ? Math.max(...years) : null,
          watched: list.filter((id) => watched.has(id)).length,
        },
      };
    });
  }

  const handle = {
    /**
     * Collections with a title the viewer may see, by name; a TMDB collection needs two (one film of a series is no
     * collection to browse, C1 tour #11). Empty manual collections show to people who may manage them (else a new one
     * could never be filled from the list).
     */
    async list(
      v: Viewer,
      manager: boolean,
      page: { cursor?: string; limit: number },
      profileId: string | null = null,
      opts: { posters?: boolean } = {},
    ) {
      const [seen, watched, rows, counts] = await Promise.all([
        visibleTitles(v),
        profileId ? watchedTitles(d, profileId) : new Set<string>(),
        d.select({ id: collection.id, source: collection.source }).from(collection),
        d
          .select({ id: collectionEntry.collectionId, n: count() })
          .from(collectionEntry)
          .groupBy(collectionEntry.collectionId),
      ]);
      const total = new Map(counts.map((c) => [c.id, c.n]));
      const all = (await describe(v, rows, seen, watched, opts.posters ?? true)).filter(
        (c) =>
          c.out.titles >= (c.out.source === "tmdb" ? 2 : 1) ||
          (manager && c.out.source === "manual" && !total.get(c.out.id)),
      );
      const c = new Intl.Collator(v.textLangs[0] ?? "en", { sensitivity: "base", numeric: true });
      const sorted = all.map((x) => x.out).toSorted((a, b) => c.compare(a.name, b.name) || a.id.localeCompare(b.id));
      const offset = Math.max(0, Number(page.cursor) || 0);
      return {
        items: sorted.slice(offset, offset + page.limit),
        nextCursor: offset + page.limit < sorted.length ? String(offset + page.limit) : null,
      };
    },

    /**
     * The collection and its first 200 cards; one whose titles are all hidden from the viewer is not found. With the
     * profile: how many it watched, the first film to play and the next unwatched one (no profile: nothing watched).
     */
    async get(
      v: Viewer,
      co: string,
      profileId: string | null = null,
    ): Promise<{ collection: CollectionDetail; cards: Card[] }> {
      const r = await row(co);
      const entries = await d.select().from(collectionEntry).where(eq(collectionEntry.collectionId, co));
      const seen = profileId ? await watchedTitles(d, profileId) : new Set<string>();
      const [c] = await describe(v, [r], await visibleTitles(v), seen);
      if (!c || (c.out.titles === 0 && entries.length > 0)) throw new Problem(collectionErrors.notFound);
      const cards = await catalog.cardsOf(v, c.titles.slice(0, CARDS));
      const watchedIds = cards.filter((x) => seen.has(x.id)).map((x) => x.id);
      const art = await catalog.backdrops(v, c.titles.slice(0, 8));
      // The first films that play: a handful of lookups, not every title of a long collection.
      const plays: { titleId: string; itemId: string; part: number }[] = [];
      for (const [i, x] of cards.slice(0, 12).entries()) {
        const itemId = x.kind === "movie" ? (await catalog.movieCopies(v, x.id))[0]?.itemId : undefined;
        if (itemId) plays.push({ titleId: x.id, itemId, part: i + 1 });
      }
      const next = plays.find((p) => !seen.has(p.titleId)) ?? null;
      // TMDB's films that are in no entry of this collection (hidden ones count as "there": the viewer cannot tell).
      const have = r.parts?.length
        ? new Set(
            (
              await d
                .select({ value: externalId.value })
                .from(externalId)
                .where(
                  and(
                    eq(externalId.source, "tmdb"),
                    inArray(
                      externalId.owner,
                      entries.map((e) => e.titleId),
                    ),
                  ),
                )
            ).map((e) => e.value),
          )
        : new Set<string>();
      return {
        collection: {
          ...c.out,
          backdrop: c.titles.map((id) => art.get(id)).find((b) => b) ?? null,
          watchedIds,
          missing: (r.parts ?? [])
            .filter((p) => !have.has(`movie:${p.tmdb}`))
            .map((p) => ({ subject: `tmdb:movie:${p.tmdb}` as const, name: p.name, year: p.year })),
          start: plays[0] ? { titleId: plays[0].titleId, itemId: plays[0].itemId } : null,
          next,
        },
        cards,
      };
    },

    async create(v: Viewer, by: By, name: string): Promise<Collection> {
      if (!by.manager) throw new Problem(collectionErrors.notAllowed);
      const { actor } = by;
      const id = await d.transaction(async (tx) => {
        const [n] = await tx.select({ n: count() }).from(collection).where(eq(collection.source, "manual"));
        if ((n?.n ?? 0) >= MAX_MANUAL) throw new Problem(collectionErrors.tooMany, { max: MAX_MANUAL });
        // ids §4.1: a manual collection is minted from `manual:<time-ordered body>` (the body of a fresh time ID).
        const co = await deps.files.mint(tx, "co", [`manual:${newId("ls", now()).slice("ls_".length)}`]);
        await tx
          .insert(collection)
          .values({ id: co, source: "manual", createdBy: actor.startsWith("us_") ? actor : null });
        await tx
          .insert(textI18n)
          .values({ owner: co, lang: NAME_LANG, name, locked: ["name"], checked: new Date(now()) });
        await changed(tx, actor, co, "created");
        return co;
      });
      return (await handle.get(v, id)).collection;
    },

    async rename(v: Viewer, by: By, co: string, name: string): Promise<Collection> {
      await manual(by, co);
      const { actor } = by;
      await d.transaction(async (tx) => {
        await tx
          .update(textI18n)
          .set({ name })
          .where(and(eq(textI18n.owner, co), eq(textI18n.lang, NAME_LANG)));
        await changed(tx, actor, co, "updated");
      });
      return (await handle.get(v, co)).collection;
    },

    async remove(by: By, co: string) {
      await manual(by, co);
      const { actor } = by;
      await d.transaction(async (tx) => {
        await tx.delete(collection).where(eq(collection.id, co));
        await tx.delete(textI18n).where(eq(textI18n.owner, co));
        await changed(tx, actor, co, "deleted");
      });
    },

    /** At the end; already there: unchanged. The title must be one the caller may see. */
    async add(v: Viewer, by: By, co: string, titleId: string) {
      await manual(by, co);
      const { actor } = by;
      if (!(await visibleTitles(v, true)).has(titleId)) throw new Problem(catalogErrors.notFound);
      await d.transaction(async (tx) => {
        const rows = await tx
          .select({ titleId: collectionEntry.titleId, position: collectionEntry.position })
          .from(collectionEntry)
          .where(eq(collectionEntry.collectionId, co));
        if (rows.some((r) => r.titleId === titleId)) return;
        if (rows.length >= MAX_TITLES) throw new Problem(collectionErrors.tooMany, { max: MAX_TITLES });
        const position = endOf(rows.map((r) => r.position ?? 0));
        await tx.insert(collectionEntry).values({ collectionId: co, titleId, order: 0, position });
        await changed(tx, actor, co, "updated");
      });
    },

    async removeTitle(by: By, co: string, titleId: string) {
      await manual(by, co);
      const { actor } = by;
      await d.transaction(async (tx) => {
        const gone = await tx
          .delete(collectionEntry)
          .where(and(eq(collectionEntry.collectionId, co), eq(collectionEntry.titleId, titleId)))
          .returning({ t: collectionEntry.titleId });
        if (gone.length) await changed(tx, actor, co, "updated");
      });
    },

    async move(by: By, co: string, titleId: string, before: string | null) {
      await manual(by, co);
      const { actor } = by;
      await d.transaction(async (tx) => {
        const rows = await tx
          .select({ key: collectionEntry.titleId, position: collectionEntry.position })
          .from(collectionEntry)
          .where(eq(collectionEntry.collectionId, co))
          .orderBy(asc(collectionEntry.position), asc(collectionEntry.titleId));
        const writes = reposition(
          rows.map((r) => ({ key: r.key, position: r.position ?? 0 })),
          titleId,
          before,
        );
        if (!writes) throw new Problem(catalogErrors.notFound);
        for (const w of writes)
          await tx
            .update(collectionEntry)
            .set({ position: w.position })
            .where(and(eq(collectionEntry.collectionId, co), eq(collectionEntry.titleId, w.key)));
        if (writes.length) await changed(tx, actor, co, "updated");
      });
    },
  };
  return handle;
}

export type Collections = ReturnType<typeof createCollections>;
