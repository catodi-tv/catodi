// Capability URLs `/s/{token}/{path}` (spec.md): the token is an HMAC over one path and an expiry, so a URL opens
// exactly that file until it runs out. It names no person and no device; session tokens never go into URLs.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BootError } from "@catodi/kernel";

export const DAY_MS = 24 * 3600_000;
const KEY_BYTES = 32;
const MAC_BYTES = 16;
/** Letters, digits, `_ . - /`; no empty, `.` or `..` segment, no leading slash. */
const PATH = /^(?!.*(^|\/)\.{0,2}(\/|$))[A-Za-z0-9_.\-/]+$/;
const TOKEN = /^([0-9a-z]{1,11})\.([A-Za-z0-9_-]{22})$/;

export type Share = {
  /** `/s/{token}/{path}`. The expiry sits on a day grid, so a URL stays the same for a UTC day and works 24-48 h;
   *  `until` (ms) cuts it shorter (a guest link's expiry). */
  url(path: string, until?: number): string;
  /** Whether `token` opens `path` now. Never throws. */
  verify(token: string, path: string): "ok" | "invalid" | "expired";
};

/** Reads `$CATODI_DATA/share.key`, or makes it (32 random bytes, mode 600). Anything else wrong stops the boot. */
export function shareKey(dataDir: string): Buffer {
  const path = join(dataDir, "share.key");
  let raw: Buffer;
  try {
    raw = readFileSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT")
      throw new BootError([`the share key ${path} cannot be read: fix its owner or permissions`]);
    raw = randomBytes(KEY_BYTES);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, raw, { mode: 0o600, flag: "wx" });
    chmodSync(path, 0o600);
  }
  if (raw.length !== KEY_BYTES)
    throw new BootError([`the share key ${path} is not ${KEY_BYTES} bytes: delete it to start over`]);
  return raw;
}

export function createShare(key: Buffer, now: () => number = Date.now): Share {
  // The expiry has no newline, so expiry and path cannot run together.
  const mac = (exp: string, path: string) =>
    createHmac("sha256", key).update(`${exp}\n${path}`).digest().subarray(0, MAC_BYTES);
  return {
    url(path, until) {
      if (!PATH.test(path)) throw new Error(`share: not a signable path: ${path}`);
      const grid = (Math.floor(now() / DAY_MS) + 2) * DAY_MS;
      const exp = Math.min(grid, until ?? grid).toString(36);
      return `/s/${exp}.${mac(exp, path).toString("base64url")}/${path}`;
    },
    verify(token, path) {
      const m = TOKEN.exec(token);
      if (!m || !PATH.test(path)) return "invalid";
      const [, exp = "", sig = ""] = m;
      const given = Buffer.from(sig, "base64url");
      const wanted = mac(exp, path);
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return "invalid";
      // The last character carries unused bits the decoder ignores: only the spelling we sign passes.
      if (given.toString("base64url") !== sig) return "invalid";
      return Number.parseInt(exp, 36) <= now() ? "expired" : "ok";
    },
  };
}

export * from "./links.ts";
export { shareModule } from "./module.ts";
export * from "./schema.ts";
