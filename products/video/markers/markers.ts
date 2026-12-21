// video.markers (spec.md): queues a `fingerprint` job for every episode file, stores the result, and finds each
// file's intro (in its head) and credits (in its tail) as the longest stretch it shares with the nearest episodes of
// the same season in the same library. A film, an extra or an episode alone in its season gets none.
import { mediaChapter, mediaFile, mediaStream } from "@catodi/files";
import { frameMs, HOP, RATE, shared } from "@catodi/fingerprint";
import type { Jobs } from "@catodi/jobs";
import type { Db } from "@catodi/kernel/db";
import { FingerprintResult, type FingerprintSpec } from "@catodi/transcode";
import { and, eq, inArray, isNotNull, isNull, notExists, notInArray, sql } from "drizzle-orm";
import { item } from "../catalog/schema.ts";
import { analysisPriority, RECENT_MS } from "../playback/order.ts";
import { audioFingerprint, marker } from "./schema.ts";

export const FINGERPRINT = "transcode.fingerprint";
export const SCAN = "markers.scan";

/** Shorter shared stretches are a jingle or a coincidence, not an intro or credits. */
const MIN_FRAMES = Math.round((15 * RATE) / HOP);
/** A longer shared head is the same episode twice (or a recap), not an intro. */
const MAX_INTRO_MS = 240_000;
/** Episodes each file is compared with: the nearest by number. */
const NEIGHBOURS = 3;
/**
 * What the worker hashes: the first `headS` and last `tailS` seconds. 300/180 instead of 600/300 halves the bytes
 * read over the NAS (worker-speed.md §4.3); an intro must end within the first 5 minutes, credits start within the
 * last 3. ponytail: no retry with wider windows when a season finds no intro; add one if a show with a long cold
 * open turns up.
 */
export const WINDOWS = { headS: 300, tailS: 180 } as const;
/** Files queued per scan; the rest come with the next one. */
const BATCH = 500;

export type MarkerView = {
  kind: "intro" | "credits";
  startMs: number;
  endMs: number;
  source: "fingerprint" | "chapter";
};
export type ChapterView = { startMs: number; endMs: number; title: string };

