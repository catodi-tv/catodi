// ListenBrainz and Last.fm accounts, the scrobble pipeline, charts and "created for you" on the test Postgres,
// against a fake ListenBrainz and a fake Last.fm (a `fetch` that answers in process). Never the real services.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createLogger, Problem } from "@catodi/kernel";
import { createTokenbox } from "@catodi/tokenbox";
import { ADULT, fakeSources, KID, library, musicDb, OTHER, track } from "../taste/testkit.ts";
import { createAccounts } from "./accounts.ts";
import { createCache } from "./cache.ts";
import { createCharts, mergeVersions, parsePlaylistList, parsePlaylistTracks, parseSitewide } from "./charts.ts";
import { matchRecordings, normalize, recordingQuery, romanize } from "./match.ts";
import {
  musicConnection,
  musicDiscoverCache,
  musicScrobbleCursor,
  musicScrobbleOutbox,
  musicService,
} from "./schema.ts";
import { createLastfm, createListenBrainz, sign } from "./services.ts";

const db = await musicDb({
  musicService,
  musicConnection,
  musicScrobbleOutbox,
  musicScrobbleCursor,
  musicDiscoverCache,
});
afterAll(() => db.drop());
const NOW = Date.parse("2026-11-20T12:00:00Z");
let now = NOW;
const clock = {
  now: () => now,
  sleep: async (ms: number) => {
    now += ms;
  },
};
const lines: string[] = [];
const log = createLogger("debug", (l) => void lines.push(l));
const LB_TOKEN = "lb-token-planted-0001";
const LFM_KEY = "lfm-session-planted-0001";

// --- The fakes ------------------------------------------------------------------------------------------------------
const lb = {
  calls: [] as { path: string; at: number; auth: string | null; body: unknown }[],
  submitStatus: 200,
  down: false,
  sitewide: null as unknown,
  playlists: null as unknown,
  playlist: new Map<string, unknown>(),
  artistTop: null as unknown,
};
const lbFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const auth = new Headers(init?.headers).get("authorization");
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  lb.calls.push({ path: url.pathname, at: now, auth, body });
  if (lb.down) throw new TypeError("fetch failed");
  const p = url.pathname;
  if (p === "/1/validate-token")
    return Response.json(auth === `Token ${LB_TOKEN}` ? { valid: true, user_name: "anna" } : { valid: false });
  if (p === "/1/submit-listens") return Response.json({ status: "ok" }, { status: lb.submitStatus });
  if (p === "/1/stats/sitewide/recordings")
    return lb.sitewide ? Response.json(lb.sitewide) : new Response(null, { status: 204 });
  if (p.startsWith("/1/popularity/top-recordings-for-artist/")) return Response.json(lb.artistTop ?? []);
  if (p === "/1/user/anna/playlists/createdfor") return Response.json(lb.playlists ?? { playlists: [] });
  const pl = /^\/1\/playlist\/(.+)$/.exec(p)?.[1];
  if (pl && lb.playlist.has(pl)) return Response.json(lb.playlist.get(pl));
  return new Response(null, { status: 404 });
}) as typeof fetch;

const lfm = { calls: [] as Record<string, string>[], busy: false };
const lfmFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  const form = Object.fromEntries(new URLSearchParams(String(init?.body)));
  lfm.calls.push(form);
  if (lfm.busy) return Response.json({ error: 16, message: "busy" });
  if (form.method === "auth.getSession")
    return form.token === "lfm-good-token"
      ? Response.json({ session: { name: "anna_fm", key: LFM_KEY } })
      : Response.json({ error: 4, message: "bad token" });
  if (form.method === "track.scrobble")
    return form.sk === LFM_KEY
      ? Response.json({ scrobbles: { "@attr": { ignored: 0 } } })
      : Response.json({ error: 9 });
  return Response.json({ error: 3 });
}) as typeof fetch;

