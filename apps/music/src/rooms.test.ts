import { expect, test } from "bun:test";
import {
  askOutcome,
  castOnLaunch,
  closeAnswer,
  deviceIcon,
  deviceSub,
  openQuestion,
  type Renderer,
  type RoomPresence,
  roomLine,
  secondsLeft,
  type TakeOver,
  targets,
  theirs,
  thisDeviceKey,
  toAdd,
} from "./rooms.ts";

const r: Renderer = {
  id: "uuid-1",
  name: "Büro",
  room: "Büro",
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
  rendererName: "Büro",
  room: "Büro",
  startedBy: { id: "us_giulia", profileId: "pr_giulia", name: "Giulia" },
  controllerDeviceId: "dv_x",
  trackId: null,
  title: "Blue Hour",
  artist: null,
  playing: true,
  at: "2026-11-26T10:00:00.000Z",
};

test("a renderer's line: unreachable, quiet, mine, someone else's", () => {
  expect(roomLine({ ...r, reachable: false, reason: "offline" }, undefined, "pr_me").key).toBe("musicRoomUnreachable");
  expect(roomLine({ ...r, reachable: false, reason: "otherNetwork" }, here, "pr_me").key).toBe("musicRoomOtherNetwork");
  expect(roomLine(r, undefined, "pr_me").key).toBe("musicRoomQuiet");
  expect(roomLine(r, { ...here, playing: false }, "pr_me").key).toBe("musicRoomQuiet");
  expect(roomLine(r, here, "pr_giulia")).toEqual({ key: "musicRoomYours", vars: { title: "Blue Hour" } });
  expect(roomLine(r, here, "pr_me")).toEqual({ key: "musicRoomTheirs", vars: { name: "Giulia", title: "Blue Hour" } });
});

test("the open question is the one asked of me, unanswered and not due", () => {
  const now = Date.parse("2026-11-26T10:00:00.000Z");
  const q: TakeOver = {
    id: "00000000-0000-4000-8000-000000000001",
    rendererId: "uuid-1",
    choice: "replace",
    trackIds: [],
    from: { id: "us_max", profileId: "pr_max", name: "Max" },
    to: { id: "us_me", profileId: "pr_me", name: "Me" },
    expiresAt: "2026-11-26T10:00:06.500Z",
    answer: null,
  };
  expect(secondsLeft(q, now)).toBe(7);
  expect(openQuestion([q], "pr_me", now)).toBe(q);
  expect(openQuestion([q], "pr_max", now)).toBeNull();
  expect(openQuestion([{ ...q, answer: "refused" }], "pr_me", now)).toBeNull();
  expect(openQuestion([q], "pr_me", now + 8000)).toBeNull();
});

test("Play on is a single choice: exactly one target is active, this device first", () => {
  const devs = [
    { id: "dv_tv", name: "Wohnzimmer", platform: "android-tv" },
    { id: "dv_me", name: "Laptop", platform: "web" },
  ];
  const a = targets(devs, "dv_me", null);
  expect(a.map((x) => x.id)).toEqual(["dv_me", "dv_tv"]);
  expect(a.filter((x) => x.active).map((x) => x.id)).toEqual(["dv_me"]);
  expect(
    targets(devs, "dv_me", "dv_tv")
      .filter((x) => x.active)
      .map((x) => x.id),
  ).toEqual(["dv_tv"]);
  // An active device that is gone falls back to this one.
  expect(
    targets(devs, "dv_me", "dv_gone")
      .filter((x) => x.active)
      .map((x) => x.id),
  ).toEqual(["dv_me"]);
  // A speaker plays: no device row is active (the phone's row says what a tap does).
  const cast = targets(devs, "dv_me", null, true);
  expect(cast.filter((x) => x.active)).toEqual([]);
  expect(deviceSub(cast[0] as (typeof cast)[number], true)).toBe("musicTapToPlayHere");
  expect(deviceIcon("webos")).toBe("tv");
  expect(deviceIcon("tvos")).toBe("tv");
  expect(deviceIcon("web")).toBe("computer");
  expect(deviceIcon("android")).toBe("device");
});

