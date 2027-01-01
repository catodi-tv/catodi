import { describe, expect, test } from "bun:test";
import {
  BAR_SCROLL,
  backPlace,
  barGlass,
  centreOn,
  chapterAt,
  chapterParts,
  chapterStep,
  FILTER_FROM,
  filterSections,
  halfScreens,
  heroLogoSize,
  heroStep,
  keySeek,
  letterAt,
  letterStart,
  menuFocusRow,
  menuPlace,
  menuStep,
  OFFSET,
  routePath,
  rowsNear,
  scanGate,
  scrubAt,
  seatStack,
  sheetFoot,
  sheetLoader,
  signedMs,
  stackNow,
  staged,
  stageFactor,
  stepValue,
  swipeDir,
  TRICK,
  tabGo,
  tabSlide,
  tipPlace,
  trickFit,
} from "./rules.ts";

test("Back sits on the page's left edge: desktop 48, tablet 24, phone 16, TV the safe area", () => {
  expect(backPlace(1440)).toEqual({ left: 48, top: 14 });
  expect(backPlace(800)).toEqual({ left: 24, top: 14 });
  expect(backPlace(390)).toEqual({ left: 16, top: 16 });
  expect(backPlace(767)).toEqual({ left: 16, top: 16 });
  expect(backPlace(1920, true)).toEqual({ left: 96, top: 54 });
  // Centred in the 72px top row: a 44px button leaves 14 above and below.
  expect(backPlace(1024).top * 2 + 44).toBe(72);
});

test("the bar turns glass after the hero, or after 24px without one", () => {
  expect(barGlass(0, 88)).toBe(false);
  expect(barGlass(BAR_SCROLL - 1, 88)).toBe(false);
  expect(barGlass(BAR_SCROLL, 88)).toBe(true);
  expect(barGlass(600, 88, 760)).toBe(false);
  expect(barGlass(672, 88, 760)).toBe(true);
  expect(barGlass(900, 88, 760)).toBe(true);
});

test("the track menu filter matches label, second line and detail, ignoring case and accents", () => {
  const sections = [
    {
      title: "Deine Sprachen",
      items: [
        { label: "Deutsch", sub: "für Hörgeschädigte" },
        { label: "Italiano", detail: "AC3 · 6 ch" },
      ],
    },
    { title: "Weitere Sprachen", items: [{ label: "Français" }, { label: "Español" }] },
  ];
  expect(filterSections(sections, "")).toEqual(sections);
  expect(filterSections(sections, "  ")).toHaveLength(2);
  expect(filterSections(sections, "FRANCAIS")).toEqual([{ title: "Weitere Sprachen", items: [{ label: "Français" }] }]);
  expect(filterSections(sections, "horgesch")[0]?.items).toEqual([{ label: "Deutsch", sub: "für Hörgeschädigte" }]);
  expect(filterSections(sections, "ac3")[0]?.items[0]?.label).toBe("Italiano");
  expect(filterSections(sections, "klingonisch")).toEqual([]);
  expect(FILTER_FROM).toBe(12);
});

test("a menu opens on its selected row with a remote, else on its first (APP-12)", () => {
  const row = (label: string, selected?: boolean) => ({ label, selected });
  expect(menuFocusRow([{ items: [row("Auto", false), row("1080p", true)] }])).toBe(1);
  // Counted across sections, as the menu lists them (subtitles: Off, then the tracks).
  const subs = [{ items: [row("Off", false)] }, { items: [row("English", false), row("Deutsch", true)] }];
  expect(menuFocusRow(subs)).toBe(2);
  expect(menuFocusRow([{ items: [row("Info"), row("Report")] }])).toBe(0);
  expect(menuFocusRow([])).toBe(0);
});

test("the arrows go round a menu's rows and leave its filter field for the list", () => {
  expect(menuStep("ArrowDown", 0, 3)).toBe(1);
  expect(menuStep("ArrowDown", 2, 3)).toBe(0);
  expect(menuStep("ArrowUp", 0, 3)).toBe(2);
  expect([menuStep("Home", 1, 3), menuStep("End", 1, 3)]).toEqual([0, 2]);
  // From the field (-1): down to the ticked row, else the first; up to the last; Home and End move the cursor.
  expect(menuStep("ArrowDown", -1, 20, 7)).toBe(7);
  expect(menuStep("ArrowDown", -1, 20)).toBe(0);
  expect(menuStep("ArrowUp", -1, 20)).toBe(19);
  expect([menuStep("Home", -1, 20), menuStep("End", -1, 20)]).toEqual([null, null]);
  expect([menuStep("a", 0, 3), menuStep("ArrowDown", -1, 0)]).toEqual([null, null]);
});

