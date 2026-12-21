// Loudness (spec.md "Loudness"): tracks without ReplayGain tags are measured with ffmpeg's ebur128 filter
// (EBU R 128, D21: the image's audio ffmpeg) and the result goes into the database only. Files are opened read-only.
import { mediaFile } from "@catodi/files";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { track } from "./schema.ts";

export const LOUDNESS = "music.loudness";
/** One job run measures for at most this long, then queues the rest, so scans get their turn. */
export const LOUDNESS_BUDGET_MS = 2 * 60_000;
/** A file that takes longer than this is given up on (a broken file, a hung mount). */
const FILE_TIMEOUT_MS = 10 * 60_000;

export type Measured = { lufs: number; truePeakDb: number | null };

const num = (s: string | undefined) => (s === undefined || /inf/i.test(s) ? null : Number(s));

/** The integrated loudness and true peak from the summary ebur128 prints at the end; null when there is none. */
export function parseEbur128(stderr: string): Measured | null {
  const at = stderr.lastIndexOf("Summary:");
  if (at < 0) return null;
  const summary = stderr.slice(at);
  const lufs = num(/I:\s+(-?[\d.]+|-?inf)\s+LUFS/.exec(summary)?.[1]);
  if (lufs === null || !Number.isFinite(lufs)) return null;
  const peak = num(/Peak:\s+(-?[\d.]+|-?inf)\s+dBFS/.exec(summary)?.[1]);
  return { lufs, truePeakDb: peak !== null && Number.isFinite(peak) ? peak : null };
}

/** Measures one file with `ffmpeg` (the command). */
export async function measureLoudness(path: string, ffmpeg: string, signal?: AbortSignal): Promise<Measured | null> {
  const proc = Bun.spawn(
    [
      ffmpeg,
      ...["-hide_banner", "-nostats", "-nostdin", "-threads", "1", "-i", path],
      ...["-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"],
    ],
    { stdin: "ignore", stdout: "ignore", stderr: "pipe" },
  );
  const kill = () => proc.kill();
  signal?.addEventListener("abort", kill);
  const timer = setTimeout(kill, FILE_TIMEOUT_MS);
  try {
    const [stderr] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
    return proc.exitCode === 0 ? parseEbur128(stderr) : null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", kill);
  }
}

/**
 * Integrated loudness of an album from its tracks': the duration-weighted mean energy.
 * ponytail: not the gated R 128 measurement over the joined album (within a few tenths of a dB for real albums);
 * measure the concatenation if album mode ever sounds off.
 */
export function albumLufs(tracks: { lufs: number; durationMs: number }[]): number | null {
  const total = tracks.reduce((n, t) => n + Math.max(t.durationMs, 1), 0);
  if (tracks.length === 0) return null;
  const energy = tracks.reduce((n, t) => n + Math.max(t.durationMs, 1) * 10 ** (t.lufs / 10), 0) / total;
  return Math.round(10 * Math.log10(energy) * 100) / 100;
}

/** Sets the album loudness of an album's measured tracks, once every one of them is measured (else null). */
export async function albumLoudness(tx: Tx, albumId: string) {
  const rows = await tx
    .select({ lufs: track.loudnessLufs, durationMs: track.durationMs, rg: track.rgTrackGain })
    .from(track)
    .where(eq(track.albumId, albumId));
  const measured = rows.filter((r) => r.rg === null);
  const complete = measured.every((r) => r.lufs !== null);
  await tx
    .update(track)
    .set({ loudnessAlbumLufs: complete ? albumLufs(measured as { lufs: number; durationMs: number }[]) : null })
    .where(and(eq(track.albumId, albumId), isNull(track.rgTrackGain)));
}

/** Measures untagged tracks until the budget is used up; answers whether some are left. */
export function createLoudness(deps: { db: Db; ffmpeg?: string; budgetMs?: number; now?: () => number }) {
  const { db } = deps;
  const ffmpeg = deps.ffmpeg ?? "ffmpeg";
  const now = deps.now ?? Date.now;
  const budgetMs = deps.budgetMs ?? LOUDNESS_BUDGET_MS;
  const pending = and(
    isNull(track.rgTrackGain),
    isNull(track.rgAlbumGain),
    isNull(track.loudnessAt),
    isNull(mediaFile.missingSince),
    isNull(mediaFile.trashedAt),
  );
  const next = async () =>
    (
      await db.db
        .select({ id: track.id, path: mediaFile.path, albumId: track.albumId })
        .from(track)
        .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
        .where(pending)
        .orderBy(asc(track.albumId), asc(track.discNumber), asc(track.trackNumber), asc(mediaFile.path))
        .limit(1)
    )[0];

  async function run(signal?: AbortSignal, progress?: (done: number, total: number) => void) {
    const startedAt = now();
    const [{ n: total } = { n: 0 }] = await db.db
      .select({ n: sql<number>`count(*)::int` })
      .from(track)
      .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
      .where(pending);
    const albums = new Set<string>();
    let done = 0;
    try {
      for (let t = await next(); t; t = await next()) {
        signal?.throwIfAborted();
        const m = await measureLoudness(t.path, ffmpeg, signal);
        signal?.throwIfAborted();
        // Also stamped when it failed, so a broken file is tried again only after it changes (a new read).
        await db.db
          .update(track)
          .set({ loudnessLufs: m?.lufs ?? null, loudnessPeakDb: m?.truePeakDb ?? null, loudnessAt: new Date(now()) })
          .where(eq(track.id, t.id));
        albums.add(t.albumId);
        done++;
        progress?.(done, total);
        if (now() - startedAt >= budgetMs) break;
      }
    } finally {
      for (const a of albums) await albumLoudness(db.db, a);
    }
    return { measured: done, more: (await next()) !== undefined };
  }

  return { run };
}
