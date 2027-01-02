// Taste (spec.md): favourites, ratings and dislikes per profile, and the one rule for "may this play
// automatically" (shuffle, radio, mixes, smart playlists ask it; "play this" never does).
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { musicTaste } from "./schema.ts";
import {
  type CardKind,
  cardPage,
  EMPTY_SOURCES,
  type MusicSources,
  type SortKey,
  type TrackFact,
  type Viewer,
  visible,
} from "./sources.ts";

/** How favourites are listed: newest liked, most played by this profile, most popular with everyone, newest release,
 * or by title. */
export type FavouriteSort = "liked" | "played" | "popular" | "released" | "title";
/** A favourite as its list sorts it: `by` is the sort's own key (plays, listeners, year or sort title; none for
 * "liked"). */
type FavRow = { id: string; at: number; by: number | string | null };

/** The sorts of a number that may be unknown. */
const mayLack = (sort: FavouriteSort) => sort === "released" || sort === "popular";

/** The sort's order over rows: its key (the highest number with unknown last, title A–Z), then newest liked,
 * then ID, so every row has one place and a cursor row finds it again. */
function favouriteOrder(sort: FavouriteSort) {
  return (a: FavRow, b: FavRow): number => {
    let c = 0;
    if (sort === "played") c = (b.by as number) - (a.by as number);
    else if (mayLack(sort))
      c = a.by === b.by ? 0 : a.by === null ? 1 : b.by === null ? -1 : (b.by as number) - (a.by as number);
    else if (sort === "title") c = a.by === b.by ? 0 : (a.by as string) < (b.by as string) ? -1 : 1;
    return c || b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  };
}

const writeCursor = (sort: FavouriteSort, r: FavRow) =>
  Buffer.from(JSON.stringify([sort, r.by, r.at, r.id])).toString("base64url");
/** The row a cursor stands for; none (start over) when it is not one of this sort's. */
function readCursor(cursor: string | undefined, sort: FavouriteSort): FavRow | null {
  if (!cursor) return null;
  try {
    const [s, by, at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString());
    const byOk =
      sort === "liked"
        ? by === null
        : sort === "title"
          ? typeof by === "string"
          : mayLack(sort)
            ? by === null || typeof by === "number"
            : typeof by === "number";
    return s === sort && byOk && typeof at === "number" && typeof id === "string" ? { id, at, by } : null;
  } catch {
    return null;
  }
}

export type Taste = { favourite: boolean; disliked: boolean; rating: number | null };
export type TasteChange = Partial<Taste>;
export const NO_TASTE: Taste = { favourite: false, disliked: false, rating: null };

export const tasteErrors = {
  notFound: defineError({ code: "taste.not-found", status: 404, title: "No such track, album or artist." }),
  conflict: defineError({ code: "taste.conflict", status: 400, title: "Favourite and disliked exclude each other." }),
};

/** A liked thing as radio and mixes weigh it. */
export type Liked = { kind: CardKind; refId: string; favourite: boolean; rating: number | null };

