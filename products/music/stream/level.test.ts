// Levelling: the gain from tags first, else from the measured loudness, never past the peak, album or track.
import { expect, test } from "bun:test";
import { levelGainDb, REFERENCE_LUFS } from "./level.ts";

const tagged = { rgTrackGain: -6.5, rgTrackPeak: 0.9, rgAlbumGain: -4, rgAlbumPeak: 0.95 };

test("off and unknown give no gain", () => {
  expect(levelGainDb(tagged, "off")).toBeNull();
  expect(levelGainDb({}, "album")).toBeNull();
  expect(levelGainDb({ rgTrackGain: Number.NaN }, "track")).toBeNull();
});

test("album uses the album's gain, track the track's; album falls back to the track tag", () => {
  expect(levelGainDb(tagged, "album")).toBe(-4);
  expect(levelGainDb(tagged, "track")).toBe(-6.5);
  expect(levelGainDb({ rgTrackGain: -3, rgTrackPeak: 0.5 }, "album")).toBe(-3);
});

test("without tags the measured loudness is brought to the reference", () => {
  expect(levelGainDb({ loudnessLufs: -23, loudnessAlbumLufs: -20 }, "track")).toBe(REFERENCE_LUFS - -23);
  expect(levelGainDb({ loudnessLufs: -23, loudnessAlbumLufs: -20 }, "album")).toBe(2);
  expect(levelGainDb({ loudnessLufs: -10 }, "album")).toBe(-8);
});

test("a boost stops where the peak reaches full scale", () => {
  // +6 dB wanted, but a peak of 0.7 (-3.1 dB) leaves 3.1 dB of room.
  expect(levelGainDb({ rgTrackGain: 6, rgTrackPeak: 0.7 }, "track")).toBe(3.1);
  expect(levelGainDb({ loudnessLufs: -24, loudnessPeakDb: -3 }, "track")).toBe(3);
  // A cut is never held back by the peak.
  expect(levelGainDb({ rgTrackGain: -9, rgTrackPeak: 1 }, "track")).toBe(-9);
});

test("a wrong tag cannot make it silent or deafening", () => {
  expect(levelGainDb({ rgTrackGain: -60 }, "track")).toBe(-24);
  expect(levelGainDb({ rgTrackGain: 40 }, "track")).toBe(12);
});
