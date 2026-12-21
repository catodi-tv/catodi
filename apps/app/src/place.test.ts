import { expect, test } from "bun:test";
import { capture, restore, type Scroller } from "./place.ts";

const scroller = (id: string, top: number, left: number, maxTop: number, maxLeft = 0) => {
  const s: Scroller = {
    id,
    top,
    left,
    maxTop,
    maxLeft,
    set: (t, l) => {
      s.top = t;
      s.left = l;
      sets.push(id);
    },
  };
  return s;
};
let sets: string[] = [];

test("capture keeps only the scrollers that moved, and the focused card", () => {
  const p = capture(
    [scroller("page", 1200, 0, 3000), scroller("mylist", 0, 0, 0, 900), scroller("cols", 0, 340, 0, 900)],
    "/title/ti_1",
  );
  expect(p).toEqual({ scroll: { page: [1200, 0], cols: [0, 340] }, card: "/title/ti_1" });
  expect(capture([scroller("page", 0, 0, 3000)])).toEqual({ scroll: {} });
});

test("restore puts the page and every row back once the content is long enough", () => {
  sets = [];
  const page = scroller("page", 0, 0, 3000);
  const row = scroller("cols", 0, 0, 0, 900);
  expect(restore([page, row], { scroll: { page: [1200, 0], cols: [0, 340] } })).toBe(true);
  expect([page.top, row.left]).toEqual([1200, 340]);
  // Already there: nothing is set again.
  expect(restore([page, row], { scroll: { page: [1200, 0], cols: [0, 340] } })).toBe(true);
  expect(sets).toEqual(["page", "cols"]);
});

test("restore stops at the end while content still loads, and waits for a row not drawn yet", () => {
  const page = scroller("page", 0, 0, 500);
  expect(restore([page], { scroll: { page: [1200, 0] } })).toBe(false);
  expect(page.top).toBe(500);
  page.maxTop = 3000; // the grid landed
  expect(restore([page], { scroll: { page: [1200, 0] } })).toBe(true);
  expect(page.top).toBe(1200);
  expect(restore([page], { scroll: { page: [1200, 0], cols: [0, 340] } })).toBe(false);
});
