// video.ratings (spec.md): the import of IMDb's title.ratings.tsv.gz, streamed and filtered to the IDs the
// catalogue knows.
import { defineError, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, desc, eq, like, lt, sql } from "drizzle-orm";
import { externalId } from "../catalog/schema.ts";
import { rating } from "./schema.ts";

export const IMDB_RATINGS_URL = "https://datasets.imdbws.com/title.ratings.tsv.gz";
export const IMPORT = "ratings.import";
const BATCH = 1000;
const MIN_VOTES = 10;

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

  async function known(): Promise<Set<string>> {
    const rows = await d
      .selectDistinct({ v: externalId.value })
      .from(externalId)
      .where(and(eq(externalId.source, "imdb"), like(externalId.owner, "ti\\_%")));
    return new Set(rows.map((r) => r.v).filter(Boolean));
  }

  async function upsert(rows: (typeof rating.$inferInsert)[]) {
    if (!rows.length) return;
    await d
      .insert(rating)
      .values(rows)
      .onConflictDoUpdate({
        target: rating.imdbId,
        set: { value: sql`excluded.value`, votes: sql`excluded.votes`, updatedAt: sql`excluded.updated_at` },
      });
  }

  return {
    /** Downloads the file (If-Modified-Since the newest row) and keeps only known IDs with 10 votes or more. */
    async importNow(signal?: AbortSignal): Promise<ImportResult> {
      const ids = await known();
      const [newest] = await d.select({ at: rating.updatedAt }).from(rating).orderBy(desc(rating.updatedAt)).limit(1);
      const headers: Record<string, string> = newest ? { "if-modified-since": newest.at.toUTCString() } : {};
      let res: Response;
      try {
        res = await get(url, { headers, ...(signal ? { signal } : {}) });
      } catch (err) {
        throw new Problem(ratingsErrors.downloadFailed, { reason: String(err) });
      }
      if (res.status === 304) return { state: "unchanged", kept: 0, removed: 0 };
      if (!res.ok || !res.body) throw new Problem(ratingsErrors.downloadFailed, { status: res.status });

      const at = new Date(now());
      const seen = new Set<string>();
      let batch: (typeof rating.$inferInsert)[] = [];
      let rest = "";
      const take = async (line: string) => {
        const [id, avg, votes] = line.split("\t");
        if (!id || !ids.has(id)) return;
        const value = Number(avg);
        const n = Number(votes);
        if (!Number.isFinite(value) || !Number.isInteger(n) || n < MIN_VOTES) return;
        seen.add(id);
        batch.push({ imdbId: id, value, votes: n, updatedAt: at });
        if (batch.length >= BATCH) {
          await upsert(batch);
          batch = [];
        }
      };
      try {
        const text = res.body.pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream());
        for await (const chunk of text) {
          const lines = (rest + chunk).split("\n");
          rest = lines.pop() ?? "";
          for (const l of lines) await take(l.trimEnd());
        }
        await take(rest.trimEnd());
      } catch (err) {
        if (err instanceof Problem) throw err;
        throw new Problem(ratingsErrors.downloadFailed, { reason: String(err) });
      }
      await upsert(batch);
      // Rows for IDs the catalogue no longer has, or that dropped out of the file (or below 10 votes).
      const gone = await d.delete(rating).where(lt(rating.updatedAt, at)).returning({ id: rating.imdbId });
      return { state: "imported", kept: seen.size, removed: gone.length };
    },
  };
}

export type Ratings = ReturnType<typeof createRatings>;
