// video.lists (spec.md): a profile's watchlist ("My list"), playlists and smart lists. Entries are refs read through
// the catalogue for the viewer, so an entry the profile cannot see is left out, never deleted.
import type { lists as contract } from "@catodi/contract";
import { newId } from "@catodi/ids";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events, Tx } from "@catodi/kernel/events";
import * as lang from "@catodi/lang";
import { and, asc, count, eq, inArray, like } from "drizzle-orm";
import type { z } from "zod";
import { type Catalog, catalogErrors, type Viewer } from "../catalog/index.ts";
import { externalId, item } from "../catalog/schema.ts";
import { type SmartFilter, smartErrors, smartQuery, validateFilter } from "../smartlists/smartlists.ts";
import { endOf, reposition } from "./position.ts";
import { list, listEntry } from "./schema.ts";

export type List = z.infer<typeof contract.List>;
export type ListEntry = z.infer<typeof contract.ListEntry>;
type ListRow = typeof list.$inferSelect;
type EntryRow = typeof listEntry.$inferSelect;
/** Who reads or writes: the viewer and the active profile. */
export type Who = { viewer: Viewer; profileId: string };

export const MAX_LISTS = 100;
export const MAX_ENTRIES = 1000;

const TITLE = /^ti_[0-9a-z]{16,26}$/;
const ITEM = /^it_[0-9a-z]{16,26}$/;
const SUBJECT = /^tmdb:(movie|tv):[1-9][0-9]{0,9}$/;

export const listErrors = {
  notFound: defineError({ code: "list.not-found", status: 404, title: "There is no such list or entry." }),
  watchlistFixed: defineError({
    code: "list.watchlist-fixed",
    status: 409,
    title: "My list cannot be renamed or deleted.",
  }),
  smartReadOnly: defineError({
    code: "list.smart-read-only",
    status: 409,
    title: "A smart list fills itself from its filter: change the filter instead.",
  }),
  wrongRef: defineError({
    code: "list.wrong-ref",
    status: 400,
    title: "My list holds titles, playlists hold films and episodes.",
  }),
  tooMany: defineError({ code: "list.too-many", status: 409, title: "This is more than a list may hold." }),
};

export type ListsDeps = {
  db: Db;
  events: Pick<Events, "emit">;
  catalog: Pick<Catalog, "titleIds" | "cardsOf" | "items" | "tmdb" | "imageBase">;
  now?: () => number;
};

