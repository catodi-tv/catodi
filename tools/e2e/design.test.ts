import { expect, test } from "bun:test";
import { boards, extraRoutes, notDriven, pairPage, plans, TOUR_STEPS } from "./design.ts";
import {
  BAR_JS,
  type BarScan,
  type Box,
  backFindings,
  barFindings,
  barRow,
  blend,
  boardFindings,
  CLS_LIMIT,
  clsSum,
  contrast,
  contrastNeeded,
  countByCheck,
  EDGE_STEP,
  edgeBands,
  edgeProfile,
  edgeTail,
  findingsTable,
  geoChange,
  glassFindings,
  HAIRLINE,
  HEADER_JS,
  headerFindings,
  isBack,
  type Mention,
  navFindings,
  type Picture,
  parseColor,
  type Rgba,
  repeatedTitle,
  rowLuma,
  SCROLL_SCREEN_JS,
  SCROLL_TOP_JS,
  SURVEY_JS,
  type Survey,
  TAIL,
  TAIL_PX,
  type TextNode,
  textContrast,
  titleTwice,
} from "./design-checks.ts";
import { pickFull } from "./design-real.ts";

test("every board of the canvas is shot by the design run or says why not", () => {
  for (const b of Object.keys(boards())) expect(Boolean(plans[b]) !== Boolean(notDriven[b])).toBe(true);
  for (const b of [...Object.keys(plans), ...Object.keys(notDriven)]) expect(boards()[b]).toBeDefined();
});

test("every TV board has the tour step that can stand in for it", () => {
  for (const [b, p] of Object.entries(plans)) if (p.who === "tv") expect(TOUR_STEPS[b]).toBeDefined();
  for (const b of Object.keys(TOUR_STEPS)) expect(plans[b]?.who).toBe("tv");
});

test("app routes are paths, TV plans name a TV step", () => {
  for (const [b, p] of Object.entries(plans)) {
    if (p.who === "tv") expect(b.startsWith("Tv")).toBe(true);
    else expect(p.path.startsWith("/") || p.path.startsWith(":")).toBe(true);
  }
});

test("every extra route's placeholder is one the run fills", () => {
  const filled = [":matrix", ":intouchables", ":collection", ":watchlist"];
  for (const p of Object.values(extraRoutes))
    expect(p.path.replace(/:[a-z]+/g, (m) => (filled.includes(m) ? "" : m))).not.toContain(":");
});

test("the real run checks the first titles by name at every size", () => {
  const list = [{ name: "Zoo" }, { name: "Andor" }, { name: "Pingu" }, { name: "Bleach" }];
  expect(pickFull(list, 2).map((x) => x.name)).toEqual(["Andor", "Bleach"]);
  expect(list[0]?.name).toBe("Zoo");
});

test("the pair page shows both shots at the board's size", () => {
  const html = pairPage("/__shot/route-Main.png", "/__shot/board-Main.png", 1440, 1460);
  expect(html.match(/width="1440" height="1460"/g)?.length).toBe(2);
});

// --- The measurements, one case per problem the owner found on staging (25 Nov 2026) ---------------------------------

const fill = (w: number, h: number, rgb: (x: number, y: number) => [number, number, number]): Picture => {
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(rgb(x, y), (y * w + x) * 3);
  return { w, h, data };
};
const SAND = parseColor("rgb(201, 185, 160)") as Rgba;
const CREAM = parseColor("#f3ead8") as Rgba;

test("contrast maths: WCAG ratios, alpha over a background, the large-text threshold", () => {
  expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
  expect(contrast([255, 255, 255], [255, 255, 255])).toBe(1);
  expect(contrast([118, 118, 118], [255, 255, 255])).toBeCloseTo(4.54, 2);
  expect(blend([255, 255, 255, 0.5], [0, 0, 0])).toEqual([127.5, 127.5, 127.5]);
  expect(parseColor("rgba(10, 20, 30, 0.4)")).toEqual([10, 20, 30, 0.4]);
  expect(parseColor("rgb(10 20 30 / 50%)")).toEqual([10, 20, 30, 0.5]);
  expect(parseColor("linear-gradient(red, blue)")).toBeNull();
  expect([contrastNeeded(16, 400), contrastNeeded(19, 700), contrastNeeded(19, 400), contrastNeeded(24, 400)]).toEqual([
    4.5, 3, 4.5, 3,
  ]);
});