test("the offset steps by 50 within ±2000 and snaps odd values to the step", () => {
  expect(stepValue(0, 1)).toBe(50);
  expect(stepValue(0, -1)).toBe(-50);
  expect(stepValue(1975, 1)).toBe(OFFSET.max);
  expect(stepValue(2000, 1)).toBe(2000);
  expect(stepValue(-2000, -1)).toBe(-2000);
  expect(stepValue(30, 1)).toBe(100);
  expect(signedMs(150)).toBe("+150 ms");
  expect(signedMs(-50)).toBe("−50 ms");
  expect(signedMs(0)).toBe("0 ms");
});

test("the scrubber maps the pointer to a time and keeps the pill inside the bar", () => {
  expect(scrubAt(50, 200, 1000)).toBe(250);
  expect(scrubAt(-10, 200, 1000)).toBe(0);
  expect(scrubAt(500, 200, 1000)).toBe(1000);
  expect(scrubAt(10, 0, 1000)).toBe(0);
  expect(centreOn(100, 40, 400)).toBe(80);
  expect(centreOn(5, 40, 400)).toBe(0);
  expect(centreOn(399, 40, 400)).toBe(360);
});

test("a trickplay tile fills the 160×90 slot", () => {
  expect(trickFit({ x: 320, y: 90, w: 320, h: 180 })).toEqual({ scale: 0.5, left: -160, top: -45, height: 90 });
  expect(trickFit({ x: 160, y: 0, w: 160, h: 90 })).toEqual({ scale: 1, left: -160, top: -0, height: TRICK.height });
});

test("a trickplay frame shows only once its sheet loaded; a failed sheet is asked again", async () => {
  const asked: string[] = [];
  let answer = (_?: boolean) => {};
  const ready = sheetLoader(
    (uri) =>
      new Promise<boolean | undefined>((r) => {
        asked.push(uri);
        answer = r;
      }),
  );
  let shown = 0;
  const then = () => shown++;
  expect(ready("a.jpg", then)).toBe(false);
  expect(ready("a.jpg", then)).toBe(false); // loading: not asked twice
  expect(asked).toEqual(["a.jpg"]);
  answer(); // the web's Image.prefetch resolves with nothing
  await Promise.resolve();
  expect(shown).toBe(1);
  expect(ready("a.jpg", then)).toBe(true);
  expect(ready("b.jpg", then)).toBe(false);
  answer(false); // React Native's says false
  await Promise.resolve();
  expect(shown).toBe(1);
  expect(ready("b.jpg", then)).toBe(false);
  expect(asked).toEqual(["a.jpg", "b.jpg", "b.jpg"]);
});

test("chapters cut the bar into parts; starts outside the film are ignored", () => {
  expect(chapterParts([], 100)).toEqual([[0, 1]]);
  expect(chapterParts([0, 50, 25, 50, 120], 100)).toEqual([
    [0, 0.25],
    [0.25, 0.5],
    [0.5, 1],
  ]);
  expect(chapterParts([10], 0)).toEqual([[0, 1]]);
});

test("chapters: the one a time is in, and the next and previous chapter keys", () => {
  const ch = [{ startMs: 0 }, { startMs: 60_000 }, { startMs: 120_000 }];
  expect(chapterAt(ch, 0)).toBe(ch[0]);
  expect(chapterAt(ch, 119_999)).toBe(ch[1]);
  expect(chapterAt([{ startMs: 5000 }], 1000)).toBeUndefined();
  expect(chapterStep(ch, 10_000, 1)).toBe(60_000);
  expect(chapterStep(ch, 120_000, 1)).toBeNull();
  // Previous: this chapter's start, or the one before within the first 3 s.
  expect(chapterStep(ch, 90_000, -1)).toBe(60_000);
  expect(chapterStep(ch, 62_000, -1)).toBe(0);
  expect(chapterStep(ch, 2000, -1)).toBeNull();
  expect(chapterStep([], 9000, 1)).toBeNull();
});

test("the hero steps without wrapping, and a swipe needs 40px sideways", () => {
  expect(heroStep(0, 3, 1)).toBe(1);
  expect(heroStep(2, 3, 1)).toBeNull();
  expect(heroStep(0, 3, -1)).toBeNull();
  expect(swipeDir(-60, 10)).toBe(1);
  expect(swipeDir(60, 10)).toBe(-1);
  expect(swipeDir(30, 0)).toBe(0);
  expect(swipeDir(50, 80)).toBe(0);
});

describe("tipPlace", () => {
  const win = { w: 1440, h: 900 };
  test("below by default, centred", () =>
    expect(tipPlace({ x: 600, y: 100, w: 44, h: 44 }, win)).toEqual({ above: false, align: "center" }));
  test("above in the bottom bar", () => expect(tipPlace({ x: 600, y: 840, w: 44, h: 44 }, win).above).toBe(true));
  test("flush at the right and left edge", () => {
    expect(tipPlace({ x: 1390, y: 100, w: 44, h: 44 }, win).align).toBe("end");
    expect(tipPlace({ x: 4, y: 100, w: 44, h: 44 }, win).align).toBe("start");
  });
});

