// `decide` (spec.md): which version of one copy plays on one device, and how. Pure: no I/O, no clock.

import { decodeCeiling, qualityChoices, qualityClass } from "@catodi/lang/streams";
import type {
  Decision,
  DeviceProfile,
  DynamicRange,
  Limits,
  Mode,
  Reason,
  Target,
  VersionInput,
  VideoSupport,
} from "./index.ts";
import { applyQuirks } from "./quirks.ts";

type Stream = VersionInput["streams"][number];
type Segments = Target["segmentType"];
type Result = { mode: Mode; reasons: Reason[]; target?: Target };

const RANK: Record<Mode, number> = { "direct-play": 0, "direct-stream": 1, transcode: 2, unsupported: 3 };

/** Cover art and thumbnails that ffprobe lists as video streams. */
export const PICTURES = new Set(["mjpeg", "png", "bmp", "gif", "webp"]);

/**
 * What HLS segments carry (RFC 8216 §3; Apple HLS authoring spec 1.5, 1.39: HEVC and AV1 only in fMP4; 2.2, 2.5,
 * 2.25: the audio codecs, FLAC and ALAC only in fMP4). A native player (`<video>`, AVPlayer, ExoPlayer) gets only
 * H.264 and HEVC: VP9 is in no vendor's HLS list, and LG's webOS 6.0 streaming page names no AV1 for HLS (formats it
 * does not name are "not supported"). An MSE player (hls.js) feeds the segments to MediaSource, which takes whatever
 * the browser decodes, so AV1 and VP9 in fMP4 go there too. Opus is not in Apple's list.
 */
const hlsVideo = (device: DeviceProfile, segments: Segments): ReadonlySet<string> =>
  segments === "ts" ? HLS_TS : device.hls.native ? HLS_NATIVE : HLS_MSE;
const HLS_TS = new Set(["h264"]);
const HLS_NATIVE = new Set(["h264", "hevc"]);
const HLS_MSE = new Set(["h264", "hevc", "av1", "vp9"]);
const HLS_AUDIO: Record<Segments, Set<string>> = {
  fmp4: new Set(["aac", "ac3", "eac3", "flac", "alac", "mp3"]),
  ts: new Set(["aac", "ac3", "eac3", "mp3"]),
};

/** WebM is Matroska limited to these codecs (webmproject.org container guidelines). */
const WEBM = new Set(["vp8", "vp9", "av1", "opus", "vorbis"]);

/**
 * libplacebo tone-maps Dolby Vision 5 and HLG, at 1.7 to 3x for 1080p on an integrated GPU (UHD 770) and 0.6x for 4K.
 * shortcut: for every worker, a limit per worker once someone misses 4K from an NVIDIA card or a Mac (2.4x).
 */
export const PLACEBO_MAX_HEIGHT = 1080;

/** Encode ladder by output height, H.264 kbps; HEVC and AV1 need about 60 % for the same picture. */
const LADDER: [height: number, kbps: number][] = [
  [2160, 20000],
  [1440, 12000],
  [1080, 8000],
  [720, 4000],
  [480, 2000],
  [360, 1000],
  [240, 500],
];
const AAC_STEREO = 192;
const EAC3_51 = 640;
/** Rough audio rates by codec, to tell whether swapping the sound alone brings a file under the bandwidth. */
const AUDIO_KBPS: Record<string, number> = {
  truehd: 4000,
  dts: 1536,
  flac: 1500,
  pcm_s16le: 1536,
  eac3: 640,
  ac3: 640,
};
/** Keep the stream under this share of the measured bandwidth. */
const HEADROOM = 0.8;

const even = (n: number) => Math.max(16, Math.floor(n / 2) * 2);

/**
 * Picks the version of one copy that plays best on the device and how (spec.md). The versions are the copy's, best
 * first; the quirks table is applied to `device` inside, and a quirk that made the answer worse is named as a reason.
 */
export function decide(versions: VersionInput[], device: DeviceProfile, limits: Limits): Decision {
  const { profile, quirks } = applyQuirks(device);
  const best = pick(versions, profile, limits);
  if (best.mode !== "direct-play")
    for (const id of quirks) {
      const without = pick(versions, applyQuirks(device, id).profile, limits);
      if (RANK[without.mode] < RANK[best.mode]) best.reasons.unshift({ code: "quirk", params: { quirk: id } });
    }
  return best;
}

