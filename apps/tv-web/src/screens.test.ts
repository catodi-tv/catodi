import { expect, test } from "bun:test";
import {
  art,
  browsePath,
  type Got,
  homePath,
  retriesItself,
  retryWait,
  screenCache,
  timed,
  titlePath,
  toggleChip,
} from "./screens.ts";

test("the cache paints the kept body, revalidates with its ETag and keeps it on 304", async () => {
  const sent: (string | undefined)[] = [];
  let answer: Got = { status: 200, etag: '"a"', body: { n: 1 } };
  const c = screenCache(async (_path, etag) => {
    sent.push(etag);
    return answer;
  });
  expect(c.peek("/h")).toBeUndefined();
  expect(await c.load("/h")).toEqual({ body: { n: 1 }, changed: true });
  expect(c.peek("/h")).toEqual({ n: 1 });
  answer = { status: 304, etag: '"a"' };
  expect(await c.load("/h")).toEqual({ body: { n: 1 }, changed: false });
  answer = { status: 200, etag: '"b"', body: { n: 2 } };
  expect(await c.load("/h")).toEqual({ body: { n: 2 }, changed: true });
  expect(sent).toEqual([undefined, '"a"', '"a"']);
});

test("the cache drops the oldest screen beyond its size", async () => {
  const c = screenCache(async (path) => ({ status: 200, etag: null, body: path }), 2);
  await c.load("/a");
  await c.load("/b");
  await c.load("/a"); // /a is now the newest
  await c.load("/c");
  expect(c.peek("/b")).toBeUndefined();
  expect(c.peek("/a")).toBe("/a");
  expect(c.peek("/c")).toBe("/c");
});

test("paths carry only the set parameters", () => {
  expect(homePath()).toBe("/api/v1/screens/home");
  expect(homePath("de,it")).toBe("/api/v1/screens/home?lang=de%2Cit");
  expect(browsePath({ kind: "movie", genre: "18", cursor: undefined })).toBe(
    "/api/v1/screens/browse?kind=movie&genre=18",
  );
  expect(titlePath("ti_x", 0)).toBe("/api/v1/screens/title/ti_x?season=0");
});

test("art URLs from the server get its address; none gives an empty src", () => {
  expect(art("http://10.0.0.2:7787", { url: "/s/t/img/k", w: 1, h: 1 })).toBe("http://10.0.0.2:7787/s/t/img/k");
  expect(art("http://x", null)).toBe("");
});

test("chips toggle in their order; the last one off turns them all on again", () => {
  const chips = { langs: ["de", "it", "en"], selected: ["de", "it", "en"] };
  expect(toggleChip(chips, ["de", "it", "en"], "it")).toEqual(["de", "en"]);
  expect(toggleChip(chips, ["en"], "de")).toEqual(["de", "en"]);
  expect(toggleChip(chips, ["en"], "en")).toEqual(["de", "it", "en"]);
});

test("a reload reads every kept screen of a path again, any query, and leaves the others", async () => {
  let n = 0;
  const asked: string[] = [];
  const c = screenCache(async (path) => {
    asked.push(path);
    return { status: 200, etag: null, body: ++n };
  });
  for (const p of [titlePath("ti_a"), titlePath("ti_a", 2), titlePath("ti_ab"), homePath()]) await c.load(p);
  asked.length = 0;
  await c.reload(titlePath("ti_a"));
  expect(asked.sort()).toEqual([titlePath("ti_a"), titlePath("ti_a", 2)]);
  expect(c.peek(titlePath("ti_a"))).toBeGreaterThan(4);
  expect(c.peek(titlePath("ti_ab"))).toBe(3);
});

test("a read that got no answer or a 5xx tries again on its own, a refusal waits for the person", () => {
  expect(retriesItself(new TypeError("Failed to fetch"))).toBe(true);
  expect(retriesItself(Object.assign(new Error("503"), { status: 503, code: "" }))).toBe(true);
  expect(retriesItself(Object.assign(new Error("x"), { status: 404, code: "titles.not-found" }))).toBe(false);
  expect(retriesItself(Object.assign(new Error("x"), { status: 401, code: "" }))).toBe(false);
  expect([0, 1, 2, 3, 4, 9].map(retryWait)).toEqual([3000, 6000, 12000, 30000, 30000, 30000]);
});

test("a read that never answers fails as timeout and tries again on its own", async () => {
  const e = (await timed(new Promise(() => undefined), 5).catch((x) => x)) as { code: string };
  expect(e.code).toBe("timeout");
  expect(retriesItself(e)).toBe(true);
  expect(await timed(Promise.resolve(1), 5)).toBe(1);
});