/** Chapter names that mean the opening or the ending, whole name, optionally numbered ("Opening 2"). */
const INTRO_NAME =
  /^(opening|intro|introduction|op|vorspann|sigla( iniziale)?|générique( d'ouverture)?|introducción)( \d+)?$/i;
const CREDITS_NAME =
  /^(ending|end credits|credits|outro|ed|abspann|nachspann|titoli di coda|sigla finale|générique de fin|créditos)( \d+)?$/i;

/** The skip points a file's chapters name (W10.5): the first chapter named like each, an intro only up to MAX_INTRO_MS. */
export function chapterMarkers(chapters: readonly ChapterView[]): MarkerView[] {
  const intro = chapters.find((c) => INTRO_NAME.test(c.title.trim()) && c.endMs - c.startMs <= MAX_INTRO_MS);
  const credits = chapters.find((c) => CREDITS_NAME.test(c.title.trim()));
  return [
    ...(intro
      ? [{ kind: "intro" as const, startMs: intro.startMs, endMs: intro.endMs, source: "chapter" as const }]
      : []),
    ...(credits
      ? [{ kind: "credits" as const, startMs: credits.startMs, endMs: credits.endMs, source: "chapter" as const }]
      : []),
  ];
}

type Print = typeof audioFingerprint.$inferSelect & { itemId: string; number: number | null };

export function createMarkers(deps: { db: Db; jobs: Pick<Jobs, "enqueue" | "row">; now?: () => number }) {
  const d = deps.db.db;
  const now = deps.now ?? Date.now;

  /** Episode files of a season with a fingerprint, in one library. */
  async function group(seasonId: string, libraryId: string): Promise<Print[]> {
    const rows = await d
      .select({ f: audioFingerprint, itemId: item.id, number: item.number })
      .from(audioFingerprint)
      .innerJoin(mediaFile, eq(mediaFile.id, audioFingerprint.fileId))
      .innerJoin(item, eq(item.id, mediaFile.itemId))
      .where(
        and(
          eq(item.seasonId, seasonId),
          eq(mediaFile.libraryId, libraryId),
          isNull(mediaFile.trashedAt),
          isNull(mediaFile.missingSince),
        ),
      );
    return rows.map((r) => ({ ...r.f, itemId: r.itemId, number: r.number }));
  }

  /** The longest stretch `p` shares with any of `others` in one part, as ms in `p`'s file. */
  function best(p: Print, others: Print[], part: "head" | "tail", maxMs = Number.POSITIVE_INFINITY) {
    let out: { startMs: number; endMs: number; frames: number } | null = null;
    const base = part === "head" ? 0 : p.tailStartMs;
    for (const o of others) {
      const s = shared(p[part], o[part], MIN_FRAMES);
      if (!s) continue;
      const startMs = Math.round(base + frameMs(s.a[0]));
      const endMs = Math.round(base + frameMs(s.a[1]));
      if (endMs - startMs > maxMs) continue;
      if (!out || s.frames > out.frames) out = { startMs, endMs, frames: s.frames };
    }
    return out;
  }

  async function detect(p: Print, all: Print[]) {
    const others = all
      .filter((o) => o.itemId !== p.itemId && o.head.length > 0)
      .sort((x, y) => Math.abs((x.number ?? 0) - (p.number ?? 0)) - Math.abs((y.number ?? 0) - (p.number ?? 0)))
      .slice(0, NEIGHBOURS);
    const found = p.head.length
      ? { intro: best(p, others, "head", MAX_INTRO_MS), credits: best(p, others, "tail") }
      : { intro: null, credits: null };
    const rows = (["intro", "credits"] as const).flatMap((kind) => {
      const m = found[kind];
      return m ? [{ fileId: p.fileId, kind, startMs: m.startMs, endMs: m.endMs }] : [];
    });
    // An upsert, not delete + insert: hooks of one season's files finishing together detect the same sibling at
    // once, and a delete does not see the other's uncommitted rows (marker_file_id_kind_pk, staging 28 Nov 2026).
    await d.transaction(async (tx) => {
      const kinds = rows.map((r) => r.kind);
      await tx
        .delete(marker)
        .where(and(eq(marker.fileId, p.fileId), kinds.length ? notInArray(marker.kind, kinds) : undefined));
      if (rows.length)
        await tx
          .insert(marker)
          .values(rows)
          .onConflictDoUpdate({
            target: [marker.fileId, marker.kind],
            set: { startMs: sql`excluded.start_ms`, endMs: sql`excluded.end_ms` },
          });
    });
  }

  /**
   * After a file's fingerprint arrived: its markers, and those of the season's files that had none yet (they may
   * have waited for a partner). ponytail: a whole new season compares each file again as its partners arrive
   * (tens of ms per pair); batch per season if a big import makes that slow.
   */
  async function around(fileId: string) {
    const [f] = await d
      .select({ seasonId: item.seasonId, libraryId: mediaFile.libraryId })
      .from(mediaFile)
      .innerJoin(item, eq(item.id, mediaFile.itemId))
      .where(eq(mediaFile.id, fileId));
    if (!f?.seasonId) return;
    const all = await group(f.seasonId, f.libraryId);
    const have = new Set(
      all.length
        ? (
            await d
              .select({ fileId: marker.fileId })
              .from(marker)
              .where(
                inArray(
                  marker.fileId,
                  all.map((p) => p.fileId),
                ),
              )
          ).map((r) => r.fileId)
        : [],
    );
    for (const p of all) if (p.fileId === fileId || !have.has(p.fileId)) await detect(p, all);
  }

  async function chapters(fileId: string): Promise<ChapterView[]> {
    const rows = await d.select().from(mediaChapter).where(eq(mediaChapter.fileId, fileId)).orderBy(mediaChapter.idx);
    return rows.map((r) => ({ startMs: r.startMs, endMs: r.endMs, title: r.title }));
  }

  /** The file's own chapters win over a fingerprint for the kind they name: the editor put them there. */
  async function forVersion(fileId: string): Promise<MarkerView[]> {
    const [rows, named] = await Promise.all([
      d.select().from(marker).where(eq(marker.fileId, fileId)).orderBy(marker.startMs),
      chapters(fileId).then(chapterMarkers),
    ]);
    const prints = rows
      .map((r): MarkerView => ({ kind: r.kind, startMs: r.startMs, endMs: r.endMs, source: "fingerprint" }))
      .filter((m) => !named.some((n) => n.kind === m.kind));
    return [...named, ...prints].sort((a, b) => a.startMs - b.startMs);
  }

  return {
    /**
     * Queues a fingerprint for every placed, probed episode file with audio that has none (dedupe per file), and
     * drops the rows of files that are gone or trashed. Returns how many it queued.
     */
    async scan(): Promise<{ queued: number }> {
      const gone = sql`not exists (select 1 from ${mediaFile} where ${mediaFile.id} = ${audioFingerprint.fileId} and ${mediaFile.trashedAt} is null)`;
      await d.delete(audioFingerprint).where(gone);
      await d
        .delete(marker)
        .where(
          sql`not exists (select 1 from ${mediaFile} where ${mediaFile.id} = ${marker.fileId} and ${mediaFile.trashedAt} is null)`,
        );
      const todo = await d
        .select({ id: mediaFile.id, path: mediaFile.path })
        .from(mediaFile)
        .innerJoin(item, eq(item.id, mediaFile.itemId))
        .where(
          and(
            eq(item.kind, "episode"),
            isNotNull(item.seasonId),
            isNotNull(mediaFile.probedAt),
            isNull(mediaFile.trashedAt),
            isNull(mediaFile.missingSince),
            sql`exists (select 1 from ${mediaStream} where ${mediaStream.fileId} = ${mediaFile.id} and ${mediaStream.kind} = 'audio')`,
            notExists(d.select().from(audioFingerprint).where(eq(audioFingerprint.fileId, mediaFile.id))),
          ),
        )
        // What people see first (playback/order.ts): recently added, then the first episodes of every season.
        .orderBy(sql`${mediaFile.mtime} > ${new Date(now() - RECENT_MS).toISOString()}::timestamptz desc`, item.number)
        .limit(BATCH);
      // ponytail: no Continue watching tier here (video.state starts after this module); Play hurries those.
      const order = await analysisPriority(
        deps.db,
        todo.map((f) => f.id),
        now(),
        { watching: false },
      );
      for (const f of todo) {
        const spec: FingerprintSpec = {
          kind: "fingerprint",
          source: { path: f.path },
          track: 0,
          ...WINDOWS,
        };
        await deps.jobs.enqueue(FINGERPRINT, spec, { dedupeKey: f.id, priority: order.get(f.id) });
      }
      return { queued: todo.length };
    },

    /** core.jobs `job.finished`: a fingerprint is stored (a failed one as empty, so it is not queued again). */
    async jobFinished(jobId: string) {
      const job = await deps.jobs.row(jobId);
      if (job?.kind !== FINGERPRINT || !job.dedupeKey) return;
      if (job.state !== "done" && job.state !== "failed") return;
      const r = job.state === "done" ? FingerprintResult.safeParse(job.result) : null;
      const v = r?.success ? r.data : { head: [], tail: [], tailStartMs: 0, durationMs: 0 };
      const row = { fileId: job.dedupeKey, ...v, at: new Date(now()) };
      await d.insert(audioFingerprint).values(row).onConflictDoUpdate({ target: audioFingerprint.fileId, set: row });
      await around(job.dedupeKey);
    },

    /** A version's markers, for the player screen and the session. */
    forVersion,

    /** A version's own chapters, for the session's scrub bar. */
    chapters,

    /** The `markers` MCP tool: every version of an item, whether it has a fingerprint, and its markers. */
    async ofItem(itemId: string) {
      const files = await d
        .select({ id: mediaFile.id, path: mediaFile.path, f: audioFingerprint.head })
        .from(mediaFile)
        .leftJoin(audioFingerprint, eq(audioFingerprint.fileId, mediaFile.id))
        .where(and(eq(mediaFile.itemId, itemId), isNull(mediaFile.trashedAt)));
      return Promise.all(
        files.map(async (f) => ({
          versionId: f.id,
          path: f.path,
          fingerprint: f.f === null ? ("none" as const) : f.f.length ? ("done" as const) : ("failed" as const),
          markers: await forVersion(f.id),
        })),
      );
    },
  };
}

export type Markers = ReturnType<typeof createMarkers>;