/** The first version that plays wins; a later one of the same size and range wins when it plays more directly. */
function pick(versions: VersionInput[], device: DeviceProfile, limits: Limits): Decision {
  let best: (Result & { version: VersionInput }) | undefined;
  let first: (Result & { version: VersionInput }) | undefined;
  for (const version of versions) {
    const r = { ...one(version, device, limits), version };
    first ??= r;
    if (r.mode === "unsupported") continue;
    if (!best) best = r;
    else if (same(best.version, version) && RANK[r.mode] < RANK[best.mode]) best = r;
  }
  const r = best ?? first;
  if (!r) return { mode: "unsupported", versionId: null, reasons: [] };
  return { mode: r.mode, versionId: r.version.id, reasons: r.reasons, ...(r.target ? { target: r.target } : {}) };
}

function same(a: VersionInput, b: VersionInput) {
  const va = videoOf(a);
  const vb = videoOf(b);
  return va?.height === vb?.height && (va?.hdr ?? "sdr") === (vb?.hdr ?? "sdr");
}

/**
 * The version's picture: its first video stream that is not cover art. The one rule for every caller; the transcode
 * argv maps the same stream with ffmpeg's `0:V:0` (video that is no attached picture).
 */
export const videoOf = <S extends { kind: string; codec: string }>(v: { streams: S[] }) =>
  v.streams.find((s) => s.kind === "video" && !PICTURES.has(s.codec));

