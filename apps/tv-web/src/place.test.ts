import { expect, test } from "bun:test";
import { capture, type Place, restore, type Scroller } from "./place.ts";

const scroller = (id: string, top: number, left: number, maxTop: number, maxLeft = 0): Scroller => {
  const s: Scroller = { id, top, left, maxTop, maxLeft, set: (t, l) => Object.assign(s, { top: t, left: l }) };
  return s;
};

test("the place keeps the scrollers that moved", () => {
  const before = [scroller("page", 0, 0, 0), scroller("rows", 640, 0, 2000)];
  expect(capture(before)).toEqual({ rows: [640, 0] });
});

test("back puts each scroller where it was, clamped to what is drawn, and skips what is not", () => {
  const place: Place = { page: [3000, 0], rows: [640, 0], gone: [0, 500] };
  const page = scroller("page", 0, 0, 1200); // fewer cards came back
  const rows = scroller("rows", 0, 0, 2000);
  restore([page, rows], place);
  expect([page.top, rows.top]).toEqual([1200, 640]);
});