test("two devices of one name are twins (MUS-13); this device's own row never needs the hint", () => {
  const devs = [
    { id: "dv_me", name: "Chrome on Linux", platform: "web" },
    { id: "dv_old", name: "Chrome on Linux", platform: "web" },
    { id: "dv_tv", name: "Wohnzimmer", platform: "android-tv" },
  ];
  expect(targets(devs, "dv_me", null).map((x) => [x.id, x.twin])).toEqual([
    ["dv_me", false],
    ["dv_old", true],
    ["dv_tv", false],
  ]);
});

test("closing the take-over question keeps the music", () => {
  expect(closeAnswer).toBe("refused");
});

test("my question: waiting until answered; accepted, expired or gone lets me in; refused does not", () => {
  const q = (answer: TakeOver["answer"]) =>
    ({ id: "q1", answer, expiresAt: "2026-11-26T10:00:30.000Z" }) as unknown as TakeOver;
  const at = Date.parse("2026-11-26T10:00:10.000Z");
  expect(askOutcome([q(null)], "q1", at)).toBe("waiting");
  expect(askOutcome([q("accepted")], "q1", at)).toBe("go");
  expect(askOutcome([q("expired")], "q1", at)).toBe("go");
  expect(askOutcome([q("refused")], "q1", at)).toBe("refused");
  expect(askOutcome([], "q1", at)).toBe("go");
  // The server missed its timer by more than two seconds: do not wait for it forever.
  expect(askOutcome([q(null)], "q1", Date.parse("2026-11-26T10:00:33.000Z"))).toBe("go");
});

test("their queue is offered only where someone else plays", () => {
  expect(theirs(r, here, "pr_me")).toBe(true);
  expect(theirs(r, here, "pr_giulia")).toBe(false);
  expect(theirs(r, { ...here, playing: false }, "pr_me")).toBe(false);
  expect(theirs(r, undefined, "pr_me")).toBe(false);
  expect(theirs({ ...r, reachable: false }, here, "pr_me")).toBe(false);
});

test("what goes to their queue: from the current track on, at most the limit", () => {
  expect(toAdd(["a", "b", "c", "d"], 1)).toEqual(["b", "c", "d"]);
  expect(toAdd(["a", "b", "c", "d"], 1, 2)).toEqual(["b", "c"]);
  expect(toAdd(["a"], -1)).toEqual(["a"]);
});

test("this device's row says what it is, and each row what a tap does", () => {
  expect(thisDeviceKey("web", false)).toBe("musicThisBrowser");
  expect(thisDeviceKey("web", true)).toBe("musicThisBrowser");
  expect(thisDeviceKey("android", false)).toBe("musicThisPhone");
  expect(thisDeviceKey("ios", true)).toBe("musicThisTablet");
  expect(deviceSub({ mine: true, active: true }, true)).toBe("musicIsPlaying");
  expect(deviceSub({ mine: false, active: true }, true)).toBe("musicIsPlaying");
  expect(deviceSub({ mine: true, active: false }, true)).toBe("musicTapToPlayHere");
  expect(deviceSub({ mine: false, active: false }, true)).toBe("musicTapToPlayThere");
  // MUS-13: the active device that is paused (or long idle) is not "Playing now".
  expect(deviceSub({ mine: false, active: true }, false)).toBe("musicIsPaused");
  expect(deviceSub({ mine: true, active: true }, false)).toBe("musicIsPaused");
});

test("at launch, the speaker this device cast the profile's queue to is the one to reattach to", () => {
  const mine = { ...here, startedBy: { ...here.startedBy, profileId: "pr_me" }, controllerDeviceId: "dv_me" };
  expect(castOnLaunch([here, mine], "pr_me", "dv_me")).toBe("uuid-1");
  // Another profile's cast, or one another device of mine controls, is left alone.
  expect(castOnLaunch([here], "pr_me", "dv_me")).toBeNull();
  expect(castOnLaunch([mine], "pr_me", "dv_other")).toBeNull();
  expect(castOnLaunch([mine], null, "dv_me")).toBeNull();
});