/** How one version plays on the device. */
function one(version: VersionInput, device: DeviceProfile, all: Limits): Result {
  const limits = version.audioTrack === undefined ? all : { ...all, audioTrack: version.audioTrack };
  const video = videoOf(version);
  if (!video) return { mode: "unsupported", reasons: [{ code: "video-codec", params: { codec: "none" } }] };
  const audio = version.streams.filter((s) => s.kind === "audio")[limits.audioTrack];
  const sub = limits.subtitle;
  const burn = sub && (sub.image || !device.webvtt);
  const subCodec = sub ? (version.streams.filter((s) => s.kind === "subtitle")[sub.track]?.codec ?? "unknown") : "";

  const v = checkVideo(video, device);
  const audioReasons = audio ? checkAudio(audio, device) : [];
  // A directly played file plays the track the player picks on its own (the default-flagged one, else the first):
  // the TV's <video> and Chrome have no track choice. Any other track is streamed alone (seen on the C1, El Dorado).
  const sounds = version.streams.filter((s) => s.kind === "audio");
  const own = sounds.find((s) => s.default) ?? sounds[0];
  const otherTrack = !!audio && audio !== own;
  const container = containerOk(version, video, audio, device);
  const budget = device.bandwidthKbps ? Math.floor(device.bandwidthKbps * HEADROOM) : undefined;
  const overBudget = budget !== undefined && version.bitrateKbps !== null && version.bitrateKbps > budget;

  // A cap is a quality class (720: the 1280 × 720 box), so a scope film's 1920 × 800 is 1080p, not "800p".
  const capped = device.maxHeight !== undefined && qualityClass(video.width ?? 0, video.height ?? 0) > device.maxHeight;

  const reasons: Reason[] = [];
  if (capped)
    reasons.push({
      code: "quality-cap",
      params: { width: video.width ?? 0, height: video.height ?? 0, max: device.maxHeight ?? 0 },
    });
  if (!container) reasons.push({ code: "container", params: { container: version.container ?? "unknown" } });
  reasons.push(...v.reasons, ...audioReasons);
  if (otherTrack) reasons.push({ code: "audio-track", params: { language: audio.language ?? "" } });
  if (overBudget) reasons.push({ code: "bitrate", params: { bitrateKbps: version.bitrateKbps ?? 0, maxKbps: budget } });
  if (burn) reasons.push({ code: "subtitle-burn-in", params: { codec: subCodec } });
  if (device.loadFailed) reasons.push({ code: "load-failed", params: {} });
  if (reasons.length === 0) return { mode: "direct-play", reasons };

  if (!device.hls.native && !device.hls.mse)
    return { mode: "unsupported", reasons: [{ code: "hls-unavailable", params: {} }, ...reasons] };
  const segmentType: Segments = device.hls.fmp4 ? "fmp4" : "ts";

  // Direct stream: the video is fine as it is; only the container, the sound or the sound's share of the bitrate is not.
  // AVI indexes its sound coarsely: after a seek a copied track starts seconds before the picture (W3.10), so the
  // sound is always encoded from an AVI.
  const avi = (version.container ?? "").split(",").includes("avi");
  const audioPasses = !!audio && audioReasons.length === 0 && HLS_AUDIO[segmentType].has(audio.codec) && !avi;
  const swapped = overBudget ? (version.bitrateKbps ?? 0) - audioKbps(audio) + AAC_STEREO : 0;
  if (
    v.reasons.length === 0 &&
    !capped &&
    !burn &&
    !device.loadFailed &&
    // A copied video is cut at the source's keyframes, so it needs their index (D19); until then it is encoded.
    version.keyframes !== false &&
    hlsVideo(device, segmentType).has(video.codec) &&
    (!overBudget || swapped <= (budget ?? 0))
  )
    return {
      mode: "direct-stream",
      reasons,
      target: {
        video: { copy: true },
        audio: audioTarget(audio, audioPasses && !overBudget, !overBudget, device, limits),
        segmentType,
      },
    };

  // What the picture is under Dolby Vision the device plays: its base layer (DV 5 has none). HDR10+ keeps HDR10.
  const base = v.range === "dv" ? (dvBase(video) ?? "dv5") : v.range === "hdr10plus" ? "hdr10" : v.range;
  // PLAY-9: an HDR the device shows stays HDR (10-bit HEVC) when a worker encodes it; otherwise it is tone-mapped.
  // A burned-in subtitle is drawn at SDR white, which in PQ or HLG is the screen's peak: then the picture is tone-mapped.
  const keep =
    !burn && (base === "hdr10" || base === "hlg") && keepsHdr(base, device, limits, segmentType) ? base : undefined;
  // Transcode. Never taller than the workers encode in real time (a CPU worker: 1080p, W3.10's 4K HEVC never started).
  const cap = Math.min(
    limits.maxHeight ?? Number.POSITIVE_INFINITY,
    device.maxHeight ?? Number.POSITIVE_INFINITY,
    base === "dv5" || (base === "hlg" && !keep) ? PLACEBO_MAX_HEIGHT : Number.POSITIVE_INFINITY,
  );
  const big = ((video.width ?? 0) > 1920 || (video.height ?? 0) > 1080) && cap > 1080;
  const order: Limits["encode"] = big ? ["hevc", "h264", "av1"] : ["h264", "hevc", "av1"];
  let codec = order.find(
    (c) => limits.encode.includes(c) && hlsVideo(device, segmentType).has(c) && device.video.some((s) => s.codec === c),
  );
  if (!codec) return { mode: "unsupported", reasons: [...reasons, { code: "no-worker", params: { need: "encoder" } }] };
  if (keep) codec = "hevc";
  const tonemap = base !== "sdr" && !keep;
  if (tonemap) {
    const need = v.tonemap ?? (base === "dv5" ? "dv5" : base === "hlg" ? "hlg" : "hdr10");
    const can = need === "dv5" ? limits.dv5 : limits.tonemap.includes(need);
    if (!can && need === "dv5")
      return {
        mode: "unsupported",
        reasons: [...reasons.filter((r) => r.code !== "dv-profile"), { code: "dv5-no-worker", params: {} }],
      };
    if (!can)
      return { mode: "unsupported", reasons: [...reasons, { code: "no-worker", params: { need: `tonemap-${need}` } }] };
  }
  const audioT = audioTarget(audio, audioPasses, true, device, limits);
  const audioRate = "copy" in audioT ? audioKbps(audio) : audioT.bitrateKbps;
  const size = sizeFor(video, codec, device, budget === undefined ? undefined : budget - audioRate, cap);
  return {
    mode: "transcode",
    reasons,
    target: {
      // An encode is progressive, so interlaced sources are always deinterlaced, even for a TV that shows fields.
      video: { codec, ...size, tonemap, deinterlace: video.interlaced === true, ...(keep ? { hdr: keep } : {}) },
      audio: audioT,
      ...(burn && sub ? { burnIn: { track: sub.track, image: sub.image } } : {}),
      segmentType,
    },
  };
}

type VideoCheck = {
  reasons: Reason[];
  /** The range as the device would get it (a DV profile it cannot read falls back to its HDR10 base). */
  range: DynamicRange | "dv5";
  /** The tone map this source needs because the device cannot show its range. */
  tonemap?: "hdr10" | "hlg" | "dv5";
};