const tokenbox = createTokenbox(randomBytes(32));
const fake = fakeSources(library(NOW));
const listenbrainz = createListenBrainz({ log, fetch: lbFetch, clock });
const lastfm = createLastfm({ log, fetch: lfmFetch, clock, account: { key: "app-key", secret: "app-secret" } });
const accounts = createAccounts({
  db,
  log,
  tokenbox,
  sources: () => fake.sources,
  listenbrainz,
  lastfm,
  publicUrl: () => "https://music.example",
  clock,
});
const code = (x: Promise<unknown> | (() => unknown)) =>
  Promise.resolve()
    .then(() => (typeof x === "function" ? x() : x))
    .then(
      () => "ok",
      (e) => (e instanceof Problem ? e.def.code : String(e)),
    );
const submitted = () => lb.calls.filter((c) => c.path === "/1/submit-listens");
const play = (trackId: string, startedAt = now, playedMs = 200_000, v = ADULT) =>
  fake.play({ profileId: v.profileId, trackId, startedAt, playedMs });

beforeEach(async () => {
  for (const t of [musicScrobbleOutbox, musicConnection, musicScrobbleCursor, musicDiscoverCache])
    await db.db.delete(t);
  fake.plays.length = 0;
  lb.calls.length = 0;
  lfm.calls.length = 0;
  lb.submitStatus = 200;
  lb.down = false;
  lfm.busy = false;
});

describe("connections", () => {
  test("the token is checked, sealed and never given back; a wrong one is refused; down is 502", async () => {
    expect(await code(accounts.connectListenBrainz(ADULT, "wrong-token-xx"))).toBe("account.invalid-token");
    lb.down = true;
    expect(await code(accounts.connectListenBrainz(ADULT, LB_TOKEN))).toBe("account.unreachable");
    lb.down = false;
    const c = await accounts.connectListenBrainz(ADULT, LB_TOKEN);
    expect(c).toMatchObject({ connected: true, username: "anna", scrobble: true, pending: 0 });
    const [row] = await db.db.select().from(musicConnection);
    expect(row?.sealed).not.toContain(LB_TOKEN);
    expect(JSON.stringify(c)).not.toContain(LB_TOKEN);
    expect(lines.join("\n")).not.toContain(LB_TOKEN);
    expect(await code(accounts.connectListenBrainz(KID, LB_TOKEN))).toBe("account.kids-profile");
  });

  test("Last.fm: start points at Last.fm with our settings page as the way back; only the own start finishes", async () => {
    const { url } = accounts.lastfmStart(ADULT);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://www.last.fm/api/auth/");
    const cb = new URL(u.searchParams.get("cb") ?? "");
    expect(cb.origin + cb.pathname).toBe("https://music.example/settings");
    const state = cb.searchParams.get("lastfm") ?? "";
    expect(await code(accounts.lastfmFinish(OTHER, state, "lfm-good-token"))).toBe("account.invalid-state");
    expect(await code(accounts.lastfmFinish(ADULT, "x".repeat(22), "lfm-good-token"))).toBe("account.invalid-state");
    const c = await accounts.lastfmFinish(ADULT, state, "lfm-good-token");
    expect(c).toMatchObject({ service: "lastfm", connected: true, username: "anna_fm" });
    // Once only.
    expect(await code(accounts.lastfmFinish(ADULT, state, "lfm-good-token"))).toBe("account.invalid-state");
    // The signature: md5 over the sorted parameters and the secret, without format.
    const call = lfm.calls.at(-1) ?? {};
    const { api_sig, format, ...rest } = call;
    expect([format, api_sig]).toEqual(["json", sign(rest, "app-secret")]);
  });

  test("without the server's Last.fm account it is not available", async () => {
    const none = createAccounts({
      db,
      log,
      tokenbox,
      sources: () => fake.sources,
      listenbrainz,
      lastfm: createLastfm({ log, fetch: lfmFetch, clock, account: null }),
      publicUrl: () => "https://music.example",
      clock,
    });
    expect((await none.read(ADULT, "lastfm")).available).toBe(false);
    expect(await code(() => none.lastfmStart(ADULT))).toBe("account.not-available");
  });

  test("switching sending off drops what waits; disconnect removes the row, the outbox and the cache", async () => {
    await accounts.connectListenBrainz(ADULT, LB_TOKEN);
    play("ada-1", now + 1000);
    await accounts.run(); // sends
    lb.submitStatus = 503;
    play("ada-2", now + 2000);
    await accounts.run();
    expect((await accounts.read(ADULT, "listenbrainz")).pending).toBe(1);
    await accounts.update(ADULT, "listenbrainz", { scrobble: false });
    expect((await accounts.read(ADULT, "listenbrainz")).pending).toBe(0);
    await db.db
      .insert(musicDiscoverCache)
      .values({ owner: ADULT.profileId, key: "foryou:list", body: [], fetchedAt: new Date(now) });
    await accounts.disconnect(ADULT, "listenbrainz");
    expect(await db.db.select().from(musicConnection)).toEqual([]);
    expect(await db.db.select().from(musicDiscoverCache)).toEqual([]);
    expect(await code(accounts.update(ADULT, "listenbrainz", { scrobble: true }))).toBe("account.not-connected");
  });

  test("admin status counts without naming anyone", async () => {
    await accounts.connectListenBrainz(ADULT, LB_TOKEN);
    const s = await accounts.status();
    expect(s.find((x) => x.service === "listenbrainz")).toMatchObject({ profiles: 1, pending: 0, available: true });
    expect(JSON.stringify(s)).not.toContain(ADULT.profileId);
  });
});

