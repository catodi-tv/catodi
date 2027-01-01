// W7.2 acceptance, end to end over real HTTP: a fake UPnP renderer plays a person's queue. The test is the phone:
// it finds the renderer (packages/upnp), reports it, builds a queue (music.queue), asks music.rooms for a cast URL
// per item, chooses the stream from the device profile, and hands the tracks over with SetAVTransportURI and
// SetNextAVTransportURI. The renderer fetches every URL it is given from the server, as a real one would.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeRenderer } from "@catodi/fake-renderer";
import { person } from "@catodi/identity";
import { createLogger } from "@catodi/kernel";
import { createEvents, event } from "@catodi/kernel/events";
import { createShare, shareKey } from "@catodi/share";
import { testDb } from "@catodi/testdb";
import { chooseStream, createRenderer, describe as describeDevice, type Fetch, profileFor, soap } from "@catodi/upnp";
import { Hono } from "hono";
import { createQueue } from "../queue/queue.ts";
import { musicPlay, musicQueue } from "../queue/schema.ts";
import type { Levelling } from "../stream/level.ts";
import { createStreams } from "../stream/stream.ts";
import { FFMPEG, fakeTracks, ME_PROFILE, me, profileRow, toneFlac, track } from "../stream/testing.ts";
import { PEOPLE_TABLES as profileTables } from "../taste/testkit.ts";
import { mountCast } from "./index.ts";
import { createRooms } from "./rooms.ts";
import { musicRenderer, musicRendererPref } from "./schema.ts";

const db = await testDb({ ...profileTables, event, musicRenderer, musicRendererPref, musicQueue, musicPlay });
const dir = mkdtempSync(join(tmpdir(), "catodi-cast-"));
const share = createShare(shareKey(dir));
const events = createEvents({ db, log: createLogger("error", () => {}) });
const tone = (await toneFlac(1)) ?? join(dir, "fake.flac");
if (!FFMPEG) await Bun.write(tone, "fLaC fake bytes");
const ids = ["tr_aaaaaaaaaaaaaaaa", "tr_bbbbbbbbbbbbbbbb", "tr_cccccccccccccccc"];
let levelling: Levelling = "off";
const streams = createStreams({
  share,
  log: createLogger("error", () => {}),
  address: () => "127.0.0.1",
  levelling: async () => levelling,
});
// MUSIC-4: a quiet tone with a tagged raise, the same tone with a tagged cut, and a loud one whose tags ask for more
// than its peak allows (no peak tag: the server's limiter must hold it).
const QUIET = "tr_dddddddddddddddd";
const CUT = "tr_eeeeeeeeeeeeeeee";
const LOUD = "tr_ffffffffffffffff";
const loud = join(dir, "loud.flac");
if (FFMPEG)
  await Bun.spawn([
    FFMPEG,
    "-nostdin",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=f=440:d=2",
    "-af",
    "volume=5.6",
    loud,
  ]).exited;
