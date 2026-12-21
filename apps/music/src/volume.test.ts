import { expect, test } from "bun:test";
import { clampVolume, loadVolume, saveVolume, VOLUME_KEY } from "./volume.ts";

const fake = (init: Record<string, string> = {}) => {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

test("volume stays within 0..1 and a bad number means full", () => {
  expect(clampVolume(1.4)).toBe(1);
  expect(clampVolume(-2)).toBe(0);
  expect(clampVolume(0.3)).toBe(0.3);
  expect(clampVolume(Number.NaN)).toBe(1);
});

test("the volume is remembered and read back", () => {
  const s = fake();
  expect(loadVolume(s)).toBe(1);
  saveVolume(0.4, s);
  expect(s.m.get(VOLUME_KEY)).toBe("0.4");
  expect(loadVolume(s)).toBe(0.4);
  expect(loadVolume(fake({ [VOLUME_KEY]: "junk" }))).toBe(1);
  expect(loadVolume(null)).toBe(1);
});

test("a store that throws does not break the player", () => {
  const bad = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  expect(loadVolume(bad)).toBe(1);
  expect(() => saveVolume(0.5, bad)).not.toThrow();
});