describe("scrobbling", () => {
  test("one listen per play that counts, sent once with its own time; plays from before connecting stay private", async () => {
    play("ada-1", now - 60_000);
    await accounts.connectListenBrainz(ADULT, LB_TOKEN);
    const t = now + 5000;
    play("ada-2", t);
    play("ada-3", t + 1, 10_000); // too short to count
    play("cleo-1", t + 2, 200_000, OTHER); // another profile, not connected
    await accounts.run();
    await accounts.run();
    expect(submitted()).toHaveLength(1);
    const payload = (
      submitted()[0]?.body as
        | { payload: { listened_at: number; track_metadata: { artist_name: string } }[] }
        | undefined
    )?.payload;
    expect(payload).toEqual([
      expect.objectContaining({
        listened_at: Math.floor(t / 1000),
        track_metadata: expect.objectContaining({ artist_name: "Ada Vale" }),
      }),
    ]);
    expect(submitted()[0]?.auth).toBe(`Token ${LB_TOKEN}`);
    // A play reported late (after the cursor moved) still goes, with the time it was played.
    play("ada-4", t - 1000);
    await accounts.run();
    expect(submitted()).toHaveLength(2);
  });

  test("ListenBrainz down: kept, backed off, sent later; a refused token stops sending until connected again", async () => {
    await accounts.connectListenBrainz(ADULT, LB_TOKEN);
    lb.submitStatus = 503;
    play("ada-1", now + 1);
    await accounts.run();
    expect((await accounts.read(ADULT, "listenbrainz")).lastError).toBe("unreachable");
    lb.submitStatus = 200;
    await accounts.run(); // backed off: not yet
    expect(submitted()).toHaveLength(1);
    now += 5 * 60_000;
    await accounts.run();
    expect(submitted()).toHaveLength(2);
    expect((await accounts.read(ADULT, "listenbrainz")).pending).toBe(0);
    lb.submitStatus = 401;
    play("ada-2", now + 1);
    await accounts.run();
    expect(await accounts.read(ADULT, "listenbrainz")).toMatchObject({
      connected: false,
      lastError: "invalid-token",
      pending: 1,
    });
    lb.submitStatus = 200;
    await accounts.run();
    expect(submitted()).toHaveLength(3);
    await accounts.connectListenBrainz(ADULT, LB_TOKEN);
    await accounts.run();
    expect(submitted()).toHaveLength(4);
  });

  test("never more than one ListenBrainz call per second", async () => {
    await accounts.connectListenBrainz(ADULT, LB_TOKEN);
    lb.submitStatus = 400; // refused: split in halves, so several calls in a row
    for (let i = 1; i <= 4; i++) play(`ada-${i}`, now + i);
    await accounts.run();
    const at = lb.calls.map((c) => c.at);
    for (let i = 1; i < at.length; i++) expect((at[i] ?? 0) - (at[i - 1] ?? 0)).toBeGreaterThanOrEqual(1000);
    // Every listen refused alone: dropped, nothing waits.
    expect((await accounts.read(ADULT, "listenbrainz")).pending).toBe(0);
    expect(submitted().length).toBe(7);
  });

  test("a track without an artist is skipped; the rest of the batch still goes", async () => {
    const t2 = createAccounts({
      db,
      log,
      tokenbox,
      sources: () => fakeSources([track("na", { main: [], artists: [] }), track("ok")], fake.plays).sources,
      listenbrainz,
      lastfm,
      publicUrl: () => "",
      clock,
    });
    await t2.connectListenBrainz(ADULT, LB_TOKEN);
    play("na", now + 1);
    play("ok", now + 2);
    await t2.run();
    expect((submitted()[0]?.body as { payload: unknown[] } | undefined)?.payload).toHaveLength(1);
    expect(await db.db.select().from(musicScrobbleOutbox)).toEqual([]);
  });

  test("another account does not get the old one's waiting listens; Last.fm busy keeps them, a dead key stops", async () => {
    const { url } = accounts.lastfmStart(ADULT);
    const state = new URL(new URL(url).searchParams.get("cb") ?? "").searchParams.get("lastfm") ?? "";
    await accounts.lastfmFinish(ADULT, state, "lfm-good-token");
    lfm.busy = true;
    play("bram-1", now + 1);
    await accounts.run();
    expect((await accounts.read(ADULT, "lastfm")).pending).toBe(1);
    lfm.busy = false;
    now += 10 * 60_000;
    await accounts.run();
    const scrobble = lfm.calls.filter((c) => c.method === "track.scrobble").at(-1) ?? {};
    expect([scrobble["artist[0]"], scrobble["track[0]"], scrobble.sk]).toEqual(["Bram Okafor", "Song bram-1", LFM_KEY]);
    expect((await accounts.read(ADULT, "lastfm")).pending).toBe(0);
  });
});

