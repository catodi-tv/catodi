import { expect, test } from "bun:test";
import { DeviceProfile, decide } from "@catodi/playback-decision";
import { drift, farIndex, segments, starts, TIGHT } from "./playback.ts";

test("a media playlist's segment URIs, tags and blank lines skipped", () => {
  const m3u8 =
    '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6.0,\nseg_00000.m4s\n#EXTINF:2.5,\nseg_00001.m4s\n#EXT-X-ENDLIST\n';
  expect(segments(m3u8)).toEqual(["seg_00000.m4s", "seg_00001.m4s"]);
  expect(starts(m3u8)).toEqual([0, 6]);
  // A copied video's GOPs (D19).
  expect(starts("#EXTINF:10.427,\na\n#EXTINF:10.427,\nb\n#EXTINF:3.1,\nc\n")).toEqual([0, 10.427, 20.854]);
});

test("a far seek lands 70 % in, past the first segments", () => {
  expect(farIndex(1000)).toBe(700);
  expect(farIndex(5)).toBe(3);
  expect(farIndex(2)).toBe(1);
});

test("a far segment's drift from its playlist position", () => {
  expect(drift({ startS: 1302.4 }, 1302)).toBe(0.4);
  // Ten-second GOPs copied on a 6 s grid (W3.10): segment 177 held 30 minutes in, not 17.7.
  expect(drift({ startS: 1845.6 }, 177 * 6)).toBe(783.6);
  expect(drift({}, 3)).toBeUndefined();
});

const none = { width: null, height: null, bitDepth: 8, hdr: null, dvProfile: null, channels: null, external: false };

test("the tight profile parses and never plays a file directly", () => {
  const p = DeviceProfile.parse(TIGHT);
  const d = decide(
    [
      {
        id: "mf_x",
        container: "mov,mp4,m4a,3gp,3g2,mj2",
        bitrateKbps: 800,
        streams: [
          { ...none, index: 0, kind: "video", codec: "h264", profile: "High", level: 30, width: 854, height: 480 },
          { ...none, index: 1, kind: "audio", codec: "aac", channels: 2 },
        ],
      },
    ],
    p,
    { encode: ["h264"], tonemap: [], dv5: false, audioTrack: 0, subtitle: null },
  );
  expect(d.mode).not.toBe("direct-play");
});
