// video.health (spec.md): library health counted on each call, the files or titles behind each count, and the trash
// view over core/files with the title each trashed file belonged to. No table.

import type { health as contract, files as fcontract } from "@catodi/contract";
import { type Files, folderSpace, mediaFile, mediaStream } from "@catodi/files";
import { job } from "@catodi/jobs";
import type { Db } from "@catodi/kernel/db";
import { parse } from "@catodi/parse-name";
import { and, asc, eq, inArray, isNotNull, isNull, notExists, type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { externalId, item, season, textI18n, title } from "../catalog/schema.ts";
import { audioFingerprint } from "../markers/schema.ts";
import { wantsSprites } from "../playback/order.ts";
import { playbackExtract, playbackKeyframes } from "../playback/schema.ts";
import type { DiscRepack } from "./repack.ts";

const ANALYSIS_JOBS = [
  "transcode.probe",
  "transcode.keyframes",
  "transcode.keyframes-scan",
  "transcode.trickplay",
  "transcode.fingerprint",
];
const noAnalysis = {
  probed: { done: 0, total: 0 },
  keyframes: { done: 0, total: 0 },
  thumbnails: { done: 0, total: 0 },
  fingerprints: { done: 0, total: 0 },
};

export type LibraryHealth = z.infer<typeof contract.LibraryHealth>;
export type HealthIssue = z.infer<typeof contract.HealthIssue>;
export type HealthIssueKind = z.infer<typeof contract.HealthIssueKind>;
export type TrashEntry = z.infer<typeof fcontract.TrashEntry>;
type Page<T> = { items: T[]; nextCursor: string | null };
type TargetHealth = LibraryHealth["requestTargets"][number];

/** Folders that never name a title: season folders, disc structure, extras. */
const NOT_A_NAME =
  /^(?:(?:season|staffel|stagione|saison|temporada|series|serie)[ ._-]*\d+|s\d{1,4}|specials?|extras?|bdmv|stream|video_ts|\d+)$/i;

/**
 * The name a row shows, never the path (the path has its column): the parsed one with its year (`Monster (2022)`),
 * `S01E02` after it for an episode. A file named only by its number (`01.mkv`, `S01E01.mkv`) takes the nearest folder
 * that names something; with none, the file name without its extension. `episode: false` leaves out the episode.
 */
export const parsedName = (path: string, episode = true) => {
  const p = parse(path);
  const segs = path.split("/").filter(Boolean);
  let name = p.title && !NOT_A_NAME.test(p.title) ? p.title : null;
  let year = name ? p.year : null;
  for (let i = segs.length - 2; !name && i >= 0; i--) {
    const f = parse(segs[i] as string);
    if (f.title && !NOT_A_NAME.test(f.title)) ({ title: name, year } = f);
  }
  if (!name)
    return (
      (segs.at(-1) ?? "")
        .replace(/\.[^.]+$/, "")
        .replace(/[._]+/g, " ")
        .trim() || null
    );
  const ep =
    episode && p.kind === "episode" && p.episodes[0] !== undefined
      ? ` S${String(p.season ?? 1).padStart(2, "0")}E${String(p.episodes[0]).padStart(2, "0")}`
      : "";
  return `${year ? `${name} (${year})` : name}${ep}`;
};

/**
 * A file's row: an episode named by its title with the season and episode the file says, not the catalog's (VAPP-32:
 * Bleach's file `S17E50 - 0416` is TMDB's S02E50, and the row must match its path). Else the catalog's name.
 */
export const fileRowName = (n: { name: string; title: string; episode: boolean }, path: string) => {
  const p = parse(path);
  const e = p.episodes[0];
  return n.episode && p.kind === "episode" && e !== undefined
    ? `${n.title} S${String(p.season ?? 1).padStart(2, "0")}E${String(e).padStart(2, "0")}`
    : n.name;
};

/** A disc image fails the probe like a broken file; say what it is, so it can be repackaged (repack.ts). */
const reason = (code: string | null, path: string) =>
  code?.startsWith("probe.") && code !== "probe.file-not-found" && /\.iso$/i.test(path) ? "probe.bluray-iso" : code;

/**
 * Names for titles and items: the English name (always fetched, catalog spec) or the original one, and `S01E02` after
 * it for an episode. Keyed by item ID, and by title ID for a whole title.
 */
export async function namesOf(db: Db, ids: { titleIds: string[]; itemIds: string[] }) {
  const titleName = sql<string>`coalesce(${textI18n.name}, ${title.originalName}, '')`;
  const en = and(eq(textI18n.owner, title.id), eq(textI18n.lang, "en"));
  const out = new Map<string, { titleId: string; name: string; title: string; episode: boolean }>();
  if (ids.itemIds.length)
    for (const r of await db.db
      .select({
        id: item.id,
        titleId: item.titleId,
        kind: item.kind,
        n: item.number,
        s: season.number,
        name: titleName,
      })
      .from(item)
      .innerJoin(title, eq(title.id, item.titleId))
      .leftJoin(season, eq(season.id, item.seasonId))
      .leftJoin(textI18n, en)
      .where(inArray(item.id, [...new Set(ids.itemIds)]))) {
      const ep = `S${String(r.s ?? 0).padStart(2, "0")}E${String(r.n ?? 0).padStart(2, "0")}`;
      const episode = r.kind === "episode";
      out.set(r.id, { titleId: r.titleId, name: episode ? `${r.name} ${ep}` : r.name, title: r.name, episode });
    }
  if (ids.titleIds.length)
    for (const r of await db.db
      .select({ id: title.id, name: titleName })
      .from(title)
      .leftJoin(textI18n, en)
      .where(inArray(title.id, [...new Set(ids.titleIds)])))
      out.set(r.id, { titleId: r.id, name: r.name, title: r.name, episode: false });
  return out;
}

export function createHealth(deps: {
  db: Db;
  files: Pick<
    Files,
    | "libraries"
    | "scanSummary"
    | "health"
    | "issues"
    | "trashList"
    | "versionsOf"
    | "restore"
    | "setItem"
    | "scan"
    | "retryUnreadable"
  >;
  /** video.catalog: recomputes the languages and availability of the restored version's item. */
  relanguage: (itemIds: string[]) => Promise<unknown>;
  /** core/requests `targetsHealth()`; none until a requests module is enabled. */
  targets?: () => Promise<TargetHealth[]>;
  /** Where a disc image's repackaging stands (repack.ts). */
  disc?: (fileId: string) => Promise<DiscRepack>;
}) {
  const { db, files } = deps;
  const tmdbMatched = (t: typeof title) =>
    db.db
      .select({ x: sql`1` })
      .from(externalId)
      .where(and(eq(externalId.owner, t.id), eq(externalId.source, "tmdb")));
  const unmatched = notExists(tmdbMatched(title));
  /** Per library: how far the background analysis got (done of total per step). */
  async function analysisCounts() {
    const live = and(isNull(mediaFile.missingSince), isNull(mediaFile.trashedAt));
    const probed = and(isNotNull(mediaFile.probedAt), isNull(mediaFile.probeError));
    // Which kinds of stream each file has, joined once: a lookup per file and condition set off Postgres' JIT and
    // made this the slow part of library_health (0.7 s on 36,000 files).
    const kinds = db.db
      .select({
        fileId: mediaStream.fileId,
        video: sql<boolean>`bool_or(${mediaStream.kind} = 'video')`.as("has_video"),
        audio: sql<boolean>`bool_or(${mediaStream.kind} = 'audio')`.as("has_audio"),
      })
      .from(mediaStream)
      .groupBy(mediaStream.fileId)
      .as("kinds");
    const sprites = wantsSprites(sql`coalesce(${kinds.video}, false)`);
    // The files video.markers fingerprints (markers.ts `scan`): probed episodes of a season with an audio stream.
    const prints = and(
      probed,
      eq(item.kind, "episode"),
      isNotNull(item.seasonId),
      sql`coalesce(${kinds.audio}, false)`,
    );
    const n = (cond: SQL | undefined) => sql<number>`count(*) filter (where ${cond})::int`;
    const rows = await db.db
      .select({
        id: mediaFile.libraryId,
        files: sql<number>`count(*)::int`,
        probed: n(probed),
        keyframes: n(and(probed, isNotNull(playbackKeyframes.fileId))),
        sprites: n(sprites),
        spritesDone: n(and(sprites, eq(job.state, "done"))),
        prints: n(prints),
        printsDone: n(and(prints, isNotNull(audioFingerprint.fileId))),
      })
      .from(mediaFile)
      .leftJoin(kinds, eq(kinds.fileId, mediaFile.id))
      .leftJoin(item, eq(item.id, mediaFile.itemId))
      .leftJoin(audioFingerprint, eq(audioFingerprint.fileId, mediaFile.id))
      .leftJoin(playbackKeyframes, eq(playbackKeyframes.fileId, mediaFile.id))
      .leftJoin(playbackExtract, and(eq(playbackExtract.fileId, mediaFile.id), eq(playbackExtract.kind, "trickplay")))
      .leftJoin(job, eq(job.id, playbackExtract.jobId))
      .where(live)
      .groupBy(mediaFile.libraryId);
    return new Map(
      rows.map((r) => [
        r.id,
        {
          probed: { done: r.probed, total: r.files },
          keyframes: { done: r.keyframes, total: r.probed },
          thumbnails: { done: r.spritesDone, total: r.sprites },
          fingerprints: { done: r.printsDone, total: r.prints },
        },
      ]),
    );
  }
  const inLibrary = (lb: string) => sql`${title.libraries} ? ${lb}`;

  return {
    /** Reads the unreadable files again (core/files clears their mark and scans). */
    retryUnreadable: (by: string) => files.retryUnreadable(by),

    /**
     * Puts a trashed file back. Its item counts again; when the title went away meanwhile (the catalog drops titles
     * with no library), the file is unplaced again and a scan places it anew.
     */
    async restore(fileId: string, by: string) {
      const { itemId, libraryId } = await files.restore(fileId, by);
      const [live] = itemId ? await db.db.select({ id: item.id }).from(item).where(eq(item.id, itemId)) : [];
      if (live) return void (await deps.relanguage([live.id]));
      if (itemId) await db.db.transaction((tx) => files.setItem(tx, fileId, null, null));
      await files.scan(libraryId, "system");
    },

    async library(): Promise<LibraryHealth> {
      const [libs, h, perLib, [all], targets, analysis, [queue]] = await Promise.all([
        files.libraries(),
        files.health(),
        db.db.execute(sql`select l as library_id, count(*)::int as n
          from ${title} cross join jsonb_array_elements_text(${title.libraries}) l
          where ${unmatched} group by l`) as unknown as Promise<{ library_id: string; n: number }[]>,
        db.db
          .select({ n: sql<number>`count(*)::int` })
          .from(title)
          .where(and(unmatched, sql`jsonb_array_length(${title.libraries}) > 0`)),
        deps.targets?.() ?? [],
        analysisCounts(),
        db.db
          .select({
            queued: sql<number>`count(*) filter (where ${job.state} = 'queued')::int`,
            running: sql<number>`count(*) filter (where ${job.state} = 'running')::int`,
          })
          .from(job)
          .where(inArray(job.kind, ANALYSIS_JOBS)),
      ]);
      const un = new Map(perLib.map((r) => [r.library_id, r.n]));
      const zero = { files: 0, missing: 0, probeFailed: 0, duplicates: 0, versions: 0, trashed: 0 };
      return {
        libraries: await Promise.all(
          libs.map(async (l) => {
            const s = await files.scanSummary(l.id);
            return {
              id: l.id,
              name: l.name,
              ...(h.libraries.get(l.id) ?? zero),
              analysis: analysis.get(l.id) ?? noAnalysis,
              unmatched: un.get(l.id) ?? 0,
              lastScan:
                (s.state === "done" || s.state === "failed") && s.finishedAt
                  ? { at: s.finishedAt, state: s.state, code: s.error, skipped: s.skipped }
                  : null,
            };
          }),
        ),
        totals: { ...h.totals, unmatched: all?.n ?? 0 },
        thumbnails: [...analysis.values()].reduce(
          (a, x) => ({ done: a.done + x.thumbnails.done, total: a.total + x.thumbnails.total }),
          { done: 0, total: 0 },
        ),
        folders: await folderSpace(libs),
        analysisQueue: queue ?? { queued: 0, running: 0 },
        requestTargets: targets,
      };
    },

    /** What is behind one count, oldest first; `cursor` is an offset. */
    async issues(q: {
      kind: HealthIssueKind;
      library?: string;
      cursor?: string;
      limit: number;
    }): Promise<Page<HealthIssue>> {
      if (q.kind !== "unmatched") {
        const p = await files.issues({ kind: q.kind, libraryId: q.library, cursor: q.cursor, limit: q.limit });
        const names = await namesOf(db, { titleIds: [], itemIds: p.items.flatMap((f) => f.itemId ?? []) });
        const items = p.items.map(async (f) => {
          const n = f.itemId ? names.get(f.itemId) : undefined;
          const code = reason(f.code, f.path);
          return {
            kind: q.kind,
            libraryId: f.libraryId,
            fileId: f.fileId,
            titleId: n?.titleId ?? null,
            name: (n && fileRowName(n, f.path)) || parsedName(f.path),
            path: f.path,
            since: f.since,
            code,
            // An image that went away since the scan has no state: the row stays as it is.
            disc: code === "probe.bluray-iso" ? ((await deps.disc?.(f.fileId).catch(() => null)) ?? null) : null,
          };
        });
        return { items: await Promise.all(items), nextCursor: p.nextCursor };
      }
      const offset = Number(q.cursor ?? 0) || 0;
      const rows = await db.db
        .select({ id: title.id, libraries: title.libraries, addedAt: title.addedAt })
        .from(title)
        .where(and(unmatched, q.library ? inLibrary(q.library) : sql`jsonb_array_length(${title.libraries}) > 0`))
        .orderBy(asc(title.addedAt), asc(title.id))
        .limit(q.limit + 1)
        .offset(offset);
      const page = rows.slice(0, q.limit);
      const ids = page.map((r) => r.id);
      const [names, items] = await Promise.all([
        namesOf(db, { titleIds: ids, itemIds: [] }),
        ids.length
          ? db.db.select({ id: item.id, titleId: item.titleId }).from(item).where(inArray(item.titleId, ids))
          : [],
      ]);
      const versions = await files.versionsOf(items.map((i) => i.id));
      return {
        items: page.map((t) => {
          const mine = new Set(items.filter((i) => i.titleId === t.id).map((i) => i.id));
          const v = versions.find((x) => mine.has(x.itemId ?? "") && (!q.library || x.libraryId === q.library));
          return {
            kind: "unmatched" as const,
            libraryId: v?.libraryId ?? q.library ?? t.libraries[0] ?? "",
            fileId: v?.id ?? null,
            titleId: t.id,
            // The title is what is unmatched: its name from the file, without the episode of the one version shown.
            name: (v && parsedName(v.path, false)) || names.get(t.id)?.name || null,
            path: v?.path ?? "",
            since: t.addedAt.toISOString(),
            code: null,
            disc: null,
          };
        }),
        nextCursor: rows.length > q.limit ? String(offset + q.limit) : null,
      };
    },

    /** The trash, the next purge first, with the title (and episode) each file was a version of. */
    async trash(q: { library?: string; cursor?: string; limit: number }): Promise<Page<TrashEntry>> {
      const p = await files.trashList({ libraryId: q.library, cursor: q.cursor, limit: q.limit });
      const names = await namesOf(db, { titleIds: [], itemIds: p.items.flatMap((f) => f.itemId ?? []) });
      return {
        items: p.items.map(({ itemId, ...f }) => {
          const n = itemId ? names.get(itemId) : undefined;
          return { ...f, titleId: n?.titleId ?? null, name: (n && fileRowName(n, f.path)) || null };
        }),
        nextCursor: p.nextCursor,
      };
    },
  };
}

export type Health = ReturnType<typeof createHealth>;
