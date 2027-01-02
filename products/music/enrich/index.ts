// music.enrich (spec.md): the enrichment queue (MusicBrainz, Wikipedia, AcoustID) as an hourly job, the extras routes
// that also move what someone opens to the front, and the admin status.
import { join } from "node:path";
import { auditModule } from "@catodi/audit";
import { library as routes } from "@catodi/contract/music";
import { jobsModule } from "@catodi/jobs";
import { defineModule, defineSetting, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { settingsModule } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { libraryErrors, libraryModule } from "../library/index.ts";
import { scope, type Viewer } from "../library/query.ts";
import { scanModule } from "../scan/index.ts";
import { createEnrich, type Enrich } from "./enrich.ts";
import { type ExternalLink, mbidOf, partialDate } from "./match.ts";
import { serverMusicBrainzGate, UA_VERSION } from "./musicbrainz.ts";
import * as schema from "./schema.ts";

export { createEnrich, type Enrich } from "./enrich.ts";
export * from "./schema.ts";

export const ENRICH = "music.enrich";

export const ENRICH_ENABLED = defineSetting({
  key: "enrich.enabled",
  schema: z.boolean(),
  default: true,
  reason: "Some households want no lookup to leave the server; most want biographies, editions and discographies.",
  effect:
    "On: album and artist names (and the MusicBrainz IDs in the tags) are looked up on MusicBrainz, Wikipedia, Wikidata and Wikimedia Commons (artist photos), and similar artists and how many people listen to each album, artist and song (by name) on ListenBrainz, one call a second, in background jobs. Off: no call leaves the server. Applies at the next run.",
});

export const ACOUSTID_KEY = defineSetting({
  key: "enrich.acoustidKey",
  schema: z.string().trim().max(100),
  default: "",
  secret: true,
  reason: "AcoustID needs a key of the household's own (free, acoustid.org); files without MusicBrainz IDs need it.",
  effect:
    "Set: tracks whose tags carry no MusicBrainz ID are fingerprinted (fpcalc) and looked up on AcoustID. Not set: they stay unmatched. Applies at the next run.",
});

let core: Enrich | undefined;
let wake: ((next?: { at?: number; turn: 0 | 1 }) => Promise<unknown>) | undefined;
/** What a run learned, onto the songs without a genre (music.scan writes the library's tables). */
let fillGenres: (() => Promise<void>) | undefined;
const s = () => {
  if (!core || !wake) throw new Error("music.enrich has not started");
  return { core, wake };
};

const year = (date: string | null) => (date ? Number(date.slice(0, 4)) : null);
const TYPES = new Set(routes.ReleaseType.options as string[]);
const type = (v: unknown) => (typeof v === "string" && TYPES.has(v) ? (v as z.infer<typeof routes.ReleaseType>) : null);
const rows = async <T>(q: Promise<Iterable<unknown>>) => [...(await q)] as T[];

export const enrichModule = defineModule<OpenAPIHono, Enrich>({
  id: "music.enrich",
  needs: ["core.db", "core.jobs", "core.settings", "core.audit", "music.library", "music.scan"],
  schema,
  settings: [ENRICH_ENABLED, ACOUSTID_KEY],
  jobs: {
    [ENRICH]: {
      everyMs: 3600_000,
      run: async (p, ctx) => {
        const r = await s().core.run(ctx.signal, ctx.progress);
        await fillGenres?.();
        // The running job holds its key, so the rest goes under the other of two: one chain, however many runs end early.
        if (r.more) await s().wake({ at: r.until, turn: (p as { turn?: number } | null)?.turn === 0 ? 1 : 0 });
        return r;
      },
    },
  },
  start: (ctx) => {
    const settings = ctx.need(settingsModule);
    const jobs = ctx.need(jobsModule);
    core = createEnrich({
      db: ctx.need(dbModule),
      log: ctx.log,
      enabled: () => settings.get<boolean>(ENRICH_ENABLED.key),
      acoustidKey: () => settings.secret(ACOUSTID_KEY.key),
      contact: () => settings.get<string>("server.publicUrl"),
      version: UA_VERSION,
      musicbrainzGate: serverMusicBrainzGate,
      photoDir: join(ctx.env.CATODI_DATA ?? "/data", "artist-photos"),
    });
    wake = (next) =>
      next
        ? jobs.enqueue(
            ENRICH,
            { turn: next.turn },
            { dedupeKey: `rest-${next.turn}`, runAt: next.at ? new Date(next.at) : undefined },
          )
        : jobs.enqueue(ENRICH, {}, { dedupeKey: `wake-${Date.now()}` });
    fillGenres = ctx.need(scanModule).fillGenres;
    return core;
  },
  routes: (app, ctx) => {
    const db = () => ctx.need(dbModule).db;
    const lib = () => ctx.need(libraryModule);
    /** The ID when this viewer may see it, else `music.not-found`. */
    const visible = async (v: Viewer, kind: "artist" | "album", id: string) => {
      const got = kind === "artist" ? await lib().q.artistsByIds(v, [id]) : await lib().q.albumsByIds(v, [id]);
      if (!got.length) throw new Problem(libraryErrors.notFound);
      if (await s().core.bump(kind, id)) await s().wake();
    };

    app.openapi(routes.getArtistExtras, async (c) => {
      const v = await lib().viewer(c.req.raw);
      const id = c.req.valid("param").ar;
      await visible(v, "artist", id);
      const [info] = await rows<{
        mbid: string | null;
        tagMbid: string | null;
        kind: "person" | "group" | "other" | null;
        bio: string | null;
        bioLanguage: string | null;
        bioSource: string | null;
        bioUrl: string | null;
        links: string | null;
        beginDate: string | null;
        endDate: string | null;
        area: string | null;
      }>(
        db().execute(sql`select i.mbid, r.mbid as "tagMbid", i.kind, i.bio, i.bio_language as "bioLanguage",
          i.bio_source as "bioSource", i.bio_url as "bioUrl", i.links, i.begin_date as "beginDate",
          i.end_date as "endDate", i.area from artist r left join artist_info i on i.artist_id = r.id where r.id = ${id}`),
      );
      // `albumId`: the edition of that release this viewer may see, the primary first.
      const discography = await rows<{
        releaseGroupMbid: string;
        title: string;
        type: string;
        firstDate: string | null;
        albumId: string | null;
      }>(
        db().execute(sql`${scope(v)} select d.release_group_mbid as "releaseGroupMbid", d.title, d.type,
          d.first_date as "firstDate",
          (select ai.album_id from album_info ai join va on va.id = ai.album_id
            where ai.release_group_mbid = d.release_group_mbid
            order by ai.primary_album_id is not distinct from ai.album_id desc, ai.album_id limit 1) as "albumId"
          from artist_discography d where d.artist_id = ${id} order by d.first_date desc nulls last, lower(d.title)`),
      );
      let links: ExternalLink[] = [];
      try {
        links = routes.ExternalLink.array().safeParse(JSON.parse(info?.links ?? "[]")).data ?? [];
      } catch {}
      return c.json(
        {
          artistId: id,
          state: await s().core.state("artist", id),
          mbid: mbidOf(info?.tagMbid) ?? info?.mbid ?? null,
          kind: info?.kind ?? null,
          bio:
            info?.bio && info.bioUrl
              ? { text: info.bio, language: info.bioLanguage ?? "en", source: info.bioSource ?? "", url: info.bioUrl }
              : null,
          links,
          begin: partialDate(info?.beginDate),
          end: partialDate(info?.endDate),
          area: info?.area ?? null,
          discography: discography.map((x) => ({
            releaseGroupMbid: x.releaseGroupMbid,
            title: x.title,
            year: year(partialDate(x.firstDate)),
            type: type(x.type) ?? "other",
            albumId: x.albumId,
          })),
        },
        200,
      );
    });

    app.openapi(routes.getAlbumExtras, async (c) => {
      const v = await lib().viewer(c.req.raw);
      const id = c.req.valid("param").al;
      await visible(v, "album", id);
      const [info] = await rows<{
        mbid: string | null;
        tagMbid: string | null;
        releaseGroupMbid: string | null;
        date: string | null;
        originalDate: string | null;
        recordLabel: string | null;
        type: string | null;
        tagType: string | null;
      }>(
        db().execute(sql`select i.mbid, a.mbid as "tagMbid", i.release_group_mbid as "releaseGroupMbid", i.date,
          i.original_date as "originalDate", i.record_label as "recordLabel", i.type, a.type as "tagType"
          from album a left join album_info i on i.album_id = a.id where a.id = ${id}`),
      );
      // Every edition this viewer may see; an album that is not grouped is its own single version.
      const eds = await rows<{
        albumId: string;
        title: string;
        label: string | null;
        date: string | null;
        year: number | null;
        trackCount: number;
        isPrimary: boolean;
      }>(
        db().execute(sql`${scope(v)} select a.id as "albumId", a.title, i.edition_label as label, i.date, a.year,
          (select count(*)::int from vt where vt.album_id = a.id) as "trackCount",
          coalesce(i.primary_album_id = a.id, false) as "isPrimary"
          from va a left join album_info i on i.album_id = a.id
          where a.id = ${id} or i.primary_album_id = (select primary_album_id from album_info where album_id = ${id})
          order by 7 desc, i.date nulls last, a.id`),
      );
      return c.json(
        {
          albumId: id,
          state: await s().core.state("album", id),
          mbid: mbidOf(info?.tagMbid) ?? info?.mbid ?? null,
          releaseGroupMbid: info?.releaseGroupMbid ?? null,
          date: partialDate(info?.date),
          originalDate: partialDate(info?.originalDate),
          recordLabel: info?.recordLabel ?? null,
          // The tags' own type wins.
          type: type(info?.tagType) ?? type(info?.type),
          versions: eds.map((r) => ({
            albumId: r.albumId,
            title: r.title,
            label: r.label,
            date: partialDate(r.date) ?? partialDate(r.year === null ? null : String(r.year).padStart(4, "0")),
            trackCount: r.trackCount,
            primary: eds.length === 1 || r.isPrimary,
          })),
        },
        200,
      );
    });

    app.openapi(routes.getEnrich, async (c) => {
      await ctx.need(auditModule).admin(c.req.raw);
      return c.json(await s().core.status(), 200);
    });
    app.openapi(routes.startEnrich, async (c) => {
      await ctx.need(auditModule).admin(c.req.raw);
      await s().core.retryFailed();
      await s().wake();
      return c.json(await s().core.status(), 202);
    });
  },
  mcpTools: [
    {
      name: "music_enrich",
      description:
        "Where the music enrichment queue stands (MusicBrainz, Wikipedia, AcoustID: queued, done and how many of those were not found, failed, last error, when MusicBrainz lets us ask again, songs still without a genre), or start: true to run it now and retry what failed. The switch is the setting enrich.enabled; AcoustID needs the secret enrich.acoustidKey.",
      scope: "admin.write",
      input: z.object({ start: z.boolean().default(false) }),
      covers: ["getEnrich", "startEnrich"],
      run: async (input: { start: boolean }) => {
        if (input.start) {
          await s().core.retryFailed();
          await s().wake();
        }
        return s().core.status();
      },
    },
  ],
});
