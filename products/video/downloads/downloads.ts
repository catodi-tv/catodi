// video.downloads (spec.md): asking for downloads with a preset, the shared prepared MP4 per fingerprint and its
// states, range serving of the file and its WebVTT subtitles, and the prune of what nobody fetched for 7 days.
import { createHash } from "node:crypto";
import { existsSync, rmSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { downloads as contract } from "@catodi/contract";
import type { Version } from "@catodi/files";
import { newId } from "@catodi/ids";
import { type Jobs, job as jobTable } from "@catodi/jobs";
import { defineError, kernelErrors, Problem, rangeResponse } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Events } from "@catodi/kernel/events";
import { baseCode, isUntagged } from "@catodi/lang";
import { videoOf } from "@catodi/playback-decision";
import { outputDir, type PrepareSpec } from "@catodi/transcode";
import { and, desc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Viewer } from "../catalog/index.ts";
import { catalogErrors } from "../catalog/index.ts";
import { mimeOf } from "../playback/disk.ts";
import { audioStreams, type CopyLike, isImage, ordinal, subtitleStreams } from "../playback/playback.ts";
import { sourceVideoOf } from "../playback/prepared.ts";
import { type AskedSubtitle, download, downloadFile, type PresetId } from "./schema.ts";

type Download = z.infer<typeof contract.Download>;
type Input = z.infer<typeof contract.DownloadInput>;
type Stream = Version["streams"][number];
type FileRow = typeof downloadFile.$inferSelect;
type Row = typeof download.$inferSelect;

export const PREPARE = "transcode.prepare";
export const PRUNE = "downloads.prune";
/** A prepared file nobody requested this long is deleted (spec "Cache and clean-up"). */
export const KEEP_MS = 7 * 24 * 3600_000;
/** Downloads of one person that are not ready yet. */
export const MAX_PENDING = 100;

export const downloadErrors = {
  notAllowed: defineError({
    code: "download.not-allowed",
    status: 403,
    title: "You may not download. An admin can allow it.",
  }),
  notFound: defineError({ code: "download.not-found", status: 404, title: "There is no such download." }),
  noAudio: defineError({
    code: "download.no-audio",
    status: 422,
    title: "This copy has no sound in the languages asked for.",
  }),
  tooMany: defineError({
    code: "download.too-many",
    status: 409,
    title: "100 downloads are still being prepared. Wait for some to finish, or remove some.",
  }),
  notReady: defineError({ code: "download.not-ready", status: 409, title: "This download is not ready yet." }),
};

// ponytail: a title tag naming commentary; packages/lang has no commentary rule yet (spec "Asking" 3).
const isCommentary = (s: Stream) => /comment|kommentar|commento/i.test(s.title ?? "");
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * The asked audio tracks: per language the first one that is not commentary; languages the version lacks are skipped.
 * An untagged track speaks the copy's language (`copyLang`: the library's, as the catalog counts it).
 */
