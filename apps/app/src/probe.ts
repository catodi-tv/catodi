// What this device plays (packages/playback-decision `DeviceProfile`): the web asks the browser at runtime
// (HTMLMediaElement.canPlayType, MediaSource.isTypeSupported, matchMedia dynamic-range; codec strings per RFC 6381 and
// MDN "Codecs in common media types"); Android and iOS ask their own decoders through modules/catodi-keys
// (MediaCodecList; AVURLAsset and VideoToolbox), and a build without it sends a profile written from the vendor format
// pages (Android "Supported media formats" and Media3 ExoPlayer "Supported formats"; Apple "HLS authoring
// specification" and AVFoundation). The server applies the quirks table on top; nothing here
// patches a device bug in.
import type { Schemas } from "@catodi/client";

export type DeviceProfile = Schemas["SessionInput"]["deviceProfile"];
type Video = DeviceProfile["video"][number];
type VideoIn = Omit<Video, "bitDepths" | "ranges" | "interlaced"> & Partial<Pick<Video, "bitDepths" | "ranges">>;
/** The schema's defaults (8 bit, SDR, progressive only), written out since the request type wants every field. */
const v = (x: VideoIn): Video => ({ bitDepths: [8], ranges: ["sdr"], interlaced: false, ...x });
type Audio = DeviceProfile["audio"][number];

const UHD = { maxWidth: 3840, maxHeight: 2160 };
const FHD = { maxWidth: 1920, maxHeight: 1080 };
const H264_PROFILES = ["Constrained Baseline", "Baseline", "Main", "High"];

export type WebProbe = {
  /** `video.canPlayType(type)`: "", "maybe" or "probably". */
  canPlay: (type: string) => string;
  /** `MediaSource.isTypeSupported(type)`; absent without MSE. */
  mse?: (type: string) => boolean;
  /** `matchMedia("(dynamic-range: high)").matches`. */
  hdr: boolean;
  ua: string;
};

/** The browser's profile from its own answers. Pure: the probe functions come in, so bun test covers it. */
export function webProfile(p: WebProbe): DeviceProfile {
  const plays = (type: string) => p.canPlay(type) !== "" || !!p.mse?.(type);
  const mp4 = (codecs: string) => plays(`video/mp4; codecs="${codecs}"`);
  const video: Video[] = [];
  // H.264 High at the highest level the browser admits (level ×10 as in the bitstream).
  const h264 = [52, 51, 42, 41, 40, 31].find((l) => mp4(`avc1.6400${l.toString(16).padStart(2, "0")}`));
  if (h264) video.push(v({ codec: "h264", ...(h264 >= 50 ? UHD : FHD), profiles: H264_PROFILES, maxLevel: h264 }));
  // HEVC Main and Main 10, level 5.1 (153).
  const hevc8 = mp4("hvc1.1.6.L153.B0");
  const hevc10 = mp4("hvc1.2.4.L153.B0");
  if (hevc8 || hevc10)
    video.push(
      v({
        codec: "hevc",
        ...UHD,
        profiles: [...(hevc8 ? ["Main"] : []), ...(hevc10 ? ["Main 10"] : [])],
        bitDepths: hevc10 ? [8, 10] : [8],
        ranges: hevc10 && p.hdr ? ["sdr", "hdr10", "hlg"] : ["sdr"],
      }),
    );
  // AV1 Main, level 5.1 (4K), 8 and 10 bit.
  if (mp4("av01.0.13M.08")) {
    const ten = mp4("av01.0.13M.10");
    video.push(
      v({
        codec: "av1",
        ...UHD,
        bitDepths: ten ? [8, 10] : [8],
        ranges: ten && p.hdr ? ["sdr", "hdr10", "hlg"] : ["sdr"],
      }),
    );
  }
  if (plays('video/webm; codecs="vp09.00.41.08"')) video.push(v({ codec: "vp9", ...UHD, bitDepths: [8] }));

  const audio: Audio[] = [];
  const add = (codec: string, maxChannels: number, ...types: string[]) => {
    if (types.some(plays)) audio.push({ codec, maxChannels });
  };
  // Browsers decode multichannel AAC, Opus and FLAC and mix them down to the speakers.
  add("aac", 6, 'audio/mp4; codecs="mp4a.40.2"');
  add("mp3", 2, "audio/mpeg", 'audio/mp4; codecs="mp4a.69"');
  add("opus", 6, 'audio/webm; codecs="opus"', 'audio/mp4; codecs="opus"');
  add("flac", 6, 'audio/mp4; codecs="flac"', "audio/flac");
  add("ac3", 6, 'audio/mp4; codecs="ac-3"');
  add("eac3", 6, 'audio/mp4; codecs="ec-3"');

  const containers = [...(p.canPlay("video/mp4") ? ["mp4", "mov"] : []), ...(p.canPlay("video/webm") ? ["webm"] : [])];
  return {
    platform: "web",
    os: browserVersion(p.ua),
    containers,
    hls: {
      native: p.canPlay("application/vnd.apple.mpegurl") !== "",
      mse: !!p.mse?.('video/mp4; codecs="avc1.42E01E"'),
      fmp4: true,
    },
    video,
    audio,
    // The player draws the WebVTT cues itself (src/vtt.ts), the same on every platform.
    webvtt: true,
    ass: false,
    network: "unknown",
  };
}