streams.useTracks(
  fakeTracks([
    ...ids.map((id) => track(id, tone, { durationMs: 1000 })),
    track(QUIET, tone, { rgTrackGain: 6, rgTrackPeak: 0.125 }),
    track(CUT, tone, { rgTrackGain: -6, rgTrackPeak: 0.125 }),
    track(LOUD, loud, { rgTrackGain: 10, rgTrackPeak: null }),
  ]),
);
const ANN = "us_01kav9ft00b9d5mpjtb9d5mpja";
await db.db.insert(person).values({ id: ANN, name: "Anna", language: "de", createdAt: new Date() });
await db.db.insert(profileTables.profile).values(profileRow(ANN));
const anna = me(ANN, { name: "Anna" });
let base = "";
const rooms = createRooms({
  db,
  events,
  audit: { record: async () => {} },
  streams,
  share,
  personExists: async () => true,
  publicUrl: () => base,
  owner: (m) => queue.owner(m),
});
const queue = createQueue({
  db,
  events,
  profiles: async () => [{ id: ME_PROFILE, name: "Anna" }],
  devices: async () => [
    { id: anna.deviceId, name: "Anna's phone", platform: "android", createdAt: "2026-12-01T10:00:00.000Z" },
  ],
  tracks: async (t) => t.map((id) => ({ id })),
});
const app = new Hono();
mountCast(
  app,
  share,
  () => rooms,
  () => streams,
);
const fetched: { path: string; status: number }[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: async (req) => {
    const res = await app.fetch(req);
    fetched.push({ path: new URL(req.url).pathname, status: res.status });
    return res;
  },
});
base = `http://127.0.0.1:${server.port}`;
const fake = await startFakeRenderer({ profile: "sonos" });
// The renderer fetches each URI it starts, like a real one.
const started = new Set<string>();
const fetchStarts = setInterval(() => {
  for (const h of fake.history)
    if (h.startsWith("start ") && !started.has(h)) {
      started.add(h);
      void fetch(h.slice(6)).then((r) => r.arrayBuffer());
    }
}, 20);
afterAll(async () => {
  clearInterval(fetchStarts);
  await fake.stop();
  await server.stop(true);
  await db.drop();
  rmSync(dir, { recursive: true, force: true });
});
const until = async (cond: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await Bun.sleep(20);
  }
};

