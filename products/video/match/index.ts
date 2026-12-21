// video.match (spec.md): from a file's path to a title and item (parse-name, TMDB, AniList, IDs per D15), and the
// admin's identify, fix and refresh, with their MCP tools.
import { type Audit, auditModule } from "@catodi/audit";
import { files as fRoutes, catalog as routes } from "@catodi/contract";
import { filesModule, type Library, type Version } from "@catodi/files";
import { identityModule } from "@catodi/identity";
import { defineModule, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { catalogErrors, catalogModule } from "../catalog/index.ts";
import { createAniList } from "./anilist.ts";
import { type Candidate, createMatch, type MatchCore, matchErrors, systemViewer } from "./match.ts";

export { ANILIST_URL, createAniList } from "./anilist.ts";
export { type Candidate, createMatch, matchActivities, matchErrors, similarity, systemViewer } from "./match.ts";

export type Match = {
  /** Parses, matches and places one unplaced file (spec.md "Pipeline"). A file it cannot match lands on a title
   *  known by name; only a TMDB failure throws (the file stays unplaced and is retried). */
  place(file: Version, library: Library): Promise<{ titleId: string; itemId: string; matched: boolean }>;
  /** Searches the library's unlocked name-only titles again, each at most once a day (spec.md "Re-match"); returns
   *  how many were matched. */
  rematch(library: Library): Promise<number>;
  candidates(titleId: string, q?: { q?: string; year?: number }): Promise<Candidate[]>;
  /** Manual identify; returns the title that now holds the match (may be another, existing one). */
  identify(titleId: string, tmdb: Candidate["tmdb"], by: string): Promise<string>;
};

const ti = routes.Title.shape.id;
/** MCP answers resolve the title for every library in English. */
const titleOf = async (id: string) => (await catalog().title(systemViewer(), id)) ?? { id };
let catalog: () => import("../catalog/index.ts").Catalog = () => {
  throw new Error("video.match has not started");
};

let core: MatchCore | undefined;
const started = () => {
  if (!core) throw new Error("video.match has not started");
  return core;
};

export const matchModule = defineModule<OpenAPIHono, Match>({
  id: "video.match",
  needs: ["core.db", "core.audit", "core.identity", "core.jobs", "core.files", "video.catalog"],
  errors: Object.values(matchErrors),
  start: (ctx) => {
    const c = ctx.need(catalogModule);
    catalog = () => c;
    core = createMatch({
      db: ctx.need(dbModule),
      files: ctx.need(filesModule),
      catalog: ctx.need(catalogModule),
      audit: ctx.need(auditModule),
      anilist: createAniList(),
      log: ctx.log,
    });
    return core;
  },
  routes: (app, ctx) => {
    const admin = (c: { req: { raw: Request } }) => (ctx.need(auditModule) as Audit).admin(c.req.raw);
    /** The title as the admin sees it (their languages, every library). */
    const answer = async (c: { req: { raw: Request } }, id: string) => {
      const catalog = ctx.need(catalogModule);
      const me = await ctx.need(identityModule).requireMe(c.req.raw);
      const v = { ...(await catalog.viewer(me)), libraries: null, kidsMaxAge: null };
      const t = await catalog.title(v, id, true);
      if (!t) throw new Problem(catalogErrors.notFound);
      return t;
    };
    app.openapi(routes.listUnmatchedTitles, async (c) => {
      await admin(c);
      return c.json(await started().unmatched(c.req.valid("query")), 200);
    });
    app.openapi(routes.findMatchCandidates, async (c) => {
      await admin(c);
      return c.json({ items: await started().candidates(c.req.valid("param").ti, c.req.valid("query")) }, 200);
    });
    app.openapi(routes.identifyTitle, async (c) => {
      const by = await admin(c);
      const id = await started().identify(c.req.valid("param").ti, c.req.valid("json").tmdb, by);
      return c.json(await answer(c, id), 200);
    });
    app.openapi(routes.editTitle, async (c) => {
      const by = await admin(c);
      const id = c.req.valid("param").ti;
      await started().edit(id, c.req.valid("json"), by);
      return c.json(await answer(c, id), 200);
    });
    app.openapi(routes.fixEpisode, async (c) => {
      const by = await admin(c);
      const { season, episode } = c.req.valid("json");
      return c.json(await started().fixEpisode(c.req.valid("param").mf, season, episode, by), 200);
    });
    app.openapi(routes.refreshTitle, async (c) => {
      const by = await admin(c);
      return c.json({ jobId: await started().refresh(c.req.valid("param").ti, by) }, 202);
    });
  },
  mcpTools: [
    {
      name: "title_identify",
      description:
        "Fix what a title is: list titles known by file name only (unmatched), find TMDB candidates for a title (by its parsed name and year, or q and year), and match it to one. A manual match is locked: automatic matching never moves it again. If another title already has that match, the files move there.",
      scope: "admin.write",
      input: z.discriminatedUnion("action", [
        z.object({
          action: z.literal("unmatched"),
          library: z.string().optional(),
          cursor: z.string().optional(),
          limit: z.int().min(1).max(200).default(50),
        }),
        z.object({ action: z.literal("candidates"), title: ti, q: z.string().optional(), year: z.int().optional() }),
        z.object({ action: z.literal("identify"), title: ti, tmdb: routes.Candidate.shape.tmdb }),
      ]),
      covers: ["listUnmatchedTitles", "findMatchCandidates", "identifyTitle"],
      run: async (
        input:
          | { action: "unmatched"; library?: string; cursor?: string; limit: number }
          | { action: "candidates"; title: string; q?: string; year?: number }
          | { action: "identify"; title: string; tmdb: Candidate["tmdb"] },
        ctx,
      ) => {
        const m = started();
        if (input.action === "unmatched") return m.unmatched(input);
        if (input.action === "candidates") return { items: await m.candidates(input.title, input) };
        const id = await m.identify(input.title, input.tmdb, ctx.agent);
        return titleOf(id);
      },
    },
    {
      name: "title_fix",
      description:
        "Fix a title's text in one language (name, sort name, overview, tagline; a changed field is locked against refreshes until unlocked), refresh its metadata and images from TMDB (a job; locked fields stay), or move one file of a series to another season and episode of its title (file IDs from library_health or markers; scans keep it there).",
      scope: "admin.write",
      input: z.discriminatedUnion("action", [
        routes.TitleEdit.extend({ action: z.literal("edit"), title: ti }),
        z.object({ action: z.literal("refresh"), title: ti }),
        z.object({
          action: z.literal("episode"),
          file: fRoutes.TrashEntry.shape.id.describe("The file (mf_…) from library_health issues or markers."),
          season: z.int().min(0).max(9999),
          episode: z.int().min(1).max(99999),
        }),
      ]),
      covers: ["editTitle", "refreshTitle", "fixEpisode"],
      run: async (
        input:
          | ({ action: "edit"; title: string } & z.infer<typeof routes.TitleEdit>)
          | { action: "refresh"; title: string }
          | { action: "episode"; file: string; season: number; episode: number },
        ctx,
      ) => {
        const m = started();
        if (input.action === "refresh") return { jobId: await m.refresh(input.title, ctx.agent) };
        if (input.action === "episode") return m.fixEpisode(input.file, input.season, input.episode, ctx.agent);
        const { action: _, title, ...edit } = input;
        await m.edit(title, edit, ctx.agent);
        return titleOf(title);
      },
    },
  ],
});
