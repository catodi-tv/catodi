// The Home rows a profile arranges (SettingsHome): the stored list merged with the known rows, and the read and
// write of it. Weiterschauen, the hero and the genre panels are not rows of this list.
import type { screens } from "@catodi/contract";
import type { Db } from "@catodi/kernel/db";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import { homeRows } from "./schema.ts";

export type HomeRow = z.infer<typeof screens.HomeRows>["rows"][number];
export type RowKey = HomeRow["key"];

/** The order of a profile that never arranged them; "Gerade beliebt" asks TMDB, so it starts off. */
export const DEFAULT_ROWS: HomeRow[] = [
  { key: "arrivals", on: true },
  { key: "recent", on: true },
  { key: "because", on: true },
  { key: "collections", on: true },
  { key: "genres", on: true },
  { key: "trending", on: false },
  { key: "tonight", on: true },
  { key: "top", on: true },
];

/** The stored rows in their order, a known row only once, rows the list lacks (a newer server's) at the end, off or on by default. */
export function mergeRows(stored: readonly { key: string; on: boolean }[] | undefined): HomeRow[] {
  const known = new Map(DEFAULT_ROWS.map((r) => [r.key as string, r]));
  const out: HomeRow[] = [];
  for (const r of stored ?? []) {
    const k = known.get(r.key);
    if (k && !out.some((o) => o.key === k.key)) out.push({ key: k.key, on: r.on });
  }
  return [...out, ...DEFAULT_ROWS.filter((d) => !out.some((o) => o.key === d.key))];
}

export function createHomeRows(d: Db["db"]) {
  return {
    async get(profileId: string): Promise<HomeRow[]> {
      const [r] = await d.select().from(homeRows).where(eq(homeRows.profileId, profileId));
      return mergeRows(r?.rows);
    },
    async put(profileId: string, rows: HomeRow[]): Promise<HomeRow[]> {
      const merged = mergeRows(rows);
      await d
        .insert(homeRows)
        .values({ profileId, rows: merged })
        .onConflictDoUpdate({ target: homeRows.profileId, set: { rows: merged } });
      return merged;
    },
  };
}
