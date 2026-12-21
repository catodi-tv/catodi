// The device profile tv-web sends with every playback session: what this TV's own media stack says it plays, asked
// at Play time with canPlayType and MediaSource.isTypeSupported (codec strings from RFC 6381 and the codecs'
// ISO-BMFF bindings). The server applies the quirks table on top (packages/playback-decision), so nothing here
// patches a known TV bug. ES2019 only.
import pkg from "../package.json" with { type: "json" };
import type { S } from "./api.ts";

export type DeviceProfile = S["SessionInput"]["deviceProfile"];
type Video = DeviceProfile["video"][number];
type Range = Video["ranges"][number];

export type Probe = {
  ua: string;
  /** `video.canPlayType(type)`: "", "maybe" or "probably". */
  canPlay: (type: string) => string;
  /** `MediaSource.isTypeSupported(type)`; undefined when the browser has no MediaSource. */
  mse?: (type: string) => boolean;
  /** `matchMedia("(dynamic-range: high)")`; Chromium 79 does not know the query and answers false. */
  hdr: boolean;
};

/** The probe of this browser. */
export function browserProbe(): Probe {
  const v = document.createElement("video");
  const ms = (window as unknown as { MediaSource?: { isTypeSupported(t: string): boolean } }).MediaSource;
  return {
    ua: navigator.userAgent,
    canPlay: (t) => v.canPlayType(t),
    mse: ms ? (t) => ms.isTypeSupported(t) : undefined,
    hdr: !!window.matchMedia && window.matchMedia("(dynamic-range: high)").matches,
  };
}

// webOS TV's web engine per year (LG developer docs, "Web engine"): the Chromium major in the user agent.
const WEBOS_YEAR: [number, number][] = [
  [120, 2025],
  [108, 2024],
  [94, 2023],
  [87, 2022],
  [79, 2021],
  [68, 2020],
  [53, 2019],
  [38, 2017],
];
// Tizen version per TV year (Samsung developer docs, "Specifications").
const TIZEN_YEAR: Record<string, number> = {
  "4.0": 2018,
  "5.0": 2019,
  "5.5": 2020,
  "6.0": 2021,
  "6.5": 2022,
  "7.0": 2023,
  "8.0": 2024,
  "9.0": 2025,
};

/** Platform, model year and OS from the user agent. */
export function platformOf(ua: string): Pick<DeviceProfile, "platform" | "modelYear" | "os"> {
  const chrome = /Chrome\/(\d+)/.exec(ua);
  const major = chrome ? Number(chrome[1]) : 0;
  if (/Web0S|webOS/.test(ua)) {
    const hit = WEBOS_YEAR.filter((y) => major >= y[0])[0];
    return { platform: "webos", modelYear: hit ? hit[1] : undefined, os: `webOS (Chromium ${major})` };
  }
  const tizen = /Tizen (\d+\.\d+)/.exec(ua);
  if (tizen) return { platform: "tizen", modelYear: TIZEN_YEAR[tizen[1] as string], os: `Tizen ${tizen[1]}` };
  return { platform: "web", os: major ? `Chrome ${major}` : undefined };
}

// Codec strings per probe codec name; the highest profile and level each claims to decode.
const VIDEO: { codec: string; type: string; profiles?: string[]; maxLevel?: number; ten?: string }[] = [
  { codec: "h264", type: "avc1.640033", profiles: ["Constrained Baseline", "Baseline", "Main", "High"], maxLevel: 51 },
  { codec: "hevc", type: "hvc1.1.6.L153.B0", profiles: ["Main"], maxLevel: 153, ten: "hvc1.2.4.L153.B0" },
  { codec: "vp9", type: "vp09.00.40.08", ten: "vp09.02.40.10" },
  { codec: "av1", type: "av01.0.12M.08", ten: "av01.0.12M.10" },
];
// Audio codecs and the channels a TV's decoder takes (a browser downmixes, so the same numbers hold).
const AUDIO: { codec: string; type: string; channels: number }[] = [
  { codec: "aac", type: 'audio/mp4; codecs="mp4a.40.2"', channels: 6 },
  { codec: "ac3", type: 'audio/mp4; codecs="ac-3"', channels: 6 },
  { codec: "eac3", type: 'audio/mp4; codecs="ec-3"', channels: 8 },
  { codec: "dts", type: 'audio/mp4; codecs="dtsc"', channels: 6 },
  { codec: "truehd", type: 'audio/mp4; codecs="mlpa"', channels: 8 },
  { codec: "flac", type: 'audio/mp4; codecs="flac"', channels: 2 },
  { codec: "opus", type: 'audio/mp4; codecs="opus"', channels: 2 },
  { codec: "mp3", type: "audio/mpeg", channels: 2 },
];
const CONTAINERS: [string, string][] = [
  ["mp4", "video/mp4"],
  ["mov", "video/quicktime"],
  ["matroska", "video/x-matroska"],
  ["webm", "video/webm"],
  ["mpegts", "video/mp2t"],
];

/** What this device plays, from the probe. */
export function deviceProfile(p: Probe): DeviceProfile {
  const plat = platformOf(p.ua);
  const tv = plat.platform !== "web";
  const ok = (type: string) => p.canPlay(type) !== "" || (!!p.mse && p.mse(type));
  const mp4 = (codecs: string) => ok(`video/mp4; codecs="${codecs}"`);
  // A TV with a 10-bit HEVC decoder shows HDR10 and HLG (both vendors' UHD specs since 2018); a browser says so
  // through the media query. Dolby Vision only where its codec strings answer.
  const tenBit = mp4("hvc1.2.4.L153.B0");
  const hdr = p.hdr || (tv && tenBit);
  const dv = [5, 8].filter((n) => mp4(`dvh1.0${n}.06`) || mp4(`dvhe.0${n}.06`));
  const ranges = (hdrHere: boolean, withDv: boolean): Range[] => {
    const r: Range[] = ["sdr"];
    if (hdrHere) r.push("hdr10", "hlg");
    if (withDv && dv.length) r.push("dv");
    return r;
  };
  const video: Video[] = [];
  for (const v of VIDEO) {
    if (!mp4(v.type)) continue;
    const ten = !!v.ten && mp4(v.ten);
    video.push({
      codec: v.codec,
      maxWidth: 3840,
      maxHeight: 2160,
      profiles: v.profiles ? (ten && v.codec === "hevc" ? v.profiles.concat("Main 10") : v.profiles) : undefined,
      maxLevel: v.maxLevel,
      bitDepths: ten ? [8, 10] : [8],
      ranges: ranges(ten && hdr, v.codec === "hevc"),
      dvProfiles: v.codec === "hevc" && dv.length ? dv : undefined,
      interlaced: tv,
    });
  }
  return {
    ...plat,
    // The bundle's version and commit (build.ts stamps CATODI_BUILD, the image build's; `dev` outside it), so every
    // playback report names the exact build.
    appVersion: pkg.version,
    appBuild: (process.env.CATODI_BUILD || "dev").slice(0, 80),
    containers: CONTAINERS.filter((c) => p.canPlay(c[1]) !== "").map((c) => c[0]),
    hls: { native: p.canPlay("application/vnd.apple.mpegurl") !== "", mse: !!p.mse, fmp4: true },
    video,
    audio: AUDIO.filter((a) => ok(a.type)).map((a) => ({ codec: a.codec, maxChannels: a.channels })),
    webvtt: true,
    ass: false,
    network: "unknown",
  };
}