export function createLists(deps: ListsDeps) {
  const d = deps.db.db;
  const { catalog } = deps;
  const now = deps.now ?? Date.now;

  const changed = (tx: Tx, who: Who, ls: string) =>
    deps.events.emit(tx, { type: "list.changed", subject: ls, audience: who.viewer.personId, data: {} });

  async function watchlistRow(profileId: string): Promise<ListRow> {
    const find = () =>
      d
        .select()
        .from(list)
        .where(and(eq(list.profileId, profileId), eq(list.kind, "watchlist")));
    const [have] = await find();
    if (have) return have;
    const at = new Date(now());
    await d
      .insert(list)
      .values({ id: newId("ls", now()), profileId, kind: "watchlist", name: null, createdAt: at, updatedAt: at })
      .onConflictDoNothing();
    const [made] = await find();
    if (!made) throw new Error("lists: the watchlist was not made");
    return made;
  }

  async function own(who: Who, ls: string): Promise<ListRow> {
    const [r] = await d
      .select()
      .from(list)
      .where(and(eq(list.id, ls), eq(list.profileId, who.profileId)));
    if (!r) throw new Problem(listErrors.notFound);
    return r;
  }

  const ordered = (ls: string) =>
    d.select().from(listEntry).where(eq(listEntry.listId, ls)).orderBy(asc(listEntry.position), asc(listEntry.ref));

  /** Subjects (`tmdb:movie:603`) → the title holding that TMDB ID, when there is one. */
  async function titlesOf(subjects: string[]): Promise<Map<string, string>> {
    if (!subjects.length) return new Map();
    const rows = await d
      .select({ owner: externalId.owner, value: externalId.value })
      .from(externalId)
      .where(
        and(
          eq(externalId.source, "tmdb"),
          inArray(
            externalId.value,
            subjects.map((s) => s.slice("tmdb:".length)),
          ),
          like(externalId.owner, "ti_%"),
        ),
      );
    return new Map(rows.map((r) => [`tmdb:${r.value}`, r.owner]));
  }

  /** The refs the viewer may see: titles and items through the catalogue; subjects always. */
  /** `missing`: also titles whose files are all missing (adding one stays possible; showing it waits for the file). */
  const allTitles = async (v: Viewer, missing = false) =>
    new Set(await catalog.titleIds(v, { langs: [], sort: "added", missing }));

  /** `titles`: the viewer's visible titles when the caller already has them (one scan for every list). */
  async function seen(v: Viewer, refs: string[], titles?: Set<string>): Promise<Set<string>> {
    titles ??= await allTitles(v);
    const items = refs.filter((r) => ITEM.test(r));
    const itemTitle = new Map(
      (items.length
        ? await d.select({ id: item.id, titleId: item.titleId }).from(item).where(inArray(item.id, items))
        : []
      ).map((r) => [r.id, r.titleId]),
    );
    return new Set(
      refs.filter((r) =>
        TITLE.test(r) ? titles.has(r) : ITEM.test(r) ? titles.has(itemTitle.get(r) ?? "") : SUBJECT.test(r),
      ),
    );
  }

  async function visible(v: Viewer, rows: EntryRow[], titles?: Set<string>): Promise<EntryRow[]> {
    const ok = await seen(
      v,
      rows.map((r) => r.ref),
      titles,
    );
    return rows.filter((r) => ok.has(r.ref));
  }

  /** Entries as the client shows them; rows the viewer cannot see are left out. */
  async function render(v: Viewer, rows: EntryRow[], missing = false): Promise<ListEntry[]> {
    const subjects = await titlesOf(rows.filter((r) => SUBJECT.test(r.ref)).map((r) => r.ref));
    const titleIds = rows.flatMap((r) => (TITLE.test(r.ref) ? [r.ref] : (subjects.get(r.ref) ?? [])));
    const [cards, items] = await Promise.all([
      catalog.cardsOf(v, titleIds, { missing }),
      catalog.items(
        v,
        rows.filter((r) => ITEM.test(r.ref)).map((r) => r.ref),
      ),
    ]);
    const cardOf = new Map(cards.map((c) => [c.id, c]));
    const itemOf = new Map(items.map((i) => [i.item.id, i]));
    return rows.flatMap((r): ListEntry[] => {
      const base = { ref: r.ref, addedAt: r.addedAt.toISOString(), card: null, item: null, wanted: null };
      if (ITEM.test(r.ref)) {
        const i = itemOf.get(r.ref);
        return i ? [{ ...base, item: i }] : [];
      }
      const card = cardOf.get(TITLE.test(r.ref) ? r.ref : (subjects.get(r.ref) ?? ""));
      if (card) return [{ ...base, card }];
      if (!SUBJECT.test(r.ref)) return [];
      return [
        {
          ...base,
          wanted: { subject: r.ref, name: r.name ?? r.ref, year: r.year, posterUrl: r.posterUrl },
        },
      ];
    });
  }

  /** Every ref that means the same title: a title and its TMDB subject. */
  async function forms(ref: string): Promise<string[]> {
    if (SUBJECT.test(ref)) {
      const t = (await titlesOf([ref])).get(ref);
      return t ? [ref, t] : [ref];
    }
    if (!TITLE.test(ref)) return [ref];
    const rows = await d
      .select({ value: externalId.value })
      .from(externalId)
      .where(and(eq(externalId.owner, ref), eq(externalId.source, "tmdb")));
    return [ref, ...rows.map((r) => `tmdb:${r.value}`)];
  }

  /** Name, year and poster of a subject not in the library, from TMDB in the first of `langs` it has. */
  async function describe(langs: string[], subject: string): Promise<Pick<EntryRow, "name" | "year" | "posterUrl">> {
    const tmdb = catalog.tmdb;
    if (!tmdb) return { name: subject, year: null, posterUrl: null };
    const [, kind, n] = subject.split(":");
    const id = Number(n);
    const t = kind === "movie" ? await tmdb.movie(id, langs) : await tmdb.tv(id, langs);
    if (!t) throw new Problem(catalogErrors.notFound);
    const own = "title" in t ? t.title : t.name;
    const date = "title" in t ? t.release_date : t.first_air_date;
    const tr = langs
      .map((l) => t.translations?.translations.find((x) => x.iso_639_1 === l)?.data)
      .map((x) => x?.title || x?.name)
      .find(Boolean);
    const posters = t.images?.posters ?? [];
    const poster =
      langs.flatMap((l) => posters.filter((p) => p.iso_639_1 === l))[0] ??
      posters.find((p) => !p.iso_639_1) ??
      posters[0];
    return {
      name: tr ?? own,
      year: /^\d{4}/.test(date ?? "") ? Number(date.slice(0, 4)) : null,
      posterUrl: poster ? `${catalog.imageBase}/w342${poster.file_path}` : null,
    };
  }

  async function out(who: Who, r: ListRow, titles?: Set<string>): Promise<List> {
    let entries: number;
    if (r.kind === "smart") {
      const q = await smartQuery(d, who.profileId, r.filter as SmartFilter, now());
      entries = (await catalog.titleIds(who.viewer, q)).length;
    } else entries = (await visible(who.viewer, await ordered(r.id), titles)).length;
    return {
      id: r.id,
      kind: r.kind,
      name: r.name,
      filter: r.kind === "smart" ? (r.filter as SmartFilter) : null,
      entries,
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async function touch(tx: Tx, who: Who, ls: string) {
    await tx
      .update(list)
      .set({ updatedAt: new Date(now()) })
      .where(eq(list.id, ls));
    await changed(tx, who, ls);
  }

  /** Checks the ref fits the list and the viewer may see it; returns the ref to store (a title for a subject the
   *  library has). */
  async function accept(who: Who, l: ListRow, ref: string): Promise<string> {
    if (l.kind === "smart") throw new Problem(listErrors.smartReadOnly);
    const fits = l.kind === "watchlist" ? TITLE.test(ref) || SUBJECT.test(ref) : ITEM.test(ref);
    if (!fits) throw new Problem(listErrors.wrongRef);
    if (SUBJECT.test(ref)) {
      const t = (await titlesOf([ref])).get(ref);
      return t && (await seen(who.viewer, [t], await allTitles(who.viewer, true))).size ? t : ref;
    }
    if (!(await seen(who.viewer, [ref], await allTitles(who.viewer, true))).size)
      throw new Problem(catalogErrors.notFound);
    return ref;
  }

  const handle = {
    watchlist: (who: Who) => watchlistRow(who.profileId),

    /** A TMDB subject's name, year and poster in a person's language (core.backup's merge hook). */
    describe: (language: string, subject: string) => describe(lang.textLanguages(language, []), subject),

    /** The watchlist first, then playlists and smart lists by name. */
    async all(who: Who): Promise<List[]> {
      await watchlistRow(who.profileId);
      const rows = await d.select().from(list).where(eq(list.profileId, who.profileId));
      const c = new Intl.Collator(who.viewer.textLangs[0] ?? "en", { sensitivity: "base", numeric: true });
      const sorted = rows.toSorted(
        (a, b) =>
          (a.kind === "watchlist" ? 0 : 1) - (b.kind === "watchlist" ? 0 : 1) ||
          c.compare(a.name ?? "", b.name ?? "") ||
          a.id.localeCompare(b.id),
      );
      const titles = await allTitles(who.viewer);
      return Promise.all(sorted.map((r) => out(who, r, titles)));
    },

    async get(who: Who, ls: string) {
      return out(who, await own(who, ls));
    },

    async create(who: Who, input: { kind: "playlist" | "smart"; name: string; filter?: SmartFilter }): Promise<List> {
      if (input.kind === "smart") {
        if (!input.filter) throw new Problem(smartErrors.invalidFilter, { field: "filter" });
        await validateFilter(d, input.filter);
      }
      await watchlistRow(who.profileId);
      const at = new Date(now());
      const id = newId("ls", now());
      await d.transaction(async (tx) => {
        const [n] = await tx.select({ n: count() }).from(list).where(eq(list.profileId, who.profileId));
        if ((n?.n ?? 0) >= MAX_LISTS) throw new Problem(listErrors.tooMany, { max: MAX_LISTS });
        await tx.insert(list).values({
          id,
          profileId: who.profileId,
          kind: input.kind,
          name: input.name,
          filter: input.kind === "smart" ? (input.filter ?? null) : null,
          createdAt: at,
          updatedAt: at,
        });
        await changed(tx, who, id);
      });
      return handle.get(who, id);
    },

    async update(who: Who, ls: string, input: { name?: string; filter?: SmartFilter }): Promise<List> {
      const l = await own(who, ls);
      if (l.kind === "watchlist") throw new Problem(listErrors.watchlistFixed);
      if (input.filter && l.kind !== "smart") throw new Problem(smartErrors.invalidFilter, { field: "filter" });
      if (input.filter) await validateFilter(d, input.filter);
      await d.transaction(async (tx) => {
        await tx
          .update(list)
          .set({
            ...(input.name !== undefined && { name: input.name }),
            ...(input.filter && { filter: input.filter }),
            updatedAt: new Date(now()),
          })
          .where(eq(list.id, ls));
        await changed(tx, who, ls);
      });
      return handle.get(who, ls);
    },

    async remove(who: Who, ls: string) {
      const l = await own(who, ls);
      if (l.kind === "watchlist") throw new Problem(listErrors.watchlistFixed);
      await d.transaction(async (tx) => {
        await tx.delete(list).where(eq(list.id, ls));
        await changed(tx, who, ls);
      });
    },

    /** A page in list order; smart lists: the titles that match now, in the filter's sort. */
    async entries(who: Who, ls: string, page: { cursor?: string; limit: number }) {
      const l = await own(who, ls);
      const offset = Math.max(0, Number(page.cursor) || 0);
      const next = (total: number) => (offset + page.limit < total ? String(offset + page.limit) : null);
      if (l.kind === "smart") {
        const ids = await catalog.titleIds(
          who.viewer,
          await smartQuery(d, who.profileId, l.filter as SmartFilter, now()),
        );
        const cards = await catalog.cardsOf(who.viewer, ids.slice(offset, offset + page.limit));
        return {
          items: cards.map((card) => ({
            ref: card.id,
            addedAt: l.updatedAt.toISOString(),
            card,
            item: null,
            wanted: null,
          })),
          nextCursor: next(ids.length),
        };
      }
      const rows = await visible(who.viewer, await ordered(ls));
      return {
        items: await render(who.viewer, rows.slice(offset, offset + page.limit)),
        nextCursor: next(rows.length),
      };
    },

    /** At the end; already there: the entry, unchanged (`created: false`). */
    async add(who: Who, ls: string, ref: string): Promise<{ entry: ListEntry; created: boolean }> {
      const l = await own(who, ls);
      const stored = await accept(who, l, ref);
      const all = new Set(await forms(stored));
      const have = (await ordered(ls)).find((r) => all.has(r.ref));
      if (have) {
        const [entry] = await render(who.viewer, [have], true);
        if (!entry) throw new Problem(catalogErrors.notFound);
        return { entry, created: false };
      }
      const wanted = SUBJECT.test(stored)
        ? await describe(who.viewer.textLangs, stored)
        : { name: null, year: null, posterUrl: null };
      const row = await d.transaction(async (tx) => {
        const rows = await tx.select({ position: listEntry.position }).from(listEntry).where(eq(listEntry.listId, ls));
        if (rows.length >= MAX_ENTRIES) throw new Problem(listErrors.tooMany, { max: MAX_ENTRIES });
        const [r] = await tx
          .insert(listEntry)
          .values({
            listId: ls,
            ref: stored,
            position: endOf(rows.map((x) => x.position)),
            ...wanted,
            addedAt: new Date(now()),
          })
          .returning();
        await touch(tx, who, ls);
        return r;
      });
      const [entry] = row ? await render(who.viewer, [row], true) : [];
      if (!entry) throw new Problem(catalogErrors.notFound);
      return { entry, created: true };
    },

    /** Takes the ref (and the other form of the same title) off; not there is fine. */
    async removeEntry(who: Who, ls: string, ref: string) {
      const l = await own(who, ls);
      if (l.kind === "smart") throw new Problem(listErrors.smartReadOnly);
      await d.transaction(async (tx) => {
        const gone = await tx
          .delete(listEntry)
          .where(and(eq(listEntry.listId, ls), inArray(listEntry.ref, await forms(ref))))
          .returning({ ref: listEntry.ref });
        if (gone.length) await touch(tx, who, ls);
      });
    },

    /** Before `before` (null: the end); renumbers the list when the gap ran out. */
    async move(who: Who, ls: string, ref: string, before: string | null) {
      const l = await own(who, ls);
      if (l.kind === "smart") throw new Problem(listErrors.smartReadOnly);
      await d.transaction(async (tx) => {
        const rows = await tx
          .select({ key: listEntry.ref, position: listEntry.position })
          .from(listEntry)
          .where(eq(listEntry.listId, ls))
          .orderBy(asc(listEntry.position), asc(listEntry.ref));
        const writes = reposition(rows, ref, before);
        if (!writes) throw new Problem(listErrors.notFound);
        for (const w of writes)
          await tx
            .update(listEntry)
            .set({ position: w.position })
            .where(and(eq(listEntry.listId, ls), eq(listEntry.ref, w.key)));
        if (writes.length) await touch(tx, who, ls);
      });
    },

    /** The title page's toggle: whether the title or subject (either form) is on the watchlist. */
    /** A read only: a profile without a watchlist yet has nothing on it (the title screen asks on every read). */
    async onWatchlist(who: Who, ref: string): Promise<boolean> {
      const all = await forms(ref);
      const rows = await d
        .select({ ref: listEntry.ref })
        .from(listEntry)
        .innerJoin(list, eq(list.id, listEntry.listId))
        .where(and(eq(list.profileId, who.profileId), eq(list.kind, "watchlist"), inArray(listEntry.ref, all)))
        .limit(1);
      return rows.length > 0;
    },
  };
  return handle;
}

export type Lists = ReturnType<typeof createLists>;