test("the fake renderer plays a queue of three tracks, gapless, each from a signed cast URL", async () => {
  const f: Fetch = (url, init) => fetch(url, init);
  const description = await describeDevice(fake.location, { fetch: f });
  const cm = description.services.find((s) => s.serviceType.includes("ConnectionManager"));
  const sink = cm ? String((await soap(f, cm, "GetProtocolInfo", {})).Sink ?? "") : "";
  const profile = profileFor(description, sink);
  expect(profile.capabilities.gapless).toBe(true);
  await rooms.report(ANN, description.udn, {
    friendlyName: description.friendlyName,
    model: description.modelName,
    reachable: true,
    reason: null,
    capabilities: profile.capabilities,
  });

  await queue.op(anna, {
    protocol: 1,
    opId: "op-0000001",
    op: {
      type: "replace",
      items: ids.map((trackId, i) => ({ id: `item-${i}-queue`, trackId, origin: "context" as const, index: i })),
      currentId: "item-0-queue",
      context: { kind: "album", id: null, title: "Fixtures" },
    },
  });
  const { queue: q } = await queue.snapshot(anna);
  if (!q) throw new Error("no queue");
  const choice = chooseStream(profile, {
    codec: "flac",
    lossless: true,
    bitDepth: 16,
    sampleRate: 44100,
    bitrateKbps: null,
    channels: 1,
  });
  expect(choice.format).toBe("original");
  const meta = async (i: number) => {
    const it = q.items[i] as (typeof q.items)[number];
    const c = await rooms.castStream(anna, {
      rendererId: description.udn,
      trackId: it.trackId,
      format: choice.format,
      ...(choice.maxSampleRate ? { maxSampleRate: choice.maxSampleRate } : {}),
    });
    return {
      itemId: it.id,
      url: c.absoluteUrl,
      mimeType: c.mimeType,
      title: `Tone ${i}`,
      artist: "Ada Vale",
      album: "Fixtures",
      artUrl: c.artUrl,
      durationMs: c.durationMs,
      trackNumber: i + 1,
    };
  };
  const renderer = createRenderer(description, { fetch: f, profile, pollMs: 50 });
  const urls = await Promise.all([0, 1, 2].map(meta));
  await renderer.load(urls[0] as never, { play: true });
  await renderer.setNext(urls[1] as never);
  await rooms.reportRooms(anna, {
    casts: [{ rendererId: description.udn, trackId: ids[0] as string, playing: true, positionMs: 0 }],
  });
  expect(rooms.rooms(anna)[0]).toMatchObject({ rendererId: description.udn, startedBy: { id: ANN } });
  // The phone moves the queue on as the renderer does, and hands it the track after next.
  await until(() => fake.history.includes(`start ${urls[1]?.url}`));
  await queue.op(anna, { protocol: 1, opId: "op-0000002", op: { type: "setCurrent", id: "item-1-queue" } });
  await renderer.setNext(urls[2] as never);
  await until(() => fake.history.includes(`start ${urls[2]?.url}`));
  await until(() => fake.state().transport === "STOPPED");

  const starts = fake.history.filter((h) => h.startsWith("start "));
  // At the end the renderer rewinds the last track and stops: that repeats its start.
  expect([...new Set(starts)]).toEqual(urls.map((u) => `start ${u?.url}`));
  // Gapless: no STOPPED between the first start and the last track's end.
  const playing = fake.history.indexOf("PLAYING", fake.history.indexOf(starts[0] as string));
  expect(fake.history.slice(playing, fake.history.indexOf(starts[2] as string)).includes("STOPPED")).toBe(false);
  await until(() => fetched.length >= 3);
  expect(fetched.map((x) => x.status)).toEqual([200, 200, 200]);
  expect(fetched.every((x) => /^\/s\/[^/]+\/c\//.test(x.path))).toBe(true);
  expect((await queue.snapshot(anna)).queue?.currentId).toBe("item-1-queue");
}, 20_000);

/** mean and max volume (dBFS) of what a URL delivers, by ffmpeg's volumedetect. */
async function loudness(url: string) {
  const f = join(dir, `got-${Math.random().toString(36).slice(2)}`);
  await Bun.write(f, await (await fetch(url)).arrayBuffer());
  const p = Bun.spawn([FFMPEG as string, "-nostdin", "-i", f, "-af", "volumedetect", "-f", "null", "-"], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const err = await new Response(p.stderr).text();
  await p.exited;
  const v = (k: string) => Number(new RegExp(`${k}: (-?[\\d.]+) dB`).exec(err)?.[1]);
  return { mean: v("mean_volume"), max: v("max_volume") };
}

test.skipIf(!FFMPEG)(
  "MUSIC-4: the speaker gets the levelling in the stream, a raise never clips",
  async () => {
    const description = await describeDevice(fake.location, { fetch: (u, i) => fetch(u, i) });
    const cast = (trackId: string) =>
      rooms.castStream(anna, { rendererId: description.udn, trackId, format: "original" });
    levelling = "off";
    const plain = await cast(QUIET);
    expect([plain.format, plain.seek, plain.gainDb]).toEqual(["original", "bytes", null]);
    const base = await loudness(plain.absoluteUrl);
    levelling = "track";
    const up = await cast(QUIET);
    const down = await cast(CUT);
    // The renderer gets a lossless FLAC with the gain in it; the app must not add it again.
    expect([up.format, up.mimeType, up.seek, up.gainDb]).toEqual(["flac", "audio/flac", "offset", null]);
    // The fake speaker is handed the URL and plays it, as a real one would; what it fetches is measured.
    const renderer = createRenderer(description, {
      fetch: (u, i) => fetch(u, i),
      profile: profileFor(description, ""),
      pollMs: 50,
    });
    await renderer.load(
      {
        itemId: "lvl",
        url: up.absoluteUrl,
        mimeType: up.mimeType,
        title: "Quiet",
        artist: null,
        album: null,
        artUrl: null,
        durationMs: 2000,
        trackNumber: 1,
      } as never,
      { play: true },
    );
    await until(() => fake.history.includes(`start ${up.absoluteUrl}`));
    const [u, d] = [await loudness(up.absoluteUrl), await loudness(down.absoluteUrl)];
    expect(Math.abs(u.mean - base.mean - 6)).toBeLessThan(0.3);
    expect(Math.abs(d.mean - base.mean + 6)).toBeLessThan(0.3);
    // +10 dB on a tone peaking at -3 dBFS (0.7) would clip by 7 dB: the limiter holds it at -1 dBFS.
    const l = await loudness((await cast(LOUD)).absoluteUrl);
    expect(l.max).toBeLessThanOrEqual(-0.9);
    // Still louder than before (the tone alone is ~15 dB above the base), only the peaks are held.
    expect(l.mean).toBeGreaterThan(base.mean + 15);
    await renderer.stop().catch(() => {});
    levelling = "off";
  },
  20_000,
);
