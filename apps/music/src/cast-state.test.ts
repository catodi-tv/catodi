// The cast's one state (cast-state.ts): what the ▶ shows through every tap, with reads as a real Sonos sends them.
import { expect, test } from "bun:test";
import {
  accepts,
  type CastRead,
  type CastState,
  castFrom,
  handOverCast,
  playingNow,
  reduce,
  shows,
} from "./cast-state.ts";

const paused: CastState = {
  playing: false,
  itemKey: "a",
  positionMs: 33_000,
  durationMs: 258_000,
  pending: null,
  since: 0,
  real: null,
};
const read = (r: Partial<CastRead>): CastRead => ({
  transport: "paused",
  itemKey: "a",
  positionMs: 33_000,
  durationMs: 258_000,
  at: 0,
  ...r,
});
/** The glyph: a spinner while pending, else play or pause. */
const glyph = (s: CastState) => (s.pending ? "spinner" : s.playing ? "pause" : "play");

test("bug 1: play while casting goes play → spinner → pause, never flips ahead or back", () => {
  // As the real Sonos Move answered (5 Dec): the watch's read began before the tap and lands after it, Play
  // answers, the speaker passes through TRANSITIONING, then PLAYING; a slow read begun before the answer lands last.
  const shown = [glyph(paused)];
  let s = paused;
  const step = (e: Parameters<typeof reduce>[1]) => {
    s = reduce(s, e);
    if (glyph(s) !== shown.at(-1)) shown.push(glyph(s));
  };
  step({ type: "tap", id: 1, kind: "other", want: { playing: true }, at: 100 });
  step({ type: "read", read: read({ transport: "paused", at: 50 }) }); // begun before the tap
  step({ type: "read", read: read({ transport: "transitioning", at: 150 }) });
  step({ type: "answered", id: 1, at: 300 });
  step({ type: "read", read: read({ transport: "playing", at: 320, positionMs: 33_100 }) });
  step({ type: "read", read: read({ transport: "paused", at: 250 }) }); // begun before the answer
  step({ type: "read", read: read({ transport: "transitioning", at: 900 }) }); // a later blip
  expect(shown).toEqual(["play", "spinner", "pause"]);
  expect(s.playing).toBe(true);
});

test("pause: pause → spinner → play, and a read that still plays does not end the wait", () => {
  let s: CastState = { ...paused, playing: true };
  s = reduce(s, { type: "tap", id: 2, kind: "other", want: { playing: false }, at: 10 });
  s = reduce(s, { type: "read", read: read({ transport: "playing", at: 20 }) });
  expect(glyph(s)).toBe("spinner");
  s = reduce(s, { type: "read", read: read({ transport: "paused", at: 40 }) });
  expect(glyph(s)).toBe("play");
  expect([s.playing, s.pending]).toEqual([false, null]);
});

test("a refused or unconfirmed tap shows the speaker's real state again", () => {
  let s = reduce(paused, { type: "read", read: read({ transport: "paused", at: 5 }) });
  s = reduce(s, { type: "tap", id: 3, kind: "other", want: { playing: true }, at: 10 });
  s = reduce(s, { type: "read", read: read({ transport: "paused", positionMs: 34_000, at: 20 }) });
  s = reduce(s, { type: "failed", id: 3 });
  expect(glyph(s)).toBe("play");
  expect(s.positionMs).toBe(34_000);
  // An old tap's failure leaves a newer wait alone.
  s = reduce(s, { type: "tap", id: 4, kind: "other", want: { playing: true }, at: 30 });
  expect(reduce(s, { type: "failed", id: 3 }).pending?.id).toBe(4);
});

test("a seek keeps the scrubber where it was let go until the speaker is there; another track starts at 0", () => {
  let s = reduce(
    { ...paused, playing: true },
    { type: "tap", id: 5, kind: "other", want: { positionMs: 90_000 }, at: 10 },
  );
  s = reduce(s, { type: "read", read: read({ transport: "playing", positionMs: 34_000, at: 20 }) });
  expect(s.positionMs).toBe(90_000);
  s = reduce(s, { type: "read", read: read({ transport: "playing", positionMs: 90_400, at: 30 }) });
  expect(s.pending).toBeNull();
  s = reduce(s, { type: "tap", id: 6, kind: "track", want: { itemKey: "b", playing: true }, at: 40 });
  expect([s.itemKey, s.positionMs, s.playing]).toEqual(["b", 0, true]);
  // The speaker still on the old track: no flip back to it.
  s = reduce(s, { type: "read", read: read({ transport: "playing", itemKey: "a", positionMs: 91_000, at: 50 }) });
  expect([s.itemKey, s.positionMs, glyph(s)]).toEqual(["b", 0, "spinner"]);
  s = reduce(s, { type: "read", read: read({ transport: "playing", itemKey: "b", positionMs: 200, at: 60 }) });
  expect([s.itemKey, glyph(s)]).toEqual(["b", "pause"]);
});

