// Podcasts (spec.md): subscribe by feed per profile, episodes stored on the data volume under a cap, resume points
// per profile. The server fetches everything (./fetch.ts guards every request); music.stream plays a stored episode
// through `file()`.
import { closeSync, existsSync, openSync, readSync, writeSync } from "node:fs";
import { mkdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { newId } from "@catodi/ids";
import { defineError, type Logger, Problem } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import { and, count, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { Viewer } from "../taste/sources.ts";
import { type Feed, parseFeed } from "./feed.ts";
import { createGuardedFetch, FetchError, type GuardedFetchOptions, PODCAST_FETCH } from "./fetch.ts";
import { musicEpisode, musicEpisodeProgress, musicPodcast, musicPodcastSubscription } from "./schema.ts";

export const REFRESH_JOB = "music.podcasts.refresh";
export const DOWNLOAD_JOB = "music.podcasts.download";
export const REFRESH_EVERY_MS = 6 * 3_600_000;
/** The server keeps this many of the newest episodes of each subscribed show (a few days of listening). */
export const KEEP_LATEST = 3;
const MB = 1024 * 1024;

export const podcastErrors = {
  notFound: defineError({
    code: "podcast.not-found",
    status: 404,
    title: "No such podcast or episode.",
    next: "music_podcasts",
  }),
  feed: defineError({
    code: "podcast.feed-unusable",
    status: 422,
    title: "This feed cannot be used (not a feed, not reachable, too large, or a private address).",
  }),
  explicit: defineError({
    code: "podcast.explicit",
    status: 422,
    title: "An explicit podcast is not for a kids profile.",
  }),
  off: defineError({
    code: "podcast.off",
    status: 403,
    title: "Podcasts are turned off on this server (setting podcasts.enabled).",
    next: "settings",
  }),
};

/** What a stored file is, from its first bytes (never from what the feed claims). */
export function audioOf(head: Uint8Array): { ext: string; mime: string } | null {
  const ascii = (from: number, n: number) => String.fromCharCode(...head.slice(from, from + n));
  if (ascii(0, 4) === "OggS")
    return ascii(28, 8) === "OpusHead" ? { ext: "opus", mime: "audio/ogg" } : { ext: "ogg", mime: "audio/ogg" };
  if (ascii(4, 4) === "ftyp") return { ext: "m4a", mime: "audio/mp4" };
  if (ascii(0, 3) === "ID3") return { ext: "mp3", mime: "audio/mpeg" };
  if (head[0] === 0xff && ((head[1] ?? 0) & 0xf6) === 0xf0) return { ext: "aac", mime: "audio/aac" }; // ADTS
  if (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0) return { ext: "mp3", mime: "audio/mpeg" }; // MPEG frame
  return null;
}

const IMAGE = [
  { ext: "jpg", magic: [0xff, 0xd8, 0xff] },
  { ext: "png", magic: [0x89, 0x50, 0x4e, 0x47] },
  { ext: "webp", magic: [0x52, 0x49, 0x46, 0x46] },
];

type PodcastRow = typeof musicPodcast.$inferSelect;
type EpisodeRow = typeof musicEpisode.$inferSelect;
const codeOf = (e: unknown) => (e instanceof FetchError ? e.code : ((e as { code?: string })?.code ?? "unreachable"));
const coded = (code: string) => Object.assign(new Error(code), { code });

export function createPodcasts(
  deps: {
    db: Db;
    log: Logger;
    dataDir: string;
    capMb: () => number;
    /** The setting podcasts.enabled; off: nothing is fetched or downloaded and people cannot ask for it. Default on. */
    enabled?: () => boolean;
    /** A signed cover URL of a podcast (music.stream's share key). */
    art?: (podcastId: string) => string;
    enqueue: (kind: string, payload: unknown, dedupeKey: string) => Promise<unknown>;
    now?: () => number;
  } & GuardedFetchOptions,
) {
  const d = deps.db.db;
  const log = deps.log;
  const now = deps.now ?? Date.now;
  const on = deps.enabled ?? (() => true);
  const mustBeOn = () => {
    if (!on()) throw new Problem(podcastErrors.off);
  };
  const fetchGuarded = createGuardedFetch(deps);
  const root = resolve(deps.dataDir, "podcasts");
  /** Absolute path of a stored relative one, refused when it would leave `<data>/podcasts/`. */
  const inRoot = (rel: string) => {
    const abs = resolve(deps.dataDir, rel);
    if (!abs.startsWith(root + sep)) throw new Error("path outside the podcasts folder");
    return abs;
  };

  // --- Reading ------------------------------------------------------------------------------------------------

  const kidsSafe = (v: Viewer) => (v.kids ? eq(musicEpisode.explicit, false) : undefined);

  /** A stored row whose file is gone becomes evicted, so it shows as not downloaded and Download works again. */
  async function onDisk<T extends EpisodeRow | null | undefined>(e: T): Promise<T> {
    if (e?.state !== "stored" || (e.filePath && existsSync(inRoot(e.filePath)))) return e;
    await d.update(musicEpisode).set({ state: "evicted", filePath: null }).where(eq(musicEpisode.id, e.id));
    return { ...e, state: "evicted", filePath: null };
  }

  const artOf = (p: PodcastRow) => (p.artPath && deps.art ? deps.art(p.id) : null);
  /** What an episode outside its show's page says about the show. */
  const showOf = (p: PodcastRow) => ({ podcast: p.title, author: p.author ?? p.title, artUrl: artOf(p) });

  async function toPodcast(p: PodcastRow, v: Viewer) {
    const [c] = await d
      .select({
        episodes: count(),
        unplayed: sql<number>`count(*) filter (where ${musicEpisodeProgress.completed} is not true)`.mapWith(Number),
      })
      .from(musicEpisode)
      .leftJoin(
        musicEpisodeProgress,
        and(eq(musicEpisodeProgress.episodeId, musicEpisode.id), eq(musicEpisodeProgress.profileId, v.profileId)),
      )
      .where(and(eq(musicEpisode.podcastId, p.id), kidsSafe(v)));
    return {
      id: p.id,
      title: p.title,
      author: p.author,
      description: p.description,
      hasArt: !!p.artPath,
      artUrl: artOf(p),
      feedUrl: p.feedUrl,
      lastRefreshAt: p.lastRefreshAt?.toISOString() ?? null,
      lastError: p.lastError,
      episodes: c?.episodes ?? 0,
      unplayed: c?.unplayed ?? 0,
    };
  }

  const progressOf = (r: typeof musicEpisodeProgress.$inferSelect | null) =>
    r ? { positionMs: r.positionMs, completed: r.completed, updatedAt: r.updatedAt.toISOString() } : null;

  async function toEpisode(row: EpisodeRow, progress: typeof musicEpisodeProgress.$inferSelect | null) {
    const e = await onDisk(row);
    return {
      id: e.id,
      podcastId: e.podcastId,
      title: e.title,
      description: e.description,
      publishedAt: e.publishedAt?.toISOString() ?? null,
      durationMs: e.durationMs,
      explicit: e.explicit,
      state: e.state,
      bytes: e.state === "stored" ? e.bytes : null,
      progress: progressOf(progress),
    };
  }

  /** One subscribed podcast of this profile (kids filter applied), else 404. */
  async function mine(v: Viewer, id: string): Promise<PodcastRow> {
    const [row] = await d
      .select({ p: musicPodcast })
      .from(musicPodcast)
      .innerJoin(
        musicPodcastSubscription,
        and(
          eq(musicPodcastSubscription.podcastId, musicPodcast.id),
          eq(musicPodcastSubscription.profileId, v.profileId),
        ),
      )
      .where(and(eq(musicPodcast.id, id), v.kids ? eq(musicPodcast.explicit, false) : undefined));
    if (!row) throw new Problem(podcastErrors.notFound);
    return row.p;
  }

  /** The subscription that makes an episode this profile's. */
  const subscribed = (v: Viewer) =>
    and(
      eq(musicPodcastSubscription.podcastId, musicEpisode.podcastId),
      eq(musicPodcastSubscription.profileId, v.profileId),
    );

  /** An episode of a podcast this profile subscribed to (kids filter applied), or null. */
  async function myEpisode(v: Viewer, id: string) {
    const [row] = await d
      .select({ e: musicEpisode })
      .from(musicEpisode)
      .innerJoin(musicPodcastSubscription, subscribed(v))
      .where(and(eq(musicEpisode.id, id), kidsSafe(v)));
    return onDisk(row?.e ?? null);
  }

  // --- Fetching -----------------------------------------------------------------------------------------------

  async function loadFeed(p: Pick<PodcastRow, "feedUrl" | "etag" | "lastModified">) {
    const res = await fetchGuarded(p.feedUrl, {
      maxBytes: PODCAST_FETCH.feedMaxBytes,
      timeoutMs: PODCAST_FETCH.feedTimeoutMs,
      etag: p.etag,
      lastModified: p.lastModified,
    });
    if (res.status === 304) return { unchanged: true as const };
    const feed = parseFeed(res.body.toString("utf8"));
    if (!feed) throw coded("not_a_feed");
    const header = (h: string | string[] | undefined) => (typeof h === "string" ? h.slice(0, 200) : null);
    return {
      unchanged: false as const,
      feed,
      etag: header(res.headers.etag),
      lastModified: header(res.headers["last-modified"]),
    };
  }

  async function storeCover(id: string, url: string) {
    const res = await fetchGuarded(url, {
      maxBytes: PODCAST_FETCH.coverMaxBytes,
      timeoutMs: PODCAST_FETCH.feedTimeoutMs,
    });
    // The extension from the bytes, so the file is served with the right type (and nothing else is stored).
    const image = IMAGE.find((i) => i.magic.every((b, n) => res.body[n] === b));
    if (!image) return null;
    const rel = join("podcasts", id, `cover.${image.ext}`);
    await mkdir(join(root, id), { recursive: true });
    await writeFile(inRoot(rel), res.body);
    return rel;
  }

  /** Writes what a feed said. */
  async function apply(p: PodcastRow, feed: Feed) {
    await d.transaction(async (tx) => {
      await tx
        .update(musicPodcast)
        .set({ title: feed.title, author: feed.author, description: feed.description, explicit: feed.explicit })
        .where(eq(musicPodcast.id, p.id));
      for (const e of feed.episodes) {
        const values = {
          // A show that moved host, or signs its links, names the same episodes at new addresses.
          enclosureUrl: e.enclosureUrl,
          title: e.title,
          description: e.description,
          publishedAt: e.publishedAt === null ? null : new Date(e.publishedAt),
          durationMs: e.durationMs,
          explicit: e.explicit || feed.explicit,
        };
        await tx
          .insert(musicEpisode)
          .values({ id: newId("ep", now()), podcastId: p.id, guid: e.guid, ...values })
          .onConflictDoUpdate({ target: [musicEpisode.podcastId, musicEpisode.guid], set: values });
      }
    });
  }

  async function requestDownload(episodeId: string) {
    await d
      .update(musicEpisode)
      .set({ state: "queued" })
      .where(and(eq(musicEpisode.id, episodeId), inArray(musicEpisode.state, ["remote", "failed", "evicted"])));
    await deps.enqueue(DOWNLOAD_JOB, { episodeId }, episodeId);
  }

  /** The server keeps the latest episodes of every subscribed show on its own (no listener asks for it): queues the
   *  newest KEEP_LATEST that were never fetched. One that was evicted for space stays gone until someone plays it. */
  async function keepLatest(podcastId: string) {
    const newest = await d
      .select({ id: musicEpisode.id, state: musicEpisode.state })
      .from(musicEpisode)
      .where(eq(musicEpisode.podcastId, podcastId))
      .orderBy(sql`${musicEpisode.publishedAt} desc nulls last`, desc(musicEpisode.id))
      .limit(KEEP_LATEST);
    for (const e of newest) if (e.state === "remote") await requestDownload(e.id);
  }

  /** Fetches one feed now; the latest episodes are queued when they are new. Never throws: the error is stored. */
  async function refresh(id: string) {
    if (!on()) return;
    const [p] = await d.select().from(musicPodcast).where(eq(musicPodcast.id, id));
    if (!p) return;
    try {
      const got = await loadFeed(p);
      let artPath = p.artPath;
      if (!got.unchanged) {
        await apply(p, got.feed);
        if (!artPath && got.feed.imageUrl) artPath = await storeCover(p.id, got.feed.imageUrl).catch(() => null);
        await keepLatest(p.id);
      }
      await d
        .update(musicPodcast)
        .set({
          lastRefreshAt: new Date(now()),
          lastError: null,
          artPath,
          ...(got.unchanged ? {} : { etag: got.etag, lastModified: got.lastModified }),
        })
        .where(eq(musicPodcast.id, p.id));
    } catch (e) {
      const code = codeOf(e);
      // The ID only: a feed URL may name a person (a private feed).
      log("warn", "podcast refresh failed", { podcastId: p.id, code });
      await d
        .update(musicPodcast)
        .set({ lastRefreshAt: new Date(now()), lastError: code })
        .where(eq(musicPodcast.id, p.id));
    }
  }

  async function download(episodeId: string, signal?: AbortSignal) {
    if (!on()) return;
    const [row] = await d.select().from(musicEpisode).where(eq(musicEpisode.id, episodeId));
    const e = await onDisk(row);
    if (!e || e.state === "stored") return;
    const set = (v: Partial<EpisodeRow>) => d.update(musicEpisode).set(v).where(eq(musicEpisode.id, e.id));
    // Claim the row: a second download of the same episode (the job and a play) would write the same `.part`.
    const claimed = await d
      .update(musicEpisode)
      .set({ state: "downloading" })
      .where(and(eq(musicEpisode.id, e.id), notInArray(musicEpisode.state, ["downloading", "stored"])))
      .returning({ id: musicEpisode.id });
    if (!claimed.length) return;
    const part = inRoot(join("podcasts", e.podcastId, `${e.id}.part`));
    await mkdir(join(root, e.podcastId), { recursive: true });
    const fd = openSync(part, "w");
    try {
      await fetchGuarded(
        e.enclosureUrl,
        { maxBytes: PODCAST_FETCH.enclosureMaxBytes, timeoutMs: PODCAST_FETCH.enclosureTimeoutMs, signal },
        (chunk) => writeSync(fd, chunk),
      ).finally(() => closeSync(fd));
      const head = new Uint8Array(64);
      const rfd = openSync(part, "r");
      readSync(rfd, head, 0, 64, 0);
      closeSync(rfd);
      const audio = audioOf(head);
      if (!audio) throw coded("not_audio");
      const rel = join("podcasts", e.podcastId, `${e.id}.${audio.ext}`);
      await rename(part, inRoot(rel));
      // The last subscriber left while it downloaded: the row is gone, so is the file (nothing outside the cap).
      const [still] = await d.select({ id: musicEpisode.id }).from(musicEpisode).where(eq(musicEpisode.id, e.id));
      if (!still) {
        await rm(inRoot(join("podcasts", e.podcastId)), { recursive: true, force: true });
        return;
      }
      await set({ state: "stored", filePath: rel, bytes: (await stat(inRoot(rel))).size, storedAt: new Date(now()) });
      await evict(e.id);
    } catch (err) {
      await unlink(part).catch(() => {});
      log("warn", "podcast download failed", { episodeId: e.id, code: codeOf(err) });
      await set({ state: "failed" }).catch(() => {});
    }
  }

  /** Over the cap: the oldest played episodes go first, then the oldest untouched; one in progress and `keep` never. */
  async function evict(keep?: string) {
    const cap = deps.capMb() * MB;
    const stored = await d.select().from(musicEpisode).where(eq(musicEpisode.state, "stored"));
    let used = stored.reduce((s, e) => s + (e.bytes ?? 0), 0);
    if (used <= cap) return;
    const progress = stored.length
      ? await d
          .select()
          .from(musicEpisodeProgress)
          .where(
            inArray(
              musicEpisodeProgress.episodeId,
              stored.map((e) => e.id),
            ),
          )
      : [];
    const inProgress = new Set(progress.filter((p) => !p.completed && p.positionMs > 0).map((p) => p.episodeId));
    const played = new Set(progress.filter((p) => p.completed).map((p) => p.episodeId));
    const t = (x: Date | null) => x?.getTime() ?? 0;
    const candidates = stored
      .filter((e) => e.id !== keep && !inProgress.has(e.id))
      .sort((a, b) => {
        const pa = played.has(a.id) ? 0 : 1;
        const pb = played.has(b.id) ? 0 : 1;
        return pa - pb || (pa === 0 ? t(a.storedAt) - t(b.storedAt) : t(a.publishedAt) - t(b.publishedAt));
      });
    for (const e of candidates) {
      if (used <= cap) break;
      if (e.filePath) await unlink(inRoot(e.filePath)).catch(() => {});
      await d.update(musicEpisode).set({ state: "evicted", filePath: null }).where(eq(musicEpisode.id, e.id));
      used -= e.bytes ?? 0;
    }
    if (used > cap)
      log("warn", "podcast storage over the cap: the rest is in progress", { usedMb: Math.round(used / MB) });
  }

  async function refreshAll(signal?: AbortSignal) {
    const ids = await d.selectDistinct({ id: musicPodcastSubscription.podcastId }).from(musicPodcastSubscription);
    for (const { id } of ids) {
      if (signal?.aborted) return;
      await refresh(id);
    }
    // A cap lowered by the admin takes effect here too, not only when the next episode arrives.
    await evict();
  }

  // --- What people do -----------------------------------------------------------------------------------------

  return {
    refresh,
    refreshAll,
    download,
    evict,

    /** At start: a download the last run left behind (the server stopped mid-way) fails, so it can be claimed again. */
    async recover() {
      await d.update(musicEpisode).set({ state: "failed" }).where(eq(musicEpisode.state, "downloading"));
    },

    async list(v: Viewer) {
      const rows = await d
        .select({ p: musicPodcast })
        .from(musicPodcast)
        .innerJoin(
          musicPodcastSubscription,
          and(
            eq(musicPodcastSubscription.podcastId, musicPodcast.id),
            eq(musicPodcastSubscription.profileId, v.profileId),
          ),
        )
        .where(v.kids ? eq(musicPodcast.explicit, false) : undefined)
        .orderBy(musicPodcast.title);
      return Promise.all(rows.map((r) => toPodcast(r.p, v)));
    },

    async get(v: Viewer, id: string) {
      return toPodcast(await mine(v, id), v);
    },

    async subscribe(v: Viewer, raw: string) {
      mustBeOn();
      let feedUrl: string;
      try {
        feedUrl = new URL(raw).toString();
      } catch {
        throw new Problem(podcastErrors.feed, { reason: "bad_url" });
      }
      let [p] = await d.select().from(musicPodcast).where(eq(musicPodcast.feedUrl, feedUrl));
      if (!p) {
        let got: Awaited<ReturnType<typeof loadFeed>>;
        try {
          got = await loadFeed({ feedUrl, etag: null, lastModified: null });
        } catch (e) {
          throw new Problem(podcastErrors.feed, { reason: codeOf(e) });
        }
        if (got.unchanged) throw new Problem(podcastErrors.feed, { reason: "not_a_feed" });
        if (got.feed.explicit && v.kids) throw new Problem(podcastErrors.explicit);
        const id = newId("pc", now());
        // Two people adding the same feed at once: the second keeps the first one's row.
        await d
          .insert(musicPodcast)
          .values({
            id,
            feedUrl,
            title: got.feed.title,
            explicit: got.feed.explicit,
            etag: got.etag,
            lastModified: got.lastModified,
            lastRefreshAt: new Date(now()),
            createdAt: new Date(now()),
          })
          .onConflictDoNothing();
        [p] = await d.select().from(musicPodcast).where(eq(musicPodcast.feedUrl, feedUrl));
        if (p?.id === id) {
          await apply(p, got.feed);
          const art = got.feed.imageUrl ? await storeCover(id, got.feed.imageUrl).catch(() => null) : null;
          if (art) await d.update(musicPodcast).set({ artPath: art }).where(eq(musicPodcast.id, id));
          await keepLatest(id);
          [p] = await d.select().from(musicPodcast).where(eq(musicPodcast.id, id));
        }
      }
      if (!p) throw new Problem(podcastErrors.notFound);
      if (p.explicit && v.kids) throw new Problem(podcastErrors.explicit);
      await d
        .insert(musicPodcastSubscription)
        .values({ profileId: v.profileId, podcastId: p.id, createdAt: new Date(now()) })
        .onConflictDoNothing();
      return toPodcast(p, v);
    },

    async unsubscribe(v: Viewer, id: string) {
      await mine(v, id);
      await d
        .delete(musicPodcastSubscription)
        .where(and(eq(musicPodcastSubscription.profileId, v.profileId), eq(musicPodcastSubscription.podcastId, id)));
      // The last one out: the feed, its episodes and their files go.
      const [left] = await d
        .select()
        .from(musicPodcastSubscription)
        .where(eq(musicPodcastSubscription.podcastId, id))
        .limit(1);
      if (!left) {
        await d.delete(musicPodcast).where(eq(musicPodcast.id, id));
        await rm(inRoot(join("podcasts", id)), { recursive: true, force: true });
      }
    },

    async refreshOne(v: Viewer, id: string) {
      mustBeOn();
      await mine(v, id);
      await deps.enqueue(REFRESH_JOB, { podcastId: id }, id);
    },

    async episodes(v: Viewer, id: string, q: { cursor?: string; limit: number; unplayed?: boolean }) {
      await mine(v, id);
      const from = Number(q.cursor ?? 0) || 0;
      const rows = await d
        .select({ e: musicEpisode, pr: musicEpisodeProgress })
        .from(musicEpisode)
        .leftJoin(
          musicEpisodeProgress,
          and(eq(musicEpisodeProgress.episodeId, musicEpisode.id), eq(musicEpisodeProgress.profileId, v.profileId)),
        )
        .where(
          and(
            eq(musicEpisode.podcastId, id),
            kidsSafe(v),
            q.unplayed ? sql`${musicEpisodeProgress.completed} is not true` : undefined,
          ),
        )
        .orderBy(sql`${musicEpisode.publishedAt} desc nulls last`, desc(musicEpisode.id))
        .limit(q.limit + 1)
        .offset(from);
      return {
        items: await Promise.all(rows.slice(0, q.limit).map((r) => toEpisode(r.e, r.pr))),
        nextCursor: rows.length > q.limit ? String(from + q.limit) : null,
      };
    },

    /** Every show in one list: the unfinished episodes the profile started, last heard first, then the unplayed ones
     *  by date, newest first. */
    async latest(v: Viewer, q: { cursor?: string; limit: number }) {
      const from = Number(q.cursor ?? 0) || 0;
      const rows = await d
        .select({ e: musicEpisode, pr: musicEpisodeProgress, p: musicPodcast })
        .from(musicEpisode)
        .innerJoin(musicPodcast, eq(musicPodcast.id, musicEpisode.podcastId))
        .innerJoin(musicPodcastSubscription, subscribed(v))
        .leftJoin(
          musicEpisodeProgress,
          and(eq(musicEpisodeProgress.episodeId, musicEpisode.id), eq(musicEpisodeProgress.profileId, v.profileId)),
        )
        .where(and(kidsSafe(v), sql`${musicEpisodeProgress.completed} is not true`))
        .orderBy(
          sql`case when ${musicEpisodeProgress.positionMs} > 0 then ${musicEpisodeProgress.updatedAt} end desc nulls last`,
          sql`${musicEpisode.publishedAt} desc nulls last`,
          desc(musicEpisode.id),
        )
        .limit(q.limit + 1)
        .offset(from);
      return {
        items: await Promise.all(
          rows.slice(0, q.limit).map(async (r) => ({ ...(await toEpisode(r.e, r.pr)), ...showOf(r.p) })),
        ),
        nextCursor: rows.length > q.limit ? String(from + q.limit) : null,
      };
    },

    /** Episodes of the profile's shows as queue items, stored or not (a play fetches a missing one). */
    async lookup(v: Viewer, ids: string[]) {
      const rows = await d
        .select({ e: musicEpisode, p: musicPodcast })
        .from(musicEpisode)
        .innerJoin(musicPodcast, eq(musicPodcast.id, musicEpisode.podcastId))
        .innerJoin(musicPodcastSubscription, subscribed(v))
        .where(and(inArray(musicEpisode.id, ids), kidsSafe(v)));
      return rows.map(({ e, p }) => ({
        id: e.id,
        podcastId: p.id,
        title: e.title,
        durationMs: e.durationMs ?? 0,
        explicit: e.explicit,
        ...showOf(p),
      }));
    },

    async progress(v: Viewer, id: string) {
      if (!(await myEpisode(v, id))) throw new Problem(podcastErrors.notFound);
      const [row] = await d
        .select()
        .from(musicEpisodeProgress)
        .where(and(eq(musicEpisodeProgress.profileId, v.profileId), eq(musicEpisodeProgress.episodeId, id)));
      return progressOf(row ?? null) ?? { positionMs: 0, completed: false, updatedAt: null };
    },

    /** The later `updatedAt` wins: an old phone coming back online cannot move a newer place back. */
    async setProgress(v: Viewer, id: string, p: { positionMs: number; completed: boolean; updatedAt: string }) {
      if (!(await myEpisode(v, id))) throw new Problem(podcastErrors.notFound);
      // Never from the future: a phone with a wrong clock must not pin its place for ever.
      const updatedAt = new Date(Math.min(Date.parse(p.updatedAt), now()));
      const values = { positionMs: p.positionMs, completed: p.completed, updatedAt };
      await d
        .insert(musicEpisodeProgress)
        .values({ profileId: v.profileId, episodeId: id, ...values })
        .onConflictDoUpdate({
          target: [musicEpisodeProgress.profileId, musicEpisodeProgress.episodeId],
          set: values,
          setWhere: sql`${musicEpisodeProgress.updatedAt} < ${updatedAt.toISOString()}`,
        });
      const [row] = await d
        .select()
        .from(musicEpisodeProgress)
        .where(and(eq(musicEpisodeProgress.profileId, v.profileId), eq(musicEpisodeProgress.episodeId, id)));
      return progressOf(row ?? null) ?? { ...values, updatedAt: updatedAt.toISOString() };
    },

    async requestDownload(v: Viewer, id: string) {
      mustBeOn();
      const e = await myEpisode(v, id);
      if (!e) throw new Problem(podcastErrors.notFound);
      if (e.state !== "stored") await requestDownload(e.id);
    },

    /** A stored episode's file for music.stream, or null (not stored, evicted, or not this profile's). */
    async file(id: string, v?: Viewer) {
      const e = v
        ? await myEpisode(v, id)
        : await onDisk((await d.select().from(musicEpisode).where(eq(musicEpisode.id, id)))[0]);
      if (e?.state !== "stored" || !e.filePath) return null;
      const ext = e.filePath.slice(e.filePath.lastIndexOf(".") + 1);
      const mime = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", opus: "audio/ogg" }[ext];
      return {
        path: inRoot(e.filePath),
        mimeType: mime ?? "audio/mpeg",
        ext,
        durationMs: e.durationMs ?? 0,
        explicit: e.explicit,
      };
    },

    /**
     * Episodes as music.stream plays them (the shape of a track). `v` null is a signed URL's fetch (checked when it was
     * made). `fetch` downloads a missing one now, for the one episode someone pressed play on; it stays stored under
     * the cap like the newest ones.
     */
    async playable(ids: string[], v: Viewer | null, fetch: boolean) {
      const out: PlayableEpisode[] = [];
      for (const id of ids) {
        const read = async () => {
          if (v) return myEpisode(v, id);
          const [row] = await d.select().from(musicEpisode).where(eq(musicEpisode.id, id));
          return onDisk(row ?? null);
        };
        let e = await read();
        if (e && e.state !== "stored" && fetch) {
          // Another download of it (the job) may be running: wait for that one instead of fetching twice.
          for (let i = 0; e?.state === "downloading" && i < 120; i++) {
            await new Promise((r) => setTimeout(r, 500));
            e = await read();
          }
          if (e && e.state !== "stored" && e.state !== "downloading") {
            await download(e.id);
            e = await read();
          }
        }
        if (e?.state !== "stored" || !e.filePath) continue;
        const [p] = await d.select().from(musicPodcast).where(eq(musicPodcast.id, e.podcastId));
        out.push({
          id: e.id,
          podcastId: e.podcastId,
          path: inRoot(e.filePath),
          codec: e.filePath.slice(e.filePath.lastIndexOf(".") + 1),
          sampleRate: 44100,
          bitrateKbps: null,
          durationMs: e.durationMs ?? 0,
          explicit: e.explicit,
          title: e.title,
          artist: p?.author ?? p?.title ?? null,
          album: p?.title ?? null,
          // A signable share path, as for a track (stream.ts `Playable.art`): the cast signs it for the speaker.
          art: p?.artPath ? `pcart/${p.id}` : null,
        });
      }
      return out;
    },

    /** The podcast's cover file, or null. */
    async cover(id: string) {
      const [p] = await d.select({ artPath: musicPodcast.artPath }).from(musicPodcast).where(eq(musicPodcast.id, id));
      return p?.artPath ? { path: inRoot(p.artPath) } : null;
    },

    /** For admins: the cap, what is stored and how many feeds. */
    async storage() {
      const [used] = await d
        .select({ bytes: sql<number>`coalesce(sum(${musicEpisode.bytes}), 0)`.mapWith(Number), n: count() })
        .from(musicEpisode)
        .where(eq(musicEpisode.state, "stored"));
      const [feeds] = await d.select({ n: count() }).from(musicPodcast);
      return { capBytes: deps.capMb() * MB, usedBytes: used?.bytes ?? 0, episodes: used?.n ?? 0, feeds: feeds?.n ?? 0 };
    },
  };
}

/** An episode as a track (music.stream's `PlayableTrack`). */
export type PlayableEpisode = {
  id: string;
  podcastId: string;
  path: string;
  codec: string;
  sampleRate: number;
  bitrateKbps: number | null;
  durationMs: number;
  explicit: boolean;
  title: string;
  artist: string | null;
  album: string | null;
  art: string | null;
};

export type Podcasts = ReturnType<typeof createPodcasts>;
