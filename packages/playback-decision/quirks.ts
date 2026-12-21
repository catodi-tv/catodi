// The quirks table (spec.md rule 1): what a platform's runtime probe claims but the vendor's own spec says it does
// not do. Every entry names the vendor document it comes from; none comes from another media server's code.
import type { DeviceProfile, VideoSupport } from "./index.ts";

export type Quirk = {
  id: string;
  /** The vendor document that states the limit. */
  source: string;
  applies: (d: DeviceProfile) => boolean;
  patch: (d: DeviceProfile) => DeviceProfile;
};

const LG_WEBOS6 = "https://webostv.developer.lge.com/develop/specifications/video-audio-60";
/** Not in a vendor document: LG's 6.0 table names DTS for MKV, the C1 itself plays none (C1-4, 28 Nov 2026). */
const C1_MEASURED =
  "Measured on the LG C1 (OLED55C17LB, webOS 6, firmware 03.53.45), 28 Nov 2026: DTS 5.1 in MKV and MP4 is left out of audioTracks and plays silent, an audio-only DTS file fails with MEDIA_ERR_SRC_NOT_SUPPORTED, exactly like TrueHD; canPlayType answers no DTS type";
const SAMSUNG_2021 =
  "https://developer.samsung.com/smarttv/develop/specifications/media-specifications/2021-tv-video-specifications.html";

const APPLE_HLS =
  "https://developer.apple.com/documentation/http-live-streaming/hls-authoring-specification-for-apple-devices";

/** webOS 6.0 ships on the 2021 TVs (the C1 among them). */
const webos6 = (d: DeviceProfile) => d.platform === "webos" && d.modelYear === 2021;
/** Samsung's 2021 spec; later years drop nothing it lists. */
const tizen2021 = (d: DeviceProfile) => d.platform === "tizen" && (d.modelYear ?? 0) >= 2021;

/** AVFoundation: an iPhone or iPad app, or Safari (it reports `Safari 18.1`). */
const apple = (d: DeviceProfile) =>
  d.platform === "ios" || d.platform === "tvos" || (d.platform === "web" && /^Safari\b/.test(d.os ?? ""));

/** Sets a video decoder's own fields (`containers`, `tags`): a limit that holds only for some files. */
const limit =
  (codec: string, set: { containers?: string[]; tags?: string[] }) =>
  (d: DeviceProfile): DeviceProfile => ({
    ...d,
    video: d.video.map((v) => (v.codec === codec ? { ...v, ...set } : v)),
  });

const dropAudio =
  (...codecs: string[]) =>
  (d: DeviceProfile): DeviceProfile => ({ ...d, audio: d.audio.filter((a) => !codecs.includes(a.codec)) });

const capVideo =
  (codec: string, cap: Partial<Pick<VideoSupport, "maxLevel" | "maxWidth" | "maxHeight">>) =>
  (d: DeviceProfile): DeviceProfile => ({
    ...d,
    video: d.video.map((v) =>
      v.codec !== codec
        ? v
        : {
            ...v,
            ...(cap.maxLevel !== undefined ? { maxLevel: Math.min(v.maxLevel ?? cap.maxLevel, cap.maxLevel) } : {}),
            maxWidth: Math.min(v.maxWidth, cap.maxWidth ?? v.maxWidth),
            maxHeight: Math.min(v.maxHeight, cap.maxHeight ?? v.maxHeight),
          },
    ),
  });

export const QUIRKS: Quirk[] = [
  // The webOS 6.0 table lists no Dolby TrueHD for video files.
  { id: "webos6-no-truehd", source: LG_WEBOS6, applies: webos6, patch: dropAudio("truehd") },
  // The 6.0 table lists DTS for MKV, but the C1 decodes no DTS at all (measured, see C1_MEASURED).
  { id: "webos6-no-dts", source: C1_MEASURED, applies: webos6, patch: dropAudio("dts") },
  // Opus and FLAC are listed for audio-only files, not inside video containers.
  { id: "webos6-no-opus-flac-in-video", source: LG_WEBOS6, applies: webos6, patch: dropAudio("opus", "flac") },
  // HEVC Main/Main10 up to level 5.1 at 3840x2160 (level ×30 in the bitstream: 153).
  {
    id: "webos6-hevc-level-5.1",
    source: LG_WEBOS6,
    applies: webos6,
    patch: capVideo("hevc", { maxLevel: 153, maxWidth: 3840, maxHeight: 2160 }),
  },
  // H.264 up to level 5.1 (51) at 3840x2160.
  {
    id: "webos6-h264-level-5.1",
    source: LG_WEBOS6,
    applies: webos6,
    patch: capVideo("h264", { maxLevel: 51, maxWidth: 3840, maxHeight: 2160 }),
  },
  // The webOS 6.0 container table lists VP9 only in the .mkv row (PLAY-11).
  {
    id: "webos6-vp9-mkv-only",
    source: LG_WEBOS6,
    applies: webos6,
    patch: limit("vp9", { containers: ["matroska"] }),
  },
  // "HEVC: Supported only for MKV/MP4/TS containers."
  {
    id: "tizen2021-hevc-containers",
    source: SAMSUNG_2021,
    applies: tizen2021,
    patch: limit("hevc", { containers: ["matroska", "mp4", "mpegts"] }),
  },
  // 1.10: parameter sets in the sample description, "'hvc1' or 'dvh1' rather than 'hev1' or 'dvhe'" (the same
  // decoder plays the files; the server's HLS always writes hvc1, so such a file is remuxed).
  {
    id: "apple-hevc-hvc1",
    source: APPLE_HLS,
    applies: apple,
    patch: limit("hevc", { tags: ["hvc1", "dvh1"] }),
  },
  // 1.6b: "Profile, Level, and Tier for HEVC MUST be less than or equal to Main 10 Profile, Level 5.1, High Tier."
  { id: "apple-hevc-level-5.1", source: APPLE_HLS, applies: apple, patch: capVideo("hevc", { maxLevel: 153 }) },
  // "The DTS Audio codec is not supported on 2021 TVs."
  { id: "tizen2021-no-dts", source: SAMSUNG_2021, applies: tizen2021, patch: dropAudio("dts") },
  // The 2021 audio tables list no Dolby TrueHD.
  { id: "tizen2021-no-truehd", source: SAMSUNG_2021, applies: tizen2021, patch: dropAudio("truehd") },
  // "VC-1 AP L4: Not supported."
  { id: "tizen2021-vc1-level-3", source: SAMSUNG_2021, applies: tizen2021, patch: capVideo("vc1", { maxLevel: 3 }) },
];

/** The profile with every matching quirk applied (except `skip`), and the ids that applied. */
export function applyQuirks(device: DeviceProfile, skip?: string): { profile: DeviceProfile; quirks: string[] } {
  let profile = device;
  const quirks: string[] = [];
  for (const q of QUIRKS)
    if (q.applies(device)) {
      quirks.push(q.id);
      if (q.id !== skip) profile = q.patch(profile);
    }
  return { profile, quirks };
}
