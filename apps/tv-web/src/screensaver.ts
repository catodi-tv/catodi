// The TV screensaver's rules (board TvStates), pure so bun test covers them: after IDLE_MS without a key it starts,
// never while a video plays; the next key only wakes the TV (the screen under it does not see that key). The cat
// moves to another spot every WANDER_MS so nothing burns into an OLED panel.
export const IDLE_MS = 3 * 60_000;
/** "Schaust du noch?" is waiting for an answer (board TvStillWatching): the screensaver comes after 5 minutes. */
export const STILL_IDLE_MS = 5 * 60_000;
export const WANDER_MS = 20_000;

export function createIdle(now: () => number) {
  let last = now();
  let on = false;
  return {
    /** A key or pointer: true when it woke the screensaver (and so must not reach the screen). */
    input(): boolean {
      last = now();
      if (!on) return false;
      on = false;
      return true;
    },
    /** Called every few seconds; a playing video counts as activity. Returns whether the screensaver shows. */
    tick(playing: boolean, afterMs = IDLE_MS): boolean {
      if (playing) last = now();
      if (!on && !playing && now() - last >= afterMs) on = true;
      return on;
    },
    get on() {
      return on;
    },
  };
}

/**
 * Where the cat sits at a step, as a share of the free width and height (0–1), inside the TV safe area. A small
 * fixed walk: each step lands far enough from the last that the panel gets a rest.
 */
export function spot(step: number): { x: number; y: number } {
  // The first spot is the middle (the board's idle screen, T21); the walk starts after it. 7 and 8 never repeat a pair.
  const xs = [0.5, 0.15, 0.7, 0.35, 0.9, 0.05, 0.55];
  const ys = [0.5, 0.2, 0.75, 0.1, 0.85, 0.35, 0.65, 0.45];
  return { x: xs[step % xs.length] as number, y: ys[step % ys.length] as number };
}
