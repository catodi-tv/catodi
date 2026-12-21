// The one state of a cast, as the player shows it (owner, 5 Dec 2026: idle → pending (spinner) → what the speaker
// confirmed, no optimistic flip, no flicker). Pure: cast.ts feeds it the taps, the commands' answers and the speaker's
// state reads; player.tsx only reads it. Nothing but a fresh read changes what is shown:
//   - a tap makes it pending (the spinner) and keeps the last confirmed play/pause state under it;
//   - a read that shows the tap ends the wait and is shown; one that does not is only kept as the speaker's real state;
//   - a read begun before the newest command went out (or was answered) is stale and dropped, so a slow read can
//     never flip the button back after the speaker confirmed;
//   - "transitioning" (a load, a gapless change) keeps the play/pause state shown;
//   - a refused tap, or one not shown in time, shows the speaker's real state again.
import type { TransportState } from "@catodi/upnp";

/** What a tap waits to see in the speaker's own state. Play counts once the speaker plays, not while it transitions. */
export type CastWant = { playing?: boolean; itemKey?: string; positionMs?: number };
/** Another track (next, previous, a queue tap) or anything else (play, pause, a seek). */
export type TapKind = "track" | "other";
/** One state read: `itemKey` is the queue item the speaker reports (ours), `at` when the read began. */
export type CastRead = {
  transport: TransportState;
  itemKey: string | null;
  positionMs: number;
  durationMs: number | null;
  at: number;
};
export type CastState = {
  /** The play/pause state the speaker last confirmed. */
  playing: boolean;
  itemKey: string | null;
  positionMs: number;
  durationMs: number | null;
  /** The tap the speaker has not shown yet: the ▶ shows a spinner. */
  pending: { id: number; kind: TapKind; want: CastWant } | null;
  /** Reads begun before this (ms) are stale. */
  since: number;
  /** The speaker's newest fresh read, shown again when a tap fails. */
  real: CastRead | null;
};
export type CastEvent =
  | { type: "tap"; id: number; kind: TapKind; want: CastWant; at: number }
  | { type: "answered"; id: number; at: number }
  | { type: "read"; read: CastRead }
  | { type: "failed"; id: number };

/** A seek counts as shown within this of its target (the speaker has moved on a little by the next read). */
const SEEK_SLACK_MS = 2500;

export type CastStatus = "idle" | "pending" | "playing" | "paused";
export const castStatus = (s: CastState): CastStatus =>
  s.pending ? "pending" : s.playing ? "playing" : s.itemKey ? "paused" : "idle";

/**
 * Whether a tap is taken now. Next and previous add up while the speaker is on its way to another track (3 quick taps
 * = 3 tracks on; only the newest is loaded); play, pause and seeks wait for any tap, and a skip waits for a play,
 * pause or seek.
 */
export const accepts = (s: CastState, kind: TapKind) => !s.pending || (s.pending.kind === "track" && kind === "track");

export type CastFrom = { itemKey: string | null; positionMs: number; playing: boolean };
/**
 * Whether playback counts as playing for a hand-over (bug 3, 5 Dec 2026: a paused phone picking a speaker started it,
 * because a stale "play when ready" flag counted). Here: the element plays, or a stream is on its way to play. On a
 * speaker: a play or pause still waiting counts, else what it confirmed.
 */
export const playingNow = (cast: CastState | null, here: { playing: boolean; waiting: boolean; autoplay: boolean }) =>
  cast ? (cast.pending?.want.playing ?? cast.playing) : here.playing || (here.waiting && here.autoplay);

/** A cast before its first tap, carrying this device's item, place and play/pause state. */
export const castFrom = (f: CastFrom): CastState => ({ ...f, durationMs: null, pending: null, since: 0, real: null });
/** The state a move to a speaker starts in: waiting for it to show this item at this place, playing or paused as here. */
export const handOverCast = (f: CastFrom, at: number) =>
  reduce(castFrom(f), {
    type: "tap",
    id: 0,
    kind: "track",
    want: { itemKey: f.itemKey ?? undefined, playing: f.playing, positionMs: f.positionMs },
    at,
  });

/** Playing, paused or neither (transitioning, an error): only the first two change what is shown. */
const playingOf = (t: TransportState) =>
  t === "playing" ? true : t === "paused" || t === "stopped" || t === "noMedia" ? false : null;

export const shows = (w: CastWant, r: CastRead) =>
  (w.playing === undefined || playingOf(r.transport) === w.playing) &&
  (w.itemKey === undefined || r.itemKey === w.itemKey) &&
  (w.positionMs === undefined || Math.abs(r.positionMs - w.positionMs) < SEEK_SLACK_MS);

const apply = (s: CastState, r: CastRead): CastState => ({
  ...s,
  playing: playingOf(r.transport) ?? s.playing,
  itemKey: r.itemKey ?? s.itemKey,
  positionMs: r.positionMs,
  durationMs: r.durationMs,
  real: r,
});

export function reduce(s: CastState, e: CastEvent): CastState {
  switch (e.type) {
    case "tap": {
      const w = e.want;
      // The scrubber stays where it was let go; another track starts at its start. Play and pause flip nothing.
      const track = w.itemKey !== undefined && w.itemKey !== s.itemKey;
      return {
        ...s,
        pending: { id: e.id, kind: e.kind, want: w },
        since: Math.max(s.since, e.at),
        itemKey: w.itemKey ?? s.itemKey,
        positionMs: w.positionMs ?? (track ? 0 : s.positionMs),
        durationMs: track ? null : s.durationMs,
      };
    }
    case "answered":
      return s.pending?.id === e.id ? { ...s, since: Math.max(s.since, e.at) } : s;
    case "failed": {
      if (s.pending?.id !== e.id) return s;
      const back = { ...s, pending: null };
      return s.real ? apply(back, s.real) : back;
    }
    case "read": {
      const r = e.read;
      if (r.at < s.since) return s;
      if (!s.pending) return apply(s, r);
      if (!shows(s.pending.want, r)) return { ...s, real: r };
      return apply({ ...s, pending: null }, r);
    }
  }
}