/** "Chrome 156", "Firefox 145", "Safari 19" from a user agent; order matters (Edge and Chrome both say Chrome). */
export function browserVersion(ua: string): string | undefined {
  for (const [needle, name] of [
    ["Edg/", "Edge"],
    ["Firefox/", "Firefox"],
    ["Chrome/", "Chrome"],
    ["Version/", "Safari"],
  ] as const) {
    const m = ua.match(new RegExp(`${needle.replace("/", "\\/")}(\\d+)`));
    if (m) return `${name} ${m[1]}`;
  }
  return undefined;
}

/**
 * What an iPhone, iPad or Apple TV answers about itself (modules/catodi-keys `decodes`): `plays` is AVURLAsset's
 * isPlayableExtendedMIMEType for one of APPLE_PROBES, `hevc` VideoToolbox's hardware HEVC decoder, `screen` the long
 * and short side in pixels, `hdr` AVPlayer.eligibleForHDRPlayback (false on an iPad without an HDR screen: AVPlayer
 * then drops every PQ variant, CoreMediaErrorDomain -12642, so the server must tone-map).
 */
export type AppleCaps = { plays: (type: string) => boolean; hevc: boolean; screen: [number, number]; hdr: boolean };
const mp4 = (codecs: string) => `video/mp4; codecs="${codecs}"`;
const AVC_LEVELS = [52, 51, 42, 41, 40, 31];
const HEVC_LEVELS = [153, 150, 123, 120, 93];
const avc = (l: number) => `avc1.6400${l.toString(16).padStart(2, "0")}`;
const hevc = (ten: boolean, l: number) => `hvc1.${ten ? "2.4" : "1.6"}.L${l}.B0`;
const APPLE_AUDIO: [string, number, string][] = [
  ["aac", 6, "mp4a.40.2"],
  ["ac3", 6, "ac-3"],
  ["eac3", 8, "ec-3"],
  ["mp3", 2, "mp4a.40.34"],
  ["flac", 8, "fLaC"],
  ["alac", 8, "alac"],
];
/** Every MIME type `decodes` is asked about, in one native call. */
export const APPLE_PROBES = [
  ...AVC_LEVELS.map((l) => mp4(avc(l))),
  ...HEVC_LEVELS.flatMap((l) => [mp4(hevc(false, l)), mp4(hevc(true, l))]),
  ...APPLE_AUDIO.map(([, , c]) => `audio/mp4; codecs="${c}"`),
];
/**
 * Video and audio from the device's answers: each codec up to the highest level it admits, 4K only from level 5
 * (150) and only on a screen longer than 2048 px (the A9/A10 iPads), else 1080p; HEVC only with a hardware decoder (software HEVC on an A10
 * iPad stutters or fails). Mayday 6 Dec: an A10 iPad took HEVC 4K from Apple's pages and refused the variant ("no
 * alternates with valid codecs").
 */
function appleAV(c: AppleCaps): Pick<DeviceProfile, "video" | "audio"> {
  const size = (level: number, uhd: number) => (level >= uhd && c.screen[0] > 2048 ? UHD : FHD);
  // H.264 is what every Apple device decodes: High 4.1 when the device names nothing higher.
  const a = AVC_LEVELS.find((l) => c.plays(mp4(avc(l)))) ?? 41;
  const video = [v({ codec: "h264", ...size(a, 51), profiles: H264_PROFILES, maxLevel: a })];
  const h8 = HEVC_LEVELS.find((l) => c.plays(mp4(hevc(false, l))));
  const h10 = HEVC_LEVELS.find((l) => c.plays(mp4(hevc(true, l))));
  const h = Math.max(h8 ?? 0, h10 ?? 0);
  if (c.hevc && h)
    video.push(
      v({
        codec: "hevc",
        ...size(h, 150),
        maxLevel: h,
        profiles: [...(h8 ? ["Main"] : []), ...(h10 ? ["Main 10"] : [])],
        bitDepths: h10 ? [8, 10] : [8],
        ...(h10 && c.hdr ? { ranges: ["sdr", "hdr10", "hlg", "dv"], dvProfiles: [5, 8] } : {}),
      }),
    );
  const audio = APPLE_AUDIO.filter(([, , x]) => c.plays(`audio/mp4; codecs="${x}"`)).map(([codec, maxChannels]) => ({
    codec,
    maxChannels,
  }));
  return { video, audio: audio.length ? audio : [{ codec: "aac", maxChannels: 2 }] };
}

