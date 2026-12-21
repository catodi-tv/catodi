// Tokenbox (spec.md): AES-256-GCM for third-party secrets at rest, with a key the server makes under /data. What a
// value belongs to is bound in as associated data, so a sealed value copied to another row does not open.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BootError, defineModule } from "@catodi/kernel";

export type Tokenbox = {
  /** `v1.` + base64url(nonce ‖ tag ‖ ciphertext); `boundTo` is the associated data (for a setting, its key). */
  seal(plain: string, boundTo: string): string;
  /** The plain value, or undefined when it does not open (wrong key, other row, tampered). */
  open(sealed: string, boundTo: string): string | undefined;
};

const INFO = "catodi:tokenbox:1";
const KEY_BYTES = 32;

/** Reads the key file, or makes it (mode 600) when missing. Anything else wrong with it stops the boot. */
export function loadKey(path: string): Buffer {
  let raw: Buffer;
  try {
    raw = readFileSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT")
      throw new BootError([`the tokenbox key ${path} cannot be read: fix its owner or permissions`]);
    raw = randomBytes(KEY_BYTES);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, raw, { mode: 0o600, flag: "wx" });
    chmodSync(path, 0o600);
  }
  if (raw.length !== KEY_BYTES)
    throw new BootError([`the tokenbox key ${path} is not ${KEY_BYTES} bytes: restore it, or delete it to start over`]);
  return raw;
}

export function createTokenbox(keyFile: Buffer): Tokenbox {
  const key = Buffer.from(hkdfSync("sha256", keyFile, "", INFO, 32));
  return {
    seal(plain, boundTo) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(boundTo));
      const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      return `v1.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url")}`;
    },
    open(sealed, boundTo) {
      try {
        if (!sealed.startsWith("v1.")) return undefined;
        const raw = Buffer.from(sealed.slice(3), "base64url");
        const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12)).setAAD(Buffer.from(boundTo));
        decipher.setAuthTag(raw.subarray(12, 28));
        return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
      } catch {
        return undefined;
      }
    },
  };
}

export const tokenboxModule = defineModule({
  id: "core.tokenbox",
  needs: ["core.kernel"],
  start: (ctx): Tokenbox => createTokenbox(loadKey(join(ctx.env.CATODI_DATA ?? "/data", "tokenbox.key"))),
});