describe("menuPlace", () => {
  const win = { w: 1440, h: 900 };
  const size = { w: 300, h: 200 };
  test("under a button, right edges aligned", () =>
    expect(menuPlace({ x: 1000, y: 100, from: "button" }, size, win)).toEqual({ left: 700, top: 100 }));
  test("above a button near the bottom", () =>
    expect(menuPlace({ x: 1000, y: 850, from: "button", up: 806 }, size, win)).toEqual({ left: 700, top: 598 }));
  test("no room either way: pushed up to fit", () =>
    expect(menuPlace({ x: 1000, y: 300, from: "button", up: 256 }, { w: 300, h: 700 }, win).top).toBe(184));
  test("kept inside the window", () => {
    expect(menuPlace({ x: 1430, y: 100, from: "pointer" }, size, win).left).toBe(1124);
    expect(menuPlace({ x: 500, y: 0, from: "pointer" }, { w: 300, h: 868 }, win).top).toBe(16);
  });
});

test("keySeek moves 10 s (Shift 60 s) and stays inside the file", () => {
  expect(keySeek(30_000, 100_000, 1)).toBe(40_000);
  expect(keySeek(30_000, 100_000, -1, true)).toBe(0);
  expect(keySeek(95_000, 100_000, 1)).toBe(100_000);
});

test("the hero logo's box hugs the logo from the left, at most 420 x 140 (phone 260 x 90)", () => {
  // A wide logo fills the width and is shorter; a tall one keeps the height and is narrower: never a wider box to
  // centre it in, so it lines up with the overline and facts.
  expect(heroLogoSize(500 / 100, false)).toEqual({ width: 420, height: 84 });
  expect(heroLogoSize(300 / 200, false)).toEqual({ width: 210, height: 140 });
  expect(heroLogoSize(3, false)).toEqual({ width: 420, height: 140 });
  expect(heroLogoSize(1, true)).toEqual({ width: 90, height: 90 });
  for (const r of [null, undefined, 0, Number.NaN, Number.POSITIVE_INFINITY])
    expect(heroLogoSize(r, false)).toEqual({ width: 420, height: 140 });
});

describe("the TV stage (APP-10)", () => {
  const size = (width: number, height: number, scale: number) => ({ width, height, scale, fontScale: 1 });
  test("a 1080p TV at 320 dpi (960 dp) lays out at 1920 x 1080, drawn at half", () => {
    const d = { window: size(960, 540, 2), screen: size(960, 540, 2) };
    expect(stageFactor(d)).toBe(0.5);
    expect(staged(d, 0.5)).toMatchObject({ window: size(1920, 1080, 1), screen: size(1920, 1080, 1) });
  });
  test("physical pixels (Android's payload) keep their pixels and take the stage's scale", () => {
    const d = { windowPhysicalPixels: size(1920, 1080, 2), screenPhysicalPixels: size(1920, 1080, 2) };
    const f = stageFactor(d);
    expect(f).toBe(0.5);
    const s = staged(d, f);
    // Dimensions.set divides pixels by scale: 1920 / 1 = the stage's width.
    expect(s.windowPhysicalPixels).toEqual(size(1920, 1080, 1));
    expect(s.screenPhysicalPixels).toEqual(size(1920, 1080, 1));
  });
  test("213 dpi and 4K at 640 dpi; a 1920 dp window is left as it is", () => {
    expect(stageFactor({ window: size(1440, 810, 1.33) })).toBe(0.75);
    expect(stageFactor({ windowPhysicalPixels: size(3840, 2160, 4) })).toBe(0.5);
    const d = { window: size(1920, 1080, 1) };
    expect(stageFactor(d)).toBe(1);
    expect(staged(d, 1)).toMatchObject(d);
  });
  test("no window (never seen) or a zero width: no scale", () => {
    expect(stageFactor({})).toBe(1);
    expect(stageFactor({ window: size(0, 0, 1) })).toBe(1);
  });
});

test("a bottom sheet clears the navigation bar: the inset is added, 0 (web, TV) changes nothing", () => {
  expect(sheetFoot(48, 8)).toEqual({ bottom: 56 });
  expect(sheetFoot(0, 8)).toEqual({ bottom: 8 });
  expect(sheetFoot(24)).toEqual({ paddingBottom: 24 });
  expect(sheetFoot(0)).toEqual({ paddingBottom: 0 });
});

