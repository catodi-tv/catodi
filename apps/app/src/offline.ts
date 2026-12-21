// Offline downloads on the device (products/video/downloads/spec.md "The app"), the pure parts bun test covers:
// the ranges a resumed download asks for and what an answer means, the saved records, and the queue
// of play states made offline, sent oldest first once the server answers again.
import { afterFlush, enqueue, flush, type Outbox } from "@catodi/account";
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

type Position = { ms: number; at: number; watched: boolean };

/** A download kept on this device: enough to list it, show its page and play it without the server. */
export type Saved = {
  id: string;
  /** Who downloaded it, on which server: another person on this device does not see it. */
  server: string;
  personId: string;
  /** Whose profile; missing on records from 1.0.0 and of a person who never chose one (`ours`). */
  profileId?: string;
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
  /** Where it was last played here (`at` on the server's clock); missing until it was. */
  position?: Position;
};

/** A position under this is no resume (video.state's rule). */
const STARTED_MS = 60_000;

/** Where Play starts it by what this device knows: the place last played here, else the server's at download time. */
export function startOf(s: Saved): number {
  const p = s.position;
  if (p) return p.watched || p.ms < STARTED_MS ? 0 : p.ms;
  return (s.screens.player as { resume?: { positionMs: number } | null } | undefined)?.resume?.positionMs ?? 0;
}

/** Where Play starts it once the server told its state: the newer of the two wins (a tie is this device's own write). */
export const startFrom = (
  s: Saved,
  server: { positionMs: number; watched: boolean; updatedAt: string } | null | undefined,
): number =>
  !server || (s.position && s.position.at >= Date.parse(server.updatedAt))
    ? startOf(s)
    : server.watched
      ? 0
      : server.positionMs;

/**
 * Whether a position is kept: one under a minute never replaces a real one (a player closed before its seek landed
 * says 0) nor "watched", which may still wait to be sent.
 */
export const keepsPosition = (s: Saved, p: { ms: number; watched: boolean }) =>
  p.watched || p.ms >= STARTED_MS || (startOf(s) === 0 && !s.position?.watched);

/** The records with `s` as brought, unless its record went meanwhile (cancelled while its last pieces came). */
export const broughtIn = <R extends { saved: Record<string, Saved> }>(r: R, s: Saved): R =>
  r.saved[s.id] ? { ...r, saved: { ...r.saved, [s.id]: s } } : r;

/** Who uses the app: the person and the session's profile (missing until one is chosen: the first), and whether it is a kids one. */
export type Who = { personId: string; profileId?: string; kids?: boolean };
type Me = { person: { id: string }; profile: { id: string; kidsMaxAge: number | null } | null };
export const whoOf = (me: Me): Who => ({
  personId: me.person.id,
  profileId: me.profile?.id,
  kids: me.profile?.kidsMaxAge != null,
});

/**
 * Whether a record is `who`'s (null: everyone's on this server). One without a profile (1.0.0 kept none) counts for
 * the person's grown-up profiles, never for a kids one; one without an owner (before 1.0.0) for every grown-up.
 */
export const ours = (
  r: { server?: string; personId?: string; profileId?: string },
  server: string,
  who: Who | null,
): boolean =>
  (r.server ?? server) === server &&
  (!who ||
    ((r.personId ?? who.personId) === who.personId &&
      (r.profileId ? !who.profileId || r.profileId === who.profileId : !who.kids)));

/** The profile's downloads on this device, newest first. */
export const mine = (all: Record<string, Saved>, server: string, who: Who | null) =>
  Object.values(all)
    .filter((s) => ours(s, server, who))
    .sort((a, b) => b.savedAt - a.savedAt);

/** The profile's finished download of this item, if any: Play prefers it to the stream, online or not (AND-17). */
export const savedItem = (all: Record<string, Saved>, server: string, who: Who | null, itemId: string) =>
  mine(all, server, who).find((s) => s.itemId === itemId && s.state === "saved");

export type Play = { positionMs: number; at: number; watched: boolean; versionId: string };
type Owner = { server: string; personId: string; profileId?: string };
/** One entry per item and profile: the newest write overwrites the item's entry (spec "Offline play state"). */
export type PlayQueue = Outbox<Play & Owner & { itemId: string }>;

/** The stored queue (device.kv writes temp then move, so a kill mid-write cannot tear it); an unreadable one is empty. */
export function readQueue(raw: string | null): PlayQueue {
  try {
    const q = JSON.parse(raw ?? "{}");
    return q && typeof q === "object" && !Array.isArray(q) ? (q as PlayQueue) : {};
  } catch {
    return {};
  }
}

/** Without a profile: an entry from 1.0.0, or of a person who never chose one. */
const scope = (o: Owner) => [o.server, o.personId, o.profileId].filter(Boolean).join("|");

export const queuePlay = (q: PlayQueue, who: Owner & { itemId: string }, p: Play): PlayQueue =>
  enqueue(q, `${scope(who)}|${who.itemId}`, scope(who), { ...who, ...p }, p.at);

/**
 * Sends the queued entries of this server and profile (a grown-up one also sends the person's entries without a
 * profile), oldest first, with `put` (the play-state PUT with `at`;
 * video.state keeps the newer write). Sent entries and refused ones (404: the item is gone) leave the queue; an
 * unreachable server or a signed-out person stops the run and loses nothing, a failing server is tried again later
 * with a growing wait (packages/account/outbox.ts). Returns the queue left.
 */
export async function flushPlays(
  q: PlayQueue,
  server: string,
  who: Who,
  put: (itemId: string, p: Play) => Promise<number>,
  now = Date.now(),
): Promise<PlayQueue> {
  const send = (box: PlayQueue, profileId?: string) =>
    flush(box, scope({ server, personId: who.personId, profileId }), (_key, e) => put(e.itemId, e), now);
  const left = who.kids ? q : await send(q);
  return who.profileId ? send(left, who.profileId) : left;
}

const QUEUE = "catodi.playQueue";
/**
 * The stored queue. Changes go one at a time, each from what is stored then, so a position saved while `send` waits
 * for the network stays, and neither undoes the other's write.
 */
export function playStore(kv: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<unknown> }) {
  const read = async () => readQueue(await kv.get(QUEUE));
  let turn: Promise<unknown> = Promise.resolve();
  const edit = (fn: (q: PlayQueue) => PlayQueue) => {
    const p = turn.then(async () => kv.set(QUEUE, JSON.stringify(fn(await read()))));
    turn = p.catch(() => {});
    return p;
  };
  return {
    edit,
    /** Runs `flushed` (a `flushPlays`) on the queue and keeps what it left and what came meanwhile. */
    async send(flushed: (q: PlayQueue) => Promise<PlayQueue>) {
      const sent = await read();
      const left = await flushed(sent);
      await edit((now) => afterFlush(now, sent, left));
    },
  };
}

/** The sheet's audio default: the copy's language, then the original language (one only on the web, spec "Offline"). */
export function defaultAudio(copyLang: string | null, originalLang: string | null, oneOnly: boolean): string[] {
  const langs = [...new Set([copyLang, originalLang].filter((l): l is string => !!l))];
  return oneOnly ? langs.slice(0, 1) : langs.slice(0, 4);
}

export { bytesText } from "@catodi/account";
