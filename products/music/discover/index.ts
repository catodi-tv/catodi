// music.discover (spec.md): history, radio, mixes, Wrapped, charts, "created for you", the ListenBrainz and Last.fm
// accounts and the scrobble job. Its MCP tools: `music_discover` (watch) and `music_scrobbling` (admin.read).

import { requireCan } from "@catodi/access";
import { personal as routes } from "@catodi/contract/music";
import { identityModule, requireUnlocked } from "@catodi/identity";
import { defineEnv, defineModule, kernelErrors, Problem } from "@catodi/kernel";
import { dbModule } from "@catodi/kernel/db";
import { profile, profilesModule } from "@catodi/profiles";
import { settingsModule } from "@catodi/settings";
import { tokenboxModule } from "@catodi/tokenbox";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { enrichModule } from "../enrich/index.ts";
import { type Library, libraryErrors, libraryModule, queueIds } from "../library/index.ts";
import { compact } from "../library/mcp.ts";
import type { Follow } from "../taste/follow.ts";
import { tasteModule } from "../taste/index.ts";
import { cardPage, type MusicSources, type Viewer } from "../taste/sources.ts";
import type { TasteCore } from "../taste/taste.ts";
import { viewers } from "../taste/viewer.ts";
import { type Accounts, accountErrors, createAccounts, SCROBBLE_EVERY_MS, SCROBBLE_JOB } from "./accounts.ts";
import { createCache } from "./cache.ts";
import { type ChartRange, type Charts, createCharts } from "./charts.ts";
import { createDiscover, type DiscoverPage } from "./discover.ts";
import { createPopularity, POPULARITY_JOB, type Popularity } from "./popularity.ts";
import { createRadio, type Radio, type RadioSeed, radioErrors } from "./radio.ts";
import * as schema from "./schema.ts";
import { createLastfm, createListenBrainz } from "./services.ts";
import { createSimilar, SIMILAR_JOB, type SimilarArtists } from "./similar.ts";
import { createWrapped, wrappedErrors } from "./wrapped.ts";

export * from "./accounts.ts";
export * from "./cache.ts";
export * from "./charts.ts";
export * from "./discover.ts";
export * from "./match.ts";
export * from "./pick.ts";
export * from "./popularity.ts";
export * from "./radio.ts";
export * from "./schema.ts";
export * from "./services.ts";
export * from "./similar.ts";
export * from "./wrapped.ts";

// ponytail: reads the profile's whole play list per page (cards only for the page); a seek query on music.queue if
// histories grow large.
const newestPlays = async (sources: MusicSources, v: Viewer) =>
  (await sources.plays({ profileId: v.profileId })).sort((a, b) => b.startedAt - a.startedAt || b.seq - a.seq);

/** The track of every play `history` lists, by ID. */
export async function historyTrackIds(sources: MusicSources, v: Viewer) {
  const ids = (await newestPlays(sources, v)).map((p) => p.trackId);
  const seen = await sources.visible(ids, v);
  return ids.filter((id) => seen.has(id));
}

/** A page of the profile's plays, newest first, as cards (what it may not see or left the library is left out). */
export async function history(sources: MusicSources, v: Viewer, page: { cursor?: string; limit: number }) {
  const plays = await newestPlays(sources, v);
  const got = await cardPage(
    plays,
    (p) => p.trackId,
    (ids) => sources.cards("track", ids, v),
    page,
  );
  return {
    items: got.items.map(([p, track]) => ({
      track,
      startedAt: new Date(p.startedAt).toISOString(),
      playedMs: p.playedMs,
    })),
    nextCursor: got.nextCursor,
  };
}

/**
 * What an artist's "Abspielen" plays (answer 19): Beliebt (most played here), then the artist's radio without the
 * tracks already queued. With no local plays: the discography, shuffled. Dislikes and kids filtering come from
 * the radio and from taste.autoplay.
 */