function checkVideo(s: Stream, device: DeviceProfile): VideoCheck {
  const reasons: Reason[] = [];
  const sup = device.video.find((v) => v.codec === s.codec);
  const { range, tonemap, reason } = rangeFor(s, sup);
  if (!sup) {
    reasons.push({ code: "video-codec", params: { codec: s.codec } });
    if (reason) reasons.push(reason);
    return { reasons, range, tonemap };
  }
  if (sup.profiles && s.profile && !sup.profiles.includes(s.profile))
    reasons.push({ code: "video-profile", params: { codec: s.codec, profile: s.profile } });
  if (sup.maxLevel !== undefined && s.level && s.level > sup.maxLevel)
    reasons.push({ code: "video-level", params: { codec: s.codec, level: s.level, max: sup.maxLevel } });
  if (s.bitDepth && !sup.bitDepths.includes(s.bitDepth))
    reasons.push({ code: "video-bit-depth", params: { bitDepth: s.bitDepth } });
  if ((s.width ?? 0) > sup.maxWidth || (s.height ?? 0) > sup.maxHeight)
    reasons.push({
      code: "video-size",
      params: { width: s.width ?? 0, height: s.height ?? 0, maxWidth: sup.maxWidth, maxHeight: sup.maxHeight },
    });
  if (reason) reasons.push(reason);
  if (s.interlaced && !sup.interlaced) reasons.push({ code: "interlaced", params: {} });
  return { reasons, range, tonemap };
}

/**
 * Dolby Vision 7, 8 and 10.1 carry a base layer that a screen without that DV profile shows (Dolby's profiles and levels
 * spec); 5 and 10.0 have none and must be tone-mapped with their RPU. HDR10+ falls back to its static HDR10 metadata.
 */
function rangeFor(s: Stream, sup: VideoSupport | undefined) {
  const ranges = sup?.ranges ?? ["sdr"];
  let range: VideoCheck["range"] = s.hdr ?? "sdr";
  if (range === "dv") {
    if (ranges.includes("dv") && s.dvProfile !== null && sup?.dvProfiles?.includes(s.dvProfile)) return { range };
    const b = dvBase(s);
    if (!b) return { range: "dv5" as const, tonemap: "dv5" as const, reason: dvReason(s) };
    range = b;
  }
  if (range === "hdr10plus" && !ranges.includes("hdr10plus")) range = "hdr10";
  if (range === "sdr" || ranges.includes(range)) return { range };
  const need = range === "hlg" ? "hlg" : "hdr10";
  // The reason names the file's own range ("Dolby Vision"), not the base layer it fell back to.
  const own = s.hdr ?? range;
  return { range, tonemap: need as "hlg" | "hdr10", reason: { code: "video-range", params: { range: own } } as Reason };
}

/**
 * The base layer of Dolby Vision 7, 8 or 10 (AV1) by its compatibility id (PLAY-10; Dolby's profiles and levels spec):
 * 4 is HLG (8.4, phone clips), 2 SDR (8.2), anything else HDR10 (8.1, 10.1, and 6 for profile 7). Undefined for 5, 10.0
 * or an unknown profile: no base to fall back to.
 */
export function dvBase(s: Pick<Stream, "dvProfile" | "dvCompat">): "hdr10" | "hlg" | "sdr" | undefined {
  if (s.dvProfile !== 7 && s.dvProfile !== 8 && (s.dvProfile !== 10 || s.dvCompat === 0)) return undefined;
  return s.dvCompat === 4 ? "hlg" : s.dvCompat === 2 ? "sdr" : "hdr10";
}

/** HEVC Main 10 with this HDR kind plays on the device in HLS, and a worker encodes it (PLAY-9). */
function keepsHdr(kind: "hdr10" | "hlg", device: DeviceProfile, limits: Limits, segments: Segments) {
  if (!limits.hdr || !limits.encode.includes("hevc") || !hlsVideo(device, segments).has("hevc")) return false;
  const sup = device.video.find((v) => v.codec === "hevc");
  return (
    !!sup &&
    sup.ranges.includes(kind) &&
    sup.bitDepths.includes(10) &&
    (!sup.profiles || sup.profiles.includes("Main 10"))
  );
}

const dvReason = (s: Stream): Reason => ({ code: "dv-profile", params: { profile: s.dvProfile ?? 0 } });

function checkAudio(s: Stream, device: DeviceProfile): Reason[] {
  const sup = device.audio.find((a) => a.codec === s.codec);
  if (!sup) return [{ code: "audio-codec", params: { codec: s.codec } }];
  if ((s.channels ?? 2) > sup.maxChannels)
    return [{ code: "audio-channels", params: { channels: s.channels ?? 2, max: sup.maxChannels } }];
  return [];
}

