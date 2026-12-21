// Smart lists (spec.md): a saved filter turned into the catalogue's browse query at read time. No title query of its
// own: video.catalog's `titleIds` runs it; this file only adds what the catalogue cannot know (watched titles).
import type { lists as contract } from "@catodi/contract";
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import type { TitleQuery } from "../catalog/index.ts";
import { genre, item } from "../catalog/schema.ts";
import { playState } from "../state/schema.ts";

export type SmartFilter = z.infer<typeof contract.SmartFilter>;

const DAY = 24 * 3600_000;

export const smartErrors = {
  invalidFilter: defineError({
    code: "list.invalid-filter",
    status: 400,
    title: "This filter cannot match anything: check the years and genres.",
  }),
};

/** Throws `list.invalid-filter` for years in the wrong order or a genre TMDB does not have. */
export async function validateFilter(d: Db["db"], f: SmartFilter): Promise<void> {
  if (f.yearFrom !== undefined && f.yearTo !== undefined && f.yearFrom > f.yearTo)
    throw new Problem(smartErrors.invalidFilter, { field: "yearFrom" });
  const ids = f.genres ?? [];
  if (!ids.length) return;
  const nums = ids.map(Number);
  if (nums.some((n) => !Number.isSafeInteger(n))) throw new Problem(smartErrors.invalidFilter, { field: "genres" });
  const known = await d.select({ id: genre.id }).from(genre).where(inArray(genre.id, nums));
  if (known.length !== new Set(nums).size) throw new Problem(smartErrors.invalidFilter, { field: "genres" });
}

/** Titles whose every item (extras, missing and joined episodes left out) the profile has watched. */
export async function watchedTitles(d: Db["db"], profileId: string): Promise<Set<string>> {
  const rows = await d
    .select({ id: item.titleId })
    .from(item)
    .leftJoin(playState, and(eq(playState.itemId, item.id), eq(playState.profileId, profileId)))
    .where(and(ne(item.kind, "extra"), isNull(item.virtual), isNull(item.joinedTo)))
    .groupBy(item.titleId)
    .having(sql`bool_and(coalesce(${playState.watched}, false))`);
  return new Set(rows.map((r) => r.id));
}

/** The catalogue query for a filter, for this profile at this time. */
export async function smartQuery(
  d: Db["db"],
  profileId: string,
  f: SmartFilter,
  now: number,
): Promise<Omit<TitleQuery, "cursor" | "limit">> {
  return {
    kind: f.kind,
    langs: f.langs ?? [],
    genres: f.genres,
    yearFrom: f.yearFrom,
    yearTo: f.yearTo,
    addedSince: f.addedWithinDays ? new Date(now - f.addedWithinDays * DAY) : undefined,
    minRating: f.minRating,
    exclude: f.unwatched ? await watchedTitles(d, profileId) : undefined,
    sort: f.sort ?? "added",
  };
}