export async function artistPlay(
  d: { charts: Charts; radio: Radio; taste: TasteCore; sources: () => MusicSources; random?: () => number },
  v: Viewer,
  artistId: string,
  count: number,
) {
  const top = await d.charts.artist(v, artistId, { local: true });
  const popular = (
    await d.taste.autoplay(
      v,
      top.tracks.map((c) => c.id),
    )
  ).slice(0, count);
  const have = new Set(popular);
  const cards = new Map(top.tracks.map((c) => [c.id, c]));
  const head = popular.flatMap((id) => cards.get(id) ?? []);
  if (head.length === 0) {
    // No local plays: the discography in a random order.
    const own = (await d.sources().find({ artist: artistId }, v))
      .filter((t) => t.main.includes(artistId))
      .map((t) => t.id);
    const random = d.random ?? Math.random;
    const order = own.map((id) => [random(), id] as const).sort((a, b) => a[0] - b[0]);
    const ids = (
      await d.taste.autoplay(
        v,
        order.map(([, id]) => id),
      )
    ).slice(0, count);
    return { tracks: await d.sources().cards("track", ids, v), popular: 0 };
  }
  const radio = await d.radio.radio(v, { kind: "artist", id: artistId }, count);
  return { tracks: [...head, ...radio.tracks.filter((c) => !have.has(c.id))].slice(0, count), popular: head.length };
}

/** Beliebt on the artist page. */
export const ARTIST_POPULAR = 5;

/** The artist page in one answer (one screen, one answer): the artist and discography, Beliebt and the follow state. */
export async function artistScreen(
  d: { library: Pick<Library, "q">; charts: Pick<Charts, "popular">; follow: Pick<Follow, "following"> },
  v: Viewer,
  lv: Parameters<Library["q"]["artist"]>[0],
  artistId: string,
) {
  const [artist, popular, following] = await Promise.all([
    d.library.q.artist(lv, artistId),
    d.charts.popular(v, { artist: artistId }, ARTIST_POPULAR),
    d.follow.following(v, artistId),
  ]);
  if (!artist) throw new Problem(libraryErrors.notFound);
  return { artist, popular, following };
}
export const GENRE_POPULAR = 10;
export const GENRE_ARTISTS = 24;

/** The genre page in one answer: the genre, its most played tracks here and its artists (most albums first). */
export async function genreScreen(
  d: { library: Pick<Library, "q">; charts: Pick<Charts, "popular"> },
  v: Viewer,
  lv: Parameters<Library["q"]["genre"]>[0],
  genreId: string,
) {
  const [genre, popular, artists] = await Promise.all([
    d.library.q.genre(lv, genreId),
    d.charts.popular(v, { genre: genreId }, GENRE_POPULAR),
    d.library.q.artists(lv, { genre: genreId, all: true, sort: "albumCount", order: "desc", limit: GENRE_ARTISTS }),
  ]);
  if (!genre) throw new Problem(libraryErrors.notFound);
  return { genre, popular, artists: artists.items };
}
type Discover = {
  radio: Radio;
  wrapped: ReturnType<typeof createWrapped>;
  charts: Charts;
  similar: SimilarArtists;
  popularity: Popularity;
  page: DiscoverPage;
  accounts: Accounts;
  sources: () => MusicSources;
  playArtist(v: Viewer, artistId: string, count: number): ReturnType<typeof artistPlay>;
};
let core: (Discover & { agent(personId: string): Promise<Viewer> }) | undefined;
const started = () => {
  if (!core) throw new Error("music.discover has not started");
  return core;
};