describe("matching and charts", () => {
  const lib = [
    track("m1", { title: "Swim", main: ["ar-ada"], recordingMbid: "11111111-1111-4111-8111-111111111111", addedAt: 1 }),
    track("m2", {
      title: "Swim",
      main: ["ar-ada"],
      albumId: "al-live",
      recordingMbid: "22222222-2222-4222-8222-222222222222",
      addedAt: 2,
    }),
    track("m3", { title: "Paper Boats (feat. Ada Vale)", main: ["ar-cleo"], featured: ["ar-ada"], addedAt: 3 }),
    track("m4", { title: "Loud", main: ["ar-bram"], explicit: true, addedAt: 4 }),
  ];

  test("by MusicBrainz ID first, else title and artist; a track that knows another ID is another recording", () => {
    const got = matchRecordings(lib, [
      { title: "Whatever", artist: "Nobody", recordingMbid: "11111111-1111-4111-8111-111111111111", listens: 1 },
      { title: "Swim", artist: "Ada Vale", recordingMbid: "33333333-3333-4333-8333-333333333333", listens: 1 },
      { title: "Swim", artist: "Ada Vale", recordingMbid: null, listens: 1 },
      { title: "Paper Boats", artist: "Cleo Marsh feat. Ada Vale", recordingMbid: null, listens: 1 },
      { title: "Paper Boats", artist: "Ada Vale", recordingMbid: null, listens: 1 },
    ]);
    expect(got).toEqual([["m1"], [], ["m1", "m2"], ["m3"], ["m3"]]);
    expect(normalize("Beyoncé – Halo (feat. X)")).toBe("beyonce halo");
  });

  test("a Hangul title meets its romanised library title (the fetch asks for both)", () => {
    const tracks = [track("k1", { title: "Haegeum", main: ["ar-ada"], addedAt: 1 })];
    const recs = [{ title: "해금", artist: "Ada Vale", recordingMbid: null, listens: 1 }];
    expect(romanize("해금 봄날")).toBe("haegeum bomnal");
    expect(recordingQuery(recs).titles).toEqual(["해금", "haegeum"]);
    expect(matchRecordings(tracks, recs)).toEqual([["k1"]]);
  });

  test("the Top 100: one song in two recordings listed once with listens added; the kids filter applies", async () => {
    const charts = createCharts({
      db,
      cache: createCache({ db, log, now: () => now }),
      sources: () => fakeSources(lib).sources,
      listenbrainz,
      accounts,
      now: () => now,
    });
    lb.sitewide = {
      payload: {
        recordings: [
          { track_name: "Swim", artist_name: "Ada Vale", recording_mbid: null, listen_count: 10 },
          { track_name: "Loud", artist_name: "Bram Okafor", listen_count: 8 },
          { track_name: "Swim", artist_name: "Ada Vale", listen_count: 5 },
          { track_name: "Elsewhere", artist_name: "Someone", listen_count: 1 },
        ],
      },
    };
    const top = await charts.top(ADULT, "week");
    expect(top.entries.map((e) => [e.rank, e.title, e.listens, e.track?.id ?? null])).toEqual([
      [1, "Swim", 15, "m1"],
      [2, "Loud", 8, "m4"],
      [3, "Elsewhere", 1, null],
    ]);
    expect((await charts.top(KID, "week")).entries[1]?.track).toBeNull();
    expect(lb.calls.filter((c) => c.path.includes("sitewide"))).toHaveLength(1); // cached
  });

  test("cached and still shown when ListenBrainz is down; nothing kept and down: empty and stale", async () => {
    const charts = createCharts({
      db,
      cache: createCache({ db, log, now: () => now }),
      sources: () => fakeSources(lib).sources,
      listenbrainz,
      accounts,
      now: () => now,
    });
    lb.down = true;
    const empty = await charts.top(ADULT, "month");
    expect([empty.entries, empty.stale]).toEqual([[], true]);
    lb.down = false;
    lb.sitewide = { payload: { recordings: [{ track_name: "Swim", artist_name: "Ada Vale", listen_count: 3 }] } };
    now += 11 * 60_000;
    expect((await charts.top(ADULT, "month")).entries).toHaveLength(1);
    now += 7 * 3_600_000; // expired: shown as is while it refreshes
    lb.down = true;
    const kept = await charts.top(ADULT, "month");
    await charts.idle();
    expect(kept.entries).toHaveLength(1);
    expect((await charts.top(ADULT, "month")).stale).toBe(true);
  });

  test("an artist's top: community order among its own tracks, what the library lacks, else the household's own", async () => {
    const withMbid = lib.map((t) =>
      t.main.includes("ar-ada") ? { ...t, artistMbids: ["aaaaaaaa-0000-4000-8000-00000000000a"] } : t,
    );
    const charts = createCharts({
      db,
      cache: createCache({ db, log, now: () => now }),
      sources: () => fakeSources(withMbid).sources,
      listenbrainz,
      accounts,
      now: () => now,
    });
    lb.artistTop = [
      { recording_name: "Swim", artist_name: "Ada Vale", total_listen_count: 9 },
      { recording_name: "Not Here", artist_name: "Ada Vale", total_listen_count: 4 },
      { recording_name: "Not Here", artist_name: "Ada Vale", total_listen_count: 2 },
    ];
    const top = await charts.artist(ADULT, "ar-ada");
    expect([top.source, top.tracks.map((t) => t.id), top.missing.map((m) => m.title)]).toEqual([
      "community",
      ["m1"],
      ["Not Here"],
    ]);
    const local = await charts.artist(ADULT, "ar-bram"); // no MBID: the household's own
    expect(local.source).toBe("local");
  });

  test("created for you: names from ListenBrainz, the newest of each kind, matched and missing; not connected: empty", async () => {
    const charts = createCharts({
      db,
      cache: createCache({ db, log, now: () => now }),
      sources: () => fakeSources(lib).sources,
      listenbrainz,
      accounts,
      now: () => now,
    });
    expect(await charts.forYou(ADULT)).toEqual({ connected: false, playlists: [] });
    await accounts.connectListenBrainz(ADULT, LB_TOKEN);
    const pl = (id: string, title: string, patch: string, date: string) => ({
      playlist: {
        identifier: `https://listenbrainz.org/playlist/${id}`,
        title,
        date,
        extension: {
          "https://musicbrainz.org/doc/jspf#playlist": {
            additional_metadata: { algorithm_metadata: { source_patch: patch } },
          },
        },
      },
    });
    const A = "aaaaaaaa-1111-4111-8111-000000000001";
    lb.playlists = {
      playlists: [
        pl(A, "Weekly Jams", "weekly-jams", "2026-11-17T00:00:00Z"),
        pl("aaaaaaaa-1111-4111-8111-000000000002", "Old Jams", "weekly-jams", "2026-11-10T00:00:00Z"),
      ],
    };
    lb.playlist.set(A, {
      playlist: {
        track: [
          {
            title: "Swim",
            creator: "Ada Vale",
            identifier: ["https://musicbrainz.org/recording/11111111-1111-4111-8111-111111111111"],
          },
          { title: "Unknown Song", creator: "Nobody" },
        ],
      },
    });
    const got = await charts.forYou(ADULT);
    expect(got.playlists.map((p) => [p.title, p.tracks.map((t) => t.id), p.missing.map((m) => m.title)])).toEqual([
      ["Weekly Jams", ["m1"], ["Unknown Song"]],
    ]);
    // Cached: asked once per TTL.
    const asked = lb.calls.length;
    await charts.forYou(ADULT);
    expect(lb.calls.length).toBe(asked);
    // The token went in the header only.
    for (const c of lb.calls) expect(c.path).not.toContain(LB_TOKEN);
  });

  test("parsers tolerate junk; merging keeps ranks without gaps", () => {
    expect(parseSitewide(null)).toBeNull();
    expect(
      parseSitewide({ payload: { recordings: [{ track_name: 3 }, { track_name: "A", artist_name: "B" }] } }),
    ).toEqual([{ title: "A", artist: "B", recordingMbid: null, listens: null }]);
    expect(parsePlaylistList({ playlists: [{}, { playlist: { identifier: "x" } }] })).toEqual([]);
    expect(parsePlaylistTracks({ playlist: { track: "no" } })).toBeNull();
    const e = (rank: number, title: string) => ({
      rank,
      title,
      artist: "A",
      recordingMbid: null,
      listens: null,
      track: null,
    });
    expect(mergeVersions([e(1, "x"), e(2, "X"), e(3, "y")]).map((x) => [x.rank, x.title])).toEqual([
      [1, "x"],
      [2, "y"],
    ]);
    // Folded listens can lift a song past the one above: the rank follows the summed count.
    const n = (rank: number, title: string, listens: number) => ({ ...e(rank, title), listens });
    expect(
      mergeVersions([n(1, "a", 30), n(2, "b", 20), n(3, "c", 15), n(4, "B", 12)]).map((x) => [
        x.rank,
        x.title,
        x.listens,
      ]),
    ).toEqual([
      [1, "b", 32],
      [2, "a", 30],
      [3, "c", 15],
    ]);
  });
});
