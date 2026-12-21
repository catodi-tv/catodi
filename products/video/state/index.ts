// video.state (spec.md): the module. Play state, mark watched and next up routes for the active profile, the handle
// video.playback and video.screens use, and the MCP tool `watch_state`.
import { accessModule } from "@catodi/access";
import { playback as routes } from "@catodi/contract";
import { filesModule } from "@catodi/files";
import { identityModule, type Me } from "@catodi/identity";
import { idPattern } from "@catodi/ids";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { eventsModule } from "@catodi/kernel/events";
import { profilesModule } from "@catodi/profiles";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { type Catalog, type Copy, catalogErrors, catalogModule, type Item, type Viewer } from "../catalog/index.ts";
import { markersModule } from "../markers/index.ts";
import * as schema from "./schema.ts";
import { createState, type State, stateErrors } from "./state.ts";

export * from "./state.ts";

type Agent = (personId: string) => Promise<{ viewer: Viewer; profileId: string }>;
let core: (State & { agent: Agent; catalog: Catalog }) | undefined;
const started = () => {
  if (!core) throw new Error("video.state has not started");
  return core;
};

const itemId = z.string().regex(idPattern("it"));
const WatchInput = z.object({
  action: z
    .enum(["get", "set-position", "watched", "unwatched", "hide"])
    .describe(
      "get: the item's state; set-position: save a resume point (under 60 s is no resume and keeps a saved one); watched / unwatched: mark (unwatched also clears the resume point); hide: remove the item from Continue watching until it plays again (position and watched flag stay).",
    ),
  item: itemId.optional().describe("An item (movie or episode) ID from title_get; get, set-position and hide need it."),
  title: z
    .string()
    .regex(idPattern("ti"))
    .optional()
    .describe("Instead of item, for watched / unwatched: every episode of the title (or of `season`)."),
  season: z.int().min(0).optional(),
  upTo: z
    .int()
    .min(0)
    .optional()
    .describe("With title and season, for watched / unwatched: only the season's episodes up to this number."),
  positionMs: z.int().min(0).optional().describe("set-position: where to resume, in milliseconds."),
});
type WatchInput = z.infer<typeof WatchInput>;

/** The `watch_state` tool, checked against what the token's owner may see. */
async function watch(input: WatchInput, personId: string) {
  const s = started();
  const { viewer, profileId } = await s.agent(personId);
  const it = input.item;
  if (input.title && !it) {
    if (input.action !== "watched" && input.action !== "unwatched")
      throw new Problem(kernelErrors.invalidInput, { field: "item" });
    if (!(await s.catalog.title(viewer, input.title))) throw new Problem(catalogErrors.notFound);
    return {
      items: await s.markTitle(profileId, input.title, input.action === "watched", input.season, input.upTo),
    };
  }
  if (!it) throw new Problem(kernelErrors.invalidInput, { field: "item" });
  const [card] = await s.catalog.items(viewer, [it]);
  if (!card) throw new Problem(catalogErrors.notFound);
  if (input.action === "get") return s.get(profileId, it);
  if (input.action === "hide") {
    await s.hide(profileId, it);
    return s.get(profileId, it);
  }
  if (input.action !== "set-position") return s.markItem(profileId, it, input.action === "watched");
  if (input.positionMs === undefined) throw new Problem(kernelErrors.invalidInput, { field: "positionMs" });
  // The version last played, else the best version of the profile's first copy.
  const last = (await s.get(profileId, it)).versionId;
  const versionId = last ?? (await s.catalog.copies(viewer, it))[0]?.versions[0]?.id;
  if (!versionId) throw new Problem(catalogErrors.notFound);
  return s.put(profileId, it, { positionMs: input.positionMs, versionId });
}

const TitleGetInput = z.object({
  title: z.string().regex(idPattern("ti")).describe("A title (`ti_…` from search_library)."),
  season: z.int().min(0).optional().describe("Series: only this season's episodes (0: specials)."),
  cursor: z.string().regex(/^\d+$/).optional().describe("nextCursor of the previous page."),
  limit: z.int().min(1).max(100).default(20).describe("Episodes per page."),
});
type TitleGetInput = z.infer<typeof TitleGetInput>;