const Input = z.object({
  action: z
    .enum([
      "history",
      "radio",
      "mixes",
      "mix",
      "wrapped",
      "chart",
      "artistTop",
      "artistPlay",
      "similar",
      "discover",
      "forYou",
      "accounts",
    ])
    .describe(
      "history: recent plays; radio: next tracks for a seed; mixes / mix: the daily mixes; wrapped: years, or one year with `year`; chart: the community Top 100; artistTop: an artist's songs in the library by how many people know them (`local`: by what was played here); artistPlay: what the artist's Abspielen plays, Beliebt then its radio; similar: artists like this one, the library's and those it lacks (request `mbid:artist:<mbid>`); discover: the Discover page: new releases of the artists they play, like or follow (last 90 days and announced; without `album` the library lacks it: request its `subject`), artists they might like and why, and albums their most played artists made that the library lacks; forYou: ListenBrainz' playlists for them; accounts: their ListenBrainz and Last.fm state.",
    ),
  seed: routes.RadioSeed.optional().describe("radio."),
  count: z.int().min(1).max(50).default(25),
  mix: z.string().optional().describe("mix: `mx_…` from mixes."),
  year: z.int().min(1970).max(2100).optional(),
  range: routes.ChartRange.default("week"),
  artist: z.string().optional().describe("artistTop, artistPlay, similar: the artist ID."),
  local: z.boolean().optional().describe("artistTop: only the household's own plays."),
  cursor: z.string().optional(),
  limit: z.int().min(1).max(200).default(20).describe("history and chart: how many rows."),
});
type Input = z.infer<typeof Input>;

async function tool(input: Input, personId: string) {
  const s = started();
  const v = await s.agent(personId);
  const need = <T>(x: T | undefined, field: string): T => {
    if (x === undefined) throw new Problem(kernelErrors.invalidInput, { field });
    return x;
  };
  switch (input.action) {
    case "history":
      return history(s.sources(), v, input);
    case "radio":
      return s.radio.radio(v, need(input.seed, "seed") as RadioSeed, input.count);
    case "mixes":
      return { items: await s.radio.mixes(v) };
    case "mix":
      return s.radio.mix(v, need(input.mix, "mix"));
    case "wrapped":
      return input.year === undefined ? { years: await s.wrapped.years(v) } : s.wrapped.wrapped(v, input.year);
    case "chart": {
      const top = await s.charts.top(v, input.range);
      return { ...top, entries: top.entries.slice(0, input.limit), more: top.entries.length > input.limit };
    }
    case "artistTop":
      return s.charts.artist(v, need(input.artist, "artist"), { local: input.local });
    case "artistPlay":
      return s.playArtist(v, need(input.artist, "artist"), input.count);
    case "similar":
      return s.similar.page(v, need(input.artist, "artist"));
    case "discover":
      return s.page.screen(v);
    case "forYou": {
      const got = await s.charts.forYou(v);
      if (got.connected) return got;
      return {
        ...got,
        why: v.kids
          ? "A kids profile gets no ListenBrainz playlists."
          : "This profile has no ListenBrainz account connected. The person connects it in Catodi Music under Settings → ListenBrainz and Last.fm, with the user token from their ListenBrainz profile settings (never through an agent). ListenBrainz then makes playlists for them every week from what they listen to; until then, offer mixes or radio.",
      };
    }
    case "accounts":
      return { items: await Promise.all((["listenbrainz", "lastfm"] as const).map((x) => s.accounts.read(v, x))) };
  }
}

