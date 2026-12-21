// What the rooms page says about each renderer (board PhoneRooms): who plays what there, or why it cannot be reached.
// Pure, so the words are tested.
import type { playback } from "@catodi/contract/music";
import type { Key } from "@catodi/i18n";
import type { z } from "zod";

export type Renderer = z.output<typeof playback.Renderer>;
export type RoomPresence = z.output<typeof playback.RoomPresence>;
export type TakeOver = z.output<typeof playback.TakeOver>;
export type CastStream = z.output<typeof playback.CastStream>;

/** The line under a renderer's name, as an i18n key and its values. */
export function roomLine(
  r: Renderer,
  here: RoomPresence | undefined,
  profileId: string,
): { key: Key; vars?: Record<string, string> } {
  if (!r.reachable) return { key: r.reason === "otherNetwork" ? "musicRoomOtherNetwork" : "musicRoomUnreachable" };
  if (!here?.playing) return { key: "musicRoomQuiet" };
  const what = here.title ?? "";
  if (here.startedBy.profileId === profileId) return { key: "musicRoomYours", vars: { title: what } };
  return { key: "musicRoomTheirs", vars: { name: here.startedBy.name, title: what } };
}

/** Whole seconds left to answer a take-over question (0 once it is due). */
export const secondsLeft = (q: Pick<TakeOver, "expiresAt">, now: number) =>
  Math.max(0, Math.ceil((Date.parse(q.expiresAt) - now) / 1000));

/** The open question for this profile, if any (asked of them, not answered, not due). */
export const openQuestion = (items: readonly TakeOver[], profileId: string, now: number) =>
  items.find((q) => q.to.profileId === profileId && q.answer === null && secondsLeft(q, now) > 0) ?? null;

export type Device = { id: string; name: string; platform: string; signedInAt?: string };
/** `twin`: another device of the list has its name (two "Chrome on Linux", MUS-13), so its row says when it signed in. */
export type Target = Device & { mine: boolean; active: boolean; twin: boolean };

/**
 * The single-choice "Play on" list (answer 15): this device first, then the person's other devices that are here;
 * exactly one is active (the one that makes the sound, this device when none has taken over), none while a speaker
 * plays (round 3: the phone's row said "Läuft gerade" with a tick under the casting Sonos).
 */
export function targets(
  devices: readonly Device[],
  deviceId: string | null,
  activeId: string | null,
  casting = false,
): Target[] {
  const list =
    devices.some((d) => d.id === deviceId) || !deviceId
      ? [...devices]
      : [{ id: deviceId, name: "", platform: "web" }, ...devices];
  const active = casting ? null : activeId && list.some((d) => d.id === activeId) ? activeId : deviceId;
  return list
    .map((d) => ({
      ...d,
      mine: d.id === deviceId,
      active: d.id === active,
      twin: d.id !== deviceId && list.some((o) => o.id !== d.id && o.name === d.name),
    }))
    .sort((a, b) => Number(b.mine) - Number(a.mine));
}

/** What this device's own row is called: the kind of thing in the person's hand, not "device" (owner, 29 Nov). */
export const thisDeviceKey = (os: string, tablet: boolean): Key =>
  os === "web" ? "musicThisBrowser" : tablet ? "musicThisTablet" : "musicThisPhone";

/**
 * The line under a device row: playing (or paused) there now, or what a tap does (here, or on that device). `playing`:
 * the active device's state; MUS-13: a paused or idle device said "Playing now".
 */
export const deviceSub = (d: Pick<Target, "mine" | "active">, playing: boolean): Key =>
  d.active ? (playing ? "musicIsPlaying" : "musicIsPaused") : d.mine ? "musicTapToPlayHere" : "musicTapToPlayThere";

/** The icon for a device's class (the board draws a TV for TV apps, a computer for a browser, a device for the rest). */
export const deviceIcon = (platform: string) =>
  platform === "android-tv" || platform === "tvos" || platform === "webos" || platform === "tizen"
    ? ("tv" as const)
    : platform === "web"
      ? ("computer" as const)
      : ("device" as const);

/**
 * What closing the take-over question means (answer 16): Esc, the close button and a click outside all keep the music,
 * because someone is there and answered. Only the 10 s timeout lets them in, and the server counts that itself.
 */
export const closeAnswer = "refused" as const;

/**
 * How my own take-over question stands: waiting for the owner, or over. The server settles an unanswered one as
 * "expired" itself (it counts as accepted); a question that vanished from the list was answered a minute ago.
 */
export const askOutcome = (items: readonly TakeOver[], id: string, now: number): "waiting" | "go" | "refused" => {
  const q = items.find((x) => x.id === id);
  if (!q) return "go";
  if (q.answer === "refused") return "refused";
  if (q.answer === "accepted" || q.answer === "expired") return "go";
  return Date.parse(q.expiresAt) + 2000 < now ? "go" : "waiting";
};

/** Someone else's music plays there right now: the row offers "zu ihrer Warteschlange" next to taking it over. */
export const theirs = (r: Renderer, here: RoomPresence | undefined, profileId: string) =>
  r.reachable && !!here?.playing && here.startedBy.profileId !== profileId;

/** What "zu ihrer Warteschlange" sends: the track playing now and what follows it, at most 50. */
export const toAdd = (ids: readonly string[], at: number, max = 50) =>
  ids.slice(Math.max(at, 0), Math.max(at, 0) + max);

/**
 * The speaker to reattach to when the app starts (5 Dec 2026): the one this device was casting the profile's queue to,
 * as the server still has it (its report lives 2 min after the last; ponytail: a longer kill finds nothing).
 */
export const castOnLaunch = (
  rooms: readonly Pick<RoomPresence, "rendererId" | "controllerDeviceId" | "startedBy">[],
  profileId: string | null,
  deviceId: string | null,
) => rooms.find((p) => p.startedBy.profileId === profileId && p.controllerDeviceId === deviceId)?.rendererId ?? null;
