import { expect, test } from "bun:test";
import type { Schemas } from "@catodi/client";
import { strings } from "@catodi/i18n";
import {
  codeKey,
  groupReports,
  moveLanguage,
  parallelKeys,
  scanShare,
  scanTone,
  signInKeys,
  workerRows,
} from "./admin.ts";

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

test("the same problem of the same person with the same file is one row, with its count, first time and notes", () => {
  const r = (id: string, over: Partial<Schemas["ReportSummary"]> = {}) =>
    ({
      id,
      person: { id: "us_a", name: "Anna" },
      versionId: "mf_1",
      errorCode: "media.4",
      triggers: ["player-error"],
      createdAt: id,
      note: null,
      ...over,
    }) as Schemas["ReportSummary"];
  const groups = groupReports([
    r("5"),
    r("4", { versionId: "mf_2" }),
    r("3", { triggers: ["tap"], note: "No sound" }),
    r("2", { person: { id: "us_b", name: "Ben" } }),
    r("1", { note: "No sound" }),
    r("0", { errorCode: null }),
  ]);
  expect(groups.map((g) => [g.id, g.ids, g.since, g.notes])).toEqual([
    ["5", ["5", "3", "1"], "1", ["No sound"]],
    ["4", ["4"], "4", []],
    ["2", ["2"], "2", []],
    ["0", ["0"], "0", []],
  ]);
});

test("workers have a readable name, never a container's ID; the offline ones come last", () => {
  const worker = (
    id: string,
    over: Partial<Schemas["Worker"]>,
    caps: Partial<Schemas["Worker"]["capabilities"]> = {},
  ) => ({
    id,
    name: "0a1b2c3d4e5f",
    version: "1",
    sameHost: false,
    capabilities: { backend: "cpu", host: "h", ffmpeg: "8", kinds: [], units: 1, ...caps },
    lastSeenAt: "",
    stale: false,
    ...over,
  });
  const arc = { backend: "qsv", driver: "Intel iHD driver for Intel(R) Gen Graphics", device: "/dev/dri/renderD128" };
  const t = (key: string, vars?: object) => (vars ? `${key} ${Object.values(vars).join()}` : key);
  const c = (id: string, outcome: "pass" | "fail" | "skipped") => ({
    id,
    outcome,
    expected: "pass" as const,
    ssim: null,
    speed: null,
    code: null,
  });
  const rows = workerRows(
    [
      worker("gone", { stale: true }),
      worker("a", { sameHost: true, name: "0a1b2c3d4e5f-renderD128" }, arc),
      worker("b", { sameHost: true, name: "0a1b2c3d4e5f-renderD129" }, arc),
      worker("mac", { name: "attic.local" }, { backend: "videotoolbox", device: "Apple M4" }),
    ],
    [
      {
        workerId: "a",
        workerName: "",
        backend: "qsv",
        device: null,
        at: "2026-12-31",
        cases: [c("one", "pass"), c("two", "fail"), c("three", "skipped")],
      },
    ],
    t,
  );
  expect(rows.map((r) => r.name)).toEqual([
    "workerSameHost · workerGpu Intel · 0a1b2c3d4e5f-renderD128",
    "workerSameHost · workerGpu Intel · 0a1b2c3d4e5f-renderD129",
    "attic.local · Apple M4",
    "workerElsewhere · workerCpu",
  ]);
  expect(rows[0]).toMatchObject({ testedAt: "2026-12-31", off: ["two"] });
  expect(rows[2]).toMatchObject({ testedAt: null, off: [] });
});
