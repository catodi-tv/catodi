// The queue on the server (products/music/queue): this device's queue (queue.ts) as the server's state and back.
// The next song goes up as `setCurrent`, any other local change as one `replace` op, so the server's queue is exactly
// this device's; another device hears `music-queue.changed` and rebuilds its queue from the snapshot, keeping its item
// keys (so a playing item keeps playing). A snapshot has IDs only: the player looks the tracks up as they come near
// (lists.ts `bare`).
// shortcut: an edit sends the whole queue (5000 songs: about 450 KB), send insert/remove/move ops if that gets slow.
import type { playback } from "@catodi/contract/music";
import type { z } from "zod";
import type { Context, Item, Queue } from "./queue.ts";

export type ServerQueue = z.output<typeof playback.QueueState>;
export type QueueOp = z.input<typeof playback.QueueOp>;
export type Snapshot = z.output<typeof playback.QueueSnapshot>;
export const QUEUE_PROTOCOL = 1;

/** The op that makes the server's queue this one. `index` is the place in the context's unshuffled order. */
export function replaceOp<T extends { id: string }>(q: Queue<T>): QueueOp {
  const order = new Map((q.plain ?? q.items).map((it, i) => [it.key, i]));
  return {
    type: "replace",
    items: q.items.map((it, i) => ({
      id: it.key,
      trackId: it.track.id,
      origin: it.origin,
      index: order.get(it.key) ?? i,
      ...(it.heard ? { heard: true } : {}),
    })),
    currentId: q.items[q.at]?.key ?? null,
    context: q.context,
    shuffle: q.shuffle,
  };
}

/** The server's queue as this device's; what `trackOf` does not know (gone or hidden) is left out. */
export function fromServer<T extends { id: string }>(s: ServerQueue, trackOf: (id: string) => T | undefined): Queue<T> {
  const items: Item<T>[] = s.items.flatMap((it) => {
    const track = trackOf(it.trackId);
    // The app has no "autoplay" origin: what the server added on its own counts as the context.
    const origin = it.origin === "user" ? "user" : "context";
    return track ? [{ key: it.id, track, origin, ...(it.heard ? { heard: true } : {}) }] : [];
  });
  const index = new Map(s.items.map((it) => [it.id, it.index]));
  const at = items.findIndex((it) => it.key === s.currentId);
  const context: Context | null = s.context
    ? { kind: s.context.kind as Context["kind"], id: s.context.id, title: s.context.title ?? "" }
    : null;
  return {
    items,
    at: at < 0 ? (items.length ? 0 : -1) : at,
    shuffle: s.shuffle,
    repeat: s.repeat,
    context,
    plain: s.shuffle ? [...items].sort((a, b) => (index.get(a.key) ?? 0) - (index.get(b.key) ?? 0)) : null,
  };
}

/**
 * The ops that bring the server from the queue it has (`was`) to this one: none when nothing it keeps changed (a
 * rebuilt queue is not sent back, nor one whose tracks were looked up).
 */
export function opsFor<T extends { id: string }>(was: Queue<T>, now: Queue<T>): QueueOp[] {
  const keys = (a: readonly Item<T>[] | null, b: readonly Item<T>[] | null) =>
    a === b || (a?.length === b?.length && !!a?.every((x, i) => x.key === b?.[i]?.key));
  const same =
    was.shuffle === now.shuffle &&
    JSON.stringify(was.context) === JSON.stringify(now.context) &&
    keys(was.items, now.items) &&
    keys(was.plain, now.plain) &&
    was.items.every((x, i) => x.origin === now.items[i]?.origin && (!x.heard || now.items[i]?.heard));
  const repeat: QueueOp[] = was.repeat === now.repeat ? [] : [{ type: "setModes", repeat: now.repeat }];
  if (!same) return [replaceOp(now), ...repeat];
  const heard = now.items.flatMap((x, i) => (x.heard && !was.items[i]?.heard ? [x.key] : []));
  const id = now.items[now.at]?.key;
  return id && (heard.length || was.at !== now.at) ? [{ type: "setCurrent", id, heard }, ...repeat] : repeat;
}

