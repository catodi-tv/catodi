import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShare, DAY_MS, shareKey } from "./index.ts";

const dir = mkdtempSync(join(tmpdir(), "catodi-share-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const split = (url: string) => {
  const [, , token = "", ...rest] = url.split("/");
  return [token, rest.join("/")] as const;
};

test("a URL opens its own path until it expires, then says expired", () => {
  let clock = Date.parse("2026-11-24T10:00:00Z");
  const share = createShare(shareKey(dir), () => clock);
  const url = share.url("img/w342/abc.jpg");
  expect(url).toMatch(/^\/s\/[0-9a-z]+\.[A-Za-z0-9_-]{22}\/img\/w342\/abc\.jpg$/);
  const [token, path] = split(url);
  expect(share.verify(token, path)).toBe("ok");
  expect(share.verify(token, "img/w342/abd.jpg")).toBe("invalid");
  // Same URL all day (stable ETags), valid until the end of the next UTC day.
  clock = Date.parse("2026-11-24T23:59:00Z");
  expect(share.url("img/w342/abc.jpg")).toBe(url);
  clock = Date.parse("2026-11-25T23:59:00Z");
  expect(share.verify(token, path)).toBe("ok");
  expect(share.url("img/w342/abc.jpg")).not.toBe(url);
  clock = Date.parse("2026-11-26T00:00:00Z");
  expect(share.verify(token, path)).toBe("expired");
  expect(Date.parse("2026-11-26T00:00:00Z") - Date.parse("2026-11-24T10:00:00Z")).toBeGreaterThan(DAY_MS);
});

test("tampered, foreign-key and malformed tokens are invalid; bad paths are not signed", () => {
  const share = createShare(shareKey(dir));
  const [token, path] = split(share.url("img/w342/abc.jpg"));
  const [exp, sig = ""] = token.split(".");
  const flipped = `${exp}.${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`;
  expect(share.verify(flipped, path)).toBe("invalid");
  expect(share.verify(`${(Number.parseInt(exp ?? "", 36) + DAY_MS).toString(36)}.${sig}`, path)).toBe("invalid");
  expect(createShare(shareKey(join(dir, "other"))).verify(token, path)).toBe("invalid");
  expect(share.verify("nonsense", path)).toBe("invalid");
  expect(share.verify(token, "img/../share.key")).toBe("invalid");
  for (const bad of ["", "/abs", "a/../b", "a//b", "a/./b", "a b", "a?b"]) expect(() => share.url(bad)).toThrow();
});

test("the key file is made once with mode 600 and kept", () => {
  const k = join(dir, "k");
  const a = shareKey(k);
  expect(statSync(join(k, "share.key")).mode & 0o777).toBe(0o600);
  expect(shareKey(k).equals(a)).toBe(true);
});