/**
 * What an Android device answers about itself (modules/catodi-keys `codecs`): every decoder's MIME type with its
 * MediaCodecInfo.CodecProfileLevel pairs and whether it takes 3840 × 2160 and 1920 × 1080 at 24 fps, the audio MIME
 * types any decoder takes, what the HDMI output passes through as a bitstream ("ac3", "eac3") and the screen's HDR
 * kinds ("hdr10", "hlg"). ATV-11: an Android TV took the HEVC Main 10 HDR10 4K the vendor pages promise, and ExoPlayer
 * refused it (NO_EXCEEDS_CAPABILITIES); ATV-15: Dolby Digital claimed on a box with neither a decoder nor passthrough.
 */
export type AndroidCaps = {
  video: { type: string; profiles: [number, number][]; uhd: boolean; fhd: boolean }[];
  audio: string[];
  passthrough: string[];
  hdr: string[];
};
// MediaCodecInfo.CodecProfileLevel: a level constant is one bit; its index names the level (×10 for H.264, ×30 for
// HEVC as in the bitstream; HEVC has a main and a high tier bit per level).
const AVC_BY_BIT = [10, 10, 11, 12, 13, 20, 21, 22, 30, 31, 32, 40, 41, 42, 50, 51, 52, 60, 61, 62];
const HEVC_BY_PAIR = [30, 60, 63, 90, 93, 120, 123, 150, 153, 156, 180, 183, 186];
const bit = (level: number) => Math.max(0, Math.floor(Math.log2(level)));
const AVC_HIGH = 8;
const HEVC_MAIN = 1;
const HEVC_MAIN10 = 2;
const HEVC_HDR10 = 0x1000;
const HEVC_HDR10_PLUS = 0x2000;

/**
 * Video and audio from the device's decoders, as ExoPlayer checks them: per codec the one decoder that takes the most
 * (4K over 1080p, then Main 10 and HDR10, then the level), never a mix of two decoders' answers; HDR only when a
 * decoder names the HDR10 profile and the screen shows it (else the server tone-maps). Dolby audio when a decoder
 * takes it or the output passes it through; AAC, MP3, Opus and FLAC are in every Android.
 */
function androidAV(c: AndroidCaps): Pick<DeviceProfile, "video" | "audio"> {
  const best = (type: string, score: (p: number[]) => number) =>
    c.video
      .filter((d) => d.type === type && d.fhd)
      .map((d) => ({ d, s: (d.uhd ? 1e6 : 0) + score(d.profiles.map(([p]) => p)) }))
      .sort((a, b) => b.s - a.s)[0]?.d;
  // The highest level any of the decoder's profiles names.
  const levelOf = (d: AndroidCaps["video"][number], by: number[], shift: number) =>
    by[Math.min(by.length - 1, Math.max(0, ...d.profiles.map(([, l]) => bit(l) >> shift)))];
  const video: Video[] = [];
  const avc = best("video/avc", (ps) => (ps.includes(AVC_HIGH) ? 1 : 0));
  if (avc)
    video.push(
      v({
        codec: "h264",
        ...(avc.uhd ? UHD : FHD),
        profiles: H264_PROFILES,
        maxLevel: levelOf(avc, AVC_BY_BIT, 0),
      }),
    );
  const hevc = best("video/hevc", (ps) => (ps.includes(HEVC_MAIN10) ? 2 : 0) + (ps.includes(HEVC_HDR10) ? 1 : 0));
  if (hevc) {
    const ps = hevc.profiles.map(([p]) => p);
    const ten = ps.includes(HEVC_MAIN10) || ps.includes(HEVC_HDR10);
    const ranges: Video["ranges"] = ["sdr"];
    if ((ps.includes(HEVC_HDR10) || ps.includes(HEVC_HDR10_PLUS)) && c.hdr.includes("hdr10")) ranges.push("hdr10");
    if (ten && c.hdr.includes("hlg")) ranges.push("hlg");
    video.push(
      v({
        codec: "hevc",
        ...(hevc.uhd ? UHD : FHD),
        maxLevel: levelOf(hevc, HEVC_BY_PAIR, 1),
        profiles: [...(ps.includes(HEVC_MAIN) ? ["Main"] : []), ...(ten ? ["Main 10"] : [])],
        bitDepths: ten ? [8, 10] : [8],
        ranges,
      }),
    );
  }
  const vp9 = best("video/x-vnd.on2.vp9", () => 0);
  if (vp9) video.push(v({ codec: "vp9", ...(vp9.uhd ? UHD : FHD), bitDepths: [8] }));
  const dolby = (codec: string, mime: string, maxChannels: number) =>
    c.audio.includes(mime) || c.passthrough.includes(codec) ? [{ codec, maxChannels }] : [];
  return {
    // No decoder answered (a broken list): H.264 at 1080p, what every Android plays.
    video: video.length ? video : [v({ codec: "h264", ...FHD, profiles: H264_PROFILES, maxLevel: 41 })],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "mp3", maxChannels: 2 },
      { codec: "opus", maxChannels: 2 },
      { codec: "flac", maxChannels: 2 },
      ...dolby("ac3", "audio/ac3", 6),
      ...dolby("eac3", "audio/eac3", 8),
    ],
  };
}

