// music.lyrics (spec.md): a track's lyrics from a sidecar `.lrc`, its tags, or LRCLIB behind `lyrics.lrclib`.
import { library as routes } from "@catodi/contract/music";
import { defineError, defineModule, defineSetting, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { settingsModule } from "@catodi/settings";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import { libraryModule } from "../library/index.ts";
import { createLyrics } from "./lyrics.ts";
import * as schema from "./schema.ts";

export { parseLrc } from "./lrc.ts";
export { createLyrics, LRCLIB_BACKOFF_MS, slotLimiter } from "./lyrics.ts";
export * from "./schema.ts";

export const LRCLIB = defineSetting({
  key: "lyrics.lrclib",
  schema: z.boolean(),
  default: true,
  reason: "Some households want no lookup to leave the server; most want lyrics for files that carry none.",
  effect:
    "On: a track whose files have no lyrics is looked up on LRCLIB (title, artist, album and length) when someone opens its lyrics. Off: only sidecar and tag lyrics. Applies at once.",
});

export const lyricsErrors = {
  notFound: defineError({ code: "lyrics.not-found", status: 404, title: "This track has no lyrics." }),
};

let lyrics: ReturnType<typeof createLyrics> | undefined;

/** music.guest reads a shared track's lyrics through this. */
export type LyricsHandle = Pick<ReturnType<typeof createLyrics>, "get">;

export const lyricsModule = defineModule<OpenAPIHono, LyricsHandle>({
  id: "music.lyrics",
  needs: ["core.db", "core.settings", "music.library"],
  schema,
  settings: [LRCLIB],
  errors: Object.values(lyricsErrors),
  start: (ctx) => {
    const settings = ctx.need(settingsModule);
    lyrics = createLyrics({ db: ctx.need(dbModule), log: ctx.log, lrclib: () => settings.get<boolean>(LRCLIB.key) });
    return lyrics;
  },
  routes: (app, ctx) => {
    app.openapi(routes.getLyrics, async (c) => {
      const lib = ctx.need(libraryModule);
      const [t] = await lib.q.tracksByIds(await lib.viewer(c.req.raw), [c.req.valid("param").tr]);
      const found = t && lyrics ? await lyrics.get(t) : null;
      if (!found) throw new Problem(lyricsErrors.notFound);
      return c.json(found, 200);
    });
  },
});
