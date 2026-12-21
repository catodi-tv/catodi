import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTokenbox, loadKey } from "./index.ts";

const dir = mkdtempSync(join(tmpdir(), "catodi-tokenbox-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a sealed value opens only with the same key and the same boundTo", () => {
  const path = join(dir, "a", "tokenbox.key");
  const box = createTokenbox(loadKey(path));
  const sealed = box.seal("smtp-password", "mail.password");
  expect(sealed).toStartWith("v1.");
  expect(sealed).not.toContain("smtp-password");
  expect(box.seal("smtp-password", "mail.password")).not.toBe(sealed);
  expect(box.open(sealed, "mail.password")).toBe("smtp-password");
  expect(box.open(sealed, "auth.proxySecret")).toBeUndefined();
  expect(createTokenbox(loadKey(path)).open(sealed, "mail.password")).toBe("smtp-password"); // same file, same key
  expect(createTokenbox(loadKey(join(dir, "b.key"))).open(sealed, "mail.password")).toBeUndefined();
  const raw = Buffer.from(sealed.slice(3), "base64url");
  raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
  expect(box.open(`v1.${raw.toString("base64url")}`, "mail.password")).toBeUndefined();
  expect(box.open("plain", "mail.password")).toBeUndefined();
});

test("the key file is made with mode 600; a broken one stops the boot", () => {
  const path = join(dir, "c.key");
  loadKey(path);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  writeFileSync(join(dir, "short.key"), "x");
  expect(() => loadKey(join(dir, "short.key"))).toThrow("is not 32 bytes");
});
