// The top 10 rotation (top.ts): the weighted year draw, the season window, a show by its last episode, the fallback
// chain and one pick per day for everyone.
import { expect, test } from "bun:test";
import { pickTop, RECENT_SHARE, seasonFrom, yearOrder } from "./top.ts";

const TODAY = "2026-11-30";
const ranked = (dates: (string | null)[]) => dates.map((date, i) => ({ id: `t${i}`, date }));
/** Dates on the first day of each of these years, `per` titles each. */
const yearly = (years: number[], per: number) =>
  ranked(years.flatMap((y) => Array.from({ length: per }, () => `${y}-01-01`)));
/** The first date (from TODAY on) whose pick has this mode. */
const dayWith = (titles: ReturnType<typeof ranked>, mode: string, min = 4) => {
  for (let i = 0; i < 200; i++) {
    const d = new Date(Date.parse(`${TODAY}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    const p = pickTop(titles, d, min);
    if (p.mode.mode === mode) return { day: d, ...p };
  }
  throw new Error(`no ${mode} day`);
};

test("the year draw: the last ten years take about RECENT_SHARE, seeded and repeatable", () => {
  const years = Array.from({ length: 77 }, (_, i) => 1950 + i);
  const firsts = Array.from({ length: 4000 }, (_, i) => yearOrder(years, 2026, `s${i}`)[0] ?? 0);
  const recent = firsts.filter((y) => y >= 2017).length / firsts.length;
  expect(recent).toBeGreaterThan(RECENT_SHARE - 0.04);
  expect(recent).toBeLessThan(RECENT_SHARE + 0.04);
  // Each recent year is far likelier than each old one; every year can come up.
  expect(firsts.filter((y) => y === 2020).length).toBeGreaterThan(5 * firsts.filter((y) => y === 1980).length);
  expect(new Set(firsts).size).toBeGreaterThan(60);
  // A permutation, the same for the same seed.
  const once = yearOrder(years, 2026, "x");
  expect(once.toSorted()).toEqual(years);
  expect(yearOrder(years, 2026, "x")).toEqual(once);
  // Only old years, or only recent ones: still a full order.
  expect(yearOrder([1960, 1970], 2026, "x").toSorted()).toEqual([1960, 1970]);
  expect(yearOrder([2025], 2026, "x")).toEqual([2025]);
});

test("the season window: four months back, both edges in, nothing after today", () => {
  expect(seasonFrom(TODAY)).toBe("2026-07-30");
  expect(seasonFrom("2026-03-15")).toBe("2025-11-15");
  const titles = ranked(["2026-07-30", "2026-07-29", TODAY, "2026-12-01", "2026-09-01", "2026-08-15", "2026-10-10"]);
  const s = dayWith(titles, "season");
  const from = seasonFrom(s.day);
  expect(s.ids).toEqual(titles.filter((t) => t.date && t.date >= from && t.date <= s.day).map((t) => t.id));
  const p = pickTop(titles, TODAY, 1);
  if (p.mode.mode === "season") expect(p.ids).toEqual(["t0", "t2", "t4", "t5", "t6"]);
});

test("a show that premiered long ago but aired an episode this season counts in this season", () => {
  // Its date is its last aired episode's (lookups `releaseDates`), not its premiere year.
  const titles = [
    { id: "old-show", date: "2026-10-01" },
    ...ranked(["2026-09-01", "2026-11-01", "2026-08-30", "2001-01-01"]),
  ];
  const s = dayWith(titles, "season");
  expect(s.ids).toContain("old-show");
  expect(s.ids).not.toContain("t3");
});

test("the fallback chain: a thin season or year gives way to the next weighted year, then to all time", () => {
  // Only 2010 has enough: every season or year day lands on 2010, whichever year was drawn first.
  const titles = [...yearly([2010], 5), ...ranked(["2026-11-01", "2024-05-05", "1999-01-01", null])];
  const picks = Array.from({ length: 30 }, (_, i) =>
    pickTop(titles, new Date(Date.parse(`${TODAY}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10), 4),
  );
  const dated = picks.filter((p) => p.mode.mode !== "all");
  expect(dated.length).toBeGreaterThan(10);
  for (const p of dated) expect(p).toEqual({ mode: { mode: "year", year: 2010 }, ids: ["t0", "t1", "t2", "t3", "t4"] });
  // No year or season has enough: every day is all time, undated and future titles included, order kept.
  const thin = ranked(["2026-11-01", "2024-05-05", "1999-01-01", null, "2027-01-01"]);
  for (let i = 0; i < 30; i++) {
    const d = new Date(Date.parse(`${TODAY}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    expect(pickTop(thin, d, 4)).toEqual({ mode: { mode: "all", year: null }, ids: thin.map((t) => t.id) });
  }
});

test("one pick per day for everyone: the same all day, the modes rotate across days", () => {
  const titles = yearly([1975, 1990, 2005, 2015, 2019, 2022, 2024, 2026], 6);
  expect(pickTop(titles, TODAY, 4)).toEqual(pickTop(titles, TODAY, 4));
  expect(dayWith(titles, "all").ids).toEqual(titles.map((t) => t.id));
  const year = dayWith(titles, "year");
  expect(year.ids).toHaveLength(6);
  expect(year.ids.every((id) => titles.find((t) => t.id === id)?.date?.startsWith(String(year.mode.year)))).toBe(true);
});
