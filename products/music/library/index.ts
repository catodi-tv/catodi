// music.library (spec.md): the library reads over music.scan's tables (albums, artists, tracks, genres, search,
// credits, soundtracks), cover art behind signed URLs, and library health for admins.
import { join } from "node:path";
import { accessModule } from "@catodi/access";
import { auditModule } from "@catodi/audit";
import { library as routes } from "@catodi/contract/music";
import { type FolderSpace, filesModule, folderSpace } from "@catodi/files";
import { identityModule, type Me } from "@catodi/identity";
import { defineError, defineModule, type McpTool, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { createShare, shareKey } from "@catodi/share";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { streamModule } from "../stream/index.ts";
import { createArt, isArtSize } from "./art.ts";
import { createHealth, type HealthKind } from "./health.ts";
import { compact } from "./mcp.ts";
import { type LibraryQueries, libraryQueries, queueIds, type Viewer } from "./query.ts";
import * as schema from "./schema.ts";

export { createArt, embeddedPicture, limiter, seedColor } from "./art.ts";
export { createHealth } from "./health.ts";
export { type LibraryQueries, libraryQueries, queueIds, scope, type Viewer } from "./query.ts";
export * from "./schema.ts";

export const libraryErrors = {
  notFound: defineError({ code: "music.not-found", status: 404, title: "There is no such track, album or artist." }),
};

/** What other music modules use: the reads (with a viewer) and the viewer of a request or an agent's owner. */
export type Library = {
  q: LibraryQueries;
  viewer(req: Request): Promise<Viewer>;
  agentViewer(personId: string): Promise<Viewer>;
};

/** A kids profile hides explicit tracks; libraries come from core.access. */
export const viewerOf = (me: Pick<Me, "libraries" | "profile">): Viewer => ({
  libraries: me.libraries,
  kids: me.profile?.kidsMaxAge != null,
});

let started:
  | (Library & {
      health: ReturnType<typeof createHealth>;
      art: ReturnType<typeof createArt>;
      /** Free space per library folder (core.files' `folderSpace`, the same line as video's Health). */
      space: () => Promise<FolderSpace[]>;
    })
  | undefined;
const s = () => {
  if (!started) throw new Error("music.library has not started");
  return started;
};
const found = <T>(x: T | null | undefined): T => {
  if (!x) throw new Problem(libraryErrors.notFound);
  return x;
};

const healthInput = z.object({
  kind: routes.HealthKind.optional(),
  cursor: z.string().optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

/**
 * Catodi Music's `duplicates` tool, in place of core.files' (the composition root swaps it in): the duplicate files
 * music_health counts, so the two agree. core.files' pairs need items and fingerprints music does not have.
 */
export const musicDuplicatesTool: McpTool = {
  name: "duplicates",
  description:
    "Duplicate music files, as music_health counts them: two or more files at the same place of one album (disc, track number, title). stays names the file that stays and detail why (sound, tags, folder, older); stays null means the files differ (detail: length, explicit, version, library, edition: two editions of the album, one would lose the song), so ask the person which one stays. library_files moves the others to the trash, one group or all of them; duplicate_resolve keeps both. The same song on two albums is no duplicate and is not listed.",
  scope: "admin.read",
  input: z.object({ cursor: z.string().optional(), limit: z.int().min(1).max(200).default(25) }),
  covers: ["listDuplicates"],
  run: async (input: { cursor?: string; limit: number }) => s().health.page({ kind: "duplicate", ...input }),
};

export const libraryModule = defineModule<OpenAPIHono, Library>({
  id: "music.library",
  needs: ["core.db", "core.identity", "core.access", "core.audit", "core.files", "music.scan", "music.stream"],
  schema,
  errors: Object.values(libraryErrors),
  start: (ctx) => {
    const db = ctx.need(dbModule);
    const identity = ctx.need(identityModule);
    const access = ctx.need(accessModule);
    const dataDir = ctx.env.CATODI_DATA ?? "/data";
    const files = ctx.need(filesModule);
    const share = createShare(shareKey(dataDir));
    const q = libraryQueries(db, (id) => share.url(`art/${id}`));
    // music.stream plays what the viewer may see; `null` is a signed URL's fetch, checked when it was made.
    ctx.need(streamModule).useTracks({
      tracks: (ids, who) => q.playable(who ? viewerOf(who) : { libraries: null, kids: false }, ids),
    });
    started = {
      q,
      viewer: async (req) => viewerOf(await identity.requireMe(req)),
      // An agent sees what its owner sees, as a grown-up profile.
      agentViewer: async (personId) => ({ libraries: (await access.get(personId)).libraries, kids: false }),
      health: createHealth(db),
      space: async () => folderSpace(await files.libraries()),
      art: createArt({ db, cacheDir: join(dataDir, "cache", "art") }),
    };
    return started;
  },
  routes: (app, ctx) => {
    const share = createShare(shareKey(ctx.env.CATODI_DATA ?? "/data"));
    const v = (req: Request) => s().viewer(req);
    const admin = (req: Request) => ctx.need(auditModule).admin(req);
    app.openapi(routes.listAlbums, async (c) =>
      c.json(await s().q.albums(await v(c.req.raw), c.req.valid("query")), 200),
    );
    app.openapi(routes.getAlbum, async (c) =>
      c.json(found(await s().q.album(await v(c.req.raw), c.req.valid("param").al)), 200),
    );
    app.openapi(routes.listArtists, async (c) =>
      c.json(await s().q.artists(await v(c.req.raw), c.req.valid("query")), 200),
    );
    app.openapi(routes.getArtist, async (c) =>
      c.json(found(await s().q.artist(await v(c.req.raw), c.req.valid("param").ar)), 200),
    );
    app.openapi(routes.listTracks, async (c) =>
      c.json(await s().q.tracks(await v(c.req.raw), c.req.valid("query")), 200),
    );
    app.openapi(routes.listTrackIds, async (c) => {
      const p = c.req.valid("query");
      return c.json(queueIds(await s().q.trackIds(await v(c.req.raw), p), p), 200);
    });
    app.openapi(routes.getLibraryIndex, async (c) =>
      c.json(await s().q.index(await v(c.req.raw), c.req.valid("query")), 200),
    );
    app.openapi(routes.lookupTracks, async (c) =>
      c.json({ items: await s().q.tracksByIds(await v(c.req.raw), c.req.valid("json").ids) }, 200),
    );
    app.openapi(routes.listGenres, async (c) =>
      c.json(await s().q.genres(await v(c.req.raw), c.req.valid("query")), 200),
    );
    app.openapi(routes.searchMusic, async (c) => {
      const p = c.req.valid("query");
      return c.json(await s().q.search(await v(c.req.raw), p.q, p.limit, p.kind, p.cursor), 200);
    });
    app.openapi(routes.searchTrackIds, async (c) => {
      const p = c.req.valid("query");
      return c.json(queueIds(await s().q.searchTrackIds(await v(c.req.raw), p.q), p), 200);
    });
    app.openapi(routes.getTrackCredits, async (c) =>
      c.json(found(await s().q.trackCredits(await v(c.req.raw), c.req.valid("param").tr)) as never, 200),
    );
    app.openapi(routes.listPeople, async (c) =>
      c.json((await s().q.people(await v(c.req.raw), c.req.valid("query"))) as never, 200),
    );
    app.openapi(routes.listPersonTracks, async (c) =>
      c.json(await s().q.personTracks(await v(c.req.raw), c.req.valid("param").ar, c.req.valid("query")), 200),
    );
    app.openapi(routes.listSoundtracks, async (c) =>
      c.json(await s().q.soundtracks(await v(c.req.raw), c.req.valid("query")), 200),
    );
    app.openapi(routes.getMusicHealth, async (c) => {
      await admin(c.req.raw);
      return c.json({ counts: await s().health.counts(), folders: await s().space() }, 200);
    });
    app.openapi(routes.listMusicHealthIssues, async (c) => {
      await admin(c.req.raw);
      return c.json(await s().health.page(c.req.valid("query")), 200);
    });
    // Covers and artist pictures behind the signed URL the reads hand out; plain statuses with no body (an <img>
    // never reads one).
    app.get("/s/:token/art/:id", async (c) => {
      const token = c.req.param("token");
      const id = c.req.param("id");
      const ok = share.verify(token, `art/${id}`);
      if (ok !== "ok") return c.body(null, ok === "expired" ? 410 : 404);
      const w = Number(c.req.query("w"));
      const res = await s().art.open(id, isArtSize(w) ? w : undefined);
      return res ?? c.body(null, 404);
    });
  },
  mcpTools: [
    {
      name: "music_search",
      description:
        "Search the music library by artist, album or track words (the last word may be cut short): the best artists, albums and tracks (limit per kind, default 10), one short row each with its ID; with kind, all of that kind, page by page (cursor). Sees what the token's owner sees.",
      scope: "read",
      input: routes.searchMusic.request.query,
      run: async (input: z.infer<typeof routes.searchMusic.request.query>, ctx) =>
        compact(await s().q.search(await s().agentViewer(ctx.person), input.q, input.limit, input.kind, input.cursor)),
    },
    {
      name: "music_browse",
      description:
        "Open one album (with its tracks), one artist (with albums and appearances) or one track's credits by ID, as the token's owner sees them.",
      scope: "read",
      input: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("album"), id: routes.mid("al") }),
        z.object({ kind: z.literal("artist"), id: routes.mid("ar") }),
        z.object({ kind: z.literal("credits"), id: routes.mid("tr") }),
      ]),
      run: async (input: { kind: "album" | "artist" | "credits"; id: string }, ctx) => {
        const viewer = await s().agentViewer(ctx.person);
        if (input.kind === "album") return compact(found(await s().q.album(viewer, input.id)));
        if (input.kind === "artist") return compact(found(await s().q.artist(viewer, input.id)));
        return found(await s().q.trackCredits(viewer, input.id));
      },
    },
    {
      name: "music_health",
      description:
        "Library health of the music: counts of untagged files (no title, artist or album tag), albums without a cover, duplicate files, entries of imported playlist files (.m3u) that match no track (playlist-entry) and the free space on each music folder's disk, or (with kind) the issues behind a count with their files. library_files cleans duplicates; the rest is fixed in the files themselves, followed by a library scan.",
      scope: "admin.read",
      input: healthInput,
      covers: ["getMusicHealth", "listMusicHealthIssues"],
      run: async (input: { kind?: HealthKind; cursor?: string; limit: number }) =>
        input.kind || input.cursor
          ? s().health.page(input)
          : { counts: await s().health.counts(), folders: await s().space() },
    },
  ],
});
