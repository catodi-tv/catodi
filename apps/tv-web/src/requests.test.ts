import { expect, test } from "bun:test";
import type { S } from "./api.ts";
import { requestLine, subjectOf } from "./requests.ts";

const t = (key: string, vars: Record<string, string | number> = {}) =>
  Object.keys(vars).length ? `${key}(${Object.values(vars).join(",")})` : key;
const r = (o: Record<string, unknown>) =>
  ({
    subject: "tmdb:movie:603",
    status: "pending",
    phase: null,
    reason: null,
    scope: { seasons: null, language: "it" },
    ...o,
  }) as unknown as S["Request"];

test("subjectOf is the title's TMDB key", () => {
  expect(subjectOf({ kind: "series", externalIds: { tmdb: 1399, imdb: null, tvdb: null } })).toBe("tmdb:tv:1399");
  expect(subjectOf({ kind: "movie", externalIds: { tmdb: null, imdb: null, tvdb: null } })).toBeNull();
});

test("requestLine shows the newest own request for the title, its phase while on its way", () => {
  const items = [
    r({ subject: "tmdb:movie:1", status: "available" }),
    r({ status: "cancelled" }),
    r({ status: "processing", phase: { kind: "downloading", pct: 40.9, etaS: null } }),
    r({ status: "pending" }),
  ];
  expect(requestLine(t, items, "tmdb:movie:603")).toBe("tvRequest(phaseDownloading(40) (IT))");
  expect(requestLine(t, [r({ status: "declined", reason: "No" })], "tmdb:movie:603")).toBe(
    "tvRequest(requestDeclined: No (IT))",
  );
  expect(requestLine(t, [r({ status: "processing", phase: { kind: "brand-new" } })], "tmdb:movie:603")).toBe(
    "tvRequest(phaseQueued (IT))",
  );
  expect(requestLine(t, items, "tmdb:movie:2")).toBeNull();
  expect(requestLine(t, items, null)).toBeNull();
});
