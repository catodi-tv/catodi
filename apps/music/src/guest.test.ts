import { expect, test } from "bun:test";
import { ApiError } from "@catodi/account";
import {
  DRIFT_MS,
  type GuestNow,
  guestStep,
  listenerId,
  livePosition,
  nextPoll,
  POLL_MS,
  RETRY_MS,
  shareEnded,
} from "./guest.ts";

const track = { id: "tr_aaaaaaaaaaaaaaaa", durationMs: 200_000 };
const playing: GuestNow = { playing: true, positionMs: 60_000, track };
const bytes = { trackId: track.id, seek: "bytes" as const, startMs: 0 };
const pipe = { trackId: track.id, seek: "offset" as const, startMs: 50_000 };

test("the live position counts on while the sharer plays, stands while paused, and stops at the end", () => {
  expect(livePosition(playing, 3000)).toBe(63_000);
  expect(livePosition({ ...playing, playing: false }, 3000)).toBe(60_000);
  expect(livePosition(playing, 500_000)).toBe(200_000);
  expect(livePosition({ ...playing, track: null }, 3000)).toBe(0);
});

test("paused by the sharer, nothing playing, or the guest's own pause: the guest's player pauses", () => {
  expect(guestStep({ ...playing, playing: false }, 0, true, bytes, 60_000)).toEqual({ do: "pause" });
  expect(guestStep({ ...playing, track: null }, 0, true, bytes, 60_000)).toEqual({ do: "pause" });
  expect(guestStep(playing, 0, false, bytes, 60_000)).toEqual({ do: "pause" });
});

test("a new track, or nothing loaded yet, loads at the sharer's moment", () => {
  expect(guestStep(playing, 1000, true, null, null)).toEqual({ do: "load", atMs: 61_000 });
  expect(guestStep(playing, 1000, true, { ...bytes, trackId: "tr_bbbbbbbbbbbbbbbb" }, 9000)).toEqual({
    do: "load",
    atMs: 61_000,
  });
});

test("within the drift it plays on; past it an original seeks and a transcode loads again from the moment", () => {
  expect(guestStep(playing, 0, true, bytes, 60_000 + DRIFT_MS)).toEqual({ do: "play" });
  expect(guestStep(playing, 0, true, bytes, 60_000 + DRIFT_MS + 1)).toEqual({ do: "seek", atMs: 60_000 });
  expect(guestStep(playing, 0, true, pipe, 50_000)).toEqual({ do: "load", atMs: 60_000 });
});

test("a listener ID matches what the guest calls take", () => {
  expect(listenerId()).toMatch(/^[A-Za-z0-9_-]{16,40}$/);
});

test("a passing failure keeps polling, slower; a refused link ends the page and stops polling", () => {
  expect(nextPoll(null)).toBe(POLL_MS);
  for (const e of [
    new ApiError("network", 0),
    new ApiError("timeout", 0),
    new ApiError("x", 503),
    new ApiError("share.slow-down", 429),
  ]) {
    expect(nextPoll(e)).toBe(RETRY_MS);
    expect(shareEnded(e)).toBe(false);
  }
  for (const e of [
    new ApiError("share.not-found", 404),
    new ApiError("share.expired", 410),
    new ApiError("music.share-full", 409),
  ]) {
    expect(nextPoll(e)).toBe(false);
    expect(shareEnded(e)).toBe(true);
  }
  expect(shareEnded(null)).toBe(false);
});