export const discoverModule = defineModule<OpenAPIHono, Discover>({
  id: "music.discover",
  needs: [
    "core.db",
    "core.identity",
    "core.profiles",
    "core.settings",
    "core.tokenbox",
    "music.enrich",
    "music.library",
    "music.taste",
  ],
  schema,
  errors: [...Object.values(radioErrors), ...Object.values(wrappedErrors), ...Object.values(accountErrors)],
  env: [
    defineEnv({
      name: "LASTFM_API_KEY",
      default: "",
      reason:
        "Last.fm scrobbling needs an API account of the server; a household that wants it makes one at last.fm/api.",
      effect: "With LASTFM_API_SECRET set too, people can connect Last.fm in their settings. Read once at start.",
    }),
    defineEnv({
      name: "LASTFM_API_SECRET",
      default: "",
      secret: true,
      reason: "The shared secret of the server's Last.fm API account; it signs every Last.fm call.",
      effect: "With LASTFM_API_KEY, turns Last.fm on. Read once at start; never logged or shown.",
    }),
  ],
  jobs: {
    [SCROBBLE_JOB]: {
      everyMs: SCROBBLE_EVERY_MS,
      run: async (_p, ctx) => started().accounts.run(ctx.signal),
    },
    [SIMILAR_JOB]: {
      everyMs: 30 * 60_000,
      run: async (_p, ctx) => started().similar.fill(ctx.signal, 5 * 60_000),
    },
    // A song a second: a new library of 20,000 is through in half a day, then there is little to do.
    [POPULARITY_JOB]: {
      everyMs: 30 * 60_000,
      run: async (_p, ctx) => started().popularity.fill(ctx.signal, 20 * 60_000),
    },
  },
  start: (ctx) => {
    const taste = ctx.need(tasteModule);
    const settings = ctx.need(settingsModule);
    const db = ctx.need(dbModule);
    const key = ctx.env.LASTFM_API_KEY?.trim();
    const secret = ctx.env.LASTFM_API_SECRET?.trim();
    const listenbrainz = createListenBrainz({ log: ctx.log });
    const lastfm = createLastfm({ log: ctx.log, account: key && secret ? { key, secret } : null });
    const accounts = createAccounts({
      db,
      log: ctx.log,
      tokenbox: ctx.need(tokenboxModule),
      sources: taste.sources,
      listenbrainz,
      lastfm,
      publicUrl: () => settings.get<string>("server.publicUrl") ?? "",
    });
    // A deleted person's "created for you" answers (owner: their profile IDs) go with them (APP-54).
    ctx
      .need(identityModule)
      .onDeletePerson((tx, personId) =>
        tx
          .delete(schema.musicDiscoverCache)
          .where(
            inArray(
              schema.musicDiscoverCache.owner,
              tx.select({ id: profile.id }).from(profile).where(eq(profile.personId, personId)),
            ),
          ),
      );
    const cache = createCache({ db, log: ctx.log });
    const enabled = () => settings.get<boolean>("enrich.enabled");
    const similar = createSimilar({
      db,
      cache,
      sources: taste.sources,
      ask: listenbrainz.similarArtists,
      enabled,
    });
    const radio = createRadio({ db, taste, near: similar.near });
    const popularity = createPopularity({ db, listenbrainz, enabled });
    const charts = createCharts({
      db,
      cache,
      sources: taste.sources,
      listenbrainz,
      accounts,
      topSongs: popularity.top,
    });
    const d: Discover = {
      radio,
      wrapped: createWrapped({ sources: taste.sources }),
      charts,
      similar,
      popularity,
      page: createDiscover({ sources: taste.sources, similar, refresh: ctx.need(enrichModule).weekly, enabled }),
      accounts,
      sources: taste.sources,
      playArtist: (v, artistId, count) =>
        artistPlay({ charts, radio, taste, sources: taste.sources }, v, artistId, count),
    };
    core = { ...d, agent: viewers(ctx.need(identityModule), ctx.need(profilesModule)).agent };
    return d;
  },
  routes: (app, ctx) => {
    const identity = ctx.need(identityModule);
    const who = viewers(identity, ctx.need(profilesModule));
    const v = (c: { req: { raw: Request } }) => who.of(c.req.raw);
    app.openapi(routes.listHistory, async (c) =>
      c.json(await history(started().sources(), await v(c), c.req.valid("query")), 200),
    );
    app.openapi(routes.listHistoryTrackIds, async (c) =>
      c.json(queueIds(await historyTrackIds(started().sources(), await v(c)), c.req.valid("query")), 200),
    );
    app.openapi(routes.startRadio, async (c) => {
      const { seed, count } = c.req.valid("json");
      return c.json(await started().radio.radio(await v(c), seed, count), 200);
    });
    app.openapi(routes.listMixes, async (c) => c.json({ items: await started().radio.mixes(await v(c)) }, 200));
    app.openapi(routes.getMix, async (c) =>
      c.json(await started().radio.mix(await v(c), c.req.valid("param").mx), 200),
    );
    app.openapi(routes.listWrapped, async (c) => c.json({ years: await started().wrapped.years(await v(c)) }, 200));
    app.openapi(routes.getWrapped, async (c) =>
      c.json(await started().wrapped.wrapped(await v(c), c.req.valid("param").year), 200),
    );
    app.openapi(routes.getChart, async (c) =>
      c.json(await started().charts.top(await v(c), c.req.valid("query").range as ChartRange), 200),
    );
    app.openapi(routes.getArtistTop, async (c) =>
      c.json(
        await started().charts.artist(await v(c), c.req.valid("param").id, {
          local: c.req.valid("query").source === "local",
        }),
        200,
      ),
    );
    app.openapi(routes.getArtistScreen, async (c) => {
      const library = ctx.need(libraryModule);
      const [tv, lv] = await Promise.all([v(c), library.viewer(c.req.raw)]);
      const { follow } = ctx.need(tasteModule);
      return c.json(
        await artistScreen({ library, charts: started().charts, follow }, tv, lv, c.req.valid("param").id),
        200,
      );
    });
    app.openapi(routes.getSimilarArtists, async (c) =>
      c.json(await started().similar.page(await v(c), c.req.valid("param").id), 200),
    );
    app.openapi(routes.getDiscover, async (c) => c.json(await started().page.screen(await v(c)), 200));
    app.openapi(routes.getGenreScreen, async (c) => {
      const library = ctx.need(libraryModule);
      const [tv, lv] = await Promise.all([v(c), library.viewer(c.req.raw)]);
      return c.json(await genreScreen({ library, charts: started().charts }, tv, lv, c.req.valid("param").ge), 200);
    });
    app.openapi(routes.playArtist, async (c) =>
      c.json(await started().playArtist(await v(c), c.req.valid("param").id, c.req.valid("query").count), 200),
    );
    app.openapi(routes.getForYou, async (c) => c.json(await started().charts.forYou(await v(c)), 200));
    // A locked (shared demo) account connects no scrobbling account: the next visitor's plays would go to it.
    const unlocked = async (c: { req: { raw: Request } }) => requireUnlocked(await identity.requireMe(c.req.raw));
    app.openapi(routes.connectListenBrainz, async (c) => {
      await unlocked(c);
      return c.json(await started().accounts.connectListenBrainz(await v(c), c.req.valid("json").token), 200);
    });
    app.openapi(routes.startLastfm, async (c) => {
      await unlocked(c);
      return c.json(started().accounts.lastfmStart(await v(c)), 200);
    });
    app.openapi(routes.finishLastfm, async (c) => {
      await unlocked(c);
      const { state, token } = c.req.valid("json");
      return c.json(await started().accounts.lastfmFinish(await v(c), state, token), 200);
    });
    app.openapi(routes.getAccount, async (c) =>
      c.json(await started().accounts.read(await v(c), c.req.valid("param").service), 200),
    );
    app.openapi(routes.updateAccount, async (c) =>
      c.json(await started().accounts.update(await v(c), c.req.valid("param").service, c.req.valid("json")), 200),
    );
    app.openapi(routes.disconnectAccount, async (c) => {
      await started().accounts.disconnect(await v(c), c.req.valid("param").service);
      return c.body(null, 204);
    });
    app.openapi(routes.getScrobbleStatus, async (c) => {
      requireCan(await identity.requireMe(c.req.raw), "admin");
      return c.json({ services: await started().accounts.status() }, 200);
    });
  },
  mcpTools: [
    {
      name: "music_discover",
      description:
        "Discovery for the token owner (first profile): recent plays, a radio from a seed (never repeats within 100), the daily mixes, Wrapped, the ListenBrainz chart, an artist's top tracks, similar artists (with what the library lacks, to request), the Discover page, ListenBrainz playlists made for them, and their ListenBrainz and Last.fm accounts. Accounts are connected in the app, never through an agent.",
      scope: "watch",
      input: Input,
      run: async (input: Input, tctx) => compact(await tool(input, tctx.person)),
    },
    {
      name: "music_scrobbling",
      description:
        "For admins: ListenBrainz and Last.fm scrobbling on this server: whether each is available (Last.fm needs LASTFM_API_KEY and LASTFM_API_SECRET), how many profiles are connected, how many listens wait, the last send and one recent error code (never whose).",
      scope: "admin.read",
      covers: ["getMusicScrobbleStatus"],
      run: async () => ({ services: await started().accounts.status() }),
    },
  ],
});
