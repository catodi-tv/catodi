import { expect, test } from "bun:test";
import { keyTarget, musicKey, muteStep, SEEK_MS, VOLUME_STEP } from "./keys.ts";

const key = (k: string, mods: Partial<Record<"shiftKey" | "metaKey" | "ctrlKey" | "altKey", boolean>> = {}) => ({
  key: k,
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...mods,
});
const free = { typing: false, arrows: false };

test("the player's keys: Space, seek, Shift or N/P for the track, Shift+↑/↓ volume, mute, like, the overlay", () => {
  expect(musicKey(key(" "), free)).toEqual({ act: "toggle" });
  expect(musicKey(key("ArrowLeft"), free)).toEqual({ seek: -SEEK_MS });
  expect(musicKey(key("ArrowRight"), free)).toEqual({ seek: SEEK_MS });
  expect(musicKey(key("ArrowLeft", { shiftKey: true }), free)).toEqual({ act: "previous" });
  expect(musicKey(key("ArrowRight", { shiftKey: true }), free)).toEqual({ act: "next" });
  expect(musicKey(key("n"), free)).toEqual({ act: "next" });
  expect(musicKey(key("N", { shiftKey: true }), free)).toEqual({ act: "next" });
  expect(musicKey(key("p"), free)).toEqual({ act: "previous" });
  expect(musicKey(key("ArrowUp", { shiftKey: true }), free)).toEqual({ volume: VOLUME_STEP });
  expect(musicKey(key("ArrowDown", { shiftKey: true }), free)).toEqual({ volume: -VOLUME_STEP });
  // Plain ↑/↓ scroll the page (MUSIC-50).
  expect(musicKey(key("ArrowUp"), free)).toBeNull();
  expect(musicKey(key("ArrowDown"), free)).toBeNull();
  expect(musicKey(key("m"), free)).toEqual({ act: "mute" });
  expect(musicKey(key("L", { shiftKey: true }), free)).toEqual({ act: "like" });
  expect(musicKey(key("?", { shiftKey: true }), free)).toEqual({ act: "keys" });
  expect(musicKey(key("x"), free)).toBeNull();
  expect(musicKey(key("Enter"), free)).toBeNull();
});

test("never while typing, never with Cmd, Ctrl or Alt; a slider or tabs keep their arrows", () => {
  for (const k of [" ", "m", "ArrowLeft", "?"]) expect(musicKey(key(k), { typing: true, arrows: false })).toBeNull();
  expect(musicKey(key("l", { metaKey: true }), free)).toBeNull();
  expect(musicKey(key("n", { ctrlKey: true }), free)).toBeNull();
  expect(musicKey(key("ArrowRight", { altKey: true }), free)).toBeNull();
  const slider = { typing: false, arrows: true };
  expect(musicKey(key("ArrowUp"), slider)).toBeNull();
  expect(musicKey(key("ArrowRight", { shiftKey: true }), slider)).toBeNull();
  expect(musicKey(key(" "), slider)).toEqual({ act: "toggle" });
});

test("Space works a focused switch, checkbox or radio button instead of the music", () => {
  const el = (role: string | null) => ({ tagName: "DIV", getAttribute: () => role }) as unknown as Element;
  for (const role of ["switch", "checkbox", "radio"])
    expect(musicKey(key(" "), keyTarget(el(role)))).toEqual({ act: "press" });
  for (const role of ["button", "link", null])
    expect(musicKey(key(" "), keyTarget(el(role)))).toEqual({ act: "toggle" });
});

test("mute keeps the volume and gives it back", () => {
  expect(muteStep(0.6, 1)).toEqual({ volume: 0, last: 0.6 });
  expect(muteStep(0, 0.6)).toEqual({ volume: 0.6, last: 0.6 });
  // Muted with the slider (nothing remembered): back to full.
  expect(muteStep(0, 0).volume).toBe(1);
});
