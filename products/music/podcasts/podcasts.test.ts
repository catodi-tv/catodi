// music.podcasts on the test Postgres against the fake feed host (fakefeed.ts): the fetch rules (private addresses,
// redirects, rebinding, limits), the feed parser, subscribing, sharing, kids, refresh, downloads, resume points and
// the cap. Never the internet: made-up names resolve to a public test address that only the socket maps here.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, type ModuleContext, Problem } from "@catodi/kernel";
import { createShare } from "@catodi/share";
import { OpenAPIHono } from "@hono/zod-openapi";
import { eq, sql } from "drizzle-orm";
import { ADULT, KID, musicDb, OTHER } from "../taste/testkit.ts";
import { serveFakeFeed, silentMp3 } from "./fakefeed.ts";
import { parseFeed } from "./feed.ts";
import { createGuardedFetch, FetchError, isRefusedAddress } from "./fetch.ts";
import { podcastsModule } from "./index.ts";
import { audioOf, createPodcasts, DOWNLOAD_JOB } from "./podcasts.ts";
import {
  musicEpisode,
  musicEpisodeProgress,
  musicEpisodeState,
  musicPodcast,
  musicPodcastSubscription,
} from "./schema.ts";

const PUBLIC = "203.0.113.10";
let fake: ReturnType<typeof serveFakeFeed>;
let FEED: string;
const resolve = async (host: string) =>
  ({
    "feed.test": [PUBLIC],
    "local.test": ["127.0.0.1"],
    "mixed.test": [PUBLIC, "10.1.2.3"],
    "meta.test": ["169.254.169.254"],
    "v6.test": ["::ffff:192.168.1.1"],
  })[host] ?? [];
const dial = (ip: string) => (ip === PUBLIC ? "127.0.0.1" : ip);
const lines: string[] = [];
const log = createLogger("debug", (l) => void lines.push(l));

beforeAll(() => {
  fake = serveFakeFeed({ base: "", explicit: [2] });
  fake.state.base = `http://feed.test:${fake.port}`;
  FEED = `${fake.state.base}/feed.xml`;
});
afterAll(() => fake.stop());

