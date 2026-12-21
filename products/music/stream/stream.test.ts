// music.stream: decide, signed URLs on core/share (expiry on an injected clock, tampering, another track), originals
// with ranges, transcodes with a real ffmpeg on a generated tone, the transcode cap, the stall cut and the limiter.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger, Problem } from "@catodi/kernel";
import { createShare, shareKey } from "@catodi/share";
import { Hono } from "hono";
import { mountStreams } from "./index.ts";
import {
  BAD_TOKEN_COST,
  createStreams,
  decide,
  GUEST_SLACK_MS,
  MAX_TRANSCODES,
  RATE_LIMIT,
  STREAM_TTL_MS,
  withFlacLength,
} from "./stream.ts";
import { FFMPEG, fakeTracks, me, toneFlac, track } from "./testing.ts";

const dir = mkdtempSync(join(tmpdir(), "catodi-stream-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let clock = Date.parse("2026-11-24T20:00:00Z");
const now = () => clock;
const share = createShare(shareKey(dir), now);
// Without ffmpeg (the CI check image) the original-file tests still run on stand-in bytes; the transcode tests skip.
const standIn = (name: string) => {
  const f = join(dir, name);
  writeFileSync(
    f,
    new Uint8Array(4096).map((_, i) => i % 251),
  );
  return f;
};
const tone = (await toneFlac()) ?? standIn("tone-44100.flac");
const hires = (await toneFlac(1, 96000)) ?? standIn("tone-96000.flac");
const T1 = "tr_aaaaaaaaaaaaaaaa";
const T2 = "tr_bbbbbbbbbbbbbbbb";
const KID = "tr_cccccccccccccccc";
const GONE = "tr_dddddddddddddddd";
const HIRES = "tr_eeeeeeeeeeeeeeee";
const source = fakeTracks([
  track(T1, tone),
  track(T2, tone),
  track(KID, tone, { explicit: true }),
  track(GONE, join(dir, "missing.flac")),
  track(HIRES, hires, { sampleRate: 96000, durationMs: 1000 }),
]);
const lines: string[] = [];
let address = "10.0.0.1";
function setup(o: { ffmpeg?: string[]; stallMs?: number } = {}) {
  const streams = createStreams({
    share,
    log: createLogger("debug", (l) => void lines.push(l)),
    address: () => address,
    now,
    ffmpeg: o.ffmpeg ?? (FFMPEG ? [FFMPEG] : undefined),
    stallMs: o.stallMs,
  });
  streams.useTracks(source);
  const app = new Hono();
  mountStreams(app, share, () => streams);
  return { streams, app };
}
const { streams, app } = setup();
const ANN = me("us_01kav9ft00b9d5mpjtb9d5mpja");

test("decide: the original unless a limit forbids it", () => {
  const flac = { path: "/m/a.FLAC", codec: "flac", sampleRate: 96000, bitrateKbps: null };
  const mp3 = { path: "/m/b.mp3", codec: "mp3", sampleRate: 44100, bitrateKbps: 320 };
  expect(decide(flac, { format: "original" })).toEqual({
    format: "original",
    ext: "flac",
    params: "o",
    mimeType: "audio/flac",
    sampleRate: 96000,
  });
  expect(decide(mp3, { format: "mp3" }).params).toBe("o");
  // Too big, unknown bitrate counts as too big; resampling and Opus.
  expect(decide(mp3, { format: "original", maxBitrateKbps: 128 })).toMatchObject({ format: "opus", params: "128" });
  expect(decide(flac, { format: "aac", maxBitrateKbps: 160 })).toMatchObject({ format: "aac", params: "160" });
  expect(decide(flac, { format: "flac", maxSampleRate: 48000 })).toMatchObject({
    format: "flac",
    params: "0r48000",
    sampleRate: 48000,
  });
  expect(decide(mp3, { format: "opus" })).toMatchObject({ format: "opus", sampleRate: 48000 });
  expect(decide(flac, { format: "opus", maxSampleRate: 44100 })).toMatchObject({ format: "aac", params: "192r44100" });
  expect(decide(flac, { format: "original", maxSampleRate: 32000 })).toMatchObject({
    format: "aac",
    params: "192r32000",
  });
  expect(decide({ ...flac, path: "/m/no-ext" }, { format: "original" })).toMatchObject({ ext: "bin" });
});

test("decide with a gain (cast, MUSIC-4): the original becomes its own codec with the gain in the path", () => {
  const flac = { path: "/m/a.flac", codec: "flac", sampleRate: 44100, bitrateKbps: null };
  const mp3 = { path: "/m/b.mp3", codec: "mp3", sampleRate: 44100, bitrateKbps: 320 };
  const mp3low = { ...mp3, bitrateKbps: 128 };
  const alac = { path: "/m/c.m4a", codec: "alac", sampleRate: 44100, bitrateKbps: null };
  expect(decide(flac, { format: "original" }, -3.5)).toEqual({
    format: "flac",
    ext: "flac",
    params: "0g-350",
    mimeType: "audio/flac",
    sampleRate: 44100,
  });
  // A lossy file keeps its bitrate (at least the target's own) so the gain costs as little as possible.
  expect(decide(mp3, { format: "original" }, 2)).toMatchObject({ format: "mp3", params: "320g200" });
  expect(decide(mp3low, { format: "mp3" }, 2)).toMatchObject({ format: "mp3", params: "192g200" });
  // The renderer's bitrate cap holds: a 128k file under a 160k cap is not raised to the 192k default.
  expect(decide(mp3low, { format: "original", maxBitrateKbps: 160 }, 2)).toMatchObject({ params: "160g200" });
  expect(decide(flac, { format: "aac", maxSampleRate: 32000 }, -1.25)).toMatchObject({ params: "192r32000g-125" });
  // No gain, or a codec there is no encoder for: as before.
  expect(decide(flac, { format: "original" }, 0).params).toBe("o");
  expect(decide(flac, { format: "original" }, null).params).toBe("o");
  expect(decide(alac, { format: "original" }, -4).params).toBe("o");
});

describe("POST streams", () => {
  test("a signed path for one track, no session token in it, valid 6 hours", async () => {
    const s = await streams.stream(ANN, { trackId: T1, format: "original" });
    expect(s.url).toMatch(new RegExp(`^/s/[0-9a-z]+\\.[A-Za-z0-9_-]{22}/t/${T1}/o\\.flac$`));
    expect(s.url).not.toContain("ctk_");
    expect([s.format, s.seek, s.mimeType, s.durationMs]).toEqual(["original", "bytes", "audio/flac", 2000]);
    expect(Date.parse(s.expiresAt)).toBe(clock + STREAM_TTL_MS);
  });

  test("a guest's URL ends soon after its track, or with the link when that is sooner", async () => {
    const sharer = { personId: ANN.person.id, libraries: null };
    const s = await streams.guestStream(sharer, { trackId: T1, format: "original" }, clock + 7 * 24 * 3600_000);
    expect(Date.parse(s?.expiresAt ?? "")).toBe(clock + 2000 + GUEST_SLACK_MS);
    const soon = await streams.guestStream(sharer, { trackId: T1, format: "original" }, clock + 1000);
    expect(Date.parse(soon?.expiresAt ?? "")).toBe(clock + 1000);
  });

  test("unknown track, and an explicit track on a kids profile", async () => {
    const code = (p: Promise<unknown>) =>
      p.then(
        () => "ok",
        (e) => (e instanceof Problem ? e.def.code : String(e)),
      );
    expect(await code(streams.stream(ANN, { trackId: "tr_zzzzzzzzzzzzzzzz", format: "original" }))).toBe(
      "music.track-not-found",
    );
    expect(await code(streams.stream(me(ANN.person.id, { kids: true }), { trackId: KID, format: "original" }))).toBe(
      "music.filtered",
    );
    expect(await code(streams.stream(ANN, { trackId: KID, format: "original" }))).toBe("ok");
  });

  test("without a library hook the module says so", async () => {
    const bare = createStreams({ share, log: createLogger("error", () => {}), address: () => "x" });
    await expect(bare.stream(ANN, { trackId: T1, format: "original" })).rejects.toThrow(/no track source/);
  });
});

describe("GET /s originals", () => {
  test("whole file, ranges, 416 and HEAD; the bytes are the file's", async () => {
    const { url } = await streams.stream(ANN, { trackId: T1, format: "original" });
    const bytes = new Uint8Array(await Bun.file(tone).arrayBuffer());
    const whole = await app.request(url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(whole.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(bytes);
    const part = await app.request(url, { headers: { range: "bytes=10-19" } });
    expect([part.status, part.headers.get("content-range")]).toEqual([206, `bytes 10-19/${bytes.length}`]);
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(bytes.slice(10, 20));
    const tail = await app.request(url, { headers: { range: "bytes=-4" } });
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(bytes.slice(-4));
    expect((await app.request(url, { headers: { range: `bytes=${bytes.length}-` } })).status).toBe(416);
    // Invalid or several ranges: the whole file.
    expect((await app.request(url, { headers: { range: "bytes=5-2" } })).status).toBe(200);
    expect((await app.request(url, { method: "HEAD" })).status).toBe(200);
  });

  test("a hi-res original passes through untouched; a file gone is 404", async () => {
    const { url } = await streams.stream(ANN, { trackId: HIRES, format: "original" });
    expect((await app.request(url)).status).toBe(200);
    const gone = await streams.stream(ANN, { trackId: GONE, format: "original" });
    expect((await app.request(gone.url)).status).toBe(404);
  });
});

describe("GET /s refusals", () => {
  test("expired, altered and another track's URLs are refused", async () => {
    const { url } = await streams.stream(ANN, { trackId: T1, format: "original" });
    expect((await app.request(url.replace(T1, T2))).status).toBe(404);
    expect((await app.request(url.replace("/o.flac", "/o.mp3"))).status).toBe(404);
    expect((await app.request(url.replace(/\.([A-Za-z0-9_-])/, (_, c) => (c === "A" ? ".B" : ".A")))).status).toBe(404);
    clock += STREAM_TTL_MS + 1;
    expect((await app.request(url)).status).toBe(410);
    clock -= STREAM_TTL_MS + 1;
  });

  test("guessing is throttled per address; another address is not affected", async () => {
    address = "10.9.9.9";
    const bad = "/s/zz.AAAAAAAAAAAAAAAAAAAAAA/t/tr_aaaaaaaaaaaaaaaa/o.flac";
    const tries = Math.ceil(RATE_LIMIT / (BAD_TOKEN_COST + 1)) + 1;
    let last = 0;
    for (let i = 0; i < tries; i++) last = (await app.request(bad)).status;
    expect(last).toBe(429);
    const { url } = await streams.stream(ANN, { trackId: T1, format: "original" });
    expect((await app.request(url)).status).toBe(429);
    address = "10.0.0.2";
    expect((await app.request(url)).status).toBe(200);
    address = "10.0.0.1";
  });
});

/** The 36-bit total sample count of a FLAC stream's STREAMINFO. */
const flacSamples = (b: Uint8Array) => ((b[21] ?? 0) & 0x0f) * 2 ** 32 + new DataView(b.buffer).getUint32(22);

describe.skipIf(!FFMPEG)("transcodes (ffmpeg)", () => {
  const probe = async (res: Response) => {
    const f = join(dir, `out-${crypto.randomUUID()}`);
    await Bun.write(f, await res.arrayBuffer());
    const p = Bun.spawn([FFMPEG as string, "-hide_banner", "-i", f], { stderr: "pipe", stdout: "ignore" });
    return new Response(p.stderr).text();
  };

  test("opus, aac and mp3 come out as the answer says", async () => {
    for (const [format, mime, codec] of [
      ["opus", "audio/ogg", "opus"],
      ["aac", "audio/aac", "aac"],
      ["mp3", "audio/mpeg", "mp3"],
    ] as const) {
      const s = await streams.stream(ANN, { trackId: T1, format });
      expect([s.format, s.mimeType, s.seek]).toEqual([format, mime, "offset"]);
      const res = await app.request(s.url);
      expect([res.status, res.headers.get("content-type"), res.headers.get("accept-ranges")]).toEqual([
        200,
        mime,
        "none",
      ]);
      expect(await probe(res)).toContain(`Audio: ${codec}`);
    }
  });

  test("hi-res above the limit is resampled; HEAD starts no ffmpeg; ?t= seeks", async () => {
    const s = await streams.stream(ANN, { trackId: HIRES, format: "flac", maxSampleRate: 48000 });
    expect(await probe(await app.request(s.url))).toContain("48000 Hz");
    // The pipe ends before ffmpeg's exit is reaped (a few ms, more on a busy machine): wait for it, then HEAD.
    for (const end = Date.now() + 5000; streams.running() && Date.now() < end; ) await Bun.sleep(10);
    expect(streams.running()).toBe(0);
    expect((await app.request(s.url, { method: "HEAD" })).headers.get("content-type")).toBe("audio/flac");
    expect(streams.running()).toBe(0);
    const full = new Uint8Array(await (await app.request(s.url)).arrayBuffer());
    const later = new Uint8Array(await (await app.request(`${s.url}?t=0.5`)).arrayBuffer());
    expect(later.byteLength).toBeLessThan(full.byteLength);
    // SONOS-2: the header carries the length (a Sonos drops a FLAC of unknown length on a pause), from `t` on.
    expect([flacSamples(full), flacSamples(later)]).toEqual([48000, 24000]);
  });

  test("withFlacLength leaves anything but a FLAC header alone", () => {
    const ogg = new TextEncoder().encode("OggS".padEnd(40, "\0"));
    withFlacLength(ogg, 5);
    expect(new TextDecoder().decode(ogg)).toBe("OggS".padEnd(40, "\0"));
  });
});

test("at most MAX_TRANSCODES at once; a disconnect frees the slot", async () => {
  const slow = setup({ ffmpeg: ["sh", "-c", "sleep 5", "ffmpeg"] });
  const { url } = await slow.streams.stream(ANN, { trackId: T1, format: "opus" });
  const aborts = Array.from({ length: MAX_TRANSCODES }, () => new AbortController());
  const open = await Promise.all(aborts.map((a) => slow.app.request(url, { signal: a.signal })));
  expect(open.every((r) => r.status === 200)).toBe(true);
  expect(slow.streams.running()).toBe(MAX_TRANSCODES);
  const busy = await slow.app.request(url);
  expect([busy.status, busy.headers.get("retry-after")]).toEqual([503, "2"]);
  for (const a of aborts) a.abort();
  const end = Date.now() + 3000;
  while (slow.streams.running() > 0 && Date.now() < end) await Bun.sleep(20);
  expect(slow.streams.running()).toBe(0);
});

test("a client that stops reading loses its transcode slot", async () => {
  // Writes far more than a pipe holds, then waits: the reader takes one chunk and stops.
  const loud = setup({ ffmpeg: ["sh", "-c", "head -c 4000000 /dev/zero; sleep 5", "ffmpeg"], stallMs: 100 });
  const { url } = await loud.streams.stream(ANN, { trackId: T1, format: "opus" });
  const res = await loud.app.request(url);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  await reader.read();
  const end = Date.now() + 3000;
  while (loud.streams.running() > 0 && Date.now() < end) await Bun.sleep(20);
  expect(loud.streams.running()).toBe(0);
});

test("a renderer that drops ten transcodes in a row leaves no slot taken, though ffmpeg ignores SIGTERM", async () => {
  // Real Sonos, 29 Nov: ten loads in a row, each fetched and dropped after a few hundred KB. ffmpeg answers SIGTERM by
  // finishing its output into the full pipe and never exits; here a shell that ignores TERM does the same.
  const stubborn = setup({
    ffmpeg: ["sh", "-c", 'trap "" TERM; head -c 4000000 /dev/zero; sleep 30', "ffmpeg"],
    stallMs: 100,
  });
  const { url } = await stubborn.streams.stream(ANN, { trackId: T1, format: "opus" });
  for (let i = 0; i < 10; i++) {
    const a = new AbortController();
    const res = await stubborn.app.request(url, { signal: a.signal });
    expect(res.status).toBe(200);
    await (res.body as ReadableStream<Uint8Array>).getReader().read();
    // Half drop the connection, half just stop reading (the stall cut).
    if (i % 2) a.abort();
  }
  const end = Date.now() + 5000;
  while (stubborn.streams.running() > 0 && Date.now() < end) await Bun.sleep(20);
  expect(stubborn.streams.running()).toBe(0);
  // The next track gets a transcode again instead of 503.
  const next = await stubborn.app.request(url);
  expect(next.status).toBe(200);
  await next.body?.cancel();
});

test("no token reaches a log line", () => {
  for (const l of lines) expect(l).not.toMatch(/\/s\/|[A-Za-z0-9_-]{22}/);
});

test("an episode streams like a track: the episode source decides, a missing one is fetched only by a play", async () => {
  const EP = "ep_01kav9ft00b9d5mpjtb9d5mpjt";
  const asked: boolean[] = [];
  const s = setup();
  s.streams.useEpisodes({
    episodes: async (ids, _who, fetch) => {
      asked.push(fetch);
      return ids.includes(EP) ? [track(EP, tone, { title: "Episode", artist: "Host", durationMs: 1234 })] : [];
    },
  });
  const r = await s.streams.stream(ANN, { trackId: EP, format: "original" });
  expect(r).toMatchObject({ format: "original", seek: "bytes", durationMs: 1234 });
  expect(r.url).toContain(`/t/${EP}/o.`);
  const res = await s.app.request(r.url, { headers: { range: "bytes=0-9" } });
  expect(res.status).toBe(206);
  // A play asks with fetch; a list (queue, rooms) does not; ids are routed by prefix.
  expect(asked).toEqual([true, false]);
  await s.streams.tracks([EP, T1], ANN);
  expect(asked.at(-1)).toBe(false);
  expect((await s.streams.tracks([EP, T1], ANN)).map((t) => t.id).sort()).toEqual([EP, T1].sort());
  const missing = await s.streams
    .stream(ANN, { trackId: "ep_01kav9ft00b9d5mpjtb9d5mpjv", format: "original" })
    .catch((e) => (e instanceof Problem ? e.def.code : e));
  // An episode that could not be fetched says so, not "not in the library" (MUSIC-29).
  expect(missing).toBe("music.episode-unavailable");
});
