// Reference device profiles: what each kind of client's runtime probe reports, as written from the vendors' format
// pages (LG webOS 6.0, Samsung 2021 TV, Android supported media formats and ExoPlayer, Apple AVFoundation, MDN for
// browsers). The table tests run every test-media class against each; W3.10 and the matrix reuse them.
import { DeviceProfile, type DeviceProfile as Profile } from "./index.ts";

const sdrHdr = ["sdr", "hdr10", "hlg"] as const;
const uhd = { maxWidth: 3840, maxHeight: 2160 };
const fhd = { maxWidth: 1920, maxHeight: 1080 };
const h264 = { codec: "h264", ...uhd, profiles: ["Constrained Baseline", "Baseline", "Main", "High"], maxLevel: 52 };
const hevc10 = { codec: "hevc", ...uhd, profiles: ["Main", "Main 10"], maxLevel: 153, bitDepths: [8, 10] };

export const REFERENCE = {
  /** LG OLED C1 (webOS 6.0): what its media probes claim; the quirks table trims TrueHD, Opus and FLAC. */
  c1: {
    platform: "webos",
    model: "OLED55C1",
    modelYear: 2021,
    os: "webOS 6.0",
    containers: ["mp4", "mov", "matroska", "mpegts", "mpeg", "avi"],
    hls: { native: true, mse: true },
    video: [
      { ...h264, maxLevel: 52, interlaced: true },
      { ...hevc10, maxLevel: 156, ranges: [...sdrHdr, "dv"], dvProfiles: [5, 8], interlaced: true },
      { codec: "vp9", ...uhd, bitDepths: [8, 10], ranges: [...sdrHdr] },
      { codec: "av1", ...uhd, bitDepths: [8, 10], ranges: [...sdrHdr] },
      { codec: "mpeg2video", ...fhd, interlaced: true },
      { codec: "mpeg4", ...fhd },
      { codec: "vc1", ...fhd, interlaced: true },
    ],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "ac3", maxChannels: 6 },
      { codec: "eac3", maxChannels: 8 },
      { codec: "dts", maxChannels: 6 },
      { codec: "truehd", maxChannels: 8 },
      { codec: "mp3", maxChannels: 2 },
      { codec: "opus", maxChannels: 2 },
      { codec: "flac", maxChannels: 2 },
    ],
    ass: false,
    network: "ethernet",
  },
  /** A 2021 Samsung UHD TV (Tizen 6.0): HDR10+, no Dolby Vision; the quirks table trims DTS, TrueHD and VC-1 AP L4. */
  tizen: {
    platform: "tizen",
    model: "QE55QN90A",
    modelYear: 2021,
    os: "Tizen 6.0",
    containers: ["mp4", "mov", "matroska", "webm", "mpegts", "mpeg", "avi"],
    hls: { native: true, mse: true },
    video: [
      { ...h264, maxWidth: 4096, maxLevel: 51, interlaced: true },
      { ...hevc10, ranges: [...sdrHdr, "hdr10plus"], interlaced: true },
      { codec: "vp9", ...uhd, bitDepths: [8, 10], ranges: [...sdrHdr] },
      { codec: "av1", ...uhd, bitDepths: [8, 10], ranges: [...sdrHdr] },
      { codec: "mpeg2video", ...fhd, interlaced: true },
      { codec: "mpeg4", ...fhd },
      { codec: "vc1", ...fhd, interlaced: true },
    ],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "ac3", maxChannels: 6 },
      { codec: "eac3", maxChannels: 6 },
      { codec: "dts", maxChannels: 6 },
      { codec: "mp3", maxChannels: 2 },
      { codec: "opus", maxChannels: 2 },
    ],
    network: "wifi",
  },
  /** An Android phone with ExoPlayer: no Dolby decoders (no passthrough on a phone), ASS drawn by ExoPlayer. */
  androidPhone: {
    platform: "android",
    model: "Pixel 8",
    os: "Android 15",
    containers: ["mp4", "mov", "matroska", "webm", "mpegts"],
    hls: { native: true, mse: false },
    video: [
      h264,
      { ...hevc10, ranges: [...sdrHdr, "hdr10plus"] },
      { codec: "vp9", ...uhd, bitDepths: [8, 10], ranges: [...sdrHdr] },
      { codec: "av1", ...uhd, bitDepths: [8, 10], ranges: [...sdrHdr] },
    ],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "opus", maxChannels: 8 },
      { codec: "flac", maxChannels: 8 },
      { codec: "mp3", maxChannels: 2 },
    ],
    ass: true,
    bandwidthKbps: 40000,
    network: "wifi",
  },
  /** An Android TV streamer with ExoPlayer: Dolby Vision 5 and 8, Dolby audio by passthrough, no AV1. */
  androidTv: {
    platform: "android-tv",
    model: "Chromecast HD",
    os: "Android TV 12",
    containers: ["mp4", "mov", "matroska", "webm", "mpegts"],
    hls: { native: true, mse: false },
    video: [
      { ...h264, interlaced: true },
      { ...hevc10, ranges: [...sdrHdr, "hdr10plus", "dv"], dvProfiles: [5, 8], interlaced: true },
      { codec: "vp9", ...uhd, bitDepths: [8, 10], ranges: [...sdrHdr] },
      { codec: "mpeg2video", ...fhd, interlaced: true },
    ],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "ac3", maxChannels: 6 },
      { codec: "eac3", maxChannels: 8 },
      { codec: "opus", maxChannels: 8 },
      { codec: "flac", maxChannels: 8 },
      { codec: "mp3", maxChannels: 2 },
    ],
    ass: true,
    network: "ethernet",
  },
  /** iPhone 14 Pro with AVPlayer: MP4 and QuickTime files, HLS, Dolby Vision 5 and 8, no AV1 decoder. */
  iphone: {
    platform: "ios",
    model: "iPhone15,2",
    os: "iOS 18.1",
    containers: ["mp4", "mov"],
    hls: { native: true, mse: false },
    video: [h264, { ...hevc10, ranges: [...sdrHdr, "dv"], dvProfiles: [5, 8] }],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "ac3", maxChannels: 6 },
      { codec: "eac3", maxChannels: 6 },
      { codec: "flac", maxChannels: 8 },
      { codec: "alac", maxChannels: 8 },
      { codec: "mp3", maxChannels: 2 },
    ],
    bandwidthKbps: 12000,
    network: "cellular",
  },
  /** Safari on a Mac: native HLS, HEVC with HDR10 and HLG, Dolby audio. */
  safari: {
    platform: "web",
    os: "Safari 18.1",
    containers: ["mp4", "mov"],
    hls: { native: true, mse: true },
    video: [h264, { ...hevc10, ranges: [...sdrHdr] }, { codec: "vp9", ...uhd }],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "ac3", maxChannels: 6 },
      { codec: "eac3", maxChannels: 6 },
      { codec: "flac", maxChannels: 2 },
      { codec: "opus", maxChannels: 2 },
      { codec: "mp3", maxChannels: 2 },
    ],
    network: "wifi",
  },
  /** Chrome on a desktop with a hardware HEVC decoder: HLS through MSE, no Dolby audio (MDN codec guide). */
  chrome: {
    platform: "web",
    os: "Chrome 131",
    containers: ["mp4", "webm"],
    hls: { native: false, mse: true },
    video: [
      h264,
      { ...hevc10, ranges: ["sdr", "hdr10"] },
      { codec: "vp9", ...uhd, bitDepths: [8, 10] },
      { codec: "av1", ...uhd, bitDepths: [8, 10] },
    ],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "opus", maxChannels: 6 },
      { codec: "flac", maxChannels: 6 },
      { codec: "mp3", maxChannels: 2 },
    ],
    network: "wifi",
  },
  /** Firefox on a desktop: no HEVC, HLS through MSE. */
  firefox: {
    platform: "web",
    os: "Firefox 132",
    containers: ["mp4", "webm"],
    hls: { native: false, mse: true },
    video: [h264, { codec: "vp9", ...uhd, bitDepths: [8, 10] }, { codec: "av1", ...uhd, bitDepths: [8, 10] }],
    audio: [
      { codec: "aac", maxChannels: 6 },
      { codec: "opus", maxChannels: 6 },
      { codec: "flac", maxChannels: 6 },
      { codec: "mp3", maxChannels: 2 },
    ],
    network: "wifi",
  },
} satisfies Record<string, unknown>;

export type ReferenceName = keyof typeof REFERENCE;

/** A reference profile, parsed (defaults filled in). */
export const reference = (name: ReferenceName): Profile => DeviceProfile.parse(REFERENCE[name]);