/**
 * Android (ExoPlayer) and iOS and tvOS (AVPlayer) from the vendor pages. Conservative where a device may fall short (a phone's
 * HEVC and VP9 at 1080p; Dolby audio only on Android TV, whose boxes pass it to the TV).
 */
export function nativeProfile(
  os: "android" | "ios",
  tv: boolean,
  model?: string,
  osVersion?: string,
  /** iOS: what the device itself answers (modules/catodi-keys); without the module, Apple's pages as before. */
  apple?: AppleCaps,
  /** Android: the device's decoders (modules/catodi-keys `codecs`); without the module, the vendor pages as before. */
  android?: AndroidCaps,
): DeviceProfile {
  const base = {
    ...(model ? { model: model.slice(0, 80) } : {}),
    webvtt: true,
    ass: false,
    network: "unknown",
  } as const;
  if (os === "ios")
    return {
      ...base,
      // Apple TV plays with the same AVPlayer codecs; it reports "tvos" with a tvOS os and an Apple TV model.
      platform: tv ? "tvos" : "ios",
      ...(tv && !model ? { model: "Apple TV" } : {}),
      os: osVersion ? `${tv ? "tvOS" : "iOS"} ${osVersion}` : undefined,
      containers: ["mp4", "mov"],
      hls: { native: true, mse: false, fmp4: true },
      ...(apple
        ? // An Apple TV's `screen` is its HDMI output: a 4K box on a 1080p TV still decodes 4K, so only the levels count.
          appleAV(tv ? { ...apple, screen: [3840, 2160] } : apple)
        : {
            video: [
              v({ codec: "h264", ...UHD, profiles: H264_PROFILES, maxLevel: 52 }),
              v({
                codec: "hevc",
                ...UHD,
                profiles: ["Main", "Main 10"],
                bitDepths: [8, 10],
                ranges: ["sdr", "hdr10", "hlg", "dv"],
                dvProfiles: [5, 8],
              }),
            ],
            audio: APPLE_AUDIO.map(([codec, maxChannels]) => ({ codec, maxChannels })),
          }),
    };
  return {
    ...base,
    platform: tv ? "android-tv" : "android",
    os: osVersion ? `Android ${osVersion}` : undefined,
    containers: ["mp4", "matroska", "webm", "mpegts"],
    hls: { native: true, mse: false, fmp4: true },
    ...(android ? androidAV(android) : vendorAndroid(tv)),
  };
}

function vendorAndroid(tv: boolean): Pick<DeviceProfile, "video" | "audio"> {
  return {
    video: tv
      ? [
          v({ codec: "h264", ...UHD, profiles: H264_PROFILES, maxLevel: 51 }),
          v({
            codec: "hevc",
            ...UHD,
            profiles: ["Main", "Main 10"],
            bitDepths: [8, 10],
            ranges: ["sdr", "hdr10", "hlg"],
          }),
          v({ codec: "vp9", ...UHD, bitDepths: [8] }),
        ]
      : [
          v({ codec: "h264", ...FHD, profiles: H264_PROFILES, maxLevel: 42 }),
          v({ codec: "hevc", ...FHD, profiles: ["Main"] }),
          v({ codec: "vp9", ...FHD }),
        ],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "mp3", maxChannels: 2 },
      { codec: "opus", maxChannels: 2 },
      { codec: "flac", maxChannels: 2 },
      ...(tv
        ? [
            { codec: "ac3", maxChannels: 6 },
            { codec: "eac3", maxChannels: 8 },
          ]
        : []),
    ],
  };
}