test("Finding 1: cream and sand text over a near-white backdrop is flagged; over the veiled ink it is not", () => {
  const snow = fill(200, 40, () => [244, 246, 250]);
  expect((textContrast(snow, [10, 10, 120, 20], SAND) as { low: number }).low).toBeLessThan(contrastNeeded(16, 400));
  expect((textContrast(snow, [10, 10, 120, 20], CREAM) as { low: number }).low).toBeLessThan(3);
  const ink = fill(200, 40, () => [11, 9, 8]);
  expect((textContrast(ink, [10, 10, 120, 20], SAND) as { low: number }).low).toBeGreaterThan(4.5);
  // A busy picture: half the pixels white. The median looks fine for dark text, the worst tenth does not.
  const busy = fill(200, 40, (x) => (x % 2 ? [255, 255, 255] : [11, 9, 8]));
  const r = textContrast(busy, [0, 0, 200, 40], CREAM) as { low: number; median: number };
  expect(r.low).toBeLessThan(1.5);
  expect(textContrast(busy, [400, 0, 10, 10], CREAM)).toBeNull();
});

test("Finding 2: a backdrop that stops in a hard edge over the ink ground is a step; a fade is not", () => {
  const hard = fill(100, 40, (_, y) => (y < 20 ? [120, 130, 140] : [11, 9, 8]));
  const rows = Array.from({ length: 12 }, (_, i) => rowLuma(hard, 20 - 6 + i, 0, 100));
  expect(edgeProfile(rows).step).toBeGreaterThan(EDGE_STEP);
  const fade = fill(100, 40, (_, y) => {
    const v = Math.max(9, 120 - y * 6);
    return [v, v, v];
  });
  const faded = Array.from({ length: 12 }, (_, i) => rowLuma(fade, 20 - 6 + i, 0, 100));
  expect(edgeProfile(faded).step).toBeLessThan(EDGE_STEP);
});

test("Finding 2: an edge on one side of a wide backdrop is found by strips, where the whole-row mean hides it", () => {
  const right = fill(800, 40, (x, y) => (y < 20 && x >= 700 ? [160, 160, 160] : [11, 9, 8]));
  const whole = edgeProfile(Array.from({ length: 12 }, (_, i) => rowLuma(right, 14 + i, 0, 800)));
  expect(whole.step).toBeLessThan(EDGE_STEP * 4);
  expect(edgeBands(right, 20, 0, 800).step).toBeGreaterThan(100);
});

test("Finding 2: a backdrop still bright just above its end has not faded into the ground", () => {
  // Bright down to 40px above its end, then a 40px ramp to the ink: the page continues under a visible edge.
  const late = fill(400, 400, (_, y) => {
    const v = y < 260 ? 230 : y < 300 ? 230 - (y - 260) * 5.5 : 9;
    return [v, v, v];
  });
  expect(edgeTail(late, 300, TAIL_PX, 0, 400)).toBeGreaterThan(TAIL);
  // The board's veil: gone to solid ink well before the picture ends.
  const early = fill(400, 400, (_, y) => {
    const v = y < 100 ? 230 : y < 220 ? 230 - (y - 100) * 1.85 : 9;
    return [v, v, v];
  });
  expect(edgeTail(early, 300, TAIL_PX, 0, 400)).toBeLessThan(TAIL);
});

test("Finding 3: one bright row at the hero's bottom is a hairline", () => {
  const rows = [10, 10, 10, 10, 10, 10, 48, 9, 9, 9, 9, 9];
  const p = edgeProfile(rows);
  expect(p.spike).toBeGreaterThan(HAIRLINE);
  expect(p.spikeAt).toBe(0);
  expect(edgeProfile([10, 10, 10, 10, 10, 10, 9, 9, 9, 9, 9, 9]).spike).toBeLessThan(HAIRLINE);
});

test("Finding 4: layout shift sums entries without input and names the elements that moved", () => {
  const r = clsSum([
    { value: 0.06, hadRecentInput: false, sources: ['div "Der Pate"'] },
    { value: 0.05, hadRecentInput: false, sources: ['div "Der Pate"', "img"] },
    { value: 0.5, hadRecentInput: true },
  ]);
  expect(r.total).toBeCloseTo(0.11, 5);
  expect(r.total).toBeGreaterThan(CLS_LIMIT);
  expect(r.sources[0]).toBe('div "Der Pate"');
  expect(clsSum([]).total).toBe(0);
});