describe("scanGate", () => {
  test("a code held in view fires once, and again only after it was away", () => {
    const gate = scanGate(1500);
    expect(gate("A", 0)).toBe(true);
    // Seen at least every second (a held code is read every frame), so it never counts as away.
    expect([30, 60, 1000, 2000, 3000].map((at) => gate("A", at))).toEqual([false, false, false, false, false]);
    expect(gate("A", 5000)).toBe(true); // out of view for 2 s, then shown again
  });

  test("another code waits for the quiet time after a fire; an empty read never fires", () => {
    const gate = scanGate(1500);
    expect(gate("", 0)).toBe(false);
    expect(gate("A", 10)).toBe(true);
    expect(gate("B", 500)).toBe(false);
    expect(gate("B", 1600)).toBe(true);
  });
});

describe("page transitions (Android jank, 30 Nov)", () => {
  test("a stack route's own path from its name and params", () => {
    expect(routePath("index")).toBe("/");
    expect(routePath("lists/index")).toBe("/lists");
    expect(routePath("browse/[kind]", { kind: "movie" })).toBe("/browse/movie");
    expect(routePath("album/[al]", { al: "al_1" })).toBe("/album/al_1");
    expect(routePath("settings")).toBe("/settings");
    expect(routePath("+not-found")).toBe("/+not-found");
    expect(routePath("g/[...rest]", { rest: ["a", "b"] })).toBe("/g/a/b");
  });

  test("a tab switch slides toward the target tab", () => {
    expect(tabSlide(0, 1)).toBe("push"); // Home → Movies
    expect(tabSlide(1, 2)).toBe("push");
    expect(tabSlide(3, 2)).toBe("pop"); // Lists → Shows
    expect(tabSlide(2, 1)).toBe("pop");
    expect(tabSlide(1, 0)).toBe("pop"); // Movies → Home
    expect(tabSlide(-1, 0)).toBe("push"); // from a page that is no tab
    expect(tabSlide(2, -1)).toBe("push"); // to a page that is no tab
    expect(tabSlide(1, 1)).toBe("push");
  });

  test("a tab press goes back to the tab in the stack, else switches toward it", () => {
    const tabs = ["/", "/browse/movie", "/browse/series", "/lists"];
    const tabOf = (p: string) => tabs.indexOf(p);
    expect(tabGo(["/lists"], "/lists", tabOf)).toBeNull();
    expect(tabGo(["/lists"], "/browse/series", tabOf)).toBe("pop");
    expect(tabGo(["/"], "/browse/movie", tabOf)).toBe("push");
    // From a page pushed over Home: Home is in the stack, so Back to it, never a second Home.
    expect(tabGo(["/", "/title/ti_1"], "/", tabOf)).toBe("back");
    expect(tabGo(["/", "/discover", "/title/ti_1"], "/", tabOf)).toBe("back");
    // Not in the stack: the slide follows the tab order from the nearest tab below the pushed page.
    expect(tabGo(["/lists", "/title/ti_1"], "/browse/movie", tabOf)).toBe("pop");
    expect(tabGo(["/", "/title/ti_1"], "/lists", tabOf)).toBe("push");
    expect(tabGo(["/title/ti_1"], "/", tabOf)).toBe("push");
  });

  test("the seated stack reads its paths up to the open page", () => {
    expect(stackNow()).toEqual({ paths: [], top: null });
    seatStack({
      getState: () => ({
        index: 1,
        routes: [
          { key: "a", name: "index" },
          { key: "b", name: "title/[ti]", params: { ti: "ti_1" } },
          { key: "c", name: "lists/index" },
        ],
      }),
    });
    expect(stackNow()).toEqual({ paths: ["/", "/title/ti_1"], top: "b" });
  });
});

test("the letter rail: a letter without entries goes to the next one, and the finger's ends are # and Z", () => {
  const starts = { "#": 0, A: 12, C: 30 };
  expect(["#", "A", "B", "C", "D"].map((l) => letterStart(l, starts))).toEqual([0, 12, 30, 30, null]);
  expect([-5, 0, 135, 269, 400].map((y) => letterAt(y, 270))).toEqual(["#", "#", "M", "Z", "Z"]);
});

test("the rows near the screen: a screen above and one and a half below, never past the ends", () => {
  expect(rowsNear(-200, 800, 200, 1000)).toEqual({ from: 0, to: 9 });
  expect(rowsNear(20_000, 800, 200, 1000)).toEqual({ from: 96, to: 110 });
  expect(rowsNear(199_500, 800, 200, 1000)).toEqual({ from: 993, to: 1000 });
  expect(rowsNear(0, 800, 200, 0)).toEqual({ from: 0, to: 0 });
  expect([0, 399, 400, 1250].map((y) => halfScreens(y, 800))).toEqual([0, 0, 400, 1200]);
});