type Version = Copy["versions"][number];
type Stream = Version["streams"][number];
/** A version in one line per stream kind: what an agent needs to tell versions apart and to diagnose one. */
const versionOf = (v: Version) => {
  const video = v.streams.find((x: Stream) => x.kind === "video");
  return {
    id: v.id,
    container: v.container,
    durationMs: v.durationMs,
    bitrateKbps: v.bitrateKbps,
    video: video ? [video.codec, video.height && `${video.height}p`, video.hdr].filter(Boolean).join(" ") : null,
    audio: v.streams
      .filter((x: Stream) => x.kind === "audio")
      .map((x: Stream) => [x.language ?? "und", x.codec, x.channels && `${x.channels}ch`].filter(Boolean).join(" ")),
    ...(v.missingSince ? { missingSince: v.missingSince } : {}),
  };
};

/** The `title_get` tool: a title with its items (a series' episodes, paged), their copies, versions and watch state. */
async function titleGet(input: TitleGetInput, personId: string) {
  const s = started();
  const { viewer, profileId } = await s.agent(personId);
  // An agent sees every episode, missing files too (the admin view; catalog spec.md "Missing").
  const t = await s.catalog.title(viewer, input.title, true);
  if (!t) throw new Problem(catalogErrors.notFound);
  const series = t.kind === "series";
  let items: Item[];
  if (series) {
    const seasons = t.seasons.filter((x) => input.season === undefined || x.number === input.season);
    items = (await Promise.all(seasons.map((x) => s.catalog.seasonItems(viewer, t.id, x.number, true)))).flat();
  } else {
    const main = (await s.catalog.movieCopies(viewer, t.id))[0]?.itemId;
    items = main ? (await s.catalog.items(viewer, [main])).map((x) => x.item) : [];
  }
  const from = Number(input.cursor ?? 0);
  const page = items.slice(from, from + input.limit);
  // ponytail: two reads per item on the page (copies, state); a batch read if pages ever get slow.
  const rows = await Promise.all(
    page.map(async (it) => {
      const [copies, st] = await Promise.all([s.catalog.copies(viewer, it.id), s.get(profileId, it.id)]);
      return {
        id: it.id,
        ...(series ? { season: it.season, number: it.number, name: it.name } : {}),
        runtimeMs: it.runtimeMs,
        available: it.available,
        ...(it.joinedTo ? { joinedTo: it.joinedTo } : {}),
        watched: st.watched,
        positionMs: st.positionMs,
        copies: copies.map((c) => ({
          id: c.id,
          edition: c.edition,
          audioLanguage: c.audioLanguage,
          subtitleLanguages: c.subtitleLanguages,
          versions: c.versions.map(versionOf),
        })),
      };
    }),
  );
  const [next] = series ? await s.nextUp(viewer, profileId, 1, t.id) : [];
  return {
    id: t.id,
    kind: t.kind,
    name: t.name,
    year: t.year,
    overview: t.overview,
    genres: t.genres,
    langs: t.langs,
    matched: t.matched,
    ...(series
      ? {
          seasons: t.seasons.map((x) => ({
            number: x.number,
            name: x.name,
            episodes: x.episodes,
            totalEpisodes: x.totalEpisodes,
          })),
          nextUp: next ? { item: next.item.id, reason: next.reason } : null,
        }
      : {}),
    items: rows,
    nextCursor: from + input.limit < items.length ? String(from + input.limit) : null,
  };
}

