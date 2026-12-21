import { expect, test } from "bun:test";
import { LAST_PAGE, lastPage } from "./last-page.ts";

const store = (start?: string) => {
  const m = new Map<string, string>(start ? [[LAST_PAGE, JSON.stringify(start)]] : []);
  return { m, get: async (k: string) => m.get(k) ?? null, set: async (k: string, v: string) => void m.set(k, v) };
};

test("AND-12: a start on Home with a kept page reopens it, then keeps what is shown", async () => {
  const s = store("/title/ti_1?season=2");
  const visit = lastPage(s);
  expect(await visit("/", true)).toBe("/title/ti_1?season=2");
  expect(s.m.get(LAST_PAGE)).toBe(JSON.stringify("/title/ti_1?season=2"));
  expect(await visit("/title/ti_1?season=2", true)).toBeNull();
  expect(await visit("/search", true)).toBeNull();
  expect(s.m.get(LAST_PAGE)).toBe(JSON.stringify("/search"));
});

test("AND-12: nothing kept (the native start deleted it), or a start on another page, opens where it is", async () => {
  const fresh = store();
  const visit = lastPage(fresh);
  expect(await visit("/", true)).toBeNull();
  expect(fresh.m.get(LAST_PAGE)).toBe(JSON.stringify("/"));
  expect(await visit("/", true)).toBeNull();
  const linked = lastPage(store("/search"));
  expect(await linked("/title/ti_2", true)).toBeNull();
  // Only the first visit decides: Home later never jumps back.
  expect(await linked("/", true)).toBeNull();
});

test("AND-12: a page that is not kept (the player) leaves the one under it", async () => {
  const s = store();
  const visit = lastPage(s);
  await visit("/", true);
  await visit("/title/ti_1", true);
  await visit("/play/it_1", false);
  expect(s.m.get(LAST_PAGE)).toBe(JSON.stringify("/title/ti_1"));
});