export function pickAudio(v: Version, langs: string[], copyLang: string | null = null): Stream[] {
  const out: Stream[] = [];
  const spoken = (a: Stream) => baseCode(isUntagged(a.language) ? copyLang : a.language);
  for (const l of langs) {
    const s = audioStreams(v).find((a) => spoken(a) === baseCode(l) && !isCommentary(a));
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** The asked text subtitles: per language the full track, forced and SDH as the person's choice says; no images. */
export function pickSubtitles(
  v: Version,
  langs: string[],
  choice: { forced: boolean; hearingImpaired: boolean } | null,
): Stream[] {
  const out: Stream[] = [];
  for (const l of langs) {
    const of = subtitleStreams(v).filter((s) => !isImage(s) && baseCode(s.language) === baseCode(l));
    const rank = (s: Stream) =>
      (s.forced === (choice?.forced ?? false) ? 0 : 2) +
      (s.hearingImpaired === (choice?.hearingImpaired ?? false) ? 0 : 1);
    const s = of.toSorted((a, b) => rank(a) - rank(b))[0];
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** Spec "Asking" 5: audio order matters, subtitle order does not, a replaced file (size, mtime) is a new one. */
export function fingerprint(f: {
  versionId: string;
  size: number;
  mtimeMs: number;
  preset: PresetId;
  audio: number[];
  subtitles: number[];
}): string {
  const subs = f.subtitles.toSorted((a, b) => a - b);
  return createHash("sha256")
    .update(JSON.stringify([f.versionId, f.size, Math.floor(f.mtimeMs), f.preset, f.audio, subs]))
    .digest("hex");
}

/** What the contract's preset rules need of a version: lines, bitrate (else size over duration), size, duration. */
export function sourceOf(v: Version): contract.Source {
  const video = videoOf(v);
  const kbps = v.bitrateKbps ?? (v.durationMs ? Math.round((v.size * 8) / v.durationMs) : null);
  return {
    height: video?.height ?? null,
    kbps,
    bytes: v.size,
    durationMs: v.durationMs ?? null,
    everywhere: !video || plainH264(video),
  };
}

/** H.264, 8-bit SDR, progressive: a picture every offline player plays. */
const plainH264 = (video: Stream) =>
  video.codec === "h264" && (video.bitDepth ?? 8) <= 8 && (video.hdr ?? "sdr") === "sdr" && !video.interlaced;

/**
 * The video is copied when the version already fits the preset: H.264, 8-bit SDR, progressive, at most the preset's
 * lines and its bitrate (the container's, an upper bound). Everything else is encoded to H.264 at the preset.
 */
export function videoFits(v: Version, preset: Exclude<PresetId, "original">): boolean {
  const video = videoOf(v);
  const p = contract.target(preset, video?.height ?? null);
  if (!video) return true;
  return (
    plainH264(video) &&
    (video.height ?? Number.POSITIVE_INFINITY) <= p.height &&
    (v.bitrateKbps ?? Number.POSITIVE_INFINITY) <= p.videoKbps + p.audioKbps * audioStreams(v).length
  );
}

/** The `PrepareSpec` for a version, a preset and the asked audio tracks (spec "Presets"). */
export function prepareSpec(
  v: Version,
  path: string,
  preset: Exclude<PresetId, "original">,
  audio: Stream[],
): PrepareSpec {
  const video = videoOf(v);
  const p = contract.encodeTarget(preset, sourceOf(v), audio.length);
  const h = Math.min(p.height, video?.height ?? p.height);
  const w = video?.width && video.height ? even((video.width * h) / video.height) : even((h * 16) / 9);
  const hdr = video?.hdr && video.hdr !== "sdr" ? (video.hdr === "hdr10plus" ? "hdr10" : video.hdr) : undefined;
  return {
    kind: "prepare",
    source: { path },
    sourceVideo: sourceVideoOf(video),
    video: videoFits(v, preset)
      ? { copy: true }
      : {
          codec: "h264",
          width: w,
          height: even(h),
          bitrateKbps: p.videoKbps,
          tonemap: !!hdr,
          deinterlace: video?.interlaced ?? false,
        },
    audio: audio.map((a) =>
      a.codec === "aac" && (a.channels ?? 2) <= 2
        ? { track: ordinal(v, a), copy: true as const }
        : { track: ordinal(v, a), codec: "aac" as const, channels: 2, bitrateKbps: p.audioKbps },
    ),
    container: "mp4",
  };
}

/** Who asks: resolved by the route (core.identity, core.access, video.catalog, core.profiles). */
export type Caller = { personId: string; profileId: string | null; viewer: Viewer; canDownload: boolean };

export type DownloadsDeps = {
  db: Db;
  events: Pick<Events, "emit">;
  jobs: Pick<Jobs, "enqueue" | "cancel" | "row">;
  catalog: { copies(v: Viewer, itemId: string): Promise<CopyLike[]> };
  state: {
    defaults(
      profileId: string,
      itemId: string,
      copies: CopyLike[],
      copyId?: string,
    ): Promise<{ copyId: string; subtitle: { forced: boolean; hearingImpaired: boolean } | null }>;
  };
  version(id: string): Promise<Version | undefined>;
  /** A library's language: what an untagged audio track speaks, as the catalog counts it. */
  libraryLanguage(id: string): Promise<string | null>;
  /** video.playback's handle: the file on disk, the cache size, extracted subtitles. */
  playback: {
    path(v: Version): Promise<string>;
    cacheBytes(): number;
    /** Throws `playback.no-space` when the disk is too full for another conversion, unused segments deleted first. */
    requireSpace(): Promise<void>;
    subtitleFiles(v: Version): Promise<Map<number, string> | null>;
  };
  cache: string;
  now?: () => number;
};

export function createDownloads(deps: DownloadsDeps) {
  const { db, jobs } = deps;
  const d = db.db;
  const now = deps.now ?? Date.now;

  /** A file row brought up to date with its job (and the subtitles it waits for); writes only on a change. */
  async function refresh(f: FileRow): Promise<FileRow> {
    if (f.state === "ready" || f.state === "failed" || !f.jobId) return f;
    const job = await jobs.row(f.jobId);
    let next: Partial<FileRow> = {};
    if (!job || job.state === "failed" || job.state === "cancelled")
      next = { state: "failed", error: "prepare-failed" };
    else if (job.state === "running") next = { state: "preparing" };
    else if (job.state === "queued") next = { state: job.attempt > 0 ? "preparing" : "queued" };
    else {
      const path = join(outputDir(deps.cache, job.id, job.attempt), "prepared.mp4");
      if (!existsSync(path)) next = { state: "failed", error: "prepare-failed" };
      else if (await subtitlesReady(f)) {
        next = { state: "ready", attempt: job.attempt, bytes: statSync(path).size, readyAt: new Date(now()) };
      } else next = { state: "preparing" };
    }
    if (Object.entries(next).every(([k, v]) => f[k as keyof FileRow] === v)) return f;
    const [r] = await d.update(downloadFile).set(next).where(eq(downloadFile.fingerprint, f.fingerprint)).returning();
    return r ?? f;
  }

  /** Every subtitle some download of this file asked for is extracted (asked tracks are part of the fingerprint). */
  async function subtitlesReady(f: FileRow): Promise<boolean> {
    const [one] = await d.select().from(download).where(eq(download.fileId, f.fingerprint)).limit(1);
    if (!one?.subtitles.length) return true;
    const v = await deps.version(f.versionId);
    const files = v ? await deps.playback.subtitleFiles(v).catch(() => null) : null;
    return !!files && one.subtitles.every((s) => files.has(s.index));
  }

  async function queuePosition(jobId: string): Promise<number> {
    const job = await jobs.row(jobId);
    if (job?.state !== "queued") return 1;
    const [r] = await d
      .select({ n: sql<number>`count(*)::int` })
      .from(jobTable)
      .where(
        and(
          eq(jobTable.kind, PREPARE),
          eq(jobTable.state, "queued"),
          sql`(${jobTable.runAt}, ${jobTable.id}) < (${job.runAt.toISOString()}::timestamptz, ${job.id})`,
        ),
      );
    return (r?.n ?? 0) + 1;
  }

  async function view(r: Row, f: FileRow | null, v: Version | undefined): Promise<Download> {
    const base = `/api/v1/downloads/${r.id}`;
    const state = f?.state ?? "ready";
    const job = f?.jobId && state === "preparing" ? await jobs.row(f.jobId) : null;
    const p = job?.progress;
    const libLang = v ? await deps.libraryLanguage(v.libraryId) : null;
    const spoken = (l: string | null | undefined) => (isUntagged(l) ? libLang : (l ?? null));
    const audio = r.audio.length
      ? r.audio.map((i, n) => ({ lang: spoken(v?.streams.find((s) => s.index === i)?.language), default: n === 0 }))
      : (v ? audioStreams(v) : []).map((s, n) => ({ lang: spoken(s.language), default: s.default || n === 0 }));
    let file: Download["file"] = null;
    if (state === "ready") {
      if (f)
        file = {
          url: `${base}/file`,
          bytes: f.bytes ?? 0,
          etag: etagOf(f.bytes ?? 0, f.readyAt?.getTime() ?? 0),
          container: "mp4",
        };
      else if (v) file = { url: `${base}/file`, bytes: v.size, etag: "", container: v.container ?? "mp4" };
    }
    if (file && !f && v) {
      const st = await deps.playback
        .path(v)
        .then((pth) => stat(pth))
        .catch(() => null);
      file.etag = etagOf(st?.size ?? v.size, st?.mtimeMs ?? 0);
    }
    return {
      id: r.id,
      itemId: r.itemId,
      copyId: r.copyId,
      versionId: r.versionId,
      preset: r.preset,
      state,
      progress: p && p.total > 0 ? Math.min(1, p.done / p.total) : state === "preparing" ? 0 : null,
      queuePosition: state === "queued" && f?.jobId ? await queuePosition(f.jobId) : null,
      error: f?.state === "failed" ? (f.error ?? "prepare-failed") : null,
      file,
      audio,
      subtitles: r.subtitles.map((s, n) => ({ lang: s.lang, forced: s.forced, url: `${base}/subtitles/${n}.vtt` })),
      estimateBytes: f?.estimate ?? null,
      createdAt: r.createdAt.toISOString(),
      expiresAt: f ? new Date(r.lastAccessAt.getTime() + KEEP_MS).toISOString() : null,
    };
  }

  async function fileOf(r: Row): Promise<FileRow | null> {
    if (!r.fileId) return null;
    const [f] = await d.select().from(downloadFile).where(eq(downloadFile.fingerprint, r.fileId));
    return f ? refresh(f) : null;
  }

  async function own(personId: string, dl: string): Promise<Row> {
    const [r] = await d
      .select()
      .from(download)
      .where(and(eq(download.id, dl), eq(download.personId, personId)));
    if (!r) throw new Problem(downloadErrors.notFound);
    return r;
  }

  /** Owner, flag and visibility again on every file request (spec "Files"): anything missing is 404. */
  async function checked(c: Caller, dl: string): Promise<{ r: Row; v: Version }> {
    if (!c.canDownload) throw new Problem(downloadErrors.notFound);
    const r = await own(c.personId, dl);
    await deps.catalog.copies(c.viewer, r.itemId).catch(() => {
      throw new Problem(downloadErrors.notFound);
    });
    const v = await deps.version(r.versionId);
    if (!v) throw new Problem(downloadErrors.notFound);
    return { r, v };
  }

  /** Deletes prepared files no download holds any more: their job is cancelled, their folder removed. */
  async function dropOrphans(): Promise<number> {
    const orphans = await d
      .select()
      .from(downloadFile)
      .where(sql`not exists (select 1 from download where download.file_id = ${downloadFile.fingerprint})`);
    for (const f of orphans) {
      await d.delete(downloadFile).where(eq(downloadFile.fingerprint, f.fingerprint));
      if (!f.jobId) continue;
      await jobs.cancel(f.jobId).catch(() => false);
      rmSync(join(deps.cache, "jobs", f.jobId), { recursive: true, force: true });
    }
    return orphans.length;
  }

  async function emitChanged(rows: Pick<Row, "id" | "personId">[]) {
    if (!rows.length) return;
    await d.transaction(async (tx) => {
      for (const r of rows)
        await deps.events.emit(tx, { type: "download.changed", subject: r.id, audience: r.personId, data: {} });
    });
  }

  /** The copy and version an ask downloads for an item (spec "Asking" 1-2), and the person's subtitle choice. */
  async function versionFor(c: Caller, itemId: string, copyId?: string) {
    const copies = await deps.catalog.copies(c.viewer, itemId);
    const defaults = c.profileId
      ? await deps.state.defaults(c.profileId, itemId, copies, copyId)
      : { copyId: copyId ?? "", subtitle: null };
    const copy = copies.find((x) => x.id === (copyId ?? defaults.copyId)) ?? (copyId ? undefined : copies[0]);
    const v = copy?.versions.find((x) => !x.missingSince);
    if (!copy || !v) throw new Problem(catalogErrors.notFound);
    return { copy, v, defaults };
  }

  /** One item of an ask: the download row (new, or the person's existing one), with its file queued when needed. */
  async function askOne(c: Caller, itemId: string, input: Input): Promise<Row> {
    const { copy, v, defaults } = await versionFor(c, itemId, input.copyId);
    const original = input.preset === "original";
    const audio = original ? [] : pickAudio(v, input.audio, copy.audioLanguage);
    if (!original && !audio.length) throw new Problem(downloadErrors.noAudio);
    const subs = pickSubtitles(v, input.subtitles, defaults.subtitle);
    const path = await deps.playback.path(v).catch(() => null);
    const st = path ? await stat(path) : null;
    const fp = fingerprint({
      versionId: v.id,
      size: st?.size ?? v.size,
      mtimeMs: st?.mtimeMs ?? 0,
      preset: input.preset,
      audio: audio.map((a) => a.index),
      subtitles: subs.map((s) => s.index),
    });
    // Queues the extraction now, so the WebVTT files are there when the MP4 is.
    if (subs.length) await deps.playback.subtitleFiles(v).catch(() => null);

    let fileId: string | null = null;
    if (input.preset !== "original") {
      const preset = input.preset;
      fileId = fp;
      const [f] = await d.select().from(downloadFile).where(eq(downloadFile.fingerprint, fp));
      if (!f || f.state === "failed") {
        const estimate = contract.estimateBytes(preset, sourceOf(v), audio.length) ?? 0;
        const error =
          !path || !st
            ? ("source-missing" as const)
            : estimate > deps.playback.cacheBytes() / 2
              ? ("too-large" as const)
              : null;
        const spec = path ? prepareSpec(v, path, preset, audio) : null;
        if (spec && !error) await deps.playback.requireSpace();
        const job = error || !spec ? null : await jobs.enqueue(PREPARE, spec, { dedupeKey: fp });
        const values = {
          versionId: v.id,
          preset,
          spec: spec ?? {},
          jobId: job?.id ?? null,
          state: error ? ("failed" as const) : ("queued" as const),
          error,
          attempt: null,
          bytes: null,
          estimate,
          readyAt: null,
        };
        await d
          .insert(downloadFile)
          .values({ fingerprint: fp, createdAt: new Date(now()), ...values })
          .onConflictDoUpdate({ target: downloadFile.fingerprint, set: values });
      }
    }
    const [mine] = await d
      .select()
      .from(download)
      .where(and(eq(download.personId, c.personId), eq(download.fingerprint, fp)));
    if (mine) return mine;
    const asked: AskedSubtitle[] = subs.map((s) => ({ index: s.index, lang: s.language, forced: s.forced }));
    const [r] = await d
      .insert(download)
      .values({
        id: newId("dl", now()),
        personId: c.personId,
        itemId,
        copyId: copy.id,
        versionId: v.id,
        preset: input.preset,
        audio: audio.map((a) => a.index),
        subtitles: asked,
        fingerprint: fp,
        fileId,
        createdAt: new Date(now()),
        lastAccessAt: new Date(now()),
      })
      .onConflictDoNothing()
      .returning();
    if (r) return r;
    // Two asks at once: the other one's row.
    const [other] = await d
      .select()
      .from(download)
      .where(and(eq(download.personId, c.personId), eq(download.fingerprint, fp)));
    if (!other) throw new Problem(downloadErrors.notFound);
    return other;
  }

  return {
    /** POST /api/v1/downloads */
    async create(c: Caller, input: Input): Promise<Download[]> {
      if (!c.canDownload) throw new Problem(downloadErrors.notAllowed);
      if (input.copyId && input.items.length > 1)
        throw new Problem(kernelErrors.invalidInput, { issues: [{ path: "copyId", message: "one item only" }] });
      const [{ n } = { n: 0 }] = await d
        .select({ n: sql<number>`count(*)::int` })
        .from(download)
        .innerJoin(downloadFile, eq(downloadFile.fingerprint, download.fileId))
        .where(and(eq(download.personId, c.personId), ne(downloadFile.state, "ready")));
      if (n + input.items.length > MAX_PENDING) throw new Problem(downloadErrors.tooMany);
      const rows: Row[] = [];
      for (const it of [...new Set(input.items)]) rows.push(await askOne(c, it, input));
      await emitChanged(rows);
      return Promise.all(rows.map(async (r) => view(r, await fileOf(r), await deps.version(r.versionId))));
    },

    /**
     * GET /api/v1/downloads/options: the presets that make sense for the items (for at least one of them), in the
     * contract's order, each with its estimated size over all of them (one audio track; null when one is unknown), and
     * the languages of the text subtitles a download can take (images never: `pickSubtitles`).
     */
    async options(
      c: Caller,
      items: string[],
      copyId?: string,
    ): Promise<{ options: { preset: PresetId; bytes: number | null }[]; subtitles: string[] }> {
      if (!c.canDownload) throw new Problem(downloadErrors.notAllowed);
      if (copyId && new Set(items).size > 1)
        throw new Problem(kernelErrors.invalidInput, { issues: [{ path: "copyId", message: "one item only" }] });
      const versions: Version[] = [];
      for (const it of new Set(items)) versions.push((await versionFor(c, it, copyId)).v);
      const sources = versions.map(sourceOf);
      const options = contract.PresetId.options
        .filter((p) => sources.some((s) => contract.offered(p, s)))
        .map((preset) => {
          const each = sources.map((s) => contract.estimateBytes(preset, s, 1));
          return {
            preset,
            bytes: each.some((b) => b === null) ? null : each.reduce<number>((n, b) => n + (b ?? 0), 0),
          };
        });
      const subtitles = new Set(
        versions.flatMap((v) =>
          subtitleStreams(v).flatMap((s) => {
            const l = isImage(s) ? null : baseCode(s.language);
            return l ? [l] : [];
          }),
        ),
      );
      return { options, subtitles: [...subtitles] };
    },

    /** GET /api/v1/downloads */
    async list(c: Pick<Caller, "personId">, itemId?: string): Promise<Download[]> {
      const rows = await d
        .select()
        .from(download)
        .where(and(eq(download.personId, c.personId), itemId ? eq(download.itemId, itemId) : undefined))
        .orderBy(desc(download.id));
      return Promise.all(rows.map(async (r) => view(r, await fileOf(r), await deps.version(r.versionId))));
    },

    /** GET /api/v1/downloads/{dl} */
    async get(c: Pick<Caller, "personId">, dl: string): Promise<Download> {
      const r = await own(c.personId, dl);
      return view(r, await fileOf(r), await deps.version(r.versionId));
    },

    /** GET …/file: RFC 9110 ranges with a strong ETag and If-Range; moves `lastAccessAt`. */
    async file(c: Caller, dl: string, headers: { range?: string; ifRange?: string }): Promise<Response> {
      const { r, v } = await checked(c, dl);
      const f = await fileOf(r);
      if (f && f.state !== "ready") throw new Problem(downloadErrors.notReady);
      let path: string;
      if (f) {
        path = join(outputDir(deps.cache, f.jobId ?? "", f.attempt ?? 0), "prepared.mp4");
        if (!existsSync(path)) throw new Problem(downloadErrors.notFound);
      } else
        path = await deps.playback.path(v).catch(() => {
          throw new Problem(downloadErrors.notFound);
        });
      const st = await stat(path);
      const etag = f ? etagOf(f.bytes ?? st.size, f.readyAt?.getTime() ?? 0) : etagOf(st.size, st.mtimeMs);
      await d
        .update(download)
        .set({ lastAccessAt: new Date(now()) })
        .where(eq(download.id, r.id));
      // If-Range with another validator: the file changed, so the whole new one (RFC 9110 §13.1.5).
      const range = headers.ifRange && headers.ifRange !== etag ? undefined : headers.range;
      const res = await rangeResponse(path, range, f ? "video/mp4" : mimeOf(v.container));
      res.headers.set("ETag", etag);
      return res;
    },

    /** GET …/subtitles/{n}.vtt: the n-th asked subtitle (0-based). */
    async subtitle(c: Caller, dl: string, n: number): Promise<Response> {
      const { r, v } = await checked(c, dl);
      const asked = r.subtitles[n];
      if (!asked) throw new Problem(downloadErrors.notFound);
      const f = await fileOf(r);
      if (f && f.state !== "ready") throw new Problem(downloadErrors.notReady);
      const files = await deps.playback.subtitleFiles(v).catch(() => null);
      const path = files?.get(asked.index);
      if (!path || !existsSync(path)) throw new Problem(downloadErrors.notReady);
      await d
        .update(download)
        .set({ lastAccessAt: new Date(now()) })
        .where(eq(download.id, r.id));
      return new Response(Bun.file(path), { headers: { "Content-Type": "text/vtt; charset=utf-8" } });
    },

    /** DELETE …: the row goes; the prepared file once nobody holds it. */
    async remove(c: Pick<Caller, "personId">, dl: string) {
      const r = await own(c.personId, dl);
      await d.delete(download).where(eq(download.id, r.id));
      await dropOrphans();
    },

    /** A `transcode.prepare` or `transcode.subtitles` job changed: refresh the files it concerns, tell their owners. */
    async jobChanged(jobId: string) {
      const job = await jobs.row(jobId);
      if (!job) return;
      let files: FileRow[] = [];
      if (job.kind === PREPARE) files = await d.select().from(downloadFile).where(eq(downloadFile.jobId, jobId));
      else if (job.kind === "transcode.subtitles" && job.dedupeKey)
        files = await d
          .select()
          .from(downloadFile)
          .where(and(eq(downloadFile.versionId, job.dedupeKey), eq(downloadFile.state, "preparing")));
      if (!files.length) return;
      for (const f of files) await refresh(f);
      const owners = await d
        .select({ id: download.id, personId: download.personId })
        .from(download)
        .where(
          inArray(
            download.fileId,
            files.map((f) => f.fingerprint),
          ),
        );
      await emitChanged(owners);
    },

    /** The jobs whose folders hold prepared files: the cache LRU keeps them (`playback.hold`). */
    async held(): Promise<string[]> {
      const rows = await d
        .select({ jobId: downloadFile.jobId })
        .from(downloadFile)
        .where(isNotNull(downloadFile.jobId));
      return rows.flatMap((r) => r.jobId ?? []);
    },

    /** Daily: downloads of prepared files not requested for 7 days, then the files nobody holds. */
    async prune(): Promise<{ downloads: number; files: number }> {
      const gone = await d
        .delete(download)
        .where(and(isNotNull(download.fileId), lt(download.lastAccessAt, new Date(now() - KEEP_MS))))
        .returning({ id: download.id });
      return { downloads: gone.length, files: await dropOrphans() };
    },
  };
}

/** A strong validator from the file's size and modification time. */
export const etagOf = (size: number, mtimeMs: number) => `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;

export type Downloads = ReturnType<typeof createDownloads>;
