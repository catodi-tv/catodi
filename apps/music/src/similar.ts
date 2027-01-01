// Keep playing (spec.md "Keep playing"): when an album, a playlist or the queue ends, similar songs follow (the
// server's radio, `POST /me/radio`), on the device that plays. What goes where in the queue is queue.ts; player.tsx
// calls `tick` with every position of its element and every state of its speaker.
import { isEpisode } from "./podcasts.ts";
import { contextItems, type Item, type Queue } from "./queue.ts";
import type { Sleep } from "./sleep.ts";

const SEED = { tr: "track", al: "album", ar: "artist", ge: "genre" } as const;
export type Seed = { kind: (typeof SEED)[keyof typeof SEED]; id: string };

/**
 * What the next similar songs follow, or null while none are needed: asked for from the last song but one, so the next
 * one is there for a gapless or crossfaded handover and for a speaker that gets it early. An album or artist that plays
 * to its end, and a radio, go on from themselves; anything else from the last song of the person's own queue. Never
 * with repeat, around a podcast, or when the sleep timer ends with a track.
 */
export function similarSeed(q: Queue<{ id: string }>, sleep: Sleep | null): Seed | null {
  const now = q.items[q.at];
  const last = q.items.at(-1);
  if (!now || !last || q.items.length - q.at > 2 || q.repeat !== "off" || (sleep && sleep.kind !== "time")) return null;
  if (isEpisode(now.track.id) || isEpisode(last.track.id)) return null;
  const own = q.items.findLast((i) => i.origin !== "autoplay" && !isEpisode(i.track.id)) ?? last;
  const c = q.context;
  const whole = c?.kind === "radio" || (own.origin === "context" && (c?.kind === "album" || c?.kind === "artist"));
  const id = (whole && c?.id) || own.track.id;
  return { kind: SEED[id.slice(0, 2) as keyof typeof SEED], id };
}

/** The server was out of reach, or the switch off: asked again after this. */
export const AGAIN_MS = 10_000;

export function keepPlaying<T extends { id: string }>(d: {
  queue(): Queue<T>;
  sleep(): Sleep | null;
  /** This device makes the sound (itself or on a speaker), and the list just started is whole. */
  plays(): boolean;
  /** The person's switch, as the server has it now (another device may have changed it). */
  on(): Promise<boolean>;
  radio(seed: Seed): Promise<T[]>;
  add(items: Item<T>[]): void;
  unreachable(e: unknown): boolean;
  now?: () => number;
}) {
  const now = d.now ?? Date.now;
  const lastKey = () => d.queue().items.at(-1)?.key;
  /** The last item songs were asked for behind, and from when they may be asked for again (Infinity: answered). */
  let asked: { key: string | undefined; again: number } | null = null;
  return {
    async tick() {
      const seed = similarSeed(d.queue(), d.sleep());
      if (!seed || !d.plays()) return;
      const key = lastKey();
      if (asked && asked.key === key && now() < asked.again) return;
      const ask = { key, again: Number.POSITIVE_INFINITY };
      asked = ask;
      try {
        // A radio is similar songs already: it goes on whatever the switch says.
        if (d.queue().context?.kind !== "radio" && !(await d.on())) {
          ask.again = now() + AGAIN_MS;
          return;
        }
        const tracks = await d.radio(seed);
        // Meanwhile cleared, repeated or switched off, or something else was queued or started.
        if (asked !== ask || lastKey() !== key) return;
        // Paused, or another device plays: whoever plays on asks.
        if (d.plays()) d.add(contextItems(tracks));
        else asked = null;
      } catch (e) {
        // Any other refusal (the song is gone meanwhile): the queue just ends.
        if (d.unreachable(e)) ask.again = now() + AGAIN_MS;
      }
    },
    /** The person cleared what was to come: nothing follows the last song, until something is queued. */
    endHere() {
      asked = { key: lastKey(), again: Number.POSITIVE_INFINITY };
    },
    /** Repeat or the switch changed: ask anew. */
    reset() {
      asked = null;
    },
  };
}
