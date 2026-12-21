import { describe, expect, test } from "bun:test";
import { findings, type Snapshot } from "./checks.ts";

const text = (t: string, x: number, y: number, n: number, px = 28) => ({
  t,
  b: { x, y, w: 300, h: 34 },
  px,
  n,
});
const focus = { b: { x: 200, y: 600, w: 240, h: 360 }, top: true, label: "recent/ti_1" };
const ok: Snapshot = {
  w: 1920,
  h: 1080,
  focus,
  texts: [text("Title 1", 200, 200, 1), text("2001 · 98 min", 200, 240, 2)],
};

describe("findings", () => {
  test("a clean screen has none", () => {
    expect(findings(ok)).toEqual([]);
  });

  test("planted: focus off screen, in the overscan band, covered, or missing", () => {
    const at = (x: number, y: number, top = true) =>
      findings({ ...ok, focus: { ...focus, b: { ...focus.b, x, y }, top } });
    expect(at(1900, 600)[0]).toStartWith("focus outside the safe area");
    expect(at(1680, 600)[0]).toStartWith("focus outside the safe area"); // 1680 + 240 > 1824
    expect(at(200, 700)[0]).toStartWith("focus outside the safe area"); // 700 + 360 > 1026
    expect(at(96, 54)).toEqual([]);
    expect(at(90, 48)).toEqual([]); // a focused card's scale-up
    expect(at(87, 54)[0]).toStartWith("focus outside the safe area");
    expect(at(200, 600, false)).toEqual(["focus not visible: recent/ti_1"]);
    expect(findings({ ...ok, focus: null })).toEqual(["no focus"]);
    expect(findings({ ...ok, focus: null }, { focus: false })).toEqual([]);
  });

  test("planted: small text, once per text", () => {
    const s = { ...ok, texts: [...ok.texts, text("tiny", 200, 400, 3, 18), text("tiny", 200, 440, 4, 18)] };
    expect(findings(s)).toEqual(['text under 22 px: "tiny" 18 px']);
    expect(findings({ ...ok, texts: [text("edge", 200, 400, 3, 21.6)] })).toEqual([]);
  });

  test("planted: overlapping text; lines of one node and touching lines pass", () => {
    const over = { ...ok, texts: [text("just started", 200, 500, 3), text("Title 9", 210, 510, 4)] };
    expect(findings(over)).toEqual(['text overlaps: "just started" and "Title 9"']);
    const sameNode = { ...ok, texts: [text("a long", 200, 500, 3), text("name", 200, 510, 3)] };
    expect(findings(sameNode)).toEqual([]);
    const touching = { ...ok, texts: [text("line", 200, 500, 3), text("below", 200, 532, 4)] };
    expect(findings(touching)).toEqual([]);
    const sideBySide = { ...ok, texts: [text("left", 200, 500, 3), text("right", 498, 500, 4)] };
    expect(findings(sideBySide)).toEqual([]);
  });
});
