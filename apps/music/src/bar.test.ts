import { expect, test } from "bun:test";
import {
  barMid,
  barParts,
  barSide,
  canClear,
  menuUp,
  playedBefore,
  roomState,
  sliderValue,
  switching,
  takeBackKey,
} from "./bar.ts";
import type { Renderer, RoomPresence } from "./rooms.ts";

test("the bar's sides share the rest equally (1fr auto 1fr), so the transport is centred", () => {
  expect(barSide.flexBasis).toBe(0);
  expect(barSide.flexGrow).toBe(1);
  expect(barSide.minWidth).toBe(0);
  expect(barMid.flexGrow).toBe(0);
  // Same rule on both sides: with any content the middle stays at the window's centre.
  const window = 1280;
  const mid = 420;
  const side = (window - mid) / 2;
  expect(side + mid / 2).toBe(window / 2);
});

test("the bar collapses at 1440, 1200, 1024 and 768", () => {
  expect(barParts(1440)).toMatchObject({ taste: true, volumeSlider: true, mute: true, more: true, seekRow: false });
  expect(barParts(1280)).toMatchObject({ taste: true, volumeSlider: false, mute: true, outputWords: true });
  expect(barParts(1100)).toMatchObject({ taste: false, mute: false, more: true, outputWords: true, middle: 200 });
  expect(barParts(800)).toMatchObject({ taste: false, more: false, outputWords: false, cover: 44 });
  expect(barParts(1199)).toMatchObject({ seekRow: true });
});

test("each side's parts fit its 1fr share, so nothing pushes into the transport", () => {
  // Widths in px: bar icon 36 + 8 gap, queue button 44, output pill at most 160 (ellipsis), slider 76.
  const side = (w: number) => (w - 80 - barParts(w).middle) / 2;
  const right = (w: number) => {
    const b = barParts(w);
    const icons = (b.more ? 2 : 0) + (b.mute ? 1 : 0);
    return icons * 44 + (b.outputWords ? 168 : 52) + 44 + (b.volumeSlider ? 76 : 0);
  };
  for (const w of [768, 1024, 1199, 1200, 1280, 1439, 1440, 1920]) expect(right(w)).toBeLessThanOrEqual(side(w));
});

test("history toggle and Leeren: what was played, and whether anything follows", () => {
  const items = [{ heard: true }, {}, { heard: true }, {}];
  const at = (n: number, max?: number) => playedBefore(items, n, max).map((r) => r.index);
  expect(at(0)).toEqual([]);
  expect(at(2)).toEqual([0]); // the second was skipped
  expect(at(3)).toEqual([0, 2]);
  expect(at(3, 1)).toEqual([2]);
  expect(canClear(1, 4)).toBe(true);
  expect(canClear(3, 4)).toBe(false);
  expect(canClear(-1, 0)).toBe(false);
});

const r: Renderer = {
  id: "uuid-1",
  name: "Küche",
  room: "Küche",
  model: null,
  reachable: true,
  reason: null,
  lastSeenAt: null,
  capabilities: null,
  wakeMac: null,
  favourite: false,
  isDefault: false,
};
const here: RoomPresence = {
  rendererId: "uuid-1",
  rendererName: "Küche",
  room: "Küche",
  startedBy: { id: "us_ada", profileId: "pr_ada", name: "Ada" },
  controllerDeviceId: "dv_x",
  trackId: null,
  title: "Blue Hour",
  artist: null,
  playing: true,
  at: "2026-11-26T10:00:00.000Z",
};
const o = { profileId: "pr_me", castingId: null, switching: null, reachableHere: true, playing: true };

test("each room's state: connecting, current, theirs, free, shown", () => {
  expect(roomState(r, undefined, { ...o, switching: "uuid-1" })).toBe("connecting");
  expect(roomState(r, here, { ...o, castingId: "uuid-1" })).toBe("current");
  expect(roomState(r, here, o)).toBe("theirs");
  // Anhängen goes through the server: offered even where this device cannot reach the speaker.
  expect(roomState(r, here, { ...o, reachableHere: false })).toBe("theirs");
  // Nothing playing here: nothing to add.
  expect(roomState(r, here, { ...o, playing: false })).toBe("free");
  expect(roomState(r, { ...here, startedBy: { id: "us_me", profileId: "pr_me", name: "Me" } }, o)).toBe("free");
  // The same person's other profile (a kids profile) plays its own queue: someone else's here.
  expect(roomState(r, { ...here, startedBy: { id: "us_me", profileId: "pr_kid", name: "Kid" } }, o)).toBe("theirs");
  expect(roomState(r, undefined, { ...o, reachableHere: false })).toBe("shown");
  expect(roomState({ ...r, reachable: false, reason: "offline" }, here, o)).toBe("shown");
});

test("Verbinde… stays on the newest tap until it settles", async () => {
  const marks: (string | null)[] = [];
  const run = switching((id) => marks.push(id));
  let endA = () => {};
  let endB = () => {};
  const a = run("a", () => new Promise<void>((ok) => (endA = ok)));
  const b = run("b", () => new Promise<void>((ok) => (endB = ok)));
  expect(marks).toEqual(["a", "b"]);
  endA();
  await a;
  // The older switch ended: "b" keeps its mark.
  expect(marks).toEqual(["a", "b"]);
  endB();
  await b;
  expect(marks).toEqual(["a", "b", null]);
  // A failed switch clears its mark too.
  await run("c", () => Promise.reject(new Error("gone"))).catch(() => {});
  expect(marks).toEqual(["a", "b", null, "c", null]);
});

test("the volume slider: whole percent, clamped", () => {
  expect(sliderValue(64, 100)).toBe(64);
  expect(sliderValue(33.3, 200)).toBe(17);
  expect(sliderValue(-5, 100)).toBe(0);
  expect(sliderValue(250, 200)).toBe(100);
  expect(sliderValue(10, 0)).toBe(0);
});

test("the take-back names this device", () => {
  expect(takeBackKey("android", false)).toBe("musicTakeBackPhone");
  expect(takeBackKey("android", true)).toBe("musicTakeBackTablet");
  expect(takeBackKey("web", false)).toBe("musicTakeBackBrowser");
});

// Round 3: the bar's ⋯ and sleep menus opened above their own buttons and covered the bar, as Rooms once did.
test("a menu from a bar control opens above the bar's top edge; elsewhere above the control", () => {
  // A 36px button centred in the 88px bar, whose top edge is at 900: the button's top is at 926.
  expect(menuUp(926, 36, true, 1280)).toBe(900);
  // Below 1200 the scrubber's 28px row comes first, then the controls' 64px one.
  expect(menuUp(942, 36, true, 820)).toBe(900);
  expect(menuUp(926, 36, false, 1280)).toBe(926);
});
