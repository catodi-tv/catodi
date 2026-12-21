// Offline downloads on the device (products/video/downloads/spec.md "The app"), the pure parts bun test covers:
// the ranges a resumed download asks for and what an answer means, the saved records, and the queue
// of play states made offline, sent oldest first once the server answers again.
import { enqueue, flush, type Outbox } from "@catodi/account";
import type { Schemas } from "@catodi/client";

/** The server's presets (packages/contract `PresetId`). */
export type Preset = Schemas["DownloadPreset"];

/** The quality choice's first pick among the offered presets: HD, else the lower bitrate, else the first. */
export const defaultPreset = (offered: Preset[]): Preset | null =>
  (["hd", "lower"] as const).find((p) => offered.includes(p)) ?? offered[0] ?? null;

/** Download a file in pieces this big, so a lost connection loses at most one. */
export const CHUNK = 8 * 1024 * 1024;

/** The `Range` for the next piece of a file that has `have` of `total` bytes on the device. */
export const nextRange = (have: number, total: number, chunk = CHUNK) =>
  `bytes=${have}-${Math.min(total, have + chunk) - 1}`;

/**
 * What an answer to a range request means (RFC 9110 §14): 206 appends; 200 means the file changed on the server
 * (If-Range did not match), so start over with this body; 416 past the end is done; anything else is an error.
 */
export function rangeOutcome(status: number, have: number, total: number): "append" | "restart" | "done" | "error" {
  if (status === 206) return "append";
  if (status === 200) return "restart";
  if (status === 416 && have >= total) return "done";
  return "error";
}

/**
 * Milliseconds to add to the device clock to get the server's, from the `Date` header of an answer (second
 * precision; the midpoint of the request is the best guess for when it was written). 0 without one.
 */
export function clockOffset(date: string | null, sentAt: number, receivedAt: number): number {
  const server = date ? Date.parse(date) : Number.NaN;
  if (!Number.isFinite(server)) return 0;
  return Math.round(server + 500 - (sentAt + receivedAt) / 2);
}

/** A download kept on this device: enough to list it, show its page and play it without the server. */
export type Saved = {
  id: string;
  /** Who downloaded it, on which server: another person on this device does not see it. */
  server: string;
  personId: string;
  itemId: string;
  titleId: string;
  versionId: string;
  name: string;
  titleName: string;
  overview: string | null;
  runtimeMs: number | null;
  container: string;
  bytes: number;
  etag: string;
  audio: { lang: string | null; default: boolean }[];
  subtitles: { lang: string | null; forced: boolean }[];
  /** Device clock + offset = server clock, measured when the file came. */
  offsetMs: number;
  /** `downloading` until the file, its subtitles and screens are on the device and their sizes match. */
  state: "downloading" | "saved";
  /** Bytes on the device so far. */
  have: number;
  /** The title and player screens as the server answered them (shown offline). */
  screens: { title?: unknown; player?: unknown };
  /** Saved art: `poster` when the poster is on the device. */
  poster: boolean;
  savedAt: number;
};

/** The person's downloads on this device, newest first. */
export const mine = (all: Record<string, Saved>, server: string, personId: string | null) =>
  Object.values(all)
    .filter((s) => s.server === server && (personId === null || s.personId === personId))
    .sort((a, b) => b.savedAt - a.savedAt);

/** The person's finished download of this item, if any: Play prefers it to the stream, online or not (AND-17). */
export const savedItem = (all: Record<string, Saved>, server: string, personId: string | null, itemId: string) =>
  mine(all, server, personId).find((s) => s.itemId === itemId && s.state === "saved");

export type Play = { positionMs: number; at: number; watched: boolean; versionId: string };
/** One entry per item and person: the newest write overwrites the item's entry (spec "Offline play state"). */
export type PlayQueue = Outbox<Play & { server: string; personId: string; itemId: string }>;

/** The stored queue (device.kv writes temp then move, so a kill mid-write cannot tear it); an unreadable one is empty. */
export function readQueue(raw: string | null): PlayQueue {
  try {
    const q = JSON.parse(raw ?? "{}");
    return q && typeof q === "object" && !Array.isArray(q) ? (q as PlayQueue) : {};
  } catch {
    return {};
  }
}

const scope = (server: string, personId: string) => `${server}|${personId}`;
export const queueKey = (server: string, personId: string, itemId: string) => `${server}|${personId}|${itemId}`;

export function queuePlay(q: PlayQueue, who: { server: string; personId: string; itemId: string }, p: Play): PlayQueue {
  return enqueue(
    q,
    queueKey(who.server, who.personId, who.itemId),
    scope(who.server, who.personId),
    { ...who, ...p },
    p.at,
  );
}

/**
 * Sends the queued entries of this server and person, oldest first, with `put` (the play-state PUT with `at`;
 * video.state keeps the newer write). Sent entries and refused ones (404: the item is gone) leave the queue; an
 * unreachable server or a signed-out person stops the run and loses nothing, a failing server is tried again later
 * with a growing wait (packages/account/outbox.ts). Returns the queue left.
 */
export const flushPlays = (
  q: PlayQueue,
  server: string,
  personId: string,
  put: (itemId: string, p: Play) => Promise<number>,
  now = Date.now(),
): Promise<PlayQueue> => flush(q, scope(server, personId), (_key, e) => put(e.itemId, e), now);

/** The sheet's audio default: the copy's language, then the original language (one only on the web, spec "Offline"). */
export function defaultAudio(copyLang: string | null, originalLang: string | null, oneOnly: boolean): string[] {
  const langs = [...new Set([copyLang, originalLang].filter((l): l is string => !!l))];
  return oneOnly ? langs.slice(0, 1) : langs.slice(0, 4);
}

export { bytesText } from "@catodi/account";
