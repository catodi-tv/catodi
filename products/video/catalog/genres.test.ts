// VAPP-1: TMDB's merged series genres as film genres, in new metadata (`filmGenres`) and in stored rows (migration
// 0021, run here on seeded titles and smart lists).
import { afterAll, expect, test } from "bun:test";
import { person } from "@catodi/identity";
import { profile, subtitleMode } from "@catodi/profiles";
import { eq } from "drizzle-orm";
import { list, listEntry, listKind } from "../lists/schema.ts";
import { title } from "./schema.ts";
import { videoKit } from "./testkit.ts";
import { filmGenres } from "./tmdb.ts";

const k = await videoKit({ token: false, schema: { person, profile, subtitleMode, listKind, list, listEntry } });
afterAll(() => k.close());

test("filmGenres: merged series genres become the film genres, order kept, no duplicates", () => {
  expect(filmGenres([10759, 18, 28])).toEqual([28, 12, 18]);
  expect(filmGenres([10765, 10768, 10762, 10764])).toEqual([878, 14, 10752, 10751, 10764]);
  expect(filmGenres([])).toEqual([]);
});

test("migration 0021 re-maps stored titles and smart-list filters like filmGenres", async () => {
  const at = new Date();
  const rows = [[10759, 18, 28], [10765, 10768], [18, 35], []];
  await k.db.db
    .insert(title)
    .values(
      rows.map((genreIds, i) => ({ id: `ti_genremap0000000${i}`, kind: "series" as const, addedAt: at, genreIds })),
    );
  await k.db.db.insert(person).values({ id: "us_genremap", name: "G", language: "en", createdAt: at });
  await k.db.db.insert(profile).values({
    id: "pr_genremap",
    personId: "us_genremap",
    name: "G",
    audioLanguages: [],
    subtitleLanguages: [],
    subtitleMode: "foreign",
    chips: [],
    createdAt: at,
  });
  const filters = [{ genres: ["10765", "878"], kind: "series" }, { kind: "movie" }];
  await k.db.db.insert(list).values(
    filters.map((filter, i) => ({
      id: `ls_genremap${i}`,
      profileId: "pr_genremap",
      kind: "smart" as const,
      name: "x",
      filter,
      createdAt: at,
      updatedAt: at,
    })),
  );
  const file = Bun.file(`${import.meta.dir}/../../../servers/catodi/migrations/0021_genre-map.sql`);
  for (const s of (await file.text()).split("--> statement-breakpoint")) await k.db.sql.unsafe(s);
  for (const [i, ids] of rows.entries()) {
    const [r] = await k.db.db
      .select()
      .from(title)
      .where(eq(title.id, `ti_genremap0000000${i}`));
    expect(r?.genreIds).toEqual(filmGenres(ids));
  }
  const lists = await k.db.db.select().from(list).where(eq(list.profileId, "pr_genremap")).orderBy(list.id);
  expect(lists.map((l) => l.filter)).toEqual([{ genres: ["878", "14"], kind: "series" }, { kind: "movie" }]);
});