test("taps while one waits: skips add up, play, pause and seeks wait", () => {
  const track = reduce(paused, { type: "tap", id: 1, kind: "track", want: { itemKey: "b" }, at: 1 });
  const other = reduce(paused, { type: "tap", id: 1, kind: "other", want: { playing: true }, at: 1 });
  expect([accepts(paused, "track"), accepts(paused, "other")]).toEqual([true, true]);
  expect([accepts(track, "track"), accepts(track, "other")]).toEqual([true, false]);
  expect([accepts(other, "track"), accepts(other, "other")]).toEqual([false, false]);
});

test("a hand-over to a speaker waits for its item in the state it had here: paused stays paused", () => {
  let s = handOverCast({ itemKey: "a", positionMs: 33_000, playing: false }, 10);
  expect([glyph(s), s.playing, s.positionMs]).toEqual(["spinner", false, 33_000]);
  // After SetAVTransportURI without Play the speaker is STOPPED on our item: that is the paused state.
  s = reduce(s, { type: "read", read: read({ transport: "stopped", itemKey: "a", at: 20 }) });
  expect([s.playing, s.pending]).toEqual([false, null]);
  let p = handOverCast({ itemKey: "a", positionMs: 33_000, playing: true }, 10);
  p = reduce(p, { type: "read", read: read({ transport: "stopped", itemKey: "a", at: 20 }) });
  expect(glyph(p)).toBe("spinner");
  p = reduce(p, { type: "read", read: read({ transport: "playing", itemKey: "a", at: 30 }) });
  expect(p.playing).toBe(true);
});

test("shows: play once it plays, not while it transitions; a seek within 2.5 s", () => {
  expect(shows({ playing: true }, read({ transport: "transitioning" }))).toBe(false);
  expect(shows({ playing: true }, read({ transport: "playing" }))).toBe(true);
  expect(shows({ playing: false }, read({ transport: "stopped" }))).toBe(true);
  expect(shows({ itemKey: "b" }, read({ itemKey: "a" }))).toBe(false);
  expect(shows({ positionMs: 60_000 }, read({ positionMs: 61_000 }))).toBe(true);
  expect(shows({ positionMs: 60_000 }, read({ positionMs: 10_000 }))).toBe(false);
});

test("bug 3: a paused phone moving to a speaker counts as paused, whatever its play-when-ready flag says", () => {
  // The flag stays true after a pause (it means "play the next stream when it arrives"); main counted it.
  expect(playingNow(null, { playing: false, waiting: false, autoplay: true })).toBe(false);
  expect(playingNow(null, { playing: true, waiting: false, autoplay: true })).toBe(true);
  // A stream on its way to play counts as playing; one made ready by a load does not.
  expect(playingNow(null, { playing: false, waiting: true, autoplay: true })).toBe(true);
  expect(playingNow(null, { playing: false, waiting: true, autoplay: false })).toBe(false);
  // Speaker to speaker: what it confirmed, or the play or pause still on its way.
  expect(playingNow({ ...paused, playing: true }, { playing: false, waiting: false, autoplay: false })).toBe(true);
  const asked = reduce(paused, { type: "tap", id: 1, kind: "other", want: { playing: true }, at: 1 });
  expect(playingNow(asked, { playing: false, waiting: false, autoplay: false })).toBe(true);
});

test("SONOS-3: a restart on the speaker is a track tap, so a second Previous right after it is taken", () => {
  const s = reduce(castFrom({ itemKey: "b", positionMs: 30_000, playing: true }), {
    type: "tap",
    id: 1,
    kind: "track",
    want: { itemKey: "b", positionMs: 0 },
    at: 1,
  });
  expect(s.positionMs).toBe(0);
  expect(accepts(s, "track")).toBe(true);
  expect(accepts(s, "other")).toBe(false);
});