test("Finding 5: the 0.97 press scale and the 4px card lift are geometry changes; a colour change is not", () => {
  const rest = { box: [100, 200, 160, 48] as Box, parts: [[110, 210, 140, 28] as Box], transforms: [] };
  const pressed = { ...rest, transforms: ["matrix(0.97, 0, 0, 0.97, 0, 0)"] };
  expect(geoChange(rest, pressed)).toContain("transform");
  const lifted = {
    box: [100, 196, 160, 48] as Box,
    parts: [[110, 206, 140, 28] as Box],
    transforms: ["matrix(1, 0, 0, 1, 0, -4)"],
  };
  expect(geoChange(rest, lifted)).toContain("box");
  const innerLift = { ...rest, parts: [[110, 206, 140, 28] as Box] };
  expect(geoChange(rest, innerLift)).toContain("inner box");
  expect(geoChange(rest, { ...rest })).toBeNull();
});

const t = (text: string, x: number, y: number, size = 16, tag = "DIV"): TextNode => ({
  text,
  box: [x, y, 100, size],
  color: "rgb(243, 234, 216)",
  size,
  weight: 400,
  overImage: false,
  tag,
});
const survey = (s: Partial<Survey>): Survey => ({
  texts: [],
  images: [],
  h1: [],
  tabs: [],
  back: [],
  vw: 1440,
  vh: 900,
  ...s,
});

test("Finding 6: setup's first step against the board of its second step misses the board's labels", () => {
  const board = [
    t("Willkommen bei Catodi", 120, 80, 40),
    t("Dein Name", 120, 300),
    t("Sprache", 120, 380),
    t("Passwort", 120, 460),
    t("Vorgeschlagene Bibliotheken", 120, 560),
    t("Catodi einrichten", 120, 1100),
  ];
  const step1 = [t("Willkommen bei Catodi", 120, 80, 40), t("Einrichtungscode", 120, 300), t("Weiter", 120, 400)];
  const f = boardFindings("SetupDesk", step1, board);
  expect(f.map((x) => x.check)).toContain("board-text");
  expect(f.find((x) => x.check === "board-text")?.element).toContain("Dein Name");
  const moved = boardFindings("SetupDesk", [...board.slice(0, 5), t("Catodi einrichten", 120, 700)], board);
  expect(moved.map((x) => x.check)).toEqual(["board-layout"]);
  expect(boardFindings("SetupDesk", board, board)).toEqual([]);
});

test("Finding 7: top tabs with a Back button, and an original title equal to the title", () => {
  expect(isBack("Zurück") && isBack("← Back") && isBack("Indietro")).toBe(true);
  expect(isBack("Zurücksetzen")).toBe(false);
  const both = survey({ tabs: ["Start", "Filme", "Serien"], back: ["Zurück"] });
  expect(navFindings("DeskFilm", both)[0]?.check).toBe("duplicate-nav");
  expect(navFindings("DeskFilm", survey({ tabs: ["Start", "Filme"] }))).toEqual([]);
  expect(navFindings("SettingsDesk", survey({ tabs: ["Zurück", "Du"], back: ["Zurück"] }))).toEqual([]);
  const repeated = survey({ h1: ["Superman"], texts: [t("Superman", 96, 300, 64, "H1"), t("Superman", 96, 380)] });
  expect(repeatedTitle("DeskFilm", repeated)[0]).toMatchObject({ check: "repeated-title", value: "shown 2×" });
  const original = survey({
    h1: ["Der Pate"],
    texts: [t("Der Pate", 96, 300, 64, "H1"), t("Originaltitel: The Godfather", 96, 380)],
  });
  expect(repeatedTitle("DeskFilm", original)).toEqual([]);
  expect(
    repeatedTitle("DeskFilm", survey({ h1: ["Friends"], texts: [t("Originaltitel: Friends", 0, 0)] })),
  ).toHaveLength(1);
});

test("the report: one table row per finding, counts per check", () => {
  const f = [{ route: "Main", check: "hairline" as const, element: "hero | backdrop", value: "38", threshold: "6" }];
  expect(findingsTable(f).split("\n")[2]).toBe("| hairline | hero \\| backdrop | 38 | 6 |");
  expect(countByCheck(f).hairline).toBe(1);
  expect(countByCheck(f).contrast).toBe(0);
});

