import { expect, test } from "bun:test";
import { PrepareSpec } from "./index.ts";

test("a prepare spec: one MP4, 1–16 audio tracks, each source track once", () => {
  const spec = {
    kind: "prepare",
    source: { path: "/media/movies-nas/de/Film (2020)/Film.mkv" },
    video: { codec: "h264", width: 1280, height: 720, bitrateKbps: 3000 },
    audio: [
      { track: 1, codec: "aac", channels: 2, bitrateKbps: 160 },
      { track: 0, copy: true },
    ],
    container: "mp4",
  };
  expect(PrepareSpec.safeParse(spec).success).toBe(true);
  expect(PrepareSpec.safeParse({ ...spec, audio: [] }).success).toBe(false);
  expect(PrepareSpec.safeParse({ ...spec, audio: [spec.audio[1], { track: 0, copy: true }] }).success).toBe(false);
  expect(PrepareSpec.safeParse({ ...spec, container: "mkv" }).success).toBe(false);
  const many = Array.from({ length: 17 }, (_, track) => ({ track, copy: true }));
  expect(PrepareSpec.safeParse({ ...spec, audio: many.slice(0, 16) }).success).toBe(true);
  expect(PrepareSpec.safeParse({ ...spec, audio: many }).success).toBe(false);
});
