// The TV's side of the sign-in (docs/specs/auth.md §10): the device code and the device. ES2019 on purpose.
import type { S } from "./api.ts";

// The waiting loop is the one every client shares (packages/account codes.ts).
export { type CodeApi, codeSignIn, linkAddress } from "@catodi/account/codes";

/** "12345678" → "1234 5678", the way the TV shows it. */
export const formatCode = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

/** What the TV says about itself; the approving phone shows the name and platform. */
export function device(userAgent: string, appVersion: string): S["DeviceInput"] {
  if (/Web0S|webOS/.test(userAgent)) return { name: "LG TV", platform: "webos", appVersion };
  if (/Tizen/.test(userAgent)) return { name: "Samsung TV", platform: "tizen", appVersion };
  return { name: "TV browser", platform: "other", appVersion };
}

/**
 * "Open this profile on this device" (D20): this TV's key, made once with `rand` and kept beside the token, so it
 * outlives sign-outs. Not a secret (it only tells one person's devices apart).
 */
export function deviceKey(stored: string | undefined, rand: () => number): { key: string; made: boolean } {
  if (stored && /^[A-Za-z0-9_-]{16,64}$/.test(stored)) return { key: stored, made: false };
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let key = "";
  for (let i = 0; i < 24; i++) key += abc.charAt(Math.floor(rand() * abc.length));
  return { key, made: true };
}

/** The profile this TV opens after a sign-in, if the person still has it; null shows the picker. */
export function defaultProfile(
  profiles: S["Profile"][],
  defaults: S["DeviceDefault"][],
  key: string,
): S["Profile"] | null {
  const mine = defaults.filter((d) => d.device === key)[0];
  return (mine && profiles.filter((p) => p.id === mine.profileId)[0]) || null;
}
