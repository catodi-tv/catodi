import { expect, test } from "bun:test";
import type { Schemas } from "@catodi/client";
import { afterSignIn, defaultChange, deviceDefault, isDeviceKey, makeDeviceKey } from "./profiles.ts";

const p = (id: string, hasPin = false) => ({ id, name: id, hasPin }) as Schemas["Profile"];
const d = (device: string, profileId: string) =>
  ({ device, profileId, deviceName: "TV", updatedAt: "2026-11-25T10:00:00Z" }) as Schemas["DeviceDefault"];

test("a device key matches the server's pattern; a stored junk value does not", () => {
  expect(isDeviceKey(makeDeviceKey())).toBe(true);
  expect(isDeviceKey(makeDeviceKey(() => 0.999999))).toBe(true);
  expect(isDeviceKey("short")).toBe(false);
  expect(isDeviceKey("has a space in it 1234")).toBe(false);
  expect(isDeviceKey(null)).toBe(false);
});

test("the device default is this device's row, and only a profile the person still has", () => {
  const profiles = [p("pr_a"), p("pr_b", true)];
  expect(
    deviceDefault(profiles, [d("other-key-000000000", "pr_a"), d("mine-key-0000000000", "pr_b")], "mine-key-0000000000")
      ?.id,
  ).toBe("pr_b");
  expect(deviceDefault(profiles, [d("other-key-000000000", "pr_a")], "mine-key-0000000000")).toBeNull();
  expect(deviceDefault(profiles, [d("mine-key-0000000000", "pr_gone")], "mine-key-0000000000")).toBeNull();
  expect(deviceDefault([], [], "mine-key-0000000000")).toBeNull();
});

test("after a sign-in: no default shows the picker, a default skips it, a PIN is still asked", () => {
  expect(afterSignIn(null)).toBe("picker");
  expect(afterSignIn(p("pr_a"))).toBe("select");
  expect(afterSignIn(p("pr_b", true))).toBe("pin");
});

test("a pick changes the default only when the box says something new", () => {
  expect(defaultChange(true, null, "pr_a")).toEqual({ put: "pr_a" });
  expect(defaultChange(true, "pr_b", "pr_a")).toEqual({ put: "pr_a" });
  expect(defaultChange(true, "pr_a", "pr_a")).toBeNull();
  expect(defaultChange(false, "pr_a", "pr_b")).toEqual({ clear: true });
  expect(defaultChange(false, null, "pr_a")).toBeNull();
});
