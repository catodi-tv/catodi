// The receiver profile against the real decide(): what a Chromecast 3rd gen takes plays directly; HEVC 4K and AC-3
// are converted to H.264 within 1080p and AAC stereo.
import { expect, test } from "bun:test";
import { decide, type Limits, type VersionInput } from "@catodi/playback-decision";
import { CAST_PROFILE } from "./cast.ts";

const limits: Limits = { encode: ["h264"], tonemap: ["hdr10"], dv5: false, subtitle: null, audioTrack: 0 };
type S = VersionInput["streams"][number];
const s = (o: Partial<S>): S => ({
  index: 0,
  kind: "video",
  codec: "h264",
  profile: "High",
  level: 41,
  width: 1920,
  height: 1080,
  bitDepth: 8,
  hdr: "sdr",
  dvProfile: null,
  channels: null,
  external: false,
  ...o,
});
const version = (video: Partial<S>, audio: string): VersionInput => ({
  id: "mf_01kav9ft00b9d5mpjtb9d5mpjt",
  container: "mp4",
  bitrateKbps: 6000,
  streams: [
    s(video),
    s({ index: 1, kind: "audio", codec: audio, channels: 2, width: null, height: null, bitDepth: null, hdr: null }),
  ],
});

test("H.264 1080p with AAC in MP4 plays directly on the Default Media Receiver", () => {
  expect(decide([version({}, "aac")], CAST_PROFILE, limits).mode).toBe("direct-play");
});

test("HEVC 4K HDR with AC-3 is converted to H.264 1080p and AAC stereo", () => {
  const d = decide(
    [
      version(
        { codec: "hevc", width: 3840, height: 2160, profile: "Main 10", level: 153, bitDepth: 10, hdr: "hdr10" },
        "ac3",
      ),
    ],
    CAST_PROFILE,
    limits,
  );
  expect(d.mode).toBe("transcode");
  expect(d.target?.video).toMatchObject({ codec: "h264", height: 1080 });
  const audio = d.target?.audio;
  expect(audio && "codec" in audio ? [audio.codec, audio.channels <= 2] : null).toEqual(["aac", true]);
});
