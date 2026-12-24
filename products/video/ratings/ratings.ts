// video.ratings (spec.md): the import of IMDb's title.ratings.tsv.gz, streamed and filtered to the IDs the
// catalogue knows and the titles many people rated (Discover's scores).
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import { and, desc, eq, like, lt, notInArray, sql } from "drizzle-orm";
import { externalId } from "../catalog/schema.ts";
import { rating } from "./schema.ts";

export const IMDB_RATINGS_URL = "https://datasets.imdbws.com/title.ratings.tsv.gz";
export const IMPORT = "ratings.import";
const BATCH = 1000;
const MIN_VOTES = 10;
/** For a title the catalogue does not know: about 110,000 of IMDb's 1.7 million (December 2026). */
export const MIN_VOTES_UNKNOWN = 1000;

export const ratingsErrors = {
  downloadFailed: defineError({
    code: "ratings.download-failed",
    status: 502,
    title: "IMDb's ratings file could not be downloaded; yesterday's ratings stay.",
  }),
};

export type ImportResult = { state: "imported" | "unchanged"; kept: number; removed: number };

export function createRatings(deps: { db: Db; fetch?: typeof fetch; url?: string; now?: () => number }) {
  const d = deps.db.db;
  const get = deps.fetch ?? fetch;
  const url = deps.url ?? IMDB_RATINGS_URL;
  const now = deps.now ?? Date.now;

  const catalogueIds = () =>
    d
      .selectDistinct({ v: externalId.value })
      .from(externalId)
      .where(and(eq(externalId.source, "imdb"), like(externalId.owner, "ti\\_%")));

  async function known(): Promise<Set<string>> {
    const rows = await catalogueIds();
    return new Set(rows.map((r) => r.v).filter(Boolean));
  }

  async function upsert(tx: Tx, rows: (typeof rating.$inferInsert)[]) {
    if (!rows.length) return;
    await tx
      .insert(rating)
      .values(rows)
      .onConflictDoUpdate({
        target: rating.imdbId,
        set: { value: sql`excluded.value`, votes: sql`excluded.votes`, updatedAt: sql`excluded.updated_at` },
      });
  }

  return {
    /**
     * Downloads the file (If-Modified-Since the newest row) and keeps the known IDs with 10 votes or more and the
     * others with 1,000 or more, all or nothing.
     */
    async importNow(signal?: AbortSignal): Promise<ImportResult> {
      const ids = await known();
      const [newest] = await d.select({ at: rating.updatedAt }).from(rating).orderBy(desc(rating.updatedAt)).limit(1);
      // No row beyond the catalogue: the last import was from before Discover, so the same file is worth reading again.
      const [beyond] = await d
        .select({ id: rating.imdbId })
        .from(rating)
        .where(notInArray(rating.imdbId, catalogueIds()))
        .limit(1);
      const headers: Record<string, string> = newest && beyond ? { "if-modified-since": newest.at.toUTCString() } : {};
      let res: Response;
      try {
        res = await get(url, { headers, ...(signal ? { signal } : {}) });
      } catch (err) {
        throw new Problem(ratingsErrors.downloadFailed, { reason: String(err) });
      }
      if (res.status === 304) return { state: "unchanged", kept: 0, removed: 0 };
      if (!res.ok || !res.body) throw new Problem(ratingsErrors.downloadFailed, { status: res.status });

      const at = new Date(now());
      const body = res.body;
      let kept = 0;
      let batch: (typeof rating.$inferInsert)[] = [];
      let rest = "";
      const take = async (tx: Tx, line: string) => {
        const [id, avg, votes] = line.split("\t");
        const value = Number(avg);
        const n = Number(votes);
        if (!id || !Number.isFinite(value) || !Number.isInteger(n)) return;
        if (n < (ids.has(id) ? MIN_VOTES : MIN_VOTES_UNKNOWN)) return;
        kept++;
        batch.push({ imdbId: id, value, votes: n, updatedAt: at });
        if (batch.length >= BATCH) {
          await upsert(tx, batch);
          batch = [];
        }
      };
      // One transaction: a download that breaks off leaves no newest row that would pass for a whole import.
      return d.transaction(async (tx) => {
        try {
          const text = body.pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream());
          for await (const chunk of text) {
            const lines = (rest + chunk).split("\n");
            rest = lines.pop() ?? "";
            for (const l of lines) await take(tx, l.trimEnd());
          }
          await take(tx, rest.trimEnd());
        } catch (err) {
          if (err instanceof Problem) throw err;
          throw new Problem(ratingsErrors.downloadFailed, { reason: String(err) });
        }
        await upsert(tx, batch);
        // Rows that dropped out of the file, below their votes, or out of the catalogue with fewer than 1,000.
        const gone = await tx.delete(rating).where(lt(rating.updatedAt, at)).returning({ id: rating.imdbId });
        return { state: "imported", kept, removed: gone.length };
      });
    },
  };
}

export type Ratings = ReturnType<typeof createRatings>;
