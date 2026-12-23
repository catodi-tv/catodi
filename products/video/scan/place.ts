// The `video.place` job (spec.md): places a library's unplaced files, searches its name-only titles again, then
// recomputes the languages and visibility of every title in the library (missing files and new probes included) and
// queues a refresh of the series whose new episodes have no details.
import { type Files, mediaFile } from "@catodi/files";
import { type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { type Catalog, item, title } from "../catalog/index.ts";
import type { Match } from "../match/index.ts";

export const PLACE = "video.place";
const BATCH = 200;

export function createPlacer(deps: {
  db: Db;
  files: Files;
  catalog: Catalog;
  match: Pick<Match, "place" | "rematch">;
}) {
  const { db, files, catalog, match } = deps;
  // By the title, and by the file: one that came over from another library with its item is on no title of this one yet.
  const itemsIn = async (libraryId: string) =>
    (
      await db.db
        .select({ id: item.id })
        .from(item)
        .innerJoin(title, eq(title.id, item.titleId))
        .where(
          or(
            sql`${title.libraries} ? ${libraryId}`,
            inArray(
              item.id,
              db.db
                .select({ id: mediaFile.itemId })
                .from(mediaFile)
                .where(and(eq(mediaFile.libraryId, libraryId), isNull(mediaFile.trashedAt))),
            ),
          ),
        )
    ).map((i) => i.id);
  return {
    async run(libraryId: string, log?: Logger) {
      const library = await files.library(libraryId);
      if (!library) {
        // Taken out of Catodi: its files went with it, so its titles drop it (and Home, when no other library has them).
        await catalog.relanguage(await itemsIn(libraryId));
        return { placed: 0, rematched: 0, failed: 0 };
      }
      const failed = new Set<string>();
      let lastError: unknown;
      const touched: string[] = [];
      let placed = 0;
      for (;;) {
        const batch = (await files.unplaced(libraryId, BATCH + failed.size)).filter((f) => !failed.has(f.id));
        if (!batch.length) break;
        for (const f of batch.slice(0, BATCH)) {
          try {
            touched.push((await match.place(f, library)).itemId);
            placed++;
          } catch (err) {
            failed.add(f.id);
            lastError = err;
            log?.("warn", "file not placed", { file: f.id, err });
          }
        }
      }
      const rematched = await match.rematch(library);
      // ponytail: relanguages every item of the library's titles each run (one versions query); fine for a household,
      // narrow it to changed files if a library ever holds hundreds of thousands of files.
      await catalog.relanguage([...new Set([...touched, ...(await itemsIn(libraryId))])]);
      await catalog.refreshLate(libraryId);
      if (failed.size) throw lastError instanceof Problem ? lastError : new Error(`${failed.size} files not placed`);
      return { placed, rematched, failed: 0 };
    },
  };
}