export function createTaste(deps: { db: Db; now?: () => number }) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;
  let sources: MusicSources = EMPTY_SOURCES;
  const where = (v: Viewer, kind: CardKind, refId: string) =>
    and(eq(musicTaste.profileId, v.profileId), eq(musicTaste.kind, kind), eq(musicTaste.refId, refId));

  async function read(v: Viewer, kind: CardKind, refId: string): Promise<Taste> {
    const [row] = await d
      .select()
      .from(musicTaste)
      .where(where(v, kind, refId));
    return row ? { favourite: row.favourite, disliked: row.disliked, rating: row.rating } : NO_TASTE;
  }

  /** The IDs that may play automatically for this profile, in the order given (dislikes, kids filter, unknown out). */
  async function autoplay(
    v: Viewer,
    trackIds: readonly string[],
    known?: ReadonlyMap<string, TrackFact>,
  ): Promise<string[]> {
    if (trackIds.length === 0) return [];
    const facts = known ?? new Map((await sources.tracks(trackIds, v)).map((t) => [t.id, t]));
    const rows = await d
      .select({ kind: musicTaste.kind, refId: musicTaste.refId })
      .from(musicTaste)
      .where(and(eq(musicTaste.profileId, v.profileId), eq(musicTaste.disliked, true)));
    const no = new Set(rows.map((r) => `${r.kind}:${r.refId}`));
    return trackIds.filter((id) => {
      const t = facts.get(id);
      return (
        !!t &&
        visible(v, t) &&
        !no.has(`track:${id}`) &&
        !no.has(`album:${t.albumId}`) &&
        !t.main.some((a) => no.has(`artist:${a}`))
      );
    });
  }

  async function check(v: Viewer, kind: CardKind, refId: string, change: TasteChange) {
    if (change.favourite && change.disliked) throw new Problem(tasteErrors.conflict);
    if ((await sources.cards(kind, [refId], v)).length === 0) throw new Problem(tasteErrors.notFound);
  }

  /** Writes a change made at `at`. A row with no opinion stays (its times let a late offline change lose). */
  async function write(x: Db["db"] | Tx, v: Viewer, kind: CardKind, refId: string, change: TasteChange, at: Date) {
    const [row] = await x
      .select()
      .from(musicTaste)
      .where(where(v, kind, refId));
    const was: Taste = row ? { favourite: row.favourite, disliked: row.disliked, rating: row.rating } : NO_TASTE;
    const next: Taste = { ...was, ...change };
    // The one just set wins.
    if (change.favourite) next.disliked = false;
    if (change.disliked) next.favourite = false;
    const rated = change.rating !== undefined;
    const pref = change.favourite !== undefined || change.disliked !== undefined;
    const favouritedAt = next.favourite ? (was.favourite ? undefined : at) : null;
    await x
      .insert(musicTaste)
      .values({
        profileId: v.profileId,
        kind,
        refId,
        ...next,
        favouritedAt: favouritedAt ?? null,
        updatedAt: at,
        ratingAt: rated ? at : null,
        prefAt: pref ? at : null,
      })
      .onConflictDoUpdate({
        target: [musicTaste.profileId, musicTaste.kind, musicTaste.refId],
        set: {
          ...next,
          updatedAt: at,
          ...(rated ? { ratingAt: at } : {}),
          ...(pref ? { prefAt: at } : {}),
          ...(favouritedAt === undefined ? {} : { favouritedAt }),
        },
      });
    return next;
  }

  /** The profile's favourites of a kind as rows, in the order of `sort`. */
  async function favouriteRows(v: Viewer, kind: CardKind, sort: FavouriteSort): Promise<FavRow[]> {
    const liked = await d
      .select({ id: musicTaste.refId, at: musicTaste.favouritedAt })
      .from(musicTaste)
      .where(and(eq(musicTaste.profileId, v.profileId), eq(musicTaste.kind, kind), eq(musicTaste.favourite, true)));
    const keys =
      sort === "liked"
        ? new Map<string, SortKey>()
        : await sources.sortKeys(
            kind,
            liked.map((r) => r.id),
            v.profileId,
          );
    const rows: FavRow[] = liked.map((r) => {
      const k = keys.get(r.id);
      const by =
        sort === "played"
          ? (k?.plays ?? 0)
          : sort === "popular"
            ? (k?.listeners ?? null)
            : sort === "released"
              ? (k?.year ?? null)
              : sort === "title"
                ? (k?.title ?? "")
                : null;
      return { id: r.id, at: r.at?.getTime() ?? 0, by };
    });
    return rows.sort(favouriteOrder(sort));
  }

  return {
    useSources(s: MusicSources) {
      sources = s;
    },
    sources: () => sources,
    read,
    autoplay,

    async set(v: Viewer, kind: CardKind, refId: string, change: TasteChange): Promise<Taste> {
      await check(v, kind, refId, change);
      return write(d, v, kind, refId, change, new Date(now()));
    },

    /**
     * An offline change (music.sync): checked now, written by the function it answers, inside the receipt's
     * transaction. The check reads through the pool, and a transaction that waits there for a second connection hangs
     * the server once enough of them do. Each part (rating; favourite/disliked) is taken only when it was made after
     * that part last changed on the server; a tie keeps the server's.
     */
    async offline(v: Viewer, kind: CardKind, refId: string, change: TasteChange, at: Date) {
      await check(v, kind, refId, change);
      return async (tx: Tx) => {
        const [r] = await tx
          .select()
          .from(musicTaste)
          .where(where(v, kind, refId));
        const newer = (t: Date | null | undefined) => !t || at > t;
        const take: TasteChange = {};
        if (change.rating !== undefined && newer(r?.ratingAt)) take.rating = change.rating;
        if (newer(r?.prefAt)) {
          if (change.favourite !== undefined) take.favourite = change.favourite;
          if (change.disliked !== undefined) take.disliked = change.disliked;
        }
        if (!Object.keys(take).length) return "stale" as const;
        await write(tx, v, kind, refId, take, at);
        return "applied" as const;
      };
    },

    async lookup(v: Viewer, refs: { kind: CardKind; id: string }[]) {
      if (refs.length === 0) return [];
      // Per kind, so each part is a primary-key lookup (profile, kind, ref) rather than a scan of the profile's rows.
      const byKind = Map.groupBy(refs, (r) => r.kind);
      const rows = await d
        .select()
        .from(musicTaste)
        .where(
          and(
            eq(musicTaste.profileId, v.profileId),
            sql`(${musicTaste.favourite} or ${musicTaste.disliked} or ${musicTaste.rating} is not null)`,
            or(
              ...[...byKind].map(([kind, list]) =>
                and(
                  eq(musicTaste.kind, kind),
                  inArray(
                    musicTaste.refId,
                    list.map((r) => r.id),
                  ),
                ),
              ),
            ),
          ),
        );
      return rows.map((r) => ({
        kind: r.kind,
        id: r.refId,
        favourite: r.favourite,
        disliked: r.disliked,
        rating: r.rating,
      }));
    },

    /**
     * The favourites the profile may see, as a cursor page of cards: newest liked first, or by `sort` (ties by newest
     * liked, then ID). The cursor is the last row's sort key, so a like or unlike between pages shifts nothing.
     */
    async favourites(v: Viewer, kind: CardKind, page: { cursor?: string; limit: number; sort?: FavouriteSort }) {
      const sort = page.sort ?? "liked";
      const rows = await favouriteRows(v, kind, sort);
      const cmp = favouriteOrder(sort);
      const after = readCursor(page.cursor, sort);
      const start = after ? rows.findIndex((r) => cmp(r, after) > 0) : 0;
      // Cards drop what the profile may not see; only the page's stretch is looked up.
      const got = await cardPage(
        start < 0 ? [] : rows.slice(start),
        (r) => r.id,
        (want) => sources.cards(kind, want, v),
        { limit: page.limit },
      );
      const next = got.nextCursor === null ? null : (got.items.at(-1)?.[0] ?? null);
      return { items: got.items.map(([, card]) => card), nextCursor: next && writeCursor(sort, next) };
    },

    /** Every favourite track the profile may see, by ID, in that order. */
    async favouriteTrackIds(v: Viewer, sort: FavouriteSort) {
      const ids = (await favouriteRows(v, "track", sort)).map((r) => r.id);
      const seen = await sources.visible(ids, v);
      return ids.filter((id) => seen.has(id));
    },

    /** Favourites and ratings of one profile (radio and mixes weigh them). */
    async liked(profileId: string): Promise<Liked[]> {
      const rows = await d
        .select()
        .from(musicTaste)
        .where(
          and(eq(musicTaste.profileId, profileId), sql`(${musicTaste.favourite} or ${musicTaste.rating} is not null)`),
        );
      return rows.map((r) => ({ kind: r.kind, refId: r.refId, favourite: r.favourite, rating: r.rating }));
    },

    /**
     * What every profile thinks of track `from` (a duplicate that went to the trash) goes to `to`: liked when either
     * was, since the first like; disliked only when neither was liked; `to`'s own rating before the other's.
     */
    async replaceTrack(tx: Tx, from: string, to: string) {
      await tx.execute(sql`insert into music_taste as t (profile_id, kind, ref_id, favourite, favourited_at, disliked,
          rating, updated_at, rating_at, pref_at)
        select profile_id, kind, ${to}, favourite, favourited_at, disliked, rating, updated_at, rating_at, pref_at
          from music_taste where kind = 'track' and ref_id = ${from}
        on conflict (profile_id, kind, ref_id) do update set
          favourite = t.favourite or excluded.favourite,
          favourited_at = least(t.favourited_at, excluded.favourited_at),
          disliked = (t.disliked or excluded.disliked) and not (t.favourite or excluded.favourite),
          rating = coalesce(t.rating, excluded.rating),
          updated_at = greatest(t.updated_at, excluded.updated_at),
          rating_at = greatest(t.rating_at, excluded.rating_at),
          pref_at = greatest(t.pref_at, excluded.pref_at)`);
      await tx.delete(musicTaste).where(and(eq(musicTaste.kind, "track"), eq(musicTaste.refId, from)));
    },
  };
}

export type TasteCore = ReturnType<typeof createTaste>;
