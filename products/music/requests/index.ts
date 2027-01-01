// music.requests (spec.md): music requests through core.requests. It registers the album catalogue (MusicBrainz
// search and description, what the library has) and rechecks requests after every scan. The requests themselves go
// to a request service over CRP (core.requests' targets); naming albums for the download app is that service's job.
// The request routes and tools are core's (`request_find`, `request_create`, …); this module adds the release
// groups of a recording (for the "missing" tracks of charts and "created for you").
import { personal as routes } from "@catodi/contract/music";
import { filesModule } from "@catodi/files";
import { identityModule } from "@catodi/identity";
import { defineError, defineModule, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { requestsModule as coreRequestsModule } from "@catodi/requests";
import { settingsModule } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import { musicBrainzUserAgent, serverMusicBrainzGate, UA_VERSION } from "../enrich/musicbrainz.ts";
import { tasteModule } from "../taste/index.ts";
import { albumFor, artistMbid, coverOf, groupTracks, missingTracks, musicCatalog, subjectOf } from "./catalog.ts";
import { createMusicBrainz, type MusicBrainz, mbidOf } from "./musicbrainz.ts";
import * as schema from "./schema.ts";

export * from "./catalog.ts";
export * from "./musicbrainz.ts";
export * from "./schema.ts";

export const musicRequestErrors = {
  unreachable: defineError({
    code: "music-request.musicbrainz-unreachable",
    status: 502,
    title: "MusicBrainz did not answer.",
  }),
};

let mb: MusicBrainz | undefined;

export type MusicRequests = {
  musicbrainz: MusicBrainz;
};

export const requestsModule = defineModule<OpenAPIHono, MusicRequests>({
  id: "music.requests",
  needs: ["core.db", "core.requests", "core.files", "core.identity", "core.settings", "music.taste"],
  schema,
  errors: Object.values(musicRequestErrors),
  start: (ctx) => {
    const requests = ctx.need(coreRequestsModule);
    const taste = ctx.need(tasteModule);
    const settings = ctx.need(settingsModule);
    mb = createMusicBrainz({
      log: ctx.log,
      gate: serverMusicBrainzGate,
      userAgent: () => musicBrainzUserAgent(UA_VERSION, settings.get<string>("server.publicUrl") ?? ""),
    });
    const db = ctx.need(dbModule);
    // A request again: some file of the track or album arrived or was written since (a fresh download).
    const fresh = async (id: string, since: Date) =>
      (
        await db.db.execute(sql`select 1 from track t join media_file f on f.id = t.file_id
          where (t.id = ${id} or t.album_id = ${id}) and greatest(f.added_at, f.mtime) >= ${since.toISOString()}::timestamptz
          limit 1`)
      ).length > 0;
    requests.useCatalog(musicCatalog(mb, taste.sources, fresh));
    // A scan may have brought what a request asked for (the sync job checks too, every 5 minutes).
    ctx.need(filesModule).onScanned(async (library) => void (await requests.recheck(undefined, library)));
    return { musicbrainz: mb };
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const taste = ctx.need(tasteModule);
    app.openapi(routes.recordingGroups, async (c) => {
      await identity.requireMe(c.req.raw);
      const groups = await mb?.recording(c.req.valid("param").mbid);
      if (!groups) throw new Problem(musicRequestErrors.unreachable);
      const sources = taste.sources();
      const top = groups.slice(0, 10);
      const all = await groupTracks(sources, top);
      const items = await Promise.all(
        top.map(async (g) => ({
          subject: subjectOf(g.releaseGroupMbid),
          kind: "album" as const,
          name: g.artist ? `${g.title} · ${g.artist}` : g.title,
          year: g.date ? Number(g.date.slice(0, 4)) : null,
          posterUrl: coverOf(g.releaseGroupMbid),
          titleId: await albumFor(sources, g, all),
        })),
      );
      return c.json({ items }, 200);
    });
    app.openapi(routes.albumMissingTracks, async (c) => {
      await identity.requireMe(c.req.raw);
      const al = c.req.valid("param").al;
      const have = (await taste.sources().find({ album: al })).filter((t) => t.albumId === al);
      const tagged = (pick: "releaseMbid" | "releaseGroupMbid") => have.find((t) => t[pick])?.[pick] ?? null;
      const listed = await mb?.albumTracks({
        releaseMbid: tagged("releaseMbid"),
        releaseGroupMbid: tagged("releaseGroupMbid"),
      });
      if (!listed) throw new Problem(musicRequestErrors.unreachable);
      return c.json({ items: missingTracks(listed, have) }, 200);
    });
    app.openapi(routes.artistAlbums, async (c) => {
      await identity.requireMe(c.req.raw);
      const sources = taste.sources();
      const { artist } = c.req.valid("param");
      // A library artist's by its MusicBrainz ID; null: MusicBrainz knows none of that name.
      const mbid = mbidOf(artist) ?? (mb && (await artistMbid(mb, sources, artist)));
      const groups = mbid === null ? [] : mbid && (await mb?.artistAlbums(mbid));
      if (!groups) throw new Problem(musicRequestErrors.unreachable);
      const tracks = await groupTracks(sources, groups);
      const items = await Promise.all(
        groups.map(async (g) => ({
          subject: subjectOf(g.releaseGroupMbid),
          kind: "album" as const,
          name: g.title,
          year: g.date ? Number(g.date.slice(0, 4)) : null,
          posterUrl: coverOf(g.releaseGroupMbid),
          titleId: await albumFor(sources, g, tracks),
        })),
      );
      return c.json({ items, missing: items.filter((i) => !i.titleId).length }, 200);
    });
  },
});
