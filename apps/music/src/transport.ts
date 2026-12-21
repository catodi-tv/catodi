// The phone Now playing's controls as plain data (player-v1-spec), pure for the test: which buttons the transport
// shows for music or a podcast, the repeat icon, the speed steps and dislike & skip with its undo.
import { isEpisode } from "./podcasts.ts";
import type { Context, Repeat } from "./queue.ts";

/** The play/pause button's glyph: a spinner while the sound (or a speaker's answer) is on its way, else pause or play. */
export const playGlyph = (p: { buffering: boolean; playing: boolean }) =>
  p.buffering ? "spinner" : p.playing ? "pause" : "play";

/** Repeat one has its own icon (MUSIC-16); off and all share the plain one, off in cream, all in amber. */
export const repeatIcon = (r: Repeat) => (r === "one" ? "repeatOne" : "repeat");
export const nextRepeat = (r: Repeat): Repeat => (r === "off" ? "all" : r === "all" ? "one" : "off");

/** A podcast episode swaps shuffle, repeat and the taste row for speed, −15 s, +30 s and the time left. */
export const modeOf = (trackId: string) => (isEpisode(trackId) ? "podcast" : "music");

export type Control = "shuffle" | "previous" | "play" | "next" | "repeat" | "speed" | "back15" | "forward30" | "sleep";
export const transport = (mode: "music" | "podcast"): readonly Control[] =>
  mode === "podcast"
    ? ["speed", "back15", "play", "forward30", "sleep"]
    : ["shuffle", "previous", "play", "next", "repeat"];

export const SPEEDS = [1, 1.2, 1.5, 2, 0.8] as const;
/** The speed badge's tap: the next step, round. */
export const nextSpeed = (rate: number) => SPEEDS[(SPEEDS.indexOf(rate as never) + 1) % SPEEDS.length] as number;
export const speedLabel = (rate: number) => `${rate}×`;

/** −15 s and +30 s, kept inside the episode. */
export const skipBy = (positionMs: number, durationMs: number, deltaMs: number) =>
  Math.max(0, Math.min(durationMs > 0 ? durationMs : Number.POSITIVE_INFINITY, positionMs + deltaMs));

/** The header's overline: where the queue was started from. */
export const contextKey = (kind: Context["kind"] | null, podcast: boolean) =>
  podcast
    ? "musicPodcast"
    : kind === "album"
      ? "musicPlayingFromAlbum"
      : kind === "playlist"
        ? "musicPlayingFromPlaylist"
        : "musicPlayingFrom";

/**
 * Dislike & skip: marks the track disliked and moves on at once; the answer is the undo, which takes the mark back
 * and returns to the track at the place it was left. The track is found by its queue item key at undo time (a new
 * queue or a removed row moves or drops it); when it is gone, the undo only takes the mark back. A failed mark is not
 * undone by hand: the outbox retries it.
 */
export function dislikeAndSkip(
  track: { id: string; key: string; positionMs: number },
  act: {
    mark: (id: string, disliked: boolean) => unknown;
    next: () => void;
    /** The item's index in the queue as it is now, -1 when it is gone. */
    indexOf: (key: string) => number;
    jump: (index: number, fromMs: number) => void;
  },
) {
  act.mark(track.id, true);
  act.next();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    act.mark(track.id, false);
    const at = act.indexOf(track.key);
    if (at >= 0) act.jump(at, track.positionMs);
  };
}