describe("fetch rules", () => {
  const get = createGuardedFetch({ resolve, dial });
  const lim = { maxBytes: 1024 * 1024, timeoutMs: 2000 };
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e) => (e instanceof FetchError ? e.code : String(e)),
    );
  const at = (path: string) => FEED.replace("/feed.xml", path);

  test("addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.1",
      "172.16.5.4",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd00:ec2::254",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "64:ff9b::a00:1",
      "2002:c0a8:101::1",
      "::7f00:1",
      "2001:0:4136:e378:8000:63bf:3fff:fdd2",
      "not an ip",
    ])
      expect([ip, isRefusedAddress(ip)]).toEqual([ip, true]);
    for (const ip of ["203.0.113.10", "1.1.1.1", "2606:4700::1111"])
      expect([ip, isRefusedAddress(ip)]).toEqual([ip, false]);
  });

  test("a public name is fetched; loopback, private, link-local and v4-mapped are refused by literal and by name", async () => {
    expect((await get(FEED, lim)).status).toBe(200);
    const port = fake.port;
    for (const url of [
      `http://127.0.0.1:${port}/feed.xml`,
      `http://[::1]:${port}/feed.xml`,
      `http://[::ffff:127.0.0.1]:${port}/feed.xml`,
      "http://169.254.169.254/latest/meta-data",
      `http://local.test:${port}/feed.xml`,
      `http://mixed.test:${port}/feed.xml`,
      "http://meta.test/",
      "http://v6.test/",
    ])
      expect([url, await code(get(url, lim))]).toEqual([url, "private_address"]);
  });

  test("every redirect hop is checked again; the socket connects to the address that was checked", async () => {
    expect(
      await code(get(at(`/redirect?to=${encodeURIComponent(`http://127.0.0.1:${fake.port}/feed.xml`)}`), lim)),
    ).toBe("private_address");
    expect(await code(get(at(`/redirect?to=${encodeURIComponent(FEED)}`), lim))).toBe("ok");
    expect(await code(get(at("/loop"), lim))).toBe("unreachable");
    // A tracker chain as real podcast hosts use (NPR: four hops before the CDN) is followed (MUSIC-29).
    let chain = FEED;
    for (let i = 0; i < 4; i++) chain = at(`/redirect?to=${encodeURIComponent(chain)}`);
    expect(await code(get(chain, lim))).toBe("ok");
    let n = 0;
    const flip = createGuardedFetch({ resolve: async () => (n++ === 0 ? [PUBLIC] : ["127.0.0.1"]), dial });
    expect(await code(flip(FEED, lim))).toBe("ok");
    expect(await code(flip(FEED, lim))).toBe("private_address");
  });

  test("an error page or a redirect with an endless body: its status counts, the body is never read", async () => {
    expect(await code(get(at("/big-stream?status=500"), lim))).toBe("http_error");
    expect((await get(at(`/big-stream?status=302&to=${encodeURIComponent(FEED)}`), lim)).status).toBe(200);
    const inside = encodeURIComponent(`http://127.0.0.1:${fake.port}/feed.xml`);
    expect(await code(get(at(`/big-stream?status=302&to=${inside}`), lim))).toBe("private_address");
  });

  test("size and time limits; only http(s) without credentials; unknown names", async () => {
    expect(await code(get(at("/big-stream"), lim))).toBe("too_large");
    expect(await code(get(at("/slow"), { maxBytes: 1024, timeoutMs: 300 }))).toBe("timeout");
    expect(await code(get("file:///etc/passwd", lim))).toBe("bad_url");
    expect(await code(get(`http://u:p@feed.test:${fake.port}/feed.xml`, lim))).toBe("bad_url");
    expect(await code(get("http://nowhere.test/feed.xml", lim))).toBe("unreachable");
  });
});

describe("feed parsing and audio types", () => {
  test("channel, items newest first, CDATA, entities, durations, explicit; not a feed", () => {
    const feed = parseFeed(fake.feed());
    expect([feed?.title, feed?.author]).toEqual(["The Fake Hour", "Fake Host"]);
    expect(feed?.episodes.map((e) => e.guid)).toEqual(["ep-3", "ep-2", "ep-1"]);
    expect(feed?.episodes[0]).toMatchObject({ title: "Episode 3 & friends", durationMs: 3000, explicit: false });
    expect(feed?.episodes[0]?.description).toBe("Notes for episode 3");
    expect(feed?.episodes[1]?.explicit).toBe(true);
    expect(parseFeed("<html><body>hi</body></html>")).toBeNull();
    expect(parseFeed('<!DOCTYPE x [<!ENTITY a "b">]><rss><channel><title>x</title></channel></rss>')).toBeNull();
  });

  test("a hostile feed of unclosed tags parses in linear time", () => {
    const head = "<rss><channel><title>x</title>";
    const ok = '<item><title>a</title><enclosure url="http://h/a.mp3"/></item>';
    const xml = `${head}${"<item>".repeat(200_000)}${ok}</channel></rss>`;
    const t = performance.now();
    expect(parseFeed(xml)?.episodes.map((e) => e.title)).toEqual(["a"]);
    expect(performance.now() - t).toBeLessThan(1500);
  });

  test("the stored file's type comes from its bytes", () => {
    const bytes = (...b: number[]) => new Uint8Array([...b, ...new Array(64).fill(0)]);
    const text = (s: string, at = 0) => {
      const u = new Uint8Array(64);
      u.set(
        [...s].map((c) => c.charCodeAt(0)),
        at,
      );
      return u;
    };
    expect(audioOf(silentMp3(1))?.ext).toBe("mp3");
    expect(audioOf(text("ID3"))?.ext).toBe("mp3");
    expect(audioOf(bytes(0xff, 0xf1))?.ext).toBe("aac");
    expect(audioOf(text("ftyp", 4))?.ext).toBe("m4a");
    const opus = text("OggS");
    opus.set(
      [..."OpusHead"].map((c) => c.charCodeAt(0)),
      28,
    );
    expect(audioOf(opus)?.ext).toBe("opus");
    expect(audioOf(text("<html>"))).toBeNull();
  });
});

describe("podcasts", () => {
  let db: Awaited<ReturnType<typeof musicDb>>;
  let dataDir: string;
  let pods: ReturnType<typeof createPodcasts>;
  let queued: { kind: string; payload: unknown }[];
  let clock = Date.parse("2026-11-20T12:00:00Z");
  let cap = 5000;
  let enabled = true;
  const code = (p: Promise<unknown>) =>
    p.then(
      () => "ok",
      (e) => (e instanceof Problem ? `${e.def.code}${e.params.reason ? `:${e.params.reason}` : ""}` : String(e)),
    );
  const runJobs = async () => {
    while (queued.length) {
      const j = queued.shift() as { kind: string; payload: { episodeId?: string; podcastId?: string } };
      if (j.kind === DOWNLOAD_JOB && j.payload.episodeId) await pods.download(j.payload.episodeId);
      else if (j.payload.podcastId) await pods.refresh(j.payload.podcastId);
    }
  };

  beforeAll(async () => {
    db = await musicDb({
      musicEpisodeState,
      musicPodcast,
      musicPodcastSubscription,
      musicEpisode,
      musicEpisodeProgress,
    });
  });
  afterAll(async () => {
    await db.drop();
    await rm(dataDir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    await db.db.delete(musicPodcast);
    dataDir = await mkdtemp(join(tmpdir(), "catodi-pod-"));
    queued = [];
    cap = 5000;
    enabled = true;
    pods = createPodcasts({
      db,
      log,
      dataDir,
      capMb: () => cap,
      enabled: () => enabled,
      enqueue: async (kind, payload) => void queued.push({ kind, payload }),
      now: () => clock,
      art: (pc) => `art/${pc}`,
      resolve,
      dial,
    });
  });
  const episodes = (v = ADULT, id = "", q: { unplayed?: boolean } = {}) => pods.episodes(v, id, { limit: 50, ...q });

  test("subscribe reads the feed, stores the cover and keeps the latest episodes (3) on the server", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    expect(p).toMatchObject({
      title: "The Fake Hour",
      author: "Fake Host",
      episodes: 3,
      unplayed: 3,
      hasArt: true,
      lastError: null,
    });
    expect(p.id.startsWith("pc_")).toBe(true);
    expect(queued.map((q) => q.kind)).toEqual([DOWNLOAD_JOB, DOWNLOAD_JOB, DOWNLOAD_JOB]);
    await runJobs();
    const page = await episodes(ADULT, p.id);
    expect(page.items.map((e) => [e.title, e.state])).toEqual([
      ["Episode 3 & friends", "stored"],
      ["Episode 2 & friends", "stored"],
      ["Episode 1 & friends", "stored"],
    ]);
    expect(await readdir(join(dataDir, "podcasts", p.id))).toContain(`${page.items[0]?.id}.mp3`);
    expect((await pods.file(page.items[0]?.id ?? "", ADULT))?.mimeType).toBe("audio/mpeg");
    expect(await pods.file(page.items[0]?.id ?? "", OTHER)).toBeNull();
  });

  test("ADMIN-26: podcasts off refuses subscribe, refresh and download, and the jobs fetch nothing", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    const ep = (await episodes(ADULT, p.id)).items[0]?.id ?? "";
    clock += 60_000;
    enabled = false;
    expect(await code(pods.subscribe(OTHER, FEED))).toBe("podcast.off");
    expect(await code(pods.refreshOne(ADULT, p.id))).toBe("podcast.off");
    expect(await code(pods.requestDownload(ADULT, ep))).toBe("podcast.off");
    // The three downloads subscribing queued run while off: nothing is fetched or stored.
    expect(queued).toHaveLength(3);
    await runJobs();
    await pods.refresh(p.id);
    await pods.refreshAll();
    expect(queued).toEqual([]);
    expect(await pods.playable([ep], ADULT, true)).toEqual([]);
    const after = await episodes(ADULT, p.id);
    expect(after.items.map((e) => e.state)).toEqual(["queued", "queued", "queued"]);
    expect((await pods.get(ADULT, p.id)).lastRefreshAt).toBe(p.lastRefreshAt);
    expect((await readdir(join(dataDir, "podcasts", p.id))).filter((f) => f.endsWith(".mp3"))).toEqual([]);
    // Listing still works; on again, a download goes through.
    expect((await pods.list(ADULT)).map((x) => x.id)).toEqual([p.id]);
    enabled = true;
    await pods.download(ep);
    expect((await episodes(ADULT, p.id)).items[0]?.state).toBe("stored");
  });

  test("two downloads of one episode at once fetch it once; one a stopped server left behind is taken again", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    const ep = (await episodes(ADULT, p.id)).items[0]?.id ?? "";
    fake.state.calls.length = 0;
    fake.state.enclosureDelayMs = 50;
    await Promise.all([pods.download(ep), pods.download(ep)]).finally(() => {
      fake.state.enclosureDelayMs = 0;
    });
    expect(fake.state.calls.filter((c) => c.startsWith("/ep/"))).toHaveLength(1);
    expect((await episodes(ADULT, p.id)).items[0]?.state).toBe("stored");
    expect((await readdir(join(dataDir, "podcasts", p.id))).filter((f) => f.endsWith(".part"))).toEqual([]);
    const other = (await episodes(ADULT, p.id)).items[1]?.id ?? "";
    await db.db.update(musicEpisode).set({ state: "downloading" }).where(eq(musicEpisode.id, other));
    await pods.download(other);
    expect((await episodes(ADULT, p.id)).items[1]?.state).toBe("downloading");
    await pods.recover();
    await pods.download(other);
    expect((await episodes(ADULT, p.id)).items[1]?.state).toBe("stored");
  });

  test("a feed that cannot be used is refused with its reason and nothing is stored", async () => {
    expect(await code(pods.subscribe(ADULT, FEED.replace("/feed.xml", "/page.html")))).toBe(
      "podcast.feed-unusable:not_a_feed",
    );
    expect(await code(pods.subscribe(ADULT, `http://127.0.0.1:${fake.port}/feed.xml`))).toBe(
      "podcast.feed-unusable:private_address",
    );
    expect(await pods.list(ADULT)).toEqual([]);
  });

  test("a second subscriber shares the feed; only subscribers see it; the last one out removes the files", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    await runJobs();
    expect(await code(pods.get(OTHER, p.id))).toBe("podcast.not-found");
    const again = await pods.subscribe(OTHER, FEED);
    expect(again.id).toBe(p.id);
    expect(queued).toEqual([]);
    await pods.unsubscribe(ADULT, p.id);
    expect((await pods.get(OTHER, p.id)).id).toBe(p.id);
    await pods.unsubscribe(OTHER, p.id);
    expect(await readdir(join(dataDir, "podcasts"))).toEqual([]);
    expect(await db.db.select().from(musicPodcast)).toEqual([]);
  });

  test("kids: explicit episodes hidden, an explicit feed not listed, opened or subscribed", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    await pods.subscribe(KID, FEED);
    expect((await episodes(KID, p.id)).items.map((e) => e.title)).toEqual([
      "Episode 3 & friends",
      "Episode 1 & friends",
    ]);
    fake.state.explicit = true;
    fake.state.etag = "v-explicit";
    try {
      await pods.refresh(p.id);
      expect(await pods.list(KID)).toEqual([]);
      expect(await code(pods.get(KID, p.id))).toBe("podcast.not-found");
      expect((await pods.get(ADULT, p.id)).id).toBe(p.id);
    } finally {
      fake.state.explicit = false;
      fake.state.etag = "v1";
    }
  });

  test("playable: stored episodes as tracks, an older one is fetched on demand only when asked, kids and strangers refused", async () => {
    fake.state.episodes = 5;
    try {
      const p = await pods.subscribe(ADULT, FEED);
      await runJobs();
      const all = (await episodes(ADULT, p.id)).items;
      const [newest, , , old] = all;
      const [one] = await pods.playable([newest?.id ?? ""], ADULT, false);
      expect(one).toMatchObject({
        title: "Episode 5 & friends",
        artist: "Fake Host",
        album: "The Fake Hour",
        codec: "mp3",
      });
      // A path the cast can sign (round 3: casting an episode failed on an already signed URL).
      expect(one?.art).toBe(`pcart/${p.id}`);
      expect(createShare(Buffer.alloc(32)).url(one?.art ?? "")).toStartWith("/s/");
      expect(one?.durationMs).toBeGreaterThan(0);
      // Not stored: nothing without `fetch` (a list or lookup never downloads), stored after one play.
      expect(await pods.playable([old?.id ?? ""], ADULT, false)).toEqual([]);
      expect((await pods.playable([old?.id ?? ""], ADULT, true)).map((t) => t.title)).toEqual(["Episode 2 & friends"]);
      expect((await episodes(ADULT, p.id)).items[3]?.state).toBe("stored");
      // Another profile does not see it; a signed URL's fetch (null) does; a kid gets no explicit episode.
      expect(await pods.playable([newest?.id ?? ""], OTHER, true)).toEqual([]);
      expect(await pods.playable([newest?.id ?? ""], null, false)).toHaveLength(1);
      await pods.subscribe(KID, FEED);
      expect(await pods.playable([all[3]?.id ?? ""], KID, true)).toEqual([]);
    } finally {
      fake.state.episodes = 3;
    }
  });

  test("POST /me/episodes/lookup: queue items carry a signed cover URL (H1: the bare path lost covers on reload)", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    await runJobs();
    const [newest] = (await episodes(ADULT, p.id)).items;
    const handles: Record<string, unknown> = {
      "core.db": db,
      "core.jobs": { enqueue: async () => {} },
      "core.settings": { get: () => cap },
      "core.identity": { requireMe: async () => ({ person: { id: ADULT.personId } }) },
      "core.profiles": { active: async () => ({ id: ADULT.profileId, kidsMaxAge: null }) },
      "music.stream": { useEpisodes: () => {} },
    };
    const ctx = { log, env: { CATODI_DATA: dataDir }, need: (m: { id: string }) => handles[m.id] };
    await podcastsModule.start?.(ctx as unknown as ModuleContext);
    const app = new OpenAPIHono();
    podcastsModule.routes?.(app, ctx as unknown as ModuleContext);
    const res = await app.request("/api/v1/me/episodes/lookup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: [newest?.id] }),
    });
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as { items: { artUrl: string | null }[] };
    expect(items[0]?.artUrl).toMatch(new RegExp(`^/s/[^/]+/pcart/${p.id}$`));
    // The signed URL opens the cover on the same routes.
    expect((await app.request(items[0]?.artUrl ?? "")).status).toBe(200);
  });

  test("only the latest 3 episodes are fetched on their own; older ones wait until someone asks", async () => {
    fake.state.episodes = 5;
    try {
      const p = await pods.subscribe(ADULT, FEED);
      await runJobs();
      expect((await episodes(ADULT, p.id)).items.map((e) => e.state)).toEqual([
        "stored",
        "stored",
        "stored",
        "remote",
        "remote",
      ]);
      // A refresh with nothing new queues nothing more, and an evicted episode is not fetched again by itself.
      await pods.refresh(p.id);
      expect(queued).toEqual([]);
    } finally {
      fake.state.episodes = 3;
    }
  });

  test("an unchanged feed costs one 304; new episodes are picked up; a failing refresh keeps them and stores the code", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    await runJobs();
    fake.state.calls.length = 0;
    await pods.refreshAll();
    expect(fake.state.calls).toEqual(["/feed.xml"]);
    fake.state.episodes = 4;
    fake.state.etag = "v2";
    try {
      await pods.refreshOne(ADULT, p.id);
      await runJobs();
      expect((await episodes(ADULT, p.id)).items[0]).toMatchObject({ title: "Episode 4 & friends", state: "stored" });
    } finally {
      fake.state.episodes = 3;
      fake.state.etag = "v1";
    }
    await db.db.update(musicPodcast).set({ feedUrl: FEED.replace("/feed.xml", "/nothing-here"), etag: null });
    await pods.refresh(p.id);
    expect(await pods.get(ADULT, p.id)).toMatchObject({ lastError: "http_error", episodes: 4 });
  });

  test("episodes at new addresses (a moved show, signed links): fetched from there, a stored one stays as it is", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    const [stored, waiting] = (await episodes(ADULT, p.id)).items.map((e) => e.id);
    await pods.download(stored ?? "");
    queued = [];
    const { base } = fake.state;
    fake.state.base = `${base}/moved`;
    fake.state.etag = "v-moved";
    fake.state.calls.length = 0;
    try {
      await pods.refresh(p.id);
      const rows = await db.db.select().from(musicEpisode);
      expect(rows.map((e) => e.enclosureUrl).sort()).toEqual([1, 2, 3].map((n) => `${base}/moved/ep/${n}.mp3`));
      expect(queued).toEqual([]);
      expect((await episodes(ADULT, p.id)).items.map((e) => e.state)).toEqual(["stored", "queued", "queued"]);
      await pods.download(waiting ?? "");
      expect(fake.state.calls).toEqual(["/feed.xml", "/moved/ep/2.mp3"]);
    } finally {
      fake.state.base = base;
      fake.state.etag = "v1";
    }
  });

  test("an enclosure that is not audio fails and leaves no file; a lost file shows evicted and downloads again", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    queued = [];
    const [first, second] = (await episodes(ADULT, p.id)).items;
    await db.db
      .update(musicEpisode)
      .set({ enclosureUrl: FEED.replace("/feed.xml", "/not-audio.mp3") })
      .where(eq(musicEpisode.id, second?.id ?? ""));
    await pods.requestDownload(ADULT, second?.id ?? "");
    await runJobs();
    expect((await episodes(ADULT, p.id)).items[1]?.state).toBe("failed");
    expect((await readdir(join(dataDir, "podcasts", p.id))).filter((f) => f.endsWith(".part"))).toEqual([]);
    await pods.download(first?.id ?? "");
    await rm(join(dataDir, "podcasts", p.id), { recursive: true, force: true });
    expect(await pods.file(first?.id ?? "", ADULT)).toBeNull();
    expect((await episodes(ADULT, p.id)).items[0]?.state).toBe("evicted");
    await pods.requestDownload(ADULT, first?.id ?? "");
    await runJobs();
    expect((await episodes(ADULT, p.id)).items[0]?.state).toBe("stored");
  });

  test("resume on another device: the later updatedAt wins, never one from the future; unplayed counts", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    const ep = (await episodes(ADULT, p.id)).items[0]?.id ?? "";
    const iso = (t: number) => new Date(t).toISOString();
    expect(await pods.progress(ADULT, ep)).toEqual({ positionMs: 0, completed: false, updatedAt: null });
    expect(
      (await pods.setProgress(ADULT, ep, { positionMs: 60_000, completed: false, updatedAt: iso(clock - 100) }))
        .positionMs,
    ).toBe(60_000);
    expect(
      (await pods.setProgress(ADULT, ep, { positionMs: 5_000, completed: false, updatedAt: iso(clock - 500) }))
        .positionMs,
    ).toBe(60_000);
    expect(
      await pods.setProgress(ADULT, ep, { positionMs: 90_000, completed: false, updatedAt: iso(clock + 999_999) }),
    ).toEqual({
      positionMs: 90_000,
      completed: false,
      updatedAt: iso(clock),
    });
    expect(await code(pods.progress(OTHER, ep))).toBe("podcast.not-found");
    clock += 1;
    await pods.setProgress(ADULT, ep, { positionMs: 3000, completed: true, updatedAt: iso(clock) });
    expect((await pods.get(ADULT, p.id)).unplayed).toBe(2);
    expect((await episodes(ADULT, p.id, { unplayed: true })).items).toHaveLength(2);
  });

  test("latest: every show in one list, what was started on top, finished ones gone; others' shows and explicit ones left out", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    const [third, second, first] = (await episodes(ADULT, p.id)).items.map((e) => e.id) as [string, string, string];
    const all = async (v = ADULT) => (await pods.latest(v, { limit: 50 })).items;
    expect((await all()).map((e) => e.id)).toEqual([third, second, first]);
    expect((await all())[0]).toMatchObject({ podcast: "The Fake Hour", author: "Fake Host", artUrl: `art/${p.id}` });
    clock += 2000;
    const at = (ms: number) => new Date(clock - ms).toISOString();
    await pods.setProgress(ADULT, second, { positionMs: 1000, completed: false, updatedAt: at(1000) });
    await pods.setProgress(ADULT, first, { positionMs: 500, completed: false, updatedAt: at(500) });
    expect((await all()).map((e) => e.id)).toEqual([first, second, third]);
    await pods.setProgress(ADULT, first, { positionMs: 0, completed: true, updatedAt: at(0) });
    expect((await all()).map((e) => e.id)).toEqual([second, third]);
    const page = await pods.latest(ADULT, { limit: 1 });
    expect((await pods.latest(ADULT, { limit: 1, cursor: page.nextCursor ?? "" })).items[0]?.id).toBe(third);
    expect(await all(OTHER)).toEqual([]);
    await pods.subscribe(KID, FEED);
    expect((await all(KID)).map((e) => e.id)).toEqual([third, first]); // the second is explicit
  });

  test("lookup: a queued episode that is not on the server yet stays a queue item; strangers get nothing", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    const [newest] = (await episodes(ADULT, p.id)).items;
    expect(newest?.state).toBe("queued");
    expect(await pods.lookup(ADULT, [newest?.id ?? ""])).toMatchObject([{ podcastId: p.id, podcast: "The Fake Hour" }]);
    expect(await pods.lookup(OTHER, [newest?.id ?? ""])).toEqual([]);
  });

  test("the cap evicts the oldest played episodes first, never one in progress; storage for admins", async () => {
    const p = await pods.subscribe(ADULT, FEED);
    await runJobs();
    const [, e2, e1] = (await episodes(ADULT, p.id)).items.map((e) => e.id);
    clock += 1;
    await pods.download(e1 ?? "");
    clock += 1;
    await pods.download(e2 ?? "");
    const iso = new Date(clock).toISOString();
    await pods.setProgress(ADULT, e1 ?? "", { positionMs: 1000, completed: true, updatedAt: iso });
    await pods.subscribe(OTHER, FEED);
    await pods.setProgress(OTHER, e2 ?? "", { positionMs: 1000, completed: false, updatedAt: iso });
    expect(await pods.storage()).toMatchObject({ episodes: 3, feeds: 1, capBytes: 5000 * 1024 * 1024 });
    // Make each file count as megabytes, then a cap that holds two of the three.
    await db.db.update(musicEpisode).set({ bytes: sql`${musicEpisode.bytes} * 1048576` });
    const sizes = (await db.db.select().from(musicEpisode)).map((e) => (e.bytes ?? 0) / 1048576).sort((a, b) => b - a);
    cap = (sizes[0] ?? 0) + (sizes[1] ?? 0);
    await pods.evict();
    const states = async () => (await episodes(ADULT, p.id)).items.map((e) => e.state);
    expect(await states()).toEqual(["stored", "stored", "evicted"]);
    cap = 100;
    await pods.evict();
    expect(await states()).toEqual(["evicted", "stored", "evicted"]);
  });

  test("logs never carry a feed or enclosure URL", () => {
    expect(lines.filter((l) => l.includes("feed.test") || l.includes("127.0.0.1"))).toEqual([]);
  });
});