test("W8.10: each title once on Home, pairing a play link with a title link by name", () => {
  const m = (name: string, slot: string, id: string | null = null): Mention => ({ name, id, slot });
  const home = [
    m("The Matrix", "hero"),
    m("The Matrix", "hero", "ti_1"),
    m("Dune", "Weiterschauen"),
    m("Dune", "Neu hinzugefügt", "ti_2"),
    m("Amélie", "Neu hinzugefügt", "ti_3"),
    m("Amélie", "Am besten bewertet", "ti_3"),
  ];
  const f = titleTwice("Main", home);
  expect(f.map((x) => x.element)).toEqual(['"Dune"', '"Amélie"']);
  expect(f[0]).toMatchObject({ check: "title-twice", value: "in Weiterschauen, Neu hinzugefügt" });
  // A remake: the same name, two title ids.
  expect(titleTwice("Main", [m("Dune", "Neu hinzugefügt", "ti_2"), m("Dune", "Am besten bewertet", "ti_9")])).toEqual(
    [],
  );
  expect(titleTwice("Main", [m("Dune", "hero"), m("Dune", "hero", "ti_2")])).toEqual([]);
  // A continue hero is also in the Continue watching row (V23).
  expect(titleTwice("Main", [m("Dune", "hero"), m("Dune", "Weiterschauen")])).toEqual([]);
});

test("W8.10: Back at the one place per width", () => {
  const back = (box: Box, vw: number) => ({ backs: [{ name: "Zurück", box }], vw });
  // Desktop: left edge on the 48px gutter, centred in the 72px top row.
  expect(backFindings("DeskFilm", back([48, 14, 96, 44], 1440))).toEqual([]);
  const off = backFindings("DeskPlayer", back([24, 24, 96, 44], 1440));
  expect(off[0]).toMatchObject({ check: "back-place", value: "left 24px, centre 46px" });
  // Phone: 16px in, 16px under the safe area.
  expect(backFindings("PhoneFilm", back([16, 16, 80, 44], 390))).toEqual([]);
  expect(backFindings("AdminPeople", back([16, 48, 80, 44], 390))[0]?.value).toBe("top 48px");
  // TV: the safe area.
  expect(backFindings("TvFilm", back([96, 54, 120, 56], 1920), true)).toEqual([]);
  expect(backFindings("TvFilm", back([48, 54, 120, 56], 1920), true)).toHaveLength(1);
  // A dialog's "Zurück" in the middle of the page is not the page's Back.
  expect(backFindings("PhoneResume", back([140, 600, 100, 44], 390))).toEqual([]);
});

test("W8.10: text over the top bar after scrolling", () => {
  const bar = (alpha: number, blur = false) => ({ box: [0, 0, 1440, 72] as Box, alpha, blur });
  // The bar stays see-through: the cards show through it.
  const clear = headerFindings("Main", { bar: bar(0), under: [{ text: "Neu hinzugefügt", covered: true }] });
  expect(clear[0]).toMatchObject({ check: "header-text", value: "bar surface 0%, no blur" });
  // A row drawn on top of the bar (stacking order).
  const over = headerFindings("Main", { bar: bar(0.8), under: [{ text: "Dune", covered: false }] });
  expect(over[0]?.value).toBe("drawn over the top bar");
  // glass-bar (80%), a blurred thinner surface, a solid bar, or nothing under it: fine.
  expect(headerFindings("Main", { bar: bar(0.8), under: [{ text: "Dune", covered: true }] })).toEqual([]);
  expect(headerFindings("Main", { bar: bar(0.5, true), under: [{ text: "Dune", covered: true }] })).toEqual([]);
  expect(headerFindings("Main", { bar: bar(0), under: [] })).toEqual([]);
  expect(headerFindings("Main", null)).toEqual([]);
  // W8b.6: the hero's own actions under the still transparent bar, while the hero reaches below it, are designed
  // (real-artwork run, Home @1920: "S1 · F1 abspielen" on a page too short to scroll the hero away); page text next
  // to them is not, and hero text drawn over the bar never is.
  const hero = { text: "S1 · F1 abspielen", covered: true, hero: true };
  expect(headerFindings("Main", { bar: bar(0), under: [hero] })).toEqual([]);
  expect(headerFindings("Main", { bar: bar(0), under: [hero, { text: "Neu", covered: true }] })[0]?.element).toBe(
    '"Neu" under the top bar',
  );
  expect(headerFindings("Main", { bar: bar(0), under: [{ ...hero, covered: false }] })[0]?.value).toBe(
    "drawn over the top bar",
  );
});

