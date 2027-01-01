// Enrichment (spec.md): a background queue that asks MusicBrainz, Wikipedia and AcoustID about what the scan found.
// It runs as the `music.enrich` job, never inside the scan, and writes only music.enrich's tables, keyed by the
// stable IDs: no ID is minted, merged or changed here, and no library table is written (the genres it learns reach the
// songs through music.scan's `fillGenres`).
import { mkdir, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { mediaFile } from "@catodi/files";
import type { Logger } from "@catodi/kernel";
import type { Db } from "@catodi/kernel/db";
import type { Tx } from "@catodi/kernel/events";
import { and, eq, inArray, lte, ne, sql } from "drizzle-orm";
import type { ReleaseType } from "../scan/mapping.ts";
import { isVarious } from "../scan/names.ts";
import { album, albumArtist, artist, track } from "../scan/schema.ts";
import {
  albumQuery,
  arr,
  artistKind,
  candidatesOf,
  creditedAs,
  type ExternalLink,
  editionOf,
  fitsArtist,
  genresOf,
  linksOf,
  mbidOf,
  obj,
  partialDate,
  phrase,
  pickAlbum,
  pickArtist,
  releaseType,
  str,
  type Wanted,
} from "./match.ts";
import {
  type Clock,
  createMusicBrainzClient,
  type Miss,
  type MusicBrainzGate,
  musicBrainzUserAgent,
  realClock,
} from "./musicbrainz.ts";
import { albumInfo, artistDiscography, artistInfo, enrichItem, trackInfo } from "./schema.ts";
import { createAcoustId, createWikipedia, fingerprint, isMiss } from "./sources.ts";

/** One run works for at most this long, then queues the rest, so scans get their turn. */
export const ENRICH_BUDGET_MS = 2 * 60_000;
const DAY = 24 * 3600_000;
/** Albums first: their artist credits tell which artist of a name is ours. Opening something sets 0. */
const PRIORITY = { album: 100, artist: 110, track: 120 } as const;
/** When something done is asked again (an artist's discography grows), and something not found. */
const REFRESH_MS = { album: 365 * DAY, artist: 30 * DAY, track: 3650 * DAY } as const;
const NONE_MS = 90 * DAY;
/** An artist people play most or follow (`weekly`): a new release shows within the week. */
const WEEKLY_MS = 7 * DAY;
/** A part could not be fetched (the biography): the item counts as done but is asked again soon. */
const SOONER_MS = 7 * DAY;
/** Opening something done asks again only when it is older than this. */
const REOPEN_MS = { artist: DAY, album: 30 * DAY } as const;
const DISCOGRAPHY_PAGES = 5;
/** A time as a parameter of raw SQL (postgres.js takes no Date there). */
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;
/** A run waits for a busy MusicBrainz itself only this long; a longer wait ends the run (the next one goes on). */
const IN_RUN_WAIT_MS = 15_000;

type Kind = keyof typeof PRIORITY;
/** An artist's Commons photo on disk. The extension only tells music.library's art it is an image; the content says
 * which kind. */
const photoPath = (dir: string, artistId: string) => join(dir, `${artistId}.jpg`);
type Artist = { id: string; name: string; mbid: string | null };
type Result = { status: "done" | "none"; sooner?: boolean } | Miss;

export type EnrichOptions = {
  db: Db;
  log: Logger;
  /** The admin switches and AcoustID's key (core.settings). */
  enabled: () => boolean;
  acoustidKey: () => string | undefined;
  /** For the User-Agent MusicBrainz asks for: a contact address (the public URL), may be empty. */
  contact: () => string;
  version: string;
  /** Tests pass a fake; never the real services. */
  fetch?: typeof fetch;
  clock?: Clock;
  baseUrls?: { musicbrainz?: string; acoustid?: string };
  /** The server's MusicBrainz gate (`serverMusicBrainzGate`); a line of its own without. */
  musicbrainzGate?: MusicBrainzGate;
  fpcalc?: string[];
  /** Where artists' Commons photos are saved (`<data>/artist-photos`); without it no photo is fetched. */
  photoDir?: string;
  budgetMs?: number;
  timeoutMs?: number;
};

export type Enrich = ReturnType<typeof createEnrich>;

export function createEnrich(opts: EnrichOptions) {
  const { db, log } = opts;
  const d = db.db;
  const clock = opts.clock ?? realClock;
  const now = clock.now;
  const at = (plus = 0) => new Date(now() + plus);
  const budgetMs = opts.budgetMs ?? ENRICH_BUDGET_MS;
  const enabled = opts.enabled;
  const acoustidOn = () => enabled() && !!opts.acoustidKey();
  const userAgent = () => musicBrainzUserAgent(opts.version, opts.contact());
  const http = { fetch: opts.fetch, clock, timeoutMs: opts.timeoutMs };
  const mb = createMusicBrainzClient({
    ...http,
    userAgent,
    enabled,
    baseUrl: opts.baseUrls?.musicbrainz,
    gate: opts.musicbrainzGate,
  });
  const wikipedia = createWikipedia({ ...http, userAgent, enabled });
  const acoustid = createAcoustId({
    ...http,
    baseUrl: opts.baseUrls?.acoustid,
    key: () => (acoustidOn() ? opts.acoustidKey() : undefined),
  });
  const fpcalc = opts.fpcalc ?? ["fpcalc"];

  // ponytail: the last run lives in memory; after a restart `lastRunAt` falls back to the newest item.
  let lastRunAt: number | null = null;
  let lastError: string | null = null;

  // ------------------------------------------------------------------------------------------------ the queue

  async function seed() {
    const t = at();
    await d.transaction(async (tx) => {
      const seedFrom = (kind: Kind, from: ReturnType<typeof sql>) =>
        tx.execute(sql`insert into enrich_item (kind, ref_id, status, priority, attempts, next_at, updated_at)
          select ${kind}, id, 'queued', ${sql.raw(String(PRIORITY[kind]))}, 0, to_timestamp(0), ${ts(t)} from (${from}) s
          on conflict do nothing`);
      await seedFrom("album", sql`select id from album`);
      // Album artists, and who performs a song that has no genre yet; featured guests, composers and producers are
      // looked up when someone opens them.
      await seedFrom(
        "artist",
        sql`select artist_id as id from album_artist union select ta.artist_id from track_artist ta
          where ta.role = 'main' and not exists (select 1 from track_genre tg where tg.track_id = ta.track_id)`,
      );
      if (acoustidOn()) await seedFrom("track", sql`select id from track where mbid is null`);
      await tx.execute(sql`update enrich_item set status = 'queued',
        priority = case kind when 'album' then ${sql.raw(String(PRIORITY.album))} when 'artist' then ${sql.raw(String(PRIORITY.artist))} else ${sql.raw(String(PRIORITY.track))} end
        where status <> 'queued' and next_at <= ${ts(t)}`);
    });
    // An edition whose primary left the library: its group picks a new one.
    const orphans = [
      ...(await d.execute(sql`select distinct release_group_mbid as rg from album_info
        where primary_album_id is not null and release_group_mbid is not null
        and primary_album_id not in (select id from album)`)),
    ] as { rg: string }[];
    for (const o of orphans) await regroup(d, o.rg);
  }

  const due = (withTracks: boolean) =>
    and(
      eq(enrichItem.status, "queued"),
      lte(enrichItem.nextAt, at()),
      withTracks ? sql`true` : ne(enrichItem.kind, "track"),
    );
  const nextDue = async () =>
    (
      await d
        .select({ kind: enrichItem.kind, refId: enrichItem.refId, attempts: enrichItem.attempts })
        .from(enrichItem)
        .where(due(acoustidOn()))
        .orderBy(enrichItem.priority, enrichItem.updatedAt, enrichItem.kind, enrichItem.refId)
        .limit(1)
    )[0];
  const finish = (kind: Kind, refId: string, set: Partial<typeof enrichItem.$inferInsert>) =>
    d
      .update(enrichItem)
      .set({ priority: PRIORITY[kind], updatedAt: at(), ...set })
      .where(and(eq(enrichItem.kind, kind), eq(enrichItem.refId, refId)));

  // ------------------------------------------------------------------------------------------------ albums

  /**
   * Names the primary edition of a release group: most tracks, then lossless, then resolution and bitrate. It stays
   * the primary once chosen, while it is in the library. Two albums with the same release ID are parts of one
   * release (discs tagged as albums), not editions of each other: they are kept out of the grouping.
   */
  async function regroup(tx: Tx, releaseGroup: string) {
    const rows = [
      ...(await tx.execute(sql`select i.album_id as id, i.primary_album_id as "primaryId",
        (i.mbid is not null and exists (select 1 from album_info o join album oa on oa.id = o.album_id
          where o.mbid = i.mbid and o.album_id <> i.album_id)) as shared
        from album_info i join album a on a.id = i.album_id
        left join (select album_id, count(*) as n, bool_and(lossless) as lossless,
            avg(coalesce(bit_depth, 16) * sample_rate) as resolution, avg(coalesce(bitrate_kbps, 0)) as bitrate
          from track group by album_id) q on q.album_id = a.id
        where i.release_group_mbid = ${releaseGroup}
        order by q.n desc nulls last, q.lossless desc nulls last, q.resolution desc nulls last,
          q.bitrate desc nulls last, a.added_at, a.id`)),
    ] as { id: string; primaryId: string | null; shared: boolean }[];
    const group = rows.filter((r) => !r.shared);
    const kept = group.find((r) => r.primaryId === r.id);
    const primary = group.length > 1 ? ((kept ?? group[0])?.id ?? null) : null;
    for (const r of rows)
      await tx
        .update(albumInfo)
        .set({ primaryAlbumId: r.shared ? null : primary })
        .where(eq(albumInfo.albumId, r.id));
  }

  /**
   * What tells an album without a release ID apart. A compilation has no album artist; when all its songs are one
   * artist's (a store files a single song of an album so), it is that artist's.
   */
  async function wanted(id: string, a: { title: string; year: number | null; isCompilation: boolean }, by: Artist[]) {
    const songs = [
      ...(await d.execute(sql`select distinct disc_number as disc, track_number as number, lower(title) as title
        from track where album_id = ${id}`)),
    ] as { disc: number; number: number | null; title: string }[];
    const last = new Map<number, number>();
    for (const s of songs) last.set(s.disc, Math.max(last.get(s.disc) ?? 0, s.number ?? 0));
    let artists = by.filter((x) => !isVarious(x.name, x.mbid ?? undefined));
    const various = a.isCompilation || artists.length === 0;
    if (!artists.length)
      artists = [
        ...(await d.execute(sql`select r.id, r.name, r.mbid from artist r where r.id in (
          select ta.artist_id from track_artist ta join track t on t.id = ta.track_id
          where t.album_id = ${id} and ta.role = 'main'
          group by ta.artist_id having count(distinct t.id) = (select count(*) from track where album_id = ${id}))`)),
      ] as Artist[];
    const want: Wanted = {
      title: a.title,
      year: a.year,
      artists: artists.map((x) => ({ name: x.name, mbid: mbidOf(x.mbid) })),
      various,
      songs: songs.map((s) => s.title),
      numbered: [...last.values()].reduce((n, x) => n + x, 0),
    };
    return { want, ids: artists.map((x) => x.id) };
  }

  /** The release group of an album without a release ID: among its artist's known ones (no call), else by a search. */
  async function findGroup(want: Wanted, artistIds: string[], signal: AbortSignal): Promise<string | null | Miss> {
    const known = artistIds.length
      ? await d.select().from(artistDiscography).where(inArray(artistDiscography.artistId, artistIds))
      : [];
    const hit = pickAlbum(
      known.map((g) => ({
        id: g.releaseGroupMbid,
        titles: [g.title],
        type: g.type as ReleaseType,
        years: g.firstDate ? [Number(g.firstDate.slice(0, 4))] : [],
        counts: [],
        by: "ours",
      })),
      want,
    );
    if (hit) return hit;
    const res = await mb.request("release", { query: albumQuery(want), limit: "100" }, signal);
    if (res.error) return res.error === "not_found" ? null : res.error;
    return pickAlbum(candidatesOf(res.data, want), want);
  }

  async function enrichAlbum(id: string, signal: AbortSignal): Promise<Result> {
    const [a] = await d
      .select({
        title: album.title,
        mbid: album.mbid,
        year: album.year,
        isCompilation: album.isCompilation,
        oldGroup: albumInfo.releaseGroupMbid,
      })
      .from(album)
      .leftJoin(albumInfo, eq(albumInfo.albumId, album.id))
      .where(eq(album.id, id));
    if (!a) return { status: "none" };
    const artists = await d
      .select({ id: artist.id, name: artist.name, mbid: artist.mbid })
      .from(albumArtist)
      .innerJoin(artist, eq(artist.id, albumArtist.artistId))
      .where(eq(albumArtist.albumId, id))
      .orderBy(albumArtist.position);
    let release = mbidOf(a.mbid);
    let group: Record<string, unknown> | null = null;
    let found: Record<string, unknown> = {};

    if (release) {
      const inc = "release-groups+labels+artist-credits+genres";
      const res = await mb.request(`release/${release}`, { inc }, signal);
      if (res.error && res.error !== "not_found") return res.error;
      found = obj(res.data);
      group = mbidOf(obj(found["release-group"]).id) ? obj(found["release-group"]) : null;
      // An ID MusicBrainz no longer knows: go on by name.
      if (!group) release = null;
    }
    if (!group) {
      const { want, ids } = await wanted(id, a, artists);
      const hit = await findGroup(want, ids, signal);
      if (isMiss(hit)) return hit;
      const res = hit ? await mb.request(`release-group/${hit}`, { inc: "artist-credits+genres" }, signal) : null;
      if (res?.error && res.error !== "not_found") return res.error;
      group = obj(res?.data);
      if (!mbidOf(group.id)) {
        // Found before and no more (a doubtful match of an older rule): its group goes too.
        const { oldGroup } = a;
        if (oldGroup)
          await d.transaction(async (tx) => {
            await tx.delete(albumInfo).where(eq(albumInfo.albumId, id));
            await regroup(tx, oldGroup);
          });
        return { status: "none" };
      }
    }

    const groupId = mbidOf(group.id) as string;
    const credit = found["artist-credit"] ?? group["artist-credit"];
    await d.transaction(async (tx) => {
      const row = {
        albumId: id,
        mbid: release,
        releaseGroupMbid: groupId,
        editionLabel: str(found.disambiguation) ?? editionOf(a.title).label,
        type: releaseType(group["primary-type"], group["secondary-types"]),
        date: partialDate(found.date),
        originalDate: partialDate(group["first-release-date"]),
        recordLabel: str(obj(obj(arr(found["label-info"])[0]).label).name),
        genres: genresOf(group),
        fetchedAt: at(),
      };
      const { albumId: _, ...set } = row;
      await tx.insert(albumInfo).values(row).onConflictDoUpdate({ target: albumInfo.albumId, set });
      // Which artist of that name is ours: said by the release, so the artist needs no search by name.
      for (const x of artists) {
        const mbid = mbidOf(x.mbid) ? null : creditedAs(credit, x.name);
        if (mbid) await tx.insert(artistInfo).values({ artistId: x.id, mbid }).onConflictDoNothing();
      }
      if (a.oldGroup && a.oldGroup !== groupId) await regroup(tx, a.oldGroup);
      await regroup(tx, groupId);
    });
    return { status: "done" };
  }

  // ------------------------------------------------------------------------------------------------ artists

  async function enrichArtist(id: string, signal: AbortSignal): Promise<Result> {
    const [r] = await d
      .select({ name: artist.name, mbid: artist.mbid, known: artistInfo.mbid })
      .from(artist)
      .leftJoin(artistInfo, eq(artistInfo.artistId, artist.id))
      .where(eq(artist.id, id));
    if (!r || isVarious(r.name, r.mbid ?? undefined)) return { status: "none" };
    let mbid = mbidOf(r.mbid) ?? r.known;
    if (!mbid) {
      const res = await mb.request("artist", { query: `artist:${phrase(r.name)}`, limit: "10" }, signal);
      if (res.error && res.error !== "not_found") return res.error;
      mbid = pickArtist(res.data, r.name);
      if (!mbid) return { status: "none" };
    }
    const res = await mb.request(`artist/${mbid}`, { inc: "url-rels+aliases+genres" }, signal);
    if (res.error) return res.error === "not_found" ? { status: "none" } : res.error;
    const a = obj(res.data);
    // An id remembered without a tag behind it that names someone else (the tag's id was distrusted since, scan
    // `otherPerson`): what it brought is dropped; the next refresh looks the name up afresh.
    if (!mbidOf(r.mbid) && mbid === r.known && !fitsArtist(a, r.name)) {
      await d.transaction(async (tx) => {
        await tx.delete(artistInfo).where(eq(artistInfo.artistId, id));
        await tx.delete(artistDiscography).where(eq(artistDiscography.artistId, id));
      });
      if (opts.photoDir) await unlink(photoPath(opts.photoDir, id)).catch(() => {});
      return { status: "none" };
    }
    const links = linksOf(a.relations, mbid);

    // Every release group, 100 a page. Past the cap the list is incomplete, so nothing old is dropped.
    const groups: Record<string, unknown>[] = [];
    let complete = false;
    for (let page = 0; page < DISCOGRAPHY_PAGES && !complete; page++) {
      const list = await mb.request(
        "release-group",
        // Without what came out only as a bootleg or a promo.
        {
          artist: mbid,
          "release-group-status": "website-default",
          limit: "100",
          offset: String(groups.length),
        },
        signal,
      );
      if (list.error) return list.error === "not_found" ? { status: "none" } : list.error;
      const batch = arr(obj(list.data)["release-groups"]).map(obj);
      groups.push(...batch);
      complete = batch.length === 0 || groups.length >= Number(obj(list.data)["release-group-count"] ?? 0);
    }

    const { bio, photo } = await wikipedia.artist(links, !!opts.photoDir, signal);
    const text = bio !== null && !isMiss(bio) ? bio : null;
    // A photo that could not be fetched now keeps the one from before; one Wikidata no longer has goes.
    const file = opts.photoDir ? photoPath(opts.photoDir, id) : null;
    if (file && photo === null) await unlink(file).catch(() => {});
    if (file && photo && !isMiss(photo)) {
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.${crypto.randomUUID()}.tmp`;
      await Bun.write(tmp, photo.image);
      await rename(tmp, file);
    }
    const t = at();
    await d.transaction(async (tx) => {
      const row = {
        artistId: id,
        mbid,
        kind: artistKind(a.type),
        links: JSON.stringify(links satisfies ExternalLink[]),
        beginDate: partialDate(obj(a["life-span"]).begin),
        endDate: partialDate(obj(a["life-span"]).end),
        area: str(obj(a.area).name),
        genres: genresOf(a),
        discographyAt: t,
        fetchedAt: t,
        // A biography that could not be fetched now keeps the one from before.
        ...(text ? { bio: text.text, bioLanguage: text.language, bioSource: text.source, bioUrl: text.url } : {}),
        ...(isMiss(photo)
          ? {}
          : {
              photoPath: photo ? file : null,
              photoAuthor: photo?.author ?? null,
              photoLicense: photo?.license ?? null,
              photoUrl: photo?.url ?? null,
            }),
      };
      const { artistId: _, ...set } = row;
      await tx.insert(artistInfo).values(row).onConflictDoUpdate({ target: artistInfo.artistId, set });
      const fresh = new Set<string>();
      for (const g of groups) {
        const groupId = mbidOf(g.id);
        const title = str(g.title);
        if (!groupId || !title) continue;
        fresh.add(groupId);
        const type = releaseType(g["primary-type"], g["secondary-types"]);
        const firstDate = partialDate(g["first-release-date"]);
        // `seen_at` stays what it was: it says when a release first showed up.
        await tx
          .insert(artistDiscography)
          .values({ artistId: id, releaseGroupMbid: groupId, title, type, firstDate, seenAt: t })
          .onConflictDoUpdate({
            target: [artistDiscography.artistId, artistDiscography.releaseGroupMbid],
            set: { title, type, firstDate },
          });
      }
      if (complete)
        for (const old of await tx
          .select({ id: artistDiscography.releaseGroupMbid })
          .from(artistDiscography)
          .where(eq(artistDiscography.artistId, id)))
          if (!fresh.has(old.id))
            await tx
              .delete(artistDiscography)
              .where(and(eq(artistDiscography.artistId, id), eq(artistDiscography.releaseGroupMbid, old.id)));
    });
    return { status: "done", sooner: isMiss(bio) || (isMiss(photo) && photo !== "off") };
  }

  // ------------------------------------------------------------------------------------------------ tracks

  /** AcoustID, only for a file whose tags have no MusicBrainz ID. */
  async function enrichTrack(id: string, signal: AbortSignal): Promise<Result> {
    const [t] = await d
      .select({ path: mediaFile.path, mbid: track.mbid })
      .from(track)
      .innerJoin(mediaFile, eq(mediaFile.id, track.fileId))
      .where(eq(track.id, id));
    if (!t || t.mbid) return { status: "none" };
    const fp = await fingerprint(t.path, fpcalc, signal);
    if (!fp) return { status: "none" };
    const res = await acoustid.recording(fp, signal);
    // AcoustID refused this one request: the item fails and waits, the queue goes on.
    if (res.error === "not_found") throw new Error("acoustid refused the request");
    if (res.error) return res.error;
    if (typeof res.data !== "string") return { status: "none" };
    const row = { trackId: id, recordingMbid: res.data, source: "acoustid" as const, fetchedAt: at() };
    await d.insert(trackInfo).values(row).onConflictDoUpdate({ target: trackInfo.trackId, set: row });
    return { status: "done" };
  }

  // ------------------------------------------------------------------------------------------------ the job

  const work = { album: enrichAlbum, artist: enrichArtist, track: enrichTrack };

  /**
   * One run: works the due items until the budget is used; answers whether due items are left, and until when a busy
   * MusicBrainz wants to be left alone.
   */
  async function run(
    jobSignal: AbortSignal = new AbortController().signal,
    progress?: (d: number, t: number) => void,
  ): Promise<{ done: number; more: boolean; until?: number }> {
    if (!enabled()) return { done: 0, more: false };
    const startedAt = now();
    lastRunAt = startedAt;
    lastError = null;
    await seed();
    const [{ n: total } = { n: 0 }] = await d
      .select({ n: sql<number>`count(*)::int` })
      .from(enrichItem)
      .where(due(acoustidOn()));
    let done = 0;
    // The budget also ends an item that is in the middle of slow calls. Wall-clock time: a test clock does not move it.
    const deadline = AbortSignal.timeout(budgetMs);
    const signal = AbortSignal.any([jobSignal, deadline]);
    for (let item = await nextDue(); item; item = await nextDue()) {
      jobSignal.throwIfAborted();
      let res: Result;
      const limitedBefore = mb.backoffState().limited;
      try {
        res = await work[item.kind](item.refId, signal);
      } catch (err) {
        jobSignal.throwIfAborted();
        if (deadline.aborted) break;
        // This item, not the service: it waits longer each time, and the queue goes on.
        log("warn", "enrich: an item failed", { kind: item.kind, id: item.refId, err });
        const wait = Math.min(3600_000 * 2 ** item.attempts, 7 * DAY);
        await finish(item.kind, item.refId, {
          status: "failed",
          attempts: item.attempts + 1,
          nextAt: at(wait),
          error: "failed",
        });
        continue;
      }
      jobSignal.throwIfAborted();
      // Out of time inside the item: whatever it gave is not trusted, it stays queued for the next run.
      if (deadline.aborted) break;
      // A part was switched off while its item ran (AcoustID): the item waits, the rest goes on.
      if (res === "off" && enabled()) continue;
      const b = mb.backoffState();
      if (res === "rate_limited" && b.limited > limitedBefore && b.until > now()) {
        // MusicBrainz is busy (the home IP is shared): wait as the client's backoff says and go on with the same item;
        // a longer wait ends the run, the next one (the hourly schedule, or an open) goes on.
        const wait = b.until - now();
        log("warn", "enrich: waiting for MusicBrainz", { status: b.status, retryInMs: Math.round(wait), done });
        if (wait <= IN_RUN_WAIT_MS && now() + wait - startedAt < budgetMs) {
          await clock.sleep(wait);
          continue;
        }
        return { done, more: true, until: b.until };
      }
      if (isMiss(res)) {
        // The service, not the item: stop here, everything stays queued for the next run.
        if (res !== "off") {
          lastError = res;
          log("warn", "enrich: stopped", { code: res, done });
        }
        return { done, more: false };
      }
      const wait = res.sooner ? SOONER_MS : res.status === "done" ? REFRESH_MS[item.kind] : NONE_MS;
      await finish(item.kind, item.refId, { status: res.status, attempts: 0, nextAt: at(wait), error: null });
      done++;
      progress?.(done, Math.max(total, done));
      if (now() - startedAt >= budgetMs) break;
    }
    return { done, more: (await nextDue()) !== undefined };
  }

  /** Someone opened it: to the front of the queue, unless it was looked up recently. Answers whether it is queued. */
  async function bump(kind: "artist" | "album", id: string): Promise<boolean> {
    if (!enabled()) return false;
    const after = at(-REOPEN_MS[kind]);
    const rows = [
      ...(await d.execute(sql`insert into enrich_item (kind, ref_id, status, priority, attempts, next_at, updated_at)
        values (${kind}, ${id}, 'queued', 0, 0, to_timestamp(0), ${ts(at())})
        on conflict (kind, ref_id) do update set priority = 0,
          next_at = case when enrich_item.status in ('done', 'none') and enrich_item.updated_at > ${ts(after)}
            then enrich_item.next_at else to_timestamp(0) end,
          status = case when enrich_item.status in ('done', 'none') and enrich_item.updated_at > ${ts(after)}
            then enrich_item.status else 'queued' end
        returning status`)),
    ] as { status: string }[];
    return rows[0]?.status === "queued";
  }

  /** These artists' releases are looked up again after a week, not a month. Asking again changes nothing. */
  async function weekly(artistIds: readonly string[]) {
    await d.execute(sql`update enrich_item set next_at = updated_at + ${WEEKLY_MS / 1000}::int * interval '1 second'
      where kind = 'artist' and status = 'done' and ref_id = any(${sql.param([...artistIds])}::text[])
        and next_at > updated_at + ${WEEKLY_MS / 1000}::int * interval '1 second'`);
  }

  async function state(kind: "artist" | "album", id: string) {
    if (!enabled()) return "off" as const;
    const [r] = await d
      .select({ status: enrichItem.status })
      .from(enrichItem)
      .where(and(eq(enrichItem.kind, kind), eq(enrichItem.refId, id)));
    return r?.status === "done" || r?.status === "none" ? r.status : ("pending" as const);
  }

  return {
    run,
    bump,
    weekly,
    state,
    regroup: (releaseGroup: string) => d.transaction((tx) => regroup(tx, releaseGroup)),
    /** The one MusicBrainz client, with the limit for the whole server (W7.3's requests search may use it). */
    musicbrainz: { get: mb.get },
    async status() {
      const rows = await d
        .select({ status: enrichItem.status, n: sql<number>`count(*)::int`, at: sql<Date | null>`max(updated_at)` })
        .from(enrichItem)
        .groupBy(enrichItem.status);
      const n = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
      const [bare] = [
        ...(await d.execute(sql`select count(*)::int as n from track t join media_file f on f.id = t.file_id
          where f.missing_since is null and f.trashed_at is null
          and not exists (select 1 from track_genre tg where tg.track_id = t.id)`)),
      ] as { n: number }[];
      const worked = Math.max(0, ...rows.map((r) => (r.at ? new Date(r.at).getTime() : 0)));
      const retryAt = mb.backoffState().until;
      const iso = (ms: number | null) => (ms ? new Date(ms).toISOString() : null);
      return {
        enabled: enabled(),
        acoustid: acoustidOn(),
        queued: n("queued"),
        done: n("done") + n("none"),
        notFound: n("none"),
        failed: n("failed"),
        songsWithoutGenre: bare?.n ?? 0,
        lastRunAt: iso(lastRunAt ?? (worked || null)),
        lastError,
        musicbrainzRetryAt: retryAt > now() ? iso(retryAt) : null,
      };
    },
    /** Retries what failed; the caller queues the job. */
    async retryFailed() {
      await d
        .update(enrichItem)
        .set({ status: "queued", nextAt: new Date(0) })
        .where(eq(enrichItem.status, "failed"));
    },
  };
}