/**
 * ffprobe names a format family (`matroska,webm`, `mov,mp4,m4a,3gp,3g2,mj2`); any member the device lists will do,
 * and the video's own container limits (`containers`, `tags`: vendor limits the quirks set, PLAY-11).
 */
function containerOk(version: VersionInput, video: Stream, audio: Stream | undefined, device: DeviceProfile) {
  const names = (version.container ?? "").split(",");
  const vs = device.video.find((v) => v.codec === video.codec);
  if (vs?.tags && video.codecTag && !vs.tags.includes(video.codecTag)) return false;
  return names.some((n) => {
    if (!device.containers.includes(n)) return false;
    if (vs?.containers && !vs.containers.includes(n)) return false;
    if (n !== "webm" || device.containers.includes("matroska")) return true;
    return WEBM.has(video.codec) && (!audio || WEBM.has(audio.codec));
  });
}

function audioKbps(s: Stream | undefined) {
  if (!s) return 0;
  return AUDIO_KBPS[s.codec] ?? 128 * Math.max(1, Math.ceil((s.channels ?? 2) / 2));
}

/** Copy when it plays; else E-AC-3 5.1 for surround on a device that takes it; else AAC stereo. */
function audioTarget(
  s: Stream | undefined,
  copy: boolean,
  surround: boolean,
  device: DeviceProfile,
  limits: Limits,
): Target["audio"] {
  const track = limits.audioTrack;
  if (!s || copy) return { track, copy: true };
  const eac3 = device.audio.find((a) => a.codec === "eac3");
  if (surround && (s.channels ?? 2) > 2 && eac3 && eac3.maxChannels >= 6)
    return { track, codec: "eac3", channels: Math.min(6, s.channels ?? 6), bitrateKbps: EAC3_51 };
  return { track, codec: "aac", channels: 2, bitrateKbps: AAC_STEREO };
}

/** Output size and bitrate: the source's size capped at the decoder's and the workers' `cap`, then stepped down the ladder to fit the bandwidth. */
function sizeFor(s: Stream, codec: string, device: DeviceProfile, budget: number | undefined, cap: number) {
  const w0 = s.width ?? 1920;
  const h0 = s.height ?? 1080;
  const sup = device.video.find((v) => v.codec === codec);
  // The cap's box is 16:9 (a quality class); a picture already in the class keeps its size.
  const box = qualityClass(w0, h0) > cap ? Math.min(cap / h0, (cap * 16) / 9 / w0) : 1;
  const scale = Math.min(1, (sup?.maxWidth ?? w0) / w0, (sup?.maxHeight ?? h0) / h0, box);
  let h = h0 * scale;
  const factor = codec === "h264" ? 1 : 0.6;
  let i = LADDER.findLastIndex(([rh]) => rh >= h);
  if (i < 0) i = 0;
  const kbps = (j: number) => Math.round((LADDER[j]?.[1] ?? 500) * factor);
  if (budget !== undefined)
    while (kbps(i) > budget && i < LADDER.length - 1) {
      i++;
      h = Math.min(h, LADDER[i]?.[0] ?? h);
    }
  const bitrateKbps = Math.max(100, budget === undefined ? kbps(i) : Math.min(kbps(i), budget));
  return { width: even((h * w0) / h0), height: even(h), bitrateKbps };
}

/**
 * The Quality menu's steps (W12.0; owner, 7 Dec), with the H.264 bitrate each is encoded at: the pickers' own
 * `qualityChoices` less Original (its row comes from `original`), so a converted file's own class is a step when the
 * device's profile decodes it (`decodeCeiling`) and the workers encode it in real time (`encodeMax`).
 */
export const qualitySteps = (
  sourceWidth: number,
  sourceHeight: number,
  original: boolean,
  device: DeviceProfile,
  /** The tallest the workers encode in real time (`Limits.maxHeight`); a converted step above it would be a lie. */
  encodeMax?: number,
) =>
  qualityChoices(sourceWidth, sourceHeight, {
    original,
    ceiling: Math.min(decodeCeiling(device.video || []) ?? Infinity, encodeMax ?? Infinity),
  })
    .filter((c) => !c.original)
    .map((c) => ({ height: c.cap, bitrateKbps: LADDER.find(([h]) => h <= c.cap)?.[1] ?? 500 }));
