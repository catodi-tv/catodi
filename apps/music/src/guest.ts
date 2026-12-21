// The shared queue's guest player (MU-6, app/g/[token].tsx): what to do with each answer of the guest call so the
// guest hears the sharer's track at the sharer's moment. Kept free of UI so plain bun tests load it.
import { ApiError, passing } from "@catodi/account";

/** Further apart than this and the guest jumps to the sharer's moment. */
export const DRIFT_MS = 2000;
/** How often the page asks where the sharer is. */
export const POLL_MS = 5000;
/** How often it asks while the server is out of reach or asks it to slow down. */
export const RETRY_MS = 15_000;

/** A failure that may pass by itself (network, 502-504, a 429): keep the last answer and ask again later. */
const transient = (e: unknown) => passing(e) || (e instanceof ApiError && e.status === 429);
/** The link is refused for good (stopped, expired, the sharer away, full): the page ends and its audio stops. */
export const shareEnded = (e: unknown) => !!e && !transient(e);
/** When to ask again: POLL_MS, RETRY_MS after a failure that may pass, never once the link is refused. */
export const nextPoll = (e: unknown) => (!e ? POLL_MS : transient(e) ? RETRY_MS : false);

export type GuestNow = { playing: boolean; positionMs: number; track: { id: string; durationMs: number } | null };
/** What the guest's <audio> holds: the track, how it seeks, and the track position its stream started at. */
export type Loaded = { trackId: string; seek: "bytes" | "offset"; startMs: number } | null;
export type Step = { do: "pause" } | { do: "play" } | { do: "load"; atMs: number } | { do: "seek"; atMs: number };

/** Where the sharer is now: the answer's position plus the time since it came, while playing, never past the end. */
export const livePosition = (v: GuestNow, sinceMs: number) =>
  v.track ? Math.min(v.track.durationMs, v.positionMs + (v.playing ? Math.max(0, sinceMs) : 0)) : 0;

/**
 * The next step for the guest's player. `joined`: the guest pressed Listen along (and not their own pause); `atMs`:
 * where the player is in the track now (null: nothing loaded). A transcode cannot seek inside its pipe, so a jump on
 * one loads again from the moment (`?t=`).
 */
export function guestStep(v: GuestNow, sinceMs: number, joined: boolean, loaded: Loaded, atMs: number | null): Step {
  if (!joined || !v.track || !v.playing) return { do: "pause" };
  const live = livePosition(v, sinceMs);
  if (!loaded || loaded.trackId !== v.track.id || atMs === null) return { do: "load", atMs: live };
  if (Math.abs(atMs - live) <= DRIFT_MS) return { do: "play" };
  return loaded.seek === "bytes" ? { do: "seek", atMs: live } : { do: "load", atMs: live };
}

/** A tab's listener ID for the guest calls (random, 32 letters and digits). */
export const listenerId = () => crypto.randomUUID().replaceAll("-", "");
