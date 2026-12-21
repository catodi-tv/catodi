import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { strings } from "@catodi/i18n";
import { codeKey, moveLanguage, parallelKeys, scanShare, scanTone, signInKeys } from "./admin.ts";

const user = (over: Partial<Parameters<typeof signInKeys>[0]> = {}) => ({
  hasPassword: false,
  totp: false,
  proxyEmail: null,
  oidc: { linked: false, email: null },
  ...over,
});

test("sign-in words: password with two steps, proxy, provider, or no password at all", () => {
  expect(signInKeys(user({ hasPassword: true, totp: true }))).toEqual(["authPassword", "authTwoStep"]);
  expect(signInKeys(user({ totp: true }))).toEqual(["authNone"]); // two steps without a password says nothing
  expect(signInKeys(user({ proxyEmail: "g@x.ch" }))).toEqual(["authProxy"]);
  expect(signInKeys(user({ oidc: { linked: false, email: "a@x.ch" } }))).toEqual(["authOidc"]);
  expect(signInKeys(user())).toEqual(["authNone"]);
});

test("scan tone and share: running is blue with a bar, failed red, never dim; no total, no bar", () => {
  expect(scanTone("running")).toBe("requested");
  expect(scanTone("failed")).toBe("danger");
  expect(scanTone("never")).toBe("dust");
  expect(scanTone("done")).toBe("sand");
  expect(scanShare({ state: "running", progress: { done: 1204, total: 3380 } })).toBeCloseTo(0.356, 2);
  expect(scanShare({ state: "running", progress: { done: 5, total: 0 } })).toBeNull();
  expect(scanShare({ state: "done", progress: { done: 3, total: 3 } })).toBeNull();
  expect(scanShare({ state: "queued", progress: { done: 9, total: 3 } })).toBe(1);
});

test("audio order: move up swaps with the one before, the first stays, remove drops it", () => {
  expect(moveLanguage(["de", "it", "en"], "it", true)).toEqual(["it", "de", "en"]);
  expect(moveLanguage(["de", "it"], "de", true)).toEqual(["de", "it"]);
  expect(moveLanguage(["de", "it"], "de", false)).toEqual(["it"]);
  expect(moveLanguage(["de"], "fr", true)).toEqual(["de"]);
});

test("error codes become words when the strings have them, else stay codes", () => {
  expect(codeKey("probe.unreadable")).toBe("probe.unreadable");
  expect(strings.de["probe.unreadable"]).not.toContain("probe.");
  expect(codeKey("worker.something-new")).toBeNull();
  expect(codeKey(null)).toBeNull();
});

test("no app string offers the trash any more (D20)", () => {
  for (const k of Object.keys(strings.en)) expect(k.toLowerCase().startsWith("trash"), k).toBe(false);
  expect("adminTrash" in strings.en).toBe(false);
});

test("no route, link or call leads to the trash (D20)", () => {
  const root = join(import.meta.dir, "..");
  const files = ["app", "src"].flatMap((d) =>
    (readdirSync(join(root, d), { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."))
      .map((f) => join(d, f)),
  );
  expect(files.some((f) => f.includes("trash"))).toBe(false);
  for (const f of files) expect(readFileSync(join(root, f), "utf8"), f).not.toMatch(/\/trash\b|"trash"/);
});

test("a worker's analysis at once uses the page's words for each kind, never the raw kind; unknown kinds stay out", () => {
  expect(parallelKeys({ fingerprint: 3, trickplay: 5, keyframes: 8, probe: 2 })).toEqual([
    ["workerParallelTrickplay", 5],
    ["workerParallelKeyframes", 8],
    ["workerParallelFingerprint", 3],
  ]);
  expect(parallelKeys({ trickplay: 0 })).toEqual([["workerParallelTrickplay", 0]]);
  expect(parallelKeys(undefined)).toEqual([]);
  for (const [key] of parallelKeys({ trickplay: 1, keyframes: 1, fingerprint: 1 }))
    expect(strings.de[key]).toBeTruthy();
});