/**
 * Whether a page that has just loaded goes on playing (M18): this device was the one making the sound, it was
 * playing, and the track is the one it left. The browser may still refuse without a click; the player then stays
 * paused at the same place. Only a browser (`web`): an app's cold start never sounds by itself (5 Dec 2026: after an
 * update it played here while the speaker it cast to played on, as the snapshot said "playing" for the cast).
 */
export const resumesAfterReload = (
  pb: { activeDeviceId: string | null; itemId: string | null; playing: boolean },
  deviceId: string | null,
  currentId: string | undefined,
  web: boolean,
) => web && !!deviceId && pb.playing && pb.activeDeviceId === deviceId && !!currentId && pb.itemId === currentId;

/**
 * The place the active device reports (MUS-1): the element's once it holds the current item's stream and knows where
 * it is; before that (a page load that restored the item paused, a stream on its way) the place the item opens at, or
 * the one shown, never the empty element's 0, which erased the resume place on every app start.
 */
export const reportedMs = (o: {
  currentKey: string | null;
  /** The element holds this item's stream and has its metadata (readyState > 0). */
  loadedKey: string | null;
  elementMs: number;
  resume: { key: string; ms: number } | null;
  shownMs: number;
}) =>
  o.currentKey !== null && o.loadedKey === o.currentKey
    ? o.elementMs
    : o.resume && o.resume.key === o.currentKey
      ? o.resume.ms
      : o.shownMs;

/**
 * AND-13: when the app starts (a cold start, a reload, a sign-in) this device (`fresh`, its id) is the output, "This
 * phone" or "This browser", instead of following another device that already plays; nothing is sent to that one.
 */
export const shownActive = (activeId: string | null, deviceId: string | null, fresh: string | null) =>
  fresh !== null && fresh === deviceId ? deviceId : activeId;

/**
 * How `fresh` moves: set at the start; over once the server makes this device the active one (it played) or the
 * person picks another device in Play on.
 */
export function freshAfter(
  fresh: string | null,
  e: { start: string } | { active: string | null } | { picked: string; deviceId: string | null },
): string | null {
  if ("start" in e) return e.start;
  if ("active" in e) return e.active !== null && e.active === fresh ? null : fresh;
  return e.picked === e.deviceId ? fresh : null;
}

/**
 * MUS-16: Next and Previous go to the device that is the output while another one is, playing or paused. `remote` is
 * null once that device is gone (`remoteOf`: not here any more); `activeId` the shown one (`shownActive`), so a device
 * that is its own output at the start skips here; a speaker this device casts to takes them itself.
 */
export const skipsThere = (remote: Remote | null, activeId: string | null, deviceId: string | null, casting: boolean) =>
  !!remote && !casting && activeId !== null && activeId !== deviceId;

/** Another of the person's devices makes the sound: its last report, timed on this device's clock (`at`). */
export type Remote = { itemId: string | null; positionMs: number; playing: boolean; at: number };

/**
 * MUS-16: while another device that is here plays, this one shows its state (playing or paused, the place moving),
 * not its own paused element at 0:00. Null: this device is the active one, none is, or the active one has gone.
 * The server's `now` turns the report's time into this device's clock (the two clocks may differ).
 */
export function remoteOf(s: Snapshot, deviceId: string | null, now: number): Remote | null {
  const pb = s.playback;
  if (!deviceId || !pb.activeDeviceId || pb.activeDeviceId === deviceId) return null;
  if (!s.devices.some((d) => d.id === pb.activeDeviceId)) return null;
  const age = Math.max(0, Date.parse(s.now) - Date.parse(pb.at));
  return { itemId: pb.itemId, positionMs: pb.positionMs, playing: pb.playing, at: now - age };
}

/** Where the other device is at `now`: its report, moved on while it plays, never past the track's end. */
export const remoteAt = (r: Remote, now: number, durationMs: number) => {
  const ms = r.playing ? r.positionMs + Math.max(0, now - r.at) : r.positionMs;
  return durationMs > 0 ? Math.min(ms, durationMs) : ms;
};
