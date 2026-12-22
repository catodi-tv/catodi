// Playlists (RFC 8216) and the disk helpers: segment math, CODECS, LRU eviction and byte ranges.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rangeResponse } from "@catodi/kernel";
import type { Target } from "@catodi/playback-decision";
import { cacheLimit, evict, mimeOf } from "./disk.ts";
import {
  gopTimeline,
  gridTimeline,
  hevcLevel,
  masterPlaylist,
  mediaPlaylist,
  segmentAt,
  segmentName,
  startOf,
  videoCodecString,
} from "./hls.ts";

const tmp = mkdtempSync(join(tmpdir(), "catodi-hls-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test("the media playlist lists every 6 s segment of a 2 h 15 min film, the last one shorter", () => {
  const m = mediaPlaylist(gridTimeline(8_119_168), "fmp4");
  const lines = m.trim().split("\n");
  expect(gridTimeline(8_119_168).starts).toHaveLength(1354);
  expect(lines.slice(0, 7)).toEqual([
    "#EXTM3U",
    "#EXT-X-VERSION:7",
    "#EXT-X-TARGETDURATION:6",
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "#EXT-X-INDEPENDENT-SEGMENTS",
    '#EXT-X-MAP:URI="init.mp4"',
  ]);
  expect(lines.filter((l) => l.startsWith("seg_"))).toHaveLength(1354);
  expect(lines.at(-3)).toBe("#EXTINF:1.168,");
  expect(lines.at(-2)).toBe("seg_01353.m4s");
  expect(lines.at(-1)).toBe("#EXT-X-ENDLIST");
  // Exactly 6 s: no zero-length tail segment.
  expect(mediaPlaylist(gridTimeline(12_000), "fmp4").match(/#EXTINF/g)).toHaveLength(2);
  expect(mediaPlaylist(gridTimeline(12_000), "fmp4")).toContain("#EXTINF:6.000,\nseg_00001.m4s");
});

test("a copied video's playlist is the source's GOPs, and the target duration covers the longest (D19)", () => {
  // x265 keyint 250 at 23.976 fps: 10.427 s GOPs, the W3.10 film that ran out at segment 178 of 310.
  const cuts = [0, 10_427, 20_854, 31_281, 41_708];
  const t = gopTimeline(cuts, 45_000);
  const m = mediaPlaylist(t, "fmp4");
  expect(m).toContain("#EXT-X-TARGETDURATION:10\n");
  expect(m.match(/#EXTINF/g)).toHaveLength(5);
  expect(m).toContain("#EXTINF:10.427,\nseg_00000.m4s");
  expect(m).toContain("#EXTINF:3.292,\nseg_00004.m4s");
  // The first keyframe a little after 0 still starts segment 0 at 0; keyframes past the end are dropped.
  expect(gopTimeline([42, 5000, 9000], 8000).starts).toEqual([0, 5000]);
  expect(segmentAt(t, 0)).toBe(0);
  expect(segmentAt(t, 20_853)).toBe(1);
  expect(segmentAt(t, 20_854)).toBe(2);
  expect(segmentAt(t, 99_000)).toBe(4);
  expect(startOf(t, 3)).toBe(31_281);
  expect(startOf(t, 5)).toBe(45_000);
  expect(segmentAt(gridTimeline(60_000), 59_999)).toBe(9);
});

test("TS segments: no init map, version 3", () => {
  const m = mediaPlaylist(gridTimeline(10_000), "ts");
  expect(m).not.toContain("EXT-X-MAP");
  expect(m).toContain("#EXT-X-VERSION:3");
  expect(m).toContain(segmentName(1, "ts"));
});

test("CODECS from the target, or the source when copied; left out when unknown", () => {
  const src = {
    codec: "h264",
    profile: "High",
    level: 40,
    width: 1920,
    height: 1040,
    bitDepth: 8,
    audioCodec: "aac",
    bitrateKbps: 1100,
  };
  const transcode: Target = {
    video: { codec: "h264", width: 1280, height: 720, bitrateKbps: 4000, tonemap: false, deinterlace: false },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 192 },
    segmentType: "fmp4",
  };
  expect(masterPlaylist(transcode, src)).toContain(
    '#EXT-X-STREAM-INF:BANDWIDTH=4611000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\nmedia.m3u8',
  );
  const copy: Target = { video: { copy: true }, audio: { track: 0, copy: true }, segmentType: "fmp4" };
  expect(masterPlaylist(copy, src)).toContain('RESOLUTION=1920x1040,CODECS="avc1.640028,mp4a.40.2"');
  expect(masterPlaylist(copy, { ...src, audioCodec: "truehd" })).not.toContain("CODECS");
  expect(videoCodecString("hevc", "Main 10", 153, 2160, 10)).toBe("hvc1.2.4.L153.B0");
  // A transcode says the level its encoder picks, never more (Mayday: 3840x1606 at 12 Mbps is coded at 5.0; the A10
  // iPad admits L150 and refuses L153, so "L153" dropped the only variant).
  const mayday: Target = {
    video: { codec: "hevc", width: 3840, height: 1606, bitrateKbps: 12000, tonemap: true, deinterlace: false },
    audio: { track: 1, copy: true },
    segmentType: "fmp4",
  };
  expect(masterPlaylist(mayday, { ...src, codec: "hevc", audioCodec: "eac3" })).toContain(
    'RESOLUTION=3840x1606,CODECS="hvc1.1.6.L150.B0,ec-3"',
  );
  expect([hevcLevel(1280, 720), hevcLevel(1920, 1080, 16000), hevcLevel(3840, 2160, 30000)]).toEqual([123, 123, 153]);
  expect(hevcLevel(7680, 4320, 60000)).toBe(180);
  expect(videoCodecString("av1", null, null, 1080, 8)).toBe("av01.0.08M.08");
  expect(videoCodecString("mpeg4", null, null, 480, 8)).toBeNull();
});

test("PLAY-9: a kept HDR is Main 10 with its VIDEO-RANGE; SDR has none", () => {
  const src = {
    codec: "hevc",
    profile: "Main 10",
    level: 153,
    width: 3840,
    height: 2160,
    bitDepth: 10,
    audioCodec: "aac",
    bitrateKbps: 30000,
  };
  const t = (hdr?: "hdr10" | "hlg"): Target => ({
    video: {
      codec: "hevc",
      width: 1920,
      height: 1080,
      bitrateKbps: 4800,
      tonemap: false,
      deinterlace: false,
      ...(hdr ? { hdr } : {}),
    },
    audio: { track: 0, codec: "aac", channels: 2, bitrateKbps: 192 },
    segmentType: "fmp4",
  });
  expect(masterPlaylist(t("hdr10"), src)).toContain('CODECS="hvc1.2.4.L123.B0,mp4a.40.2",VIDEO-RANGE=PQ');
  expect(masterPlaylist(t("hlg"), src)).toContain("VIDEO-RANGE=HLG");
  expect(masterPlaylist(t(), src)).toContain('CODECS="hvc1.1.6.L123.B0,mp4a.40.2"\n');
  expect(masterPlaylist(t(), src)).not.toContain("VIDEO-RANGE");
});

test("a copied HDR stream says its VIDEO-RANGE too; Dolby Vision by its base layer", () => {
  const src = {
    codec: "hevc",
    profile: "Main 10",
    level: 153,
    width: 3840,
    height: 2160,
    bitDepth: 10,
    audioCodec: "eac3",
    bitrateKbps: 30000,
  };
  const copy: Target = { video: { copy: true }, audio: { track: 0, copy: true }, segmentType: "fmp4" };
  const range = (x: Partial<typeof src> & { hdr?: "sdr" | "hdr10" | "hlg" | "dv"; dvCompat?: number | null }) =>
    masterPlaylist(copy, { ...src, ...x }).match(/VIDEO-RANGE=(\w+)/)?.[1] ?? null;
  expect(range({ hdr: "hdr10" })).toBe("PQ");
  expect(range({ hdr: "hlg" })).toBe("HLG");
  expect(range({ hdr: "dv", dvCompat: 1 })).toBe("PQ");
  expect(range({ hdr: "dv", dvCompat: null })).toBe("PQ"); // profile 5
  expect(range({ hdr: "dv", dvCompat: 4 })).toBe("HLG");
  expect(range({ hdr: "dv", dvCompat: 2 })).toBeNull();
  expect(range({ hdr: "sdr" })).toBeNull();
  expect(range({})).toBeNull();
});

test("the LRU drops the least recently used job folders until the cache fits, never the kept ones", async () => {
  const cache = join(tmp, "cache");
  const mk = (id: string, bytes: number, ageS: number) => {
    const dir = join(cache, "jobs", id, "a1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "seg_00000.m4s"), Buffer.alloc(bytes));
    const t = new Date(Date.now() - ageS * 1000);
    utimesSync(join(dir, "seg_00000.m4s"), t, t);
    utimesSync(dir, t, t);
    utimesSync(join(cache, "jobs", id), t, t);
  };
  mk("jb_old", 400, 300);
  mk("jb_open", 400, 200);
  mk("jb_mid", 400, 100);
  mk("jb_new", 400, 10);
  // The same-host worker's join token sits at the top of the cache (core/jobs/workers): never swept.
  writeFileSync(join(cache, "worker-join-token"), "token");
  expect(await evict(cache, 900, async () => new Set(["jb_open"]))).toEqual(["jb_old", "jb_mid"]);
  expect(await evict(cache, 900, async () => new Set(["jb_open"]))).toEqual([]);
  expect(await evict(cache, 0, async () => new Set(["jb_open"]))).toEqual(["jb_new"]);
  expect(existsSync(join(cache, "worker-join-token"))).toBe(true);
  expect(await evict(join(tmp, "nothing"), 0, async () => new Set())).toEqual([]);
  expect(cacheLimit(cache, 2)).toBe(2 * 1024 ** 3);
  expect(cacheLimit(cache, "auto")).toBeGreaterThan(0);
});

test("the LRU counts the analysis cache and drops entries of deleted files first; an unmounted folder keeps its own", async () => {
  const cache = join(tmp, "analysis");
  const media = join(tmp, "analysis-media");
  mkdirSync(join(media, "Movies"), { recursive: true });
  mkdirSync(join(media, "nas"));
  writeFileSync(join(media, "Movies/keep.mkv"), "k");
  const entry = (id: string, path: string) => {
    mkdirSync(join(cache, "analysis", id, "transcode.trickplay"), { recursive: true });
    writeFileSync(
      join(cache, "analysis", id, "analysis.json"),
      JSON.stringify({ path, size: 1, mtimeMs: 1, kinds: {} }),
    );
    writeFileSync(join(cache, "analysis", id, "transcode.trickplay/s.jpg"), Buffer.alloc(10_000));
  };
  entry("present", join(media, "Movies/keep.mkv"));
  entry("deleted", join(media, "Movies/Gone/gone.mkv"));
  entry("unmounted", join(media, "nas/Show/e1.mkv"));
  const dir = join(cache, "jobs", "jb_a", "a1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "f"), Buffer.alloc(10_000));
  // Four folders of about 10 kB against 31 kB: the deleted file's entry is enough, the job folder stays.
  expect(await evict(cache, 31_000, async () => new Set())).toEqual([]);
  expect(readdirSync(join(cache, "analysis")).sort()).toEqual(["present", "unmounted"]);
  // Still over: live entries stay, the job folder goes.
  expect(await evict(cache, 25_000, async () => new Set())).toEqual(["jb_a"]);
  expect(readdirSync(join(cache, "analysis")).sort()).toEqual(["present", "unmounted"]);
});

test("the LRU walks the cache without holding the event loop (staging: 0.6 to 5 s stalls every 30 s)", async () => {
  const cache = join(tmp, "big");
  for (let j = 0; j < 40; j++) {
    const dir = join(cache, "jobs", `jb_${j}`, "a1");
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < 50; f++) writeFileSync(join(dir, `sprite_${f}.jpg`), "x");
  }
  let ticks = 0;
  const tick = setInterval(() => ticks++, 0);
  const out = await evict(cache, 10 ** 9, async () => new Set());
  clearInterval(tick);
  expect(out).toEqual([]);
  // A synchronous walk of the 2000 files lets no timer run until it returns.
  expect(ticks).toBeGreaterThan(0);
});

test("the LRU asks what to keep after its walk: a session that starts during the walk keeps its folder", async () => {
  const cache = join(tmp, "late");
  for (const [id, ageS] of [
    ["jb_prepared", 300],
    ["jb_other", 200],
    ["jb_new", 10],
  ] as const) {
    const dir = join(cache, "jobs", id, "a1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "f"), Buffer.alloc(400));
    const t = Date.now() / 1000 - ageS;
    utimesSync(join(dir, "f"), t, t);
    utimesSync(dir, t, t);
    utimesSync(join(cache, "jobs", id), t, t);
  }
  // Nothing open when the walk starts; a session starts on the prepared version while it runs.
  let open = new Set<string>();
  const run = evict(cache, 900, async () => open);
  open = new Set(["jb_prepared"]);
  expect(await run).toEqual(["jb_other"]);
});

// As root every file can be read, so the unreadable file cannot be made.
test.skipIf(process.getuid?.() === 0)(
  "the LRU leaves out what it cannot read instead of evicting it first",
  async () => {
    const cache = join(tmp, "unreadable");
    for (const [id, ageS] of [
      ["jb_old", 300],
      ["jb_busy", 10],
    ] as const) {
      const dir = join(cache, "jobs", id, "a1");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "f"), Buffer.alloc(400));
      const t = Date.now() / 1000 - ageS;
      for (const p of [join(dir, "f"), dir, join(cache, "jobs", id)]) utimesSync(p, t, t);
    }
    // A folder whose files cannot be looked at (as one a job empties during the walk): listed, but no stat of its files.
    const busy = join(cache, "jobs", "jb_busy", "a1");
    chmodSync(busy, 0o600);
    try {
      expect(await evict(cache, 300, async () => new Set())).toEqual(["jb_old"]);
    } finally {
      chmodSync(busy, 0o755);
    }
  },
);

test("byte ranges: a-b, a-, -n, past the end, and no range", async () => {
  const f = join(tmp, "film.mp4");
  writeFileSync(f, Buffer.from(Array.from({ length: 100 }, (_, i) => i)));
  const a = rangeResponse(f, "bytes=10-19", "video/mp4");
  expect(a.status).toBe(206);
  expect(a.headers.get("content-range")).toBe("bytes 10-19/100");
  expect([...new Uint8Array(await a.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  expect(rangeResponse(f, "bytes=95-", "video/mp4").headers.get("content-range")).toBe("bytes 95-99/100");
  expect(rangeResponse(f, "bytes=-5", "video/mp4").headers.get("content-range")).toBe("bytes 95-99/100");
  expect(rangeResponse(f, "bytes=90-500", "video/mp4").headers.get("content-length")).toBe("10");
  const past = rangeResponse(f, "bytes=100-", "video/mp4");
  expect(past.status).toBe(416);
  expect(past.headers.get("content-range")).toBe("bytes */100");
  const whole = rangeResponse(f, undefined, "video/mp4");
  expect(whole.status).toBe(200);
  expect(whole.headers.get("accept-ranges")).toBe("bytes");
  expect((await whole.arrayBuffer()).byteLength).toBe(100);
});

test("a session from a resume point says where to start (EXT-X-START), one from 0:00 does not", () => {
  const t = gopTimeline([0, 1_497_500, 1_501_709, 1_503_100], 1_510_000);
  expect(mediaPlaylist(t, "fmp4", 1_501_709)).toContain("#EXT-X-START:TIME-OFFSET=1501.709,PRECISE=YES\n");
  expect(mediaPlaylist(t, "fmp4")).not.toContain("EXT-X-START");
});

test("mimeOf reads ffprobe's format list, so an AirPlay receiver gets a type it opens", () => {
  expect(mimeOf("mov,mp4,m4a,3gp,3g2,mj2")).toBe("video/mp4");
  expect(mimeOf("matroska,webm")).toBe("video/x-matroska");
  expect(mimeOf("mpegts")).toBe("video/mp2t");
  expect(mimeOf("flv")).toBe("video/x-flv");
  expect(mimeOf("asf")).toBe("video/x-ms-asf");
  expect(mimeOf("rm")).toBe("application/octet-stream");
  expect(mimeOf(null)).toBe("application/octet-stream");
});