test("W8.10: glass contrast against the solid colour, not the blurred picture", () => {
  const on = (color: string, glass: string | null, size = 16) => ({ ...t("Untertitel", 0, 0, size), color, glass });
  // Cream on glass-layer (ink-200 at 88%): the solid ink-200 counts.
  expect(glassFindings("DeskPlayer", [on("rgb(243, 234, 216)", "rgba(42, 35, 29, 0.88)")])).toEqual([]);
  // Dust on a light glass: too faint even on the solid colour.
  const faint = glassFindings("DeskPlayer", [on("rgb(140, 128, 112)", "rgba(90, 80, 70, 0.8)")]);
  expect(faint[0]).toMatchObject({ check: "glass-contrast", threshold: "4.5:1" });
  // Large text needs 3:1 only; text off glass is the pixel check's.
  expect(glassFindings("DeskPlayer", [on("rgb(170, 160, 140)", "rgba(60, 50, 40, 0.8)", 28)])).toEqual([]);
  expect(glassFindings("DeskPlayer", [on("rgb(140, 128, 112)", null)])).toEqual([]);
});

test("W8.10: the in-page scripts are valid JavaScript", () => {
  for (const js of [SURVEY_JS, HEADER_JS, SCROLL_TOP_JS, BAR_JS, SCROLL_SCREEN_JS])
    expect(() => new Function(`return ${js}`)).not.toThrow();
});

test("W9.7: the top bar's height against its row and its controls on the row's centre line", () => {
  // A bar of `h` under `pad` of safe area at 1440, its controls (44px tabs, a 40px avatar) centred `off` px low.
  const scan = (
    h: number,
    off = 0,
    pad = 0,
    vw = 1440,
    names = ["Catodi, Start", "Start", "Profil von Anna"],
  ): NonNullable<BarScan> => ({
    vw,
    bar: [0, 0, vw, h + pad],
    pad,
    items: names.map((name, i) => {
      const size = i === names.length - 1 ? 40 : 44;
      return { name, box: [48 + i * 100, pad + (h - size) / 2 + off, 80, size] as Box };
    }),
  });
  expect(barRow(390, false)).toBe(56);
  expect(barRow(1440, true)).toBe(72);
  expect(barRow(768, false)).toBe(88);
  expect(barFindings("Main", scan(88))).toEqual([]);
  // A notch's safe area above the row counts for neither.
  expect(barFindings("Main", scan(88, 0, 47))).toEqual([]);
  expect(barFindings("Main", scan(56, 0, 0, 390))).toEqual([]);
  expect(barFindings("DeskFilm", scan(72, 0, 0, 1440, ["Zurück", "Suchen", "Profil von Anna"]))).toEqual([]);
  // The owner, 26 Nov: the content on the bar's padding line, 10px from the top and 38px from the bottom.
  const low = barFindings("Main", {
    ...scan(88),
    items: scan(88).items.map((i) => ({ ...i, box: [i.box[0], 10, i.box[2], 40] as Box })),
  });
  expect(low).toHaveLength(1);
  expect(low[0]).toMatchObject({
    check: "header-geometry",
    value: "centre -14px from the row's centre line",
    threshold: "±2px",
  });
  // A planted 10px offset, and a bar too tall for its row (a title page's Back row drawn as the 88px top bar).
  expect(barFindings("Main", scan(88, 10))[0]?.value).toBe("centre +10px from the row's centre line");
  expect(barFindings("Main", scan(88, 2))).toEqual([]);
  const tall = barFindings("DeskFilm", scan(88, 0, 0, 1440, ["Zurück", "Profil von Anna"]));
  expect(tall[0]).toMatchObject({ element: "bar", value: "88px tall under the safe area", threshold: "72px ±2" });
  // A bar that wraps into two rows at 768.
  expect(barFindings("Main", scan(140, 0, 0, 768))[0]?.value).toBe("140px tall under the safe area");
  // Scrolled: turning glass must not move or resize the bar.
  expect(barFindings("Main scrolled", scan(88), scan(88))).toEqual([]);
  expect(barFindings("Main scrolled", scan(98), scan(88)).map((f) => f.value)).toEqual([
    "98px tall under the safe area",
    "top 0→0px, height 88→98px",
  ]);
  expect(barFindings("Admin", null)).toEqual([]);
});
