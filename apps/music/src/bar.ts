// The pure parts of the player bar, the queue sheet and the Rooms sheet (spec player-v1-spec): what the bar shows per
// width, where a dragged queue row lands, each room's state, the speaker switch and the volume slider's value (the
// volume itself goes through cast-remote.ts). Tested in bar.test.ts.
import type { Key } from "@catodi/i18n";
import type { Renderer, RoomPresence } from "./rooms.ts";

/**
 * The desktop bar's three columns, `1fr auto 1fr`: both sides share what is left equally, so the transport sits in
 * the middle of the window whatever the sides hold (it sat 70 px off-centre with fixed side widths). `minWidth: 0`
 * lets a side shrink below its content (title ellipsis) instead of pushing the middle.
 */
export const barSide = { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 } as const;
export const barMid = { flexGrow: 0, flexShrink: 0 } as const;

/**
 * Where a popover opened from a control opens upwards: above the control's top edge, or for a control in the player bar
 * above the bar's top edge, so it never covers the bar (the Rooms, ⋯ and sleep menus did).
 */
export const menuUp = (y: number, h: number, bar: boolean, width: number) =>
  bar ? y + h / 2 - barParts(width).rise : y;

/** The height of the scrubber's own row. */
export const SEEK_ROW = 28;
/**
 * What the bar holds at a width. Each side gets (width − 80 − middle) / 2, so the parts are budgeted to fit it: from
 * 1200 dislike, heart and + Playlist, shuffle and repeat, the times and mute; the volume slider from 1440 (at 1200 it
 * would push into the transport); 1024–1199 the heart, ⋯, lyrics, sleep and the pill with words; at 768 the icon pill. The scrubber shows at every
 * width: under the transport from 1200, below it a row of its own across the bar (a 200 px one was hard to hit on an iPad).
 */
export const barParts = (width: number) => ({
  /** Dislike and + Playlist beside the heart; below 1200 they stay in the ⋯ menu. */
  taste: width >= 1200,
  shuffleRepeat: width >= 1200,
  /** The scrubber has a row of its own above the controls. */
  seekRow: width < 1200,
  /** From the bar's top edge down to the middle of its controls. */
  rise: width < 1200 ? SEEK_ROW + 32 : 44,
  mute: width >= 1200,
  volumeSlider: width >= 1440,
  /** The track's ⋯ menu, lyrics and the sleep timer. */
  more: width >= 1024,
  /** The output pill with the room's name; at 768 the icon only. */
  outputWords: width >= 1024,
  cover: width >= 1024 ? 56 : 44,
  /** The transport column's width (`auto` in the grid). */
  middle: width >= 1200 ? 400 : 200,
});

/**
 * The queue sheet's history: shown only when asked for; the toggle exists when anything was played before. Songs
 * before the start of a list begun in its middle were not.
 */
export const playedBefore = <T extends { heard?: boolean }>(items: readonly T[], at: number, max = 50) =>
  items
    .slice(Math.max(0, at - max), Math.max(0, at))
    .map((item, i) => ({ item, index: Math.max(0, at - max) + i }))
    .filter((r) => r.item.heard);

/** "Leeren" shows when something follows the playing track (it clears only what comes next). */
export const canClear = (at: number, total: number) => at >= 0 && total > at + 1;

export type RoomState =
  /** A switch to this room is under way ("Verbinde…"). */
  | "connecting"
  /** This device casts here: the volume and the take-back sit on it. */
  | "current"
  /** Someone else plays here: "Anhängen" adds to their queue; a tap on the row asks to take it over (when reachable). */
  | "theirs"
  /** Free and reachable from this device: a tap casts. */
  | "free"
  /** Listed only (a browser, another network, switched off). */
  | "shown";

export function roomState(
  r: Renderer,
  here: RoomPresence | undefined,
  o: {
    profileId: string;
    castingId: string | null;
    switching: string | null;
    reachableHere: boolean;
    playing: boolean;
  },
): RoomState {
  if (o.switching === r.id) return "connecting";
  if (o.castingId === r.id) return "current";
  if (!r.reachable) return "shown";
  // Adding to their queue goes through the server (their phone adds the songs): no need to reach the speaker here.
  if (here?.playing && here.startedBy.profileId !== o.profileId && o.playing) return "theirs";
  return o.reachableHere ? "free" : "shown";
}

/**
 * The Rooms sheet's "Verbinde…": `run` marks its room as switching until it settles. A newer tap takes the mark over;
 * an older switch finishing late never clears the newer one's.
 */
export function switching(set: (id: string | null) => void) {
  let n = 0;
  return async <T>(id: string, run: () => Promise<T>): Promise<T> => {
    const my = ++n;
    set(id);
    try {
      return await run();
    } finally {
      if (my === n) set(null);
    }
  };
}

/** A live slider's value 0..100 at `x` of `w` (whole numbers; a speaker takes no fractions). */
export const sliderValue = (x: number, w: number) => (w > 0 ? Math.round(Math.min(1, Math.max(0, x / w)) * 100) : 0);

/** The take-back button names the thing in the person's hand ("Auf diesem Handy fortsetzen"), rooms.ts thisDeviceKey. */
export const takeBackKey = (os: string, tablet: boolean): Key =>
  os === "web" ? "musicTakeBackBrowser" : tablet ? "musicTakeBackTablet" : "musicTakeBackPhone";
