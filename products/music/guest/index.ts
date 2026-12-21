// music.guest (spec.md): the shared queue (MU-6). Gives core.share its hook (a link shares the sharer's queue), mounts
// the guests' public calls and ends the links of sharers who went away.
import { accessModule } from "@catodi/access";
import { guest as routes } from "@catodi/contract/music";
import { defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { eventsModule } from "@catodi/kernel/events";
import { type Links, shareModule } from "@catodi/share";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { libraryModule } from "../library/index.ts";
import { lyricsErrors, lyricsModule } from "../lyrics/index.ts";
import { queueModule } from "../queue/index.ts";
import { streamModule } from "../stream/index.ts";
import { createGuest, type Guest, guestErrors } from "./guest.ts";

export * from "./guest.ts";

/** How often links of sharers away for AWAY_MS are ended. */
const SWEEP_MS = 15 * 60_000;
export const GUEST_SWEEP = "music.guest-sweep";

let core: Guest | undefined;
let links: Links | undefined;
const started = () => {
  if (!core) throw new Error("music.guest has not started");
  return core;
};

/** Ends (revokes, as the system) every link whose sharer has been away for AWAY_MS. Returns how many. */
export async function sweepAway(g: Pick<Guest, "away">, l: Links) {
  // Collected first: revoking while paging by offset would skip links.
  const gone: { id: string; personId: string }[] = [];
  let cursor: string | undefined;
  do {
    const page = await l.list(null, { cursor, limit: 200 });
    for (const link of page.items)
      if (await g.away(link.createdBy.id, { createdAt: new Date(link.createdAt), profileId: link.profileId }))
        gone.push({ id: link.id, personId: link.createdBy.id });
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  for (const x of gone) await l.revoke(x.personId, true, x.id, "system").catch(() => {});
  return gone.length;
}

export const guestModule = defineModule<OpenAPIHono, Guest>({
  id: "music.guest",
  needs: ["core.events", "core.share", "core.access", "music.library", "music.lyrics", "music.queue", "music.stream"],
  errors: Object.values(guestErrors),
  jobs: {
    [GUEST_SWEEP]: {
      everyMs: SWEEP_MS,
      run: async () => void (links && (await sweepAway(started(), links))),
    },
  },
  start: (ctx) => {
    const access = ctx.need(accessModule);
    const library = ctx.need(libraryModule);
    const lyrics = ctx.need(lyricsModule);
    links = ctx.need(shareModule);
    const g = createGuest({
      links,
      queue: ctx.need(queueModule),
      streams: ctx.need(streamModule),
      tracks: (viewer, ids) => library.q.tracksByIds(viewer, ids),
      lyrics: (t) => lyrics.get(t),
      libraries: async (personId) => (await access.get(personId)).libraries,
      events: ctx.need(eventsModule),
    });
    core = g;
    // A queue link shares the sharing profile's queue: nothing to name, nothing to look up (core already refused kids).
    links.useTarget({
      describe: async () => ({ titleId: null, name: "Queue", lang: null }),
      playable: async (personId, link) => !(await g.away(personId, link)),
    });
    return g;
  },
  routes: (app) => {
    app.openapi(routes.getGuestQueue, async (c) =>
      c.json(await started().view(c.req.valid("param").token, c.req.valid("query").listener), 200),
    );
    app.openapi(routes.createGuestStream, async (c) =>
      c.json(
        await started().stream(c.req.valid("param").token, c.req.valid("query").listener, c.req.valid("json")),
        200,
      ),
    );
    // A server-sent event stream: outside the OpenAPI contract, like GET /api/v1/events.
    app.get("/api/v1/music/guest/:token/live", async (c) => {
      const listener = c.req.query("listener") ?? "";
      if (!routes.Listener.safeParse(listener).success) throw new Problem(kernelErrors.invalidInput);
      return started().live(c.req.param("token"), listener);
    });
    app.openapi(routes.getGuestLyrics, async (c) => {
      const found = await started().lyrics(c.req.valid("param").token, c.req.valid("query").listener);
      if (!found) throw new Problem(lyricsErrors.notFound);
      return c.json(found as never, 200);
    });
  },
});