export const stateModule = defineModule<OpenAPIHono, State>({
  id: "video.state",
  needs: [
    "core.db",
    "core.events",
    "core.identity",
    "core.access",
    "core.profiles",
    "core.files",
    "video.catalog",
    "video.markers",
  ],
  schema,
  errors: Object.values(stateErrors),
  start: (ctx) => {
    const files = ctx.need(filesModule);
    const catalog = ctx.need(catalogModule);
    const profiles = ctx.need(profilesModule);
    const identity = ctx.need(identityModule);
    const access = ctx.need(accessModule);
    const state = createState({
      db: ctx.need(dbModule),
      events: ctx.need(eventsModule),
      catalog,
      profiles,
      version: (id) => files.version(id),
      markers: ctx.need(markersModule).forVersion,
      chapters: ctx.need(markersModule).chapters,
    });
    // An agent token's owner as a session-less Me: their libraries and first profile (as search_library).
    const agent: Agent = async (personId) => {
      const [person, row, list] = await Promise.all([
        identity.person(personId),
        access.get(personId),
        profiles.list(personId),
      ]);
      const first = list[0];
      if (!person || !first) throw new Problem(kernelErrors.notFound);
      const me = { ...row, person, profile: { id: first.id, kidsMaxAge: first.kidsMaxAge }, deviceId: "" };
      return { viewer: await catalog.viewer(me as unknown as Me), profileId: first.id };
    };
    core = { ...state, agent, catalog };
    return state;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const catalog = ctx.need(catalogModule);
    const profiles = ctx.need(profilesModule);
    const who = async (req: Request) => {
      const me = await identity.requireMe(req);
      const [viewer, profile] = await Promise.all([catalog.viewer(me), profiles.active(me)]);
      return { viewer, profileId: profile.id };
    };
    const visible = async (v: Viewer, it: string) => {
      if (!(await catalog.items(v, [it])).length) throw new Problem(catalogErrors.notFound);
    };
    app.openapi(routes.getPlayState, async (c) => {
      const { viewer, profileId } = await who(c.req.raw);
      const { it } = c.req.valid("param");
      await visible(viewer, it);
      return c.json(await started().get(profileId, it), 200);
    });
    app.openapi(routes.putPlayState, async (c) => {
      const { viewer, profileId } = await who(c.req.raw);
      const { it } = c.req.valid("param");
      await visible(viewer, it);
      return c.json(await started().put(profileId, it, c.req.valid("json")), 200);
    });
    app.openapi(routes.markItemWatched, async (c) => {
      const { viewer, profileId } = await who(c.req.raw);
      const { it } = c.req.valid("param");
      await visible(viewer, it);
      return c.json(await started().markItem(profileId, it, c.req.valid("json").watched), 200);
    });
    app.openapi(routes.markTitleWatched, async (c) => {
      const { viewer, profileId } = await who(c.req.raw);
      const { ti } = c.req.valid("param");
      if (!(await catalog.title(viewer, ti))) throw new Problem(catalogErrors.notFound);
      const b = c.req.valid("json");
      return c.json({ items: await started().markTitle(profileId, ti, b.watched, b.season, b.upTo) }, 200);
    });
    app.openapi(routes.pickTitleVersion, async (c) => {
      const { viewer, profileId } = await who(c.req.raw);
      const { ti } = c.req.valid("param");
      const { versionId } = c.req.valid("json");
      // Only a file of one of the film's copies (a series has no Version row).
      const copies = await catalog.movieCopies(viewer, ti);
      if (versionId && !copies.some((x) => x.versions.some((v) => v.id === versionId)))
        throw new Problem(catalogErrors.notFound);
      await started().pickVersion(profileId, ti, versionId);
      return c.body(null, 204);
    });
    app.openapi(routes.hideNextUp, async (c) => {
      const { viewer, profileId } = await who(c.req.raw);
      const { it } = c.req.valid("param");
      await visible(viewer, it);
      await started().hide(profileId, it);
      return c.body(null, 204);
    });
    app.openapi(routes.listNextUp, async (c) => {
      const { viewer, profileId } = await who(c.req.raw);
      return c.json({ items: await started().nextUp(viewer, profileId, c.req.valid("query").limit) }, 200);
    });
  },
  mcpTools: [
    {
      name: "watch_state",
      description:
        "The token owner's watch state (first profile), one per item across languages and versions: get resume point and watched flag, set-position (under 60 s keeps a saved one), hide from Continue watching, or mark an item, title, season or a season up to an episode watched or unwatched (unwatched clears the resume point). Item IDs from title_get, title IDs from search_library.",
      scope: "watch",
      input: WatchInput,
      run: async (input: WatchInput, tctx) => watch(input, tctx.person),
    },
    {
      name: "title_get",
      description:
        "One title as the token's owner sees it: overview, genres, languages; a movie's item, or a series' seasons, next up and episodes (paged, optionally one season), each with watched flag, resume point, copies (cp_…) and versions (mf_…). Item IDs (it_…) go to watch_state, markers and playback_diagnose.",
      scope: "read",
      input: TitleGetInput,
      run: async (input: TitleGetInput, tctx) => titleGet(input, tctx.person),
    },
  ],
});
