// Casting (W6.12, D9): what Google's Default Media Receiver plays, written from Google's public "Supported Media for
// Google Cast" page. The sender cannot ask the receiver what it decodes, so the server decides for the oldest
// supported device (Chromecast 3rd gen): H.264 High up to level 4.2 at 1080p, AAC, MP3, Opus and FLAC, MP4 and WebM
// files, HLS with fMP4 segments, WebVTT side tracks. AC-3 and E-AC-3 are passthrough only (they need a TV or
// receiver that takes them), so they are left out and become AAC.
// ponytail: one floor profile for every Chromecast; a Google TV or Ultra could take HEVC and 4K. Add a model hint
// from the sender (`castSession.getCastDevice()`'s capabilities) when the household has one.
import type { DeviceProfile } from "@catodi/playback-decision";

export const CAST_DEVICE = "Chromecast";

export const CAST_PROFILE: DeviceProfile = {
  platform: "other",
  model: CAST_DEVICE,
  containers: ["mp4", "webm"],
  hls: { native: true, mse: false, fmp4: true },
  video: [
    {
      codec: "h264",
      maxWidth: 1920,
      maxHeight: 1080,
      profiles: ["Constrained Baseline", "Baseline", "Main", "High"],
      maxLevel: 42,
      bitDepths: [8],
      ranges: ["sdr"],
      interlaced: false,
    },
  ],
  audio: [
    { codec: "aac", maxChannels: 2 },
    { codec: "mp3", maxChannels: 2 },
    { codec: "opus", maxChannels: 2 },
    { codec: "flac", maxChannels: 2 },
  ],
  webvtt: true,
  ass: false,
  network: "wifi",
};
