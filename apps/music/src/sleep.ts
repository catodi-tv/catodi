// The sleep timer (answer 10): 15, 30, 45 or 60 minutes, the end of the track or the end of the album; the last 20 s fade out. Pure, so the
// numbers are tested; player.tsx owns the clock and the volume.
import type { Timers } from "@catodi/upnp";

export const SLEEP_MINUTES = [15, 30, 45, 60] as const;
export const FADE_MS = 20_000;

export type Sleep = { kind: "time"; endsAt: number } | { kind: "track" } | { kind: "album"; albumId: string };

/** Does a timer that waits for a track end stop after this one? "Album": when the next track is on another album. */
export const stopsAfter = (s: Sleep, next: { albumId: string } | null) =>
  s.kind === "track" || (s.kind === "album" && next?.albumId !== s.albumId);

/**
 * Time left before the timer stops the music. "End of track" waits for the track; "end of album" for the last track
 * of the album (`stopsHere`: this track is it), else it is far off (Infinity: no fade yet).
 */
export function sleepLeftMs(s: Sleep, now: number, trackLeftMs: number, stopsHere = true): number {
  return s.kind === "time" ? s.endsAt - now : stopsHere ? trackLeftMs : Number.POSITIVE_INFINITY;
}

/**
 * A "time" timer on a speaker: `stop` once it is over, by the cast's timers (they run with the screen off). No fade:
 * the volume is the speaker's own. Returns the cancel.
 */
export function stopAt(endsAt: number, timers: Timers, stop: () => void) {
  const id = timers.setTimeout(stop, Math.max(0, endsAt - Date.now()));
  return () => timers.clearTimeout(id);
}

/** Volume factor 0..1: full until 20 s are left, then a straight fade to silence. */
export const fadeGain = (leftMs: number) => Math.min(1, Math.max(0, leftMs / FADE_MS));

/** The minutes on the button ("23 Min."): rounded up, so it never shows 0 while music still plays. */
export const minutesLeft = (leftMs: number) => Math.max(1, Math.ceil(leftMs / 60_000));
