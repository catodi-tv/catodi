// "Open this profile on this device" (D20, core/profiles spec): the device's own key and what a sign-in opens. Pure, so
// bun test covers it; src/profiles-ui.tsx keeps the key and draws the controls.
import type { Schemas } from "@catodi/client";

type Profile = Schemas["Profile"];
type DeviceDefault = Schemas["DeviceDefault"];

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
/** The server's DeviceKey pattern. */
export const isDeviceKey = (k: string | null | undefined): k is string => !!k && /^[A-Za-z0-9_-]{16,64}$/.test(k);

/** A new device key. Not a secret (it only tells one person's devices apart), so Math.random is enough. */
export const makeDeviceKey = (rand: () => number = Math.random) =>
  Array.from({ length: 24 }, () => ALPHABET[Math.floor(rand() * ALPHABET.length)]).join("");

/** The profile this device opens, if the person still has it. */
export function deviceDefault(profiles: Profile[], defaults: DeviceDefault[], key: string): Profile | null {
  const id = defaults.find((d) => d.device === key)?.profileId;
  return profiles.find((p) => p.id === id) ?? null;
}

/**
 * After a sign-in with several profiles: `select` the device's default at once, ask its `pin` first, or show the
 * `picker` (no default).
 */
export function afterSignIn(mine: Profile | null): "select" | "pin" | "picker" {
  if (!mine) return "picker";
  return mine.hasPin ? "pin" : "select";
}

/**
 * What a pick changes about the device's default: `remember` is the box under the picker. Nothing when it already
 * holds, so a kids profile (which may not change it) can still pick.
 */
export function defaultChange(
  remember: boolean,
  current: string | null,
  picked: string,
): { put: string } | { clear: true } | null {
  if (remember) return current === picked ? null : { put: picked };
  return current ? { clear: true } : null;
}
